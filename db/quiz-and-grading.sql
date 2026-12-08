-- AAPoly · Quiz + new grading (attendance 30 · quiz 30 · project 40)
-- Additive migration. Run once in the AfriBase SQL editor; safe to re-run.

-- 1) Project presentation scored in four parts of 10 (total 40).
--    project_score is kept and holds the sum, so older screens still read it.
alter table public.class_students
  add column if not exists project_dressing      integer check (project_dressing      between 0 and 10),
  add column if not exists project_participation integer check (project_participation between 0 and 10),
  add column if not exists project_contribution  integer check (project_contribution  between 0 and 10),
  add column if not exists project_teamwork      integer check (project_teamwork      between 0 and 10);

-- 1b) Admin overrides. When set, they replace the calculated attendance mark
--     (from the register) or the quiz mark (from the student's attempt).
alter table public.class_students
  add column if not exists attendance_override integer check (attendance_override between 0 and 30),
  add column if not exists quiz_override       integer check (quiz_override       between 0 and 30);

-- 2) One quiz attempt per student. Questions are drawn and marked by the
--    /api/quiz serverless function; the answer key never reaches the browser.
create table if not exists public.class_quiz_attempts (
  id            uuid primary key default gen_random_uuid(),
  student_id    uuid not null unique references public.class_students (id) on delete cascade,
  questions     jsonb not null,            -- [{ id, order: [option indexes as shown] }]
  answers       jsonb not null default '{}'::jsonb, -- { questionId: chosen option index }
  score         integer,
  total         integer not null default 30,
  started_at    timestamptz not null default now(),
  deadline      timestamptz not null,
  submitted_at  timestamptz,
  leave_count   integer not null default 0,  -- times the student left the quiz page
  created_at    timestamptz not null default now()
);
alter table public.class_quiz_attempts
  add column if not exists leave_count integer not null default 0;

alter table public.class_quiz_attempts enable row level security;
drop policy if exists "anon write class_quiz_attempts" on public.class_quiz_attempts;
create policy "anon write class_quiz_attempts" on public.class_quiz_attempts
  for all to anon using (true) with check (true);
grant select, insert, update, delete on public.class_quiz_attempts to anon;

-- Quiz switches live in class_settings (set from the admin Quiz page):
--   quiz_open             'true' | 'false'
--   quiz_duration_minutes  default 10
