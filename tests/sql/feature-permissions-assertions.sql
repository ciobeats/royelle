insert into royelle_private.plan_overrides(user_id, plan_key, reason)
  values ('00000000-0000-4000-8000-000000000006','team','verified test override');
insert into royelle_private.plan_overrides(user_id, plan_key, reason, expires_at)
  values ('00000000-0000-4000-8000-000000000007','team','expired test override',now()-interval '1 day');

create function public.fixture_expect_denied(command text) returns void language plpgsql as $test$
begin
  execute command;
  raise exception 'Unexpectedly allowed: %', command;
exception
  when insufficient_privilege then null;
end;
$test$;

set role anon;
select public.fixture_expect_denied('select public.royelle_current_plan()');
reset role;

set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001', false);
do $starter$
begin
  if public.royelle_current_plan() is distinct from 'starter' then raise exception 'Starter plan missing'; end if;
  if (select count(*) from statement_lines) <> 1 then raise exception 'Starter statement tenant check failed'; end if;
  if (select count(*) from songs) <> 1 then raise exception 'Starter song tenant check failed'; end if;
  if (select count(*) from song_collaborators) <> 1 then raise exception 'Starter basic tracking failed'; end if;
  if exists(select 1 from audit_flags) or exists(select 1 from payouts) then raise exception 'Starter read a premium feature'; end if;
  update subscriptions set plan_key='team';
  if found then raise exception 'Client upgraded its own subscription'; end if;
  delete from subscriptions;
  if found then raise exception 'Client deleted its own subscription'; end if;
end;
$starter$;
insert into statement_lines (user_id) values (auth.uid());
select fixture_expect_denied('insert into audit_flags (user_id) values (auth.uid())');
select fixture_expect_denied('insert into collaborators (catalog_id) values (1)');
select fixture_expect_denied($$insert into collaboration_invites (song_id,invited_by,email) values (1,auth.uid(),'test@example.invalid')$$);
select fixture_expect_denied($$insert into subscriptions (user_id,plan_key,status,current_period_end) values (auth.uid(),'team','active',now()+interval '1 year')$$);
select fixture_expect_denied($$insert into royelle_private.plan_overrides (user_id,plan_key,reason) values (auth.uid(),'team','forged')$$);

select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002', false);
do $pro$
begin
  if public.royelle_current_plan() is distinct from 'pro' then raise exception 'Highest current plan not chosen'; end if;
  if (select count(*) from audit_flags) <> 1 or (select count(*) from payouts) <> 1 then raise exception 'Pro did not get owned premium rows'; end if;
  if exists(select 1 from payout_lines) then raise exception 'No-policy payout_lines opened'; end if;
end;
$pro$;
insert into audit_flags (user_id) values (auth.uid());
insert into collaboration_invites (song_id,invited_by,email) values (2,auth.uid(),'other@example.invalid');
select fixture_expect_denied($$insert into collaboration_invites (song_id,invited_by,email) values (1,auth.uid(),'other@example.invalid')$$);
select fixture_expect_denied($$insert into audit_flags (user_id) values ('00000000-0000-4000-8000-000000000001')$$);

select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003', false);
do $teams$
begin
  if public.royelle_current_plan() is distinct from 'team' then raise exception 'Teams trial not recognized'; end if;
  if (select count(*) from audit_flags) <> 1 then raise exception 'Teams premium ownership not preserved'; end if;
end;
$teams$;
insert into collaborators (catalog_id) values (3);

select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000004', false);
do $expired$
begin
  if public.royelle_current_plan() is not null then raise exception 'Expired active subscription granted access'; end if;
  if exists(select 1 from statement_lines) or exists(select 1 from statements)
  or exists(select 1 from import_jobs) or exists(select 1 from import_row_errors)
  or exists(select 1 from collaborators) or exists(select 1 from song_collaborators)
  or exists(select 1 from collaboration_invites) or exists(select 1 from songs)
  or exists(select 1 from catalogs) then raise exception 'Expired account read paid records'; end if;
  if (select count(*) from profiles) <> 1 or (select count(*) from subscriptions) <> 1 then
    raise exception 'Pre-checkout profile/billing was blocked';
  end if;
end;
$expired$;
select fixture_expect_denied('insert into statement_lines (user_id) values (auth.uid())');
select public.fixture_accept_invite(1);

select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000005', false);
do $unknown$
begin
  if public.royelle_current_plan() is not null then raise exception 'Unknown or canceled plan granted access'; end if;
end;
$unknown$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000006', false);
do $override$
begin
  if public.royelle_current_plan() is distinct from 'team' then raise exception 'Trusted internal override failed'; end if;
  if (select count(*) from audit_flags) <> 1 then raise exception 'Override bypassed tenant isolation'; end if;
end;
$override$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000007', false);
do $ungranted$
begin
  if public.royelle_current_plan() is not null then raise exception 'Expired internal override granted access'; end if;
end;
$ungranted$;
reset role;
do $verified$
begin
  if (select status from collaboration_invites where id=1) <> 'accepted' then
    raise exception 'Recipient without paid plan could not accept invite';
  end if;
end;
$verified$;
select 'All Royelle RLS fixture assertions passed' as result;
