-- AAPoly · Result release workflow
-- Additive and safe to re-run (IF NOT EXISTS).
--
-- A student must NOT see their result until it has been approved and released.
-- The flow is:
--   1. Admin uploads / enters the marks          → the result stays hidden (draft).
--   2. The lecturer reviews and releases it      → raises a release request.
--   3. The admin approves the request            → the result goes live for the student.

alter table public.class_students
  add column if not exists result_release_requested    boolean     not null default false,
  add column if not exists result_release_requested_at timestamptz,
  add column if not exists result_released             boolean     not null default false,
  add column if not exists result_released_at          timestamptz;

-- Stamp the timestamps in the database itself, so the exact time is recorded no
-- matter how the row is changed (app, bulk update, or a manual SQL edit). This
-- extends the existing approval trigger to cover the new result fields too.
create or replace function public.aapoly_stamp_approvals()
returns trigger as $$
begin
  if new.has_paid is distinct from coalesce(old.has_paid, false) then
    new.paid_at := case when new.has_paid then now() else null end;
  end if;
  if new.certificate_approved is distinct from coalesce(old.certificate_approved, false) then
    new.certificate_approved_at := case when new.certificate_approved then now() else null end;
  end if;
  if new.result_release_requested is distinct from coalesce(old.result_release_requested, false) then
    new.result_release_requested_at := case when new.result_release_requested then now() else null end;
  end if;
  if new.result_released is distinct from coalesce(old.result_released, false) then
    new.result_released_at := case when new.result_released then now() else null end;
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists class_students_stamp_approvals on public.class_students;
create trigger class_students_stamp_approvals
  before insert or update on public.class_students
  for each row execute function public.aapoly_stamp_approvals();
