-- AAPoly · "School" role: named staff accounts + an activity log.
-- Additive and safe to re-run (IF NOT EXISTS). Nothing here touches existing tables.

-- 1) Named accounts for the school role. Each staff member signs in with their own
--    username + password so every action can be traced back to a person. The
--    password is stored as a SHA-256 hash (hashed in the browser, never plain text).
create table if not exists public.class_users (
  id         uuid primary key default gen_random_uuid(),
  username   text unique not null,
  full_name  text not null,
  password   text not null,                              -- sha-256 hex of the passcode
  role       text not null default 'school' check (role in ('admin', 'school')),
  created_at timestamptz not null default now()
);

-- 2) Audit trail. One row per action a staff account takes (sign in/out, viewing
--    performance, downloading a sheet, setting a presentation score, ...).
create table if not exists public.class_activity_log (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid references public.class_users (id) on delete set null,
  user_name  text,
  role       text,
  action     text not null,
  detail     text,
  created_at timestamptz not null default now()
);
create index if not exists class_activity_log_created_idx on public.class_activity_log (created_at desc);

-- RLS + grants — same public (anon) model the rest of the class tool uses.
alter table public.class_users        enable row level security;
alter table public.class_activity_log enable row level security;

drop policy if exists "anon write class_users"        on public.class_users;
drop policy if exists "anon write class_activity_log" on public.class_activity_log;

create policy "anon write class_users"        on public.class_users        for all to anon using (true) with check (true);
create policy "anon write class_activity_log" on public.class_activity_log for all to anon using (true) with check (true);

grant select, insert, update, delete on public.class_users        to anon;
grant select, insert, update, delete on public.class_activity_log to anon;

-- 3) Seed one school account so you can sign in straight away, then add your own
--    (and delete this one) from the admin "School" page.
--    Username: school   Password: school123   (change it after logging in)
insert into public.class_users (username, full_name, password, role)
values ('school', 'School Office', '70b1e4aec6726373e5c887f34e6d2c0d64dfb23dd1042f11dbdfe3959ee6b00f', 'school')
on conflict (username) do nothing;
