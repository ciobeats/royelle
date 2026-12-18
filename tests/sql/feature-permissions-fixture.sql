-- Disposable PostgreSQL only. This builds a narrow Royelle-shaped schema
-- to exercise real RLS and authenticated roles without a hosted project.
create role anon;
create role authenticated;
create role service_role bypassrls;
create schema auth;
grant usage on schema auth to anon, authenticated, service_role;
create table auth.users (id uuid primary key, email text not null);
create function auth.uid() returns uuid language sql stable
  as 'select nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';

create table public.subscriptions (id serial primary key, user_id uuid not null, plan_key text, status text, current_period_end timestamptz);
create table public.profiles (id uuid primary key);
create table public.catalogs (id serial primary key, owner_id uuid not null);
create table public.songs (id serial primary key, catalog_id int not null);
create table public.collaborators (id serial primary key, catalog_id int not null, user_id uuid);
create table public.song_collaborators (id serial primary key, song_id int not null, collaborator_id int not null);
create table public.collaboration_invites (id serial primary key, song_id int not null, invited_by uuid not null, email text not null, status text not null default 'pending');
create table public.statement_lines (id serial primary key, user_id uuid not null);
create table public.statements (id serial primary key, user_id uuid not null);
create table public.import_jobs (id serial primary key, user_id uuid not null);
create table public.import_row_errors (id serial primary key, user_id uuid not null);
create table public.audit_flags (id serial primary key, user_id uuid not null);
create table public.payouts (id serial primary key, catalog_id int not null);
create table public.payout_lines (id serial primary key, payout_id int not null);

grant usage, select on all sequences in schema public to authenticated, service_role;
grant select, insert, update, delete on all tables in schema public to authenticated, service_role;

-- Permissive ownership policies mimic the shape of existing policies.
-- The intentionally broad subscription write policy exercises defense in depth.
do $fixture$
declare name text;
begin
  foreach name in array array['subscriptions','statement_lines','statements','import_jobs','import_row_errors','audit_flags'] loop
    execute format('alter table public.%I enable row level security', name);
    execute format('create policy tenant on public.%I for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid())', name);
  end loop;
  foreach name in array array['songs','collaborators','payouts'] loop
    execute format('alter table public.%I enable row level security', name);
    execute format('create policy tenant on public.%I for all to authenticated using (exists (select 1 from catalogs where catalogs.id = catalog_id and owner_id = auth.uid())) with check (exists (select 1 from catalogs where catalogs.id = catalog_id and owner_id = auth.uid()))', name);
  end loop;
  foreach name in array array['collaboration_invites','song_collaborators'] loop
    execute format('alter table public.%I enable row level security', name);
    execute format('create policy tenant on public.%I for all to authenticated using (exists(select 1 from songs where songs.id=song_id)) with check (exists(select 1 from songs where songs.id=song_id))', name);
  end loop;
end
$fixture$;
alter table public.profiles enable row level security;
create policy tenant on profiles for all to authenticated using (id = auth.uid()) with check (id = auth.uid());
alter table public.catalogs enable row level security;
create policy tenant on catalogs for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
alter table public.payout_lines enable row level security; -- hosted table has no permissive policies

-- Minimal stand-in for the actual, unchanged definer function. It proves the
-- restrictive policies don't impose a paid-plan requirement on that flow.
create function public.fixture_accept_invite(invite_id int) returns void
language plpgsql security definer set search_path = '' as $fixture$
declare selected_invite public.collaboration_invites%rowtype;
begin
  select * into selected_invite from public.collaboration_invites where id = invite_id for update;
  if selected_invite.status is distinct from 'pending'
     or not exists (select 1 from auth.users where id=auth.uid() and email=selected_invite.email) then
    raise insufficient_privilege;
  end if;
  update public.collaboration_invites set status='accepted' where id=invite_id;
end $fixture$;
revoke all on function public.fixture_accept_invite(int) from public;
grant execute on function public.fixture_accept_invite(int) to authenticated;

insert into auth.users select ('00000000-0000-4000-8000-00000000000' || i)::uuid, 'qa' || i || '@example.invalid' from generate_series(1,7) as i;
insert into profiles select id from auth.users;
insert into subscriptions(user_id, plan_key,status,current_period_end)
select id, plan, status, now() + duration
from (values
 ('1','starter','active',interval '1 day'), ('2','pro','active',interval '1 day'),
 ('3','team','trialing',interval '1 day'), ('4','team','active',interval '-1 day'),
 ('5','team','canceled',interval '1 day'), ('5','unknown','active',interval '1 day'),
 ('2','starter','active',interval '1 day')
) as data(n,plan,status,duration)
join auth.users on id = ('00000000-0000-4000-8000-00000000000' || n)::uuid;
insert into catalogs(owner_id) select id from auth.users order by id;
insert into songs(catalog_id) select id from catalogs order by id;
insert into collaborators(catalog_id) select id from catalogs order by id;
insert into song_collaborators(song_id,collaborator_id) select id,id from songs order by id;
insert into payouts(catalog_id) select id from catalogs order by id;
insert into payout_lines(payout_id) select id from payouts order by id;
insert into collaboration_invites(song_id,invited_by,email)
select 2,id,'qa4@example.invalid' from auth.users where email='qa2@example.invalid';
do $data$
declare name text;
begin
  foreach name in array array['statement_lines','statements','import_jobs','import_row_errors','audit_flags'] loop
    execute format('insert into public.%I(user_id) select id from auth.users', name);
  end loop;
end
$data$;
