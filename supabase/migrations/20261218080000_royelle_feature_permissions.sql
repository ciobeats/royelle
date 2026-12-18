-- Add plan requirements without replacing any existing tenant policies.
-- This migration is intentionally unapplied until a disposable rehearsal passes.
begin;

create schema if not exists royelle_private;
revoke all on schema royelle_private from public, anon, authenticated;

-- A trusted operator can provision a verified user UUID here. The app never
-- upgrades a user based on an email address, user metadata, or a client value.
create table royelle_private.plan_overrides (
  user_id uuid primary key references auth.users(id) on delete cascade,
  plan_key text not null check (plan_key in ('starter', 'pro', 'team')),
  reason text not null check (pg_catalog.btrim(reason) <> ''),
  expires_at timestamptz,
  created_at timestamptz not null default pg_catalog.now()
);
alter table royelle_private.plan_overrides enable row level security;
revoke all on table royelle_private.plan_overrides from public, anon, authenticated;

create function public.royelle_current_plan()
returns text
language sql
stable
security definer
set search_path = ''
as $function$
  select access.plan_key
  from (
    select subscription.plan_key
    from public.subscriptions as subscription
    where subscription.user_id = (select auth.uid())
      and subscription.status in ('active', 'trialing')
      and subscription.current_period_end > pg_catalog.now()
      and subscription.plan_key in ('starter', 'pro', 'team')
    union all
    select entitlement.plan_key
    from royelle_private.plan_overrides as entitlement
    where entitlement.user_id = (select auth.uid())
      and (entitlement.expires_at is null or entitlement.expires_at > pg_catalog.now())
  ) as access
  order by case access.plan_key when 'team' then 3 when 'pro' then 2 else 1 end desc
  limit 1;
$function$;

revoke all on function public.royelle_current_plan() from public, anon, authenticated;
grant execute on function public.royelle_current_plan() to authenticated;

-- Defense in depth: a client may read its existing subscription under the
-- original tenant policy, but must never write its own billing entitlement.
create policy royelle_subscription_no_client_insert on public.subscriptions
  as restrictive for insert to anon, authenticated with check (false);
create policy royelle_subscription_no_client_update on public.subscriptions
  as restrictive for update to anon, authenticated using (false) with check (false);
create policy royelle_subscription_no_client_delete on public.subscriptions
  as restrictive for delete to anon, authenticated using (false);

-- Import and dashboard data are included with every active paid plan.
create policy royelle_statement_lines_require_plan on public.statement_lines
  as restrictive for all to authenticated
  using ((select public.royelle_current_plan()) in ('starter', 'pro', 'team'))
  with check ((select public.royelle_current_plan()) in ('starter', 'pro', 'team'));

create policy royelle_catalogs_require_plan on public.catalogs
  as restrictive for all to authenticated
  using ((select public.royelle_current_plan()) in ('starter', 'pro', 'team'))
  with check ((select public.royelle_current_plan()) in ('starter', 'pro', 'team'));
create policy royelle_songs_require_plan on public.songs
  as restrictive for all to authenticated
  using ((select public.royelle_current_plan()) in ('starter', 'pro', 'team'))
  with check ((select public.royelle_current_plan()) in ('starter', 'pro', 'team'));

create policy royelle_statements_require_plan on public.statements
  as restrictive for all to authenticated
  using ((select public.royelle_current_plan()) in ('starter', 'pro', 'team'))
  with check ((select public.royelle_current_plan()) in ('starter', 'pro', 'team'));
create policy royelle_import_jobs_require_plan on public.import_jobs
  as restrictive for all to authenticated
  using ((select public.royelle_current_plan()) in ('starter', 'pro', 'team'))
  with check ((select public.royelle_current_plan()) in ('starter', 'pro', 'team'));
create policy royelle_import_row_errors_require_plan on public.import_row_errors
  as restrictive for all to authenticated
  using ((select public.royelle_current_plan()) in ('starter', 'pro', 'team'))
  with check ((select public.royelle_current_plan()) in ('starter', 'pro', 'team'));

-- Existing audit and payout ownership checks still apply. This doesn't
-- implement payout execution, payout UI, or the Teams workspace model.
create policy royelle_audit_flags_require_pro on public.audit_flags
  as restrictive for all to authenticated
  using ((select public.royelle_current_plan()) in ('pro', 'team'))
  with check ((select public.royelle_current_plan()) in ('pro', 'team'));
create policy royelle_payouts_require_pro on public.payouts
  as restrictive for all to authenticated
  using ((select public.royelle_current_plan()) in ('pro', 'team'))
  with check ((select public.royelle_current_plan()) in ('pro', 'team'));
create policy royelle_payout_lines_require_pro on public.payout_lines
  as restrictive for all to authenticated
  using ((select public.royelle_current_plan()) in ('pro', 'team'))
  with check ((select public.royelle_current_plan()) in ('pro', 'team'));

-- Starter can still read existing collaboration data through its usual
-- ownership policies. The advanced management writes require Pro or Teams.
-- Read access requires a paid plan and the original tenant permission. Do not
-- modify the validated invite-acceptance SECURITY DEFINER function; its
-- invited-email/token checks still apply, even to a recipient without a plan.
do $policies$
declare
  table_name text;
begin
  foreach table_name in array array['collaboration_invites', 'collaborators', 'song_collaborators'] loop
    execute pg_catalog.format(
      'create policy royelle_collaboration_select_require_plan on public.%I as restrictive for select to authenticated using ((select public.royelle_current_plan()) in (''starter'', ''pro'', ''team''))',
      table_name
    );
    execute pg_catalog.format(
      'create policy royelle_collaboration_insert_require_pro on public.%I as restrictive for insert to authenticated with check ((select public.royelle_current_plan()) in (''pro'', ''team''))',
      table_name
    );
    execute pg_catalog.format(
      'create policy royelle_collaboration_update_require_pro on public.%I as restrictive for update to authenticated using ((select public.royelle_current_plan()) in (''pro'', ''team'')) with check ((select public.royelle_current_plan()) in (''pro'', ''team''))',
      table_name
    );
    execute pg_catalog.format(
      'create policy royelle_collaboration_delete_require_pro on public.%I as restrictive for delete to authenticated using ((select public.royelle_current_plan()) in (''pro'', ''team''))',
      table_name
    );
  end loop;
end
$policies$;

commit;
