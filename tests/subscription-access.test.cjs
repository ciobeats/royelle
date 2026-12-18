const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { resolve } = require('node:path')
const test = require('node:test')
const { runInNewContext } = require('node:vm')
const ts = require('typescript')

const USER = { id: 'test-user', email: 'royelle-fixture@example.invalid' }
const OTHER = 'other-user'
const timestamp = new Date('2026-12-18T08:00:00.000Z')
const future = new Date(timestamp.getTime() + 86_400_000).toISOString()
const past = new Date(timestamp.getTime() - 86_400_000).toISOString()
const quiet = { error() {} }
const config = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.CommonJS,
  jsx: ts.JsxEmit.ReactJSX,
  esModuleInterop: true,
}

function load(file, deps = {}) {
  const absolute = resolve(__dirname, '..', file)
  const { outputText } = ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: config,
    fileName: absolute,
  })
  const exports = {}
  runInNewContext(outputText, {
    exports,
    require: (spec) => {
      if (Object.hasOwn(deps, spec)) return deps[spec]
      assert.equal(spec, 'react/jsx-runtime', 'unexpected module in test')
      return require(spec)
    },
    console: quiet,
    Date,
  })
  return exports
}

const permissions = load('src/lib/feature-permissions.ts')

function subscription(overrides = {}) {
  return { id: 'test-subscription', user_id: USER.id, plan_key: 'pro', status: 'active', current_period_end: future, ...overrides }
}

function fakeSupabase(rows, { lookupError = null, user = USER, now = timestamp } = {}) {
  const tables = []
  const client = {
    auth: {
      getSession: async () => ({ data: { session: user ? { user } : null } }),
      getUser: async () => ({ data: { user }, error: null }),
    },
    async rpc(name) {
      assert.equal(name, 'royelle_current_plan')
      tables.push('royelle_current_plan')
      const eligible = rows.filter((row) => row.user_id === user?.id &&
        ['active', 'trialing'].includes(row.status) &&
        row.current_period_end && Date.parse(row.current_period_end) > now.getTime() &&
        ['starter', 'pro', 'team'].includes(row.plan_key))
      const effective = ['team', 'pro', 'starter'].find((plan) => eligible.some((row) => row.plan_key === plan))
      return { data: lookupError ? null : effective ?? null, error: lookupError }
    },
    from(table) {
      tables.push(table)
      let matches = table === 'subscriptions' ? rows : []
      let maximum
      const query = {
        select() { return query },
        eq(key, value) { matches = matches.filter((item) => item[key] === value); return query },
        in(key, values) { matches = matches.filter((item) => values.includes(item[key])); return query },
        gt(key, value) {
          matches = matches.filter((item) => !!item[key] && Date.parse(item[key]) > Date.parse(value))
          return query
        },
        limit(value) { maximum = value; return query },
        order() { return query },
        then(onFulfilled, onRejected) {
          const error = table === 'subscriptions' ? lookupError : null
          return Promise.resolve({
            data: error ? null : matches.slice(0, maximum ?? matches.length), error,
          }).then(onFulfilled, onRejected)
        },
      }
      return query
    },
  }
  return { client, tables }
}

async function mount(page, rows, options = {}) {
  const { client, tables } = fakeSupabase(rows, options)
  const paths = []
  const effects = []
  const states = []
  const React = {
    useState(initial) {
      const index = states.push(typeof initial === 'function' ? initial() : initial) - 1
      return [states[index], (value) => { states[index] = typeof value === 'function' ? value(states[index]) : value }]
    },
    useEffect(effect) { effects.push(effect) },
    useMemo(calculate) { return calculate() },
  }
  const appPage = load(`src/pages/${page}.tsx`, {
    react: React,
    'next/image': () => null,
    'next/link': () => null,
    'next/router': { useRouter: () => ({ replace: async (route) => { paths.push(route) } }) },
    '@/lib/supabase/client': { createClient: () => client },
    '@/lib/feature-permissions': permissions,
  }).default
  appPage()
  for (const effect of effects) effect()
  await new Promise((resolve) => setImmediate(resolve))
  return { paths, tables, states }
}

