const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const assert = require("node:assert/strict");
const test = require("node:test");
const { runInNewContext } = require("node:vm");
const Stripe = require("stripe");
const ts = require("typescript");

// Exercise the real route handlers and Stripe signature verification,
// intercepting external calls. These fixtures never contact Stripe or Supabase.
const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const EMAIL = "royelle-fixture@example.invalid";
const PRICE = "price_starter_fixture";
const SUBSCRIPTION = "sub_royelle_fixture";
const START = 1797552000;
const END = 1800230400;
const env = {
  NODE_ENV: "development",
  STRIPE_SECRET_KEY: "sk_test_fixture_never_sent",
  STRIPE_WEBHOOK_SECRET: "whsec_local_fixture_only",
  STRIPE_PRICE_STARTER_MONTHLY: PRICE,
  NEXT_PUBLIC_SUPABASE_URL: "https://dev-fixture.invalid",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon_fixture_never_sent",
  SUPABASE_SERVICE_ROLE_KEY: "service_fixture_never_sent",
};
const sdk = new Stripe(env.STRIPE_SECRET_KEY);
const iso = (s) => new Date(s * 1000).toISOString();

function loadPricing() {
  const source = readFileSync(resolve(__dirname, "../src/lib/plan-pricing.ts"), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  runInNewContext(outputText, { exports });
  return exports;
}

function fixture() {
  let subscription = {
    id: SUBSCRIPTION,
    customer: "cus_royelle_fixture",
    status: "active",
    cancel_at_period_end: false,
    metadata: { royelle_user_id: USER },
    items: { data: [{ price: { id: PRICE }, current_period_start: START, current_period_end: END }] },
  };
  let checkoutRequest;
  let price = { active: true, currency: "usd", unit_amount: 1900, recurring: { interval: "month", interval_count: 1 } };
  const records = new Map();
  let writes = 0;
  class MockStripe {
    constructor(key) {
      assert.equal(key, env.STRIPE_SECRET_KEY);
      this.webhooks = sdk.webhooks;
      this.prices = { retrieve: async (id) => {
        assert.equal(id, PRICE);
        return price;
      } };
      this.checkout = { sessions: { create: async (request) => {
        checkoutRequest = request;
        return { url: "https://checkout.example.invalid/fixture" };
      } } };
      this.subscriptions = { retrieve: async (id) => {
        assert.equal(id, subscription.id);
        return subscription;
      } };
    }
  }
  function load(route) {
    const code = readFileSync(resolve(__dirname, "../src/pages/api/stripe", route + ".ts"), "utf8");
    const { outputText } = ts.transpileModule(code, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    });
    const exports = {};
    const deps = {
      stripe: MockStripe,
      "../../../lib/plan-pricing": loadPricing(),
      micro: { buffer: async (req) => Buffer.from(req.rawBody) },
      "@supabase/supabase-js": { createClient: (url, key) => {
        assert.equal(url, env.NEXT_PUBLIC_SUPABASE_URL);
        if (route === "checkout") {
          assert.equal(key, env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
          return { auth: { getUser: async (token) => token === "fixture-session"
            ? { data: { user: { id: USER, email: EMAIL } }, error: null }
            : { data: { user: null }, error: { message: "Invalid session fixture" } } } };
        }
        assert.equal(key, env.SUPABASE_SERVICE_ROLE_KEY);
        return { from: (table) => {
          assert.equal(table, "subscriptions");
          return {
            select: () => ({ eq: (column, id) => {
              assert.equal(column, "stripe_subscription_id");
              return { maybeSingle: async () => ({ data: records.get(id) ?? null, error: null }) };
            } }),
            upsert: async (record, opts) => {
              assert.equal(opts.onConflict, "stripe_subscription_id");
              records.set(record.stripe_subscription_id, record);
              writes++;
              return { error: null };
            },
          };
        } };
      } },
    };
    runInNewContext(outputText, {
      require: (name) => { assert.ok(Object.hasOwn(deps, name), name); return deps[name]; },
      exports, process: { env }, console: { warn() {}, error() {} },
    });
    return exports.default;
  }
  const response = () => ({
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; },
    send(body) { return this.json(body); },
  });
  const webhook = load("webhook");
  const checkout = load("checkout");
  return {
    records,
    get writes() { return writes; },
    get checkoutRequest() { return checkoutRequest; },
    get subscription() { return subscription; },
    get price() { return price; },
    set price(value) { price = value; },
    set subscription(value) { subscription = value; },
    async checkout(token) {
      const headers = { host: "localhost:3000" };
      if (token) headers.authorization = "Bearer " + token;
      const res = response();
      await checkout({
        method: "POST", headers, body: { plan: "starter", billingCycle: "monthly" },
      }, res);
      return res;
    },
    async event(type, object, valid = true) {
      const rawBody = JSON.stringify({ id: "evt_fixture", object: "event", type, livemode: false, data: { object } });
      const signature = sdk.webhooks.generateTestHeaderString({
        payload: rawBody,
        secret: valid ? env.STRIPE_WEBHOOK_SECRET : "whsec_wrong_fixture",
      });
      const res = response();
      await webhook({ method: "POST", headers: { "stripe-signature": signature }, rawBody }, res);
      return res;
    },
  };
}

test("checkout requires a verified session and saves its user on Stripe's subscription metadata", async () => {
  const f = fixture();
  assert.equal((await f.checkout()).code, 401);
  assert.equal((await f.checkout("expired-fixture")).code, 401);
  assert.equal(f.checkoutRequest, undefined);
  assert.equal((await f.checkout("fixture-session")).code, 200);
  assert.equal(f.checkoutRequest.customer_email, EMAIL);
  assert.equal(f.checkoutRequest.client_reference_id, USER);
  assert.equal(f.checkoutRequest.subscription_data.metadata.royelle_user_id, USER);
  assert.equal(f.checkoutRequest.line_items[0].price, PRICE);
});

test("checkout refuses inactive, mismatched, or incorrectly recurring Stripe prices", async () => {
  const f = fixture();
  const correct = f.price;
  for (const invalid of [
    { ...correct, unit_amount: 9900 },
    { ...correct, active: false },
    { ...correct, currency: "eur" },
    { ...correct, recurring: { interval: "year", interval_count: 1 } },
    { ...correct, recurring: null },
  ]) {
    f.price = invalid;
    assert.equal((await f.checkout("fixture-session")).code, 503);
    assert.equal(f.checkoutRequest, undefined);
  }
});

test("advertised plan prices match the six verified Stripe sandbox prices", () => {
  const { planPricing, formatPlanPrice } = loadPricing();
  assert.equal(planPricing.starter.monthly, 1900);
  assert.equal(planPricing.starter.yearly, 19000);
  assert.equal(planPricing.pro.monthly, 4900);
  assert.equal(planPricing.pro.yearly, 49000);
  assert.equal(planPricing.team.monthly, 14900);
  assert.equal(planPricing.team.yearly, 149000);
  assert.equal(formatPlanPrice("team", "yearly"), "$1,490/yr");
});

test("subscription-before-checkout event order and repeats keep one owned subscription with item billing dates", async () => {
  const f = fixture();
  assert.equal((await f.event("customer.subscription.created", f.subscription)).code, 200);
  const session = { mode: "subscription", subscription: { id: SUBSCRIPTION } };
  assert.equal((await f.event("checkout.session.completed", session)).code, 200);
  assert.equal((await f.event("checkout.session.completed", session)).code, 200);
  assert.equal(f.records.size, 1);
  const saved = f.records.get(SUBSCRIPTION);
  assert.equal(saved.user_id, USER);
  assert.equal(saved.plan_key, "starter");
  assert.equal(saved.status, "active");
  assert.equal(saved.current_period_start, iso(START));
  assert.equal(saved.current_period_end, iso(END));
});

test("renewal advances the paid-through date and a scheduled cancellation preserves that date", async () => {
  const f = fixture();
  assert.equal((await f.event("customer.subscription.created", f.subscription)).code, 200);
  assert.equal(f.records.get(SUBSCRIPTION).current_period_end, iso(END));
  const renewalEnd = END + 31 * 24 * 60 * 60;
  f.subscription = {
    ...f.subscription,
    items: { data: [{ price: { id: PRICE }, current_period_start: END, current_period_end: renewalEnd }] },
  };
  assert.equal((await f.event("customer.subscription.updated", f.subscription)).code, 200);
  assert.equal(f.records.get(SUBSCRIPTION).current_period_end, iso(renewalEnd));
  f.subscription = { ...f.subscription, cancel_at_period_end: true };
  await f.event("customer.subscription.updated", f.subscription);
  const scheduled = f.records.get(SUBSCRIPTION);
  assert.equal(f.records.size, 1);
  assert.equal(scheduled.user_id, USER);
  assert.equal(scheduled.status, "active");
  assert.equal(scheduled.cancel_at_period_end, true);
  assert.equal(scheduled.current_period_end, iso(renewalEnd));
});

test("a delayed update does not reactivate a canceled subscription", async () => {
  const f = fixture();
  const prior = f.subscription;
  f.subscription = { ...prior, status: "canceled" };
  await f.event("customer.subscription.deleted", f.subscription);
  await f.event("customer.subscription.updated", prior);
  assert.equal(f.records.get(SUBSCRIPTION).status, "canceled");
});

test("an older event without a known owner cannot create an unowned record", async () => {
  const f = fixture();
  f.subscription = { ...f.subscription, metadata: {} };
  const checkout = { mode: "subscription", subscription: SUBSCRIPTION, client_reference_id: USER };
  assert.equal((await f.event("checkout.session.completed", checkout)).code, 200);
  assert.equal(f.records.size, 0);
});

test("an already linked subscription keeps its owner without new metadata and reads older date fields", async () => {
  const f = fixture();
  f.records.set(SUBSCRIPTION, { user_id: USER });
  f.subscription = {
    ...f.subscription, metadata: {}, current_period_start: START, current_period_end: END,
    items: { data: [{ price: { id: PRICE } }] },
  };
  assert.equal((await f.event("customer.subscription.updated", f.subscription)).code, 200);
  const saved = f.records.get(SUBSCRIPTION);
  assert.equal(saved.user_id, USER);
  assert.equal(saved.current_period_start, iso(START));
  assert.equal(saved.current_period_end, iso(END));
});

test("ownership conflicts and invalid webhook signatures never write a subscription", async () => {
  const f = fixture();
  f.records.set(SUBSCRIPTION, { user_id: OTHER });
  assert.equal((await f.event("customer.subscription.updated", f.subscription)).code, 200);
  assert.equal((await f.event("customer.subscription.updated", f.subscription, false)).code, 400);
  assert.equal(f.writes, 0);
  assert.equal(f.records.get(SUBSCRIPTION).user_id, OTHER);
});
