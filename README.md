This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/pages/api-reference/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `pages/index.tsx`. The page auto-updates as you edit the file.

[API routes](https://nextjs.org/docs/pages/building-your-application/routing/api-routes) can be accessed on [http://localhost:3000/api/hello](http://localhost:3000/api/hello). This endpoint can be edited in `pages/api/hello.ts`.

The `pages/api` directory is mapped to `/api/*`. Files in this directory are treated as [API routes](https://nextjs.org/docs/pages/building-your-application/routing/api-routes) instead of React pages.

This project uses [`next/font`](https://nextjs.org/docs/pages/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn-pages-router) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/pages/building-your-application/deploying) for more details.

## Billing and feature-permission checks (development only)

- Run `npm run test:stripe` for checkout, webhook, dashboard, and feature-access regressions.
- With PostgreSQL 17 tools installed, run `bash tests/sql/run-feature-permissions.sh`
  as a non-root user. It creates a fresh disposable cluster on loopback, applies the
  unapplied migration to a Royelle-shaped fixture, checks real RLS as authenticated tiers,
  and removes the cluster. It never connects to an existing database.
  `PG_BIN` and `PG_SHAREDIR` may point to a local PostgreSQL installation.
- `supabase/migrations/20261218080000_royelle_feature_permissions.sql` adds **restrictive**
  access checks alongside the existing tenant policies. Apply it before serving an app
  version that calls `royelle_current_plan()`, only after target-specific review and
  approval. This is an incremental migration, not a fresh-project schema bootstrap.
- Starter, Pro, and Teams get the dashboard, statement imports, and basic collaboration
  tracking. Pro and Teams unlock audit monitoring and collaborator invite management.
  Database rules also protect existing payout tables, but the payout UI, delivery of
  invitation email, shared-workspace roles/seats, Team reporting, and priority-support
  workflows are not implemented by this migration. Existing invitation acceptance is
  unchanged and does not require the recipient to buy a plan.
- Profile and existing subscription reads remain available without feature access.
  Expired, canceled, unknown, or incomplete subscription rows do not grant access.
  Reconcile legacy billing rows before rollout. Browser clients cannot self-assign
  a plan. If a verified operator should retain access without a subscription, a
  trusted administrator must explicitly provision that user's immutable Auth UUID,
  plan, reason and, if appropriate, an expiry in `royelle_private.plan_overrides`.
  The former email-based dashboard bypass is intentionally not retained; the
  override does not bypass any existing ownership policies.

### Browser acceptance checklist (pending; run on the Razer)

Use a local app checkout and an isolated, disposable development database. Apply the
migration to that test database only, and use synthetic users with known plan rows.
Keep live Stripe and production Supabase credentials out of the browser run.

1. Open the dashboard signed out. It must redirect to login.
2. Sign in as Starter. Confirm the dashboard renders, statement imports are available,
   collaboration history is read-only, and opening audit monitoring directly doesn't
   grant access.
3. Sign in as Pro and Teams. Confirm each can open audit monitoring and create a valid
   invitation for an owned song. Confirm a second user cannot see or manage that song.
4. Sign in as an expired or canceled subscriber. Confirm the dashboard and gated
   feature URLs redirect to pricing and cannot load protected data.
5. Accept a valid invitation while signed in as its verified recipient without a paid
   plan. Confirm an unrelated signed-in user cannot accept it.

These checks do not imply Teams workspace membership, payout execution, email delivery,
or advanced reporting are available. Keep release and live billing on hold until the
browser results and the target database rollout are reviewed.
