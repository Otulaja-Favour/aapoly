-- AAPoly · Additive migration for payments, attendance, project approval, certificates, signatures.
-- Safe to run repeatedly (IF NOT EXISTS). Existing rows keep their data.

-- 1) Payment + certificate flags on students
alter table public.class_students
  add column if not exists has_paid boolean not null default false,
  add column if not exists payment_method text,           -- 'company' | 'wunmi' | null
  add column if not exists certificate_approved boolean not null default false;

-- 2) Project completion flag on groups (current-year certificate gate)
alter table public.class_groups
  add column if not exists project_approved boolean not null default false;

-- 3) Attendance — one row per (student, week) for a 12-week program
create table if not exists public.class_attendance (
  id         uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.class_students (id) on delete cascade,
  week       integer not null check (week between 1 and 12),
  present    boolean not null default false,
  created_at timestamptz not null default now(),
  unique (student_id, week)
);
create index if not exists class_attendance_student_idx on public.class_attendance (student_id);

-- 4) Settings (key/value) — stores uploaded signature images as data URLs and cert text
create table if not exists public.class_settings (
  key   text primary key,
  value text
);

-- RLS + grants for the new table
alter table public.class_attendance enable row level security;
alter table public.class_settings   enable row level security;

drop policy if exists "anon write class_attendance" on public.class_attendance;
drop policy if exists "anon write class_settings"   on public.class_settings;

create policy "anon write class_attendance" on public.class_attendance for all to anon using (true) with check (true);
create policy "anon write class_settings"   on public.class_settings   for all to anon using (true) with check (true);

grant select, insert, update, delete on public.class_attendance to anon;
grant select, insert, update, delete on public.class_settings   to anon;

-- The existing class_students / class_groups grants already cover the new columns.

-- 5) Per-session attendance — 3 sessions per week (Mon + Tue virtual, Thu physical).
--    One row per (student, week, session_no). The weekly class_attendance table above
--    is kept as-is; this only adds the finer-grained per-date detail.
create table if not exists public.class_session_attendance (
  id         uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.class_students (id) on delete cascade,
  week       integer not null check (week between 1 and 12),
  session_no integer not null check (session_no between 1 and 3),
  present    boolean not null default false,
  created_at timestamptz not null default now(),
  unique (student_id, week, session_no)
);
create index if not exists class_session_attendance_student_idx on public.class_session_attendance (student_id);

alter table public.class_session_attendance enable row level security;

drop policy if exists "anon write class_session_attendance" on public.class_session_attendance;
create policy "anon write class_session_attendance" on public.class_session_attendance for all to anon using (true) with check (true);

grant select, insert, update, delete on public.class_session_attendance to anon;

-- 6) Project mark (out of 50), entered by the admin per group.
--    Final grade = project_score + the student's attendance mark (also out of 50).
alter table public.class_groups
  add column if not exists project_score integer check (project_score between 0 and 50);

-- 7) Per-student project mark (out of 50) — supersedes the group-level column above.
--    Each member of a group is scored individually (e.g. on their own presentation),
--    so the final grade = student project_score + that student's attendance mark.
alter table public.class_students
  add column if not exists project_score integer check (project_score between 0 and 50);

-- 8) Approval timestamps — when the admin marked a student's payment / certificate
--    as approved. Lets the admin see how long ago the change was made, so a
--    mistaken approval (wrong student) can be spotted and undone quickly.
alter table public.class_students
  add column if not exists paid_at timestamptz,
  add column if not exists certificate_approved_at timestamptz;

-- 9) Stamp those timestamps in the database itself, so the exact time is recorded
--    no matter how the row is changed (app, bulk paste, or a manual SQL edit).
--    Fires only when the flag actually flips, so re-marking an already-paid
--    student never overwrites the original approval time.
create or replace function public.aapoly_stamp_approvals()
returns trigger as $$
begin
  if new.has_paid is distinct from coalesce(old.has_paid, false) then
    new.paid_at := case when new.has_paid then now() else null end;
  end if;
  if new.certificate_approved is distinct from coalesce(old.certificate_approved, false) then
    new.certificate_approved_at := case when new.certificate_approved then now() else null end;
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists class_students_stamp_approvals on public.class_students;
create trigger class_students_stamp_approvals
  before insert or update on public.class_students
  for each row execute function public.aapoly_stamp_approvals();

-- 10) One-off backfill for students already approved BEFORE the columns existed.
--     There is no true record of those times, so we seed the upload date as a
--     best-effort approximation (payment happened on/after the student was added).
--     Only fills blanks, so it never overwrites a real timestamp and is safe to
--     re-run. Delete/adjust this block if you'd rather leave old rows blank.
update public.class_students
  set paid_at = created_at
  where has_paid and paid_at is null;

update public.class_students
  set certificate_approved_at = created_at
  where certificate_approved and certificate_approved_at is null;