test('a fresh active subscriber is routed from login to the dashboard and the dashboard loads data', async () => {
  const rows = [subscription()]
  assert.deepEqual((await mount('login', rows)).paths, ['/dashboard'])
  const dashboard = await mount('dashboard', rows)
  assert.deepEqual(dashboard.paths, [])
  assert.deepEqual(dashboard.tables, ['royelle_current_plan', 'statement_lines', 'audit_flags'])
  assert.equal(dashboard.states[1], false)
  assert.equal(dashboard.states[2], '')
})

test('an expired status snapshot stops access until renewal advances the paid-through date', async () => {
  const expired = subscription({ current_period_end: past })
  assert.deepEqual((await mount('login', [expired])).paths, ['/pricing'])
  const closed = await mount('dashboard', [expired])
  assert.deepEqual(closed.paths, ['/pricing'])
  assert.deepEqual(closed.tables, ['royelle_current_plan'])
  const renewal = subscription({ id: expired.id, current_period_end: future })
  assert.deepEqual((await mount('login', [renewal])).paths, ['/dashboard'])
  assert.deepEqual((await mount('dashboard', [renewal])).paths, [])
})

test('canceling at period end preserves paid access before the date, but not at or after it', async () => {
  const scheduled = subscription({ cancel_at_period_end: true })
  assert.deepEqual((await mount('dashboard', [scheduled])).paths, [])
  assert.deepEqual((await mount('dashboard', [subscription({
    cancel_at_period_end: true, current_period_end: past,
  })])).paths, ['/pricing'])
  const { client } = fakeSupabase(
    [subscription({ cancel_at_period_end: true, current_period_end: timestamp.toISOString() })],
    { now: timestamp },
  )
  assert.equal(await permissions.getCurrentPlan(client), null)
  assert.deepEqual((await mount('dashboard', [subscription({ status: 'canceled' })])).paths, ['/pricing'])
})

test('trial access works, but unrelated, incomplete and unpaid subscriptions cannot open the dashboard', async () => {
  assert.deepEqual((await mount('dashboard', [subscription({ status: 'trialing' })])).paths, [])
  const rows = [
    subscription({ user_id: OTHER }),
    subscription({ status: 'past_due' }),
    subscription({ current_period_end: null }),
  ]
  const blocked = await mount('dashboard', rows)
  assert.deepEqual(blocked.paths, ['/pricing'])
  assert.deepEqual(blocked.tables, ['royelle_current_plan'])
})

test('failed lookups and unauthenticated users do not load dashboard data', async () => {
  const blocked = await mount('dashboard', [subscription()], { lookupError: Error('fixture lookup error') })
  assert.deepEqual(blocked.paths, ['/pricing'])
  assert.deepEqual(blocked.tables, ['royelle_current_plan'])
  const signedOut = await mount('dashboard', [subscription()], { user: null })
  assert.deepEqual(signedOut.paths, ['/login'])
  assert.deepEqual(signedOut.tables, [])
})

test('Starter can open the ledger dashboard but does not load audit data', async () => {
  const starter = subscription({ plan_key: 'starter' })
  const dashboard = await mount('dashboard', [starter])
  assert.deepEqual(dashboard.paths, [])
  assert.deepEqual(dashboard.tables, ['royelle_current_plan', 'statement_lines'])
  assert.equal(permissions.planAllows('starter', 'statementImport'), true)
  assert.equal(permissions.planAllows('starter', 'basicCollaboration'), true)
  assert.equal(permissions.planAllows('starter', 'manageCollaboration'), false)
  assert.equal(permissions.planAllows('starter', 'payouts'), false)
  assert.equal(permissions.planAllows('starter', 'auditMonitoring'), false)
})

test('Pro and Teams include the currently implemented higher-plan features; no plan is fail-closed', async () => {
  for (const feature of ['dashboard', 'statementImport', 'basicCollaboration', 'manageCollaboration', 'auditMonitoring', 'payouts']) {
    assert.equal(permissions.planAllows('pro', feature), true)
    assert.equal(permissions.planAllows('team', feature), true)
    assert.equal(permissions.planAllows(null, feature), false)
  }
  assert.equal(await permissions.getCurrentPlan({ rpc: async () => ({ data: 'unexpected', error: null }) }), null)
  await assert.rejects(() => permissions.getCurrentPlan({ rpc: async () => ({ error: new Error('offline') }) }), /offline/)
})
