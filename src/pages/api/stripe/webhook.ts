import type { NextApiRequest, NextApiResponse } from "next";
import Stripe from "stripe";
import { buffer } from "micro";
import { createClient } from "@supabase/supabase-js";

export const config = {
  api: {
    bodyParser: false,
  },
};

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY as string);

const endpointSecret = process.env.STRIPE_WEBHOOK_SECRET as string;

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL as string,
  process.env.SUPABASE_SERVICE_ROLE_KEY as string
);

function getPlanKeyFromPriceId(priceId: string | null) {
  if (!priceId) return null;

  if (
    priceId === process.env.STRIPE_PRICE_STARTER_MONTHLY ||
    priceId === process.env.STRIPE_PRICE_STARTER_YEARLY
  ) {
    return "starter";
  }

  if (
    priceId === process.env.STRIPE_PRICE_PRO_MONTHLY ||
    priceId === process.env.STRIPE_PRICE_PRO_YEARLY
  ) {
    return "pro";
  }

  if (
    priceId === process.env.STRIPE_PRICE_TEAM_MONTHLY ||
    priceId === process.env.STRIPE_PRICE_TEAM_YEARLY
  ) {
    return "team";
  }

  return null;
}

function toIsoFromUnix(value: unknown): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return new Date(value * 1000).toISOString();
}

function getSubscriptionPeriods(
  subscription: Stripe.Subscription,
  item: Stripe.SubscriptionItem | undefined
) {
  const sub = subscription as Stripe.Subscription & {
    current_period_start?: number;
    current_period_end?: number;
  };

  return {
    currentPeriodStart: toIsoFromUnix(item?.current_period_start ?? sub.current_period_start),
    currentPeriodEnd: toIsoFromUnix(item?.current_period_end ?? sub.current_period_end),
  };
}

async function upsertSubscription(subscription: Stripe.Subscription) {
  // Checkout sets this only after the server verifies the logged-in user.
  // Don't use client_reference_id or older Checkout metadata as ownership proof.
  const metadataUser = subscription.metadata?.royelle_user_id;
  const isUuid = (value: unknown): value is string =>
    typeof value === "string" &&
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

  const { data: existing, error: lookupError } = await supabase
    .from("subscriptions")
    .select("user_id, stripe_price_id, plan_key, current_period_start, current_period_end")
    .eq("stripe_subscription_id", subscription.id)
    .maybeSingle();

  if (lookupError) throw lookupError;
  if (existing?.user_id && isUuid(metadataUser) && existing.user_id !== metadataUser) {
    console.warn("Stripe subscription owner mismatch; existing owner preserved");
    return;
  }
  const userId = existing?.user_id ?? (isUuid(metadataUser) ? metadataUser : null);
  if (!userId) {
    console.warn("Stripe subscription has no verified Royelle owner; skipped");
    return;
  }

  const item =
    subscription.items.data.find(({ price }) => getPlanKeyFromPriceId(price?.id)) ??
    subscription.items.data.find(({ price }) => price?.id === existing?.stripe_price_id) ??
    subscription.items.data[0];
  const priceId = item?.price?.id ?? existing?.stripe_price_id ?? null;
  const planKey = getPlanKeyFromPriceId(priceId) ??
    (priceId === existing?.stripe_price_id ? existing?.plan_key ?? null : null);
  const { currentPeriodStart, currentPeriodEnd } =
    getSubscriptionPeriods(subscription, item);

  const { error } = await supabase.from("subscriptions").upsert(
    {
      user_id: userId,
      stripe_customer_id:
        typeof subscription.customer === "string"
          ? subscription.customer
          : subscription.customer?.id ?? null,
      stripe_subscription_id: subscription.id,
      stripe_price_id: priceId,
      plan_key: planKey,
      status: subscription.status,
      current_period_start: currentPeriodStart ?? existing?.current_period_start ?? null,
      current_period_end: currentPeriodEnd ?? existing?.current_period_end ?? null,
      cancel_at_period_end: subscription.cancel_at_period_end,
      updated_at: new Date().toISOString(),
    },
    {
      onConflict: "stripe_subscription_id",
    }
  );

  if (error) {
    throw error;
  }
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed." });
  }

  const rawBody = await buffer(req);
  const signature = req.headers["stripe-signature"];

  if (!signature || Array.isArray(signature)) {
    return res.status(400).send("Missing stripe signature");
  }

  let event: Stripe.Event;

  try {
    event = stripe.webhooks.constructEvent(rawBody, signature, endpointSecret);
  } catch (err) {
    console.error("Webhook signature verification failed:", err);
    return res.status(400).send("Webhook Error");
  }

  try {
    let subscriptionId: string | undefined;

    if (event.type === "checkout.session.completed") {
      const session = event.data.object as Stripe.Checkout.Session;

      if (session.mode === "subscription") {
        subscriptionId = typeof session.subscription === "string"
          ? session.subscription
          : session.subscription?.id;
      }
    }

    if (
      event.type === "customer.subscription.created" ||
      event.type === "customer.subscription.updated" ||
      event.type === "customer.subscription.deleted"
    ) {
      subscriptionId = (event.data.object as Stripe.Subscription).id;
    }

    if (subscriptionId) {
      // Stripe doesn't guarantee event order. Read current state instead of
      // overwriting a later subscription status with an earlier event payload.
      const subscription = await stripe.subscriptions.retrieve(subscriptionId);
      await upsertSubscription(subscription);
    }

    return res.status(200).json({ received: true });
  } catch (error) {
    console.error("Webhook handler error:", error);
    return res.status(500).json({ error: "Webhook handler failed." });
  }
}