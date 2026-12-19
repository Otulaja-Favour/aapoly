/**
 * Normalises an AfriBase SDK response.
 * The SDK may return either the payload directly or a `{ data, error }` envelope,
 * so we unwrap both shapes and throw on error.
 */
function unwrap(res) {
  if (res && typeof res === 'object' && ('error' in res || 'data' in res)) {
    if (res.error) {
      const message = res.error.message || res.error.error || String(res.error)
      throw new Error(message)
    }
    return res.data
  }
  return res
}

import { afribase } from './afribase'

/* ------------------------------------------------------------------ projects */

export async function listProjects() {
  return unwrap(await afribase.from('class_projects').select())
}

export async function seedProjects(projects) {
  const existing = await listProjects()
  const known = new Set((existing || []).map((p) => p.slug))
  const missing = projects.filter((p) => !known.has(p.slug))
  if (!missing.length) return existing
  const rows = missing.map(({ slug, name, description, repo_folder, difficulty, tags }) => ({
    slug,
    name,
    description,
    repo_folder,
    difficulty,
    tags
  }))
  return unwrap(await afribase.from('class_projects').insert(rows))
}

/* ------------------------------------------------------------------ students */

export async function listStudents() {
  return unwrap(await afribase.from('class_students').select())
}

export async function addStudents(students) {
  if (!students.length) return []
  return unwrap(await afribase.from('class_students').insert(students))
}

export async function deleteStudent(id) {
  return unwrap(await afribase.from('class_students').delete().eq('id', id))
}

export async function clearStudents() {
  // PostgREST requires a filter on DELETE. `neq('id', '')` breaks on uuid columns
  // (empty string can't be cast), so we use `id IS NOT NULL`, which matches all.
  return unwrap(await afribase.from('class_students').delete().not('id', 'is', null))
}

export async function assignStudentsToGroup(studentIds, groupId) {
  if (!studentIds.length) return []
  return unwrap(
    await afribase.from('class_students').update({ group_id: groupId }).in('id', studentIds)
  )
}

export async function findStudentByMatric(matricNumber) {
  const rows = unwrap(
    await afribase.from('class_students').select().eq('matric_number', matricNumber)
  )
  return Array.isArray(rows) ? rows[0] || null : rows || null
}

/** Bulk-update a field on a set of students (e.g. has_paid, certificate_approved). */
export async function updateStudents(studentIds, fields) {
  if (!studentIds.length) return []
  return unwrap(await afribase.from('class_students').update(fields).in('id', studentIds))
}

/** Toggle a single student field, e.g. has_paid. */
export async function updateStudent(id, fields) {
  return unwrap(await afribase.from('class_students').update(fields).eq('id', id))
}

/* ------------------------------------------------------------------ payments */

/**
 * Marks a list of matric numbers as paid. Used to bulk-record the paid list the
 * lecturer hands in. Unknown matrics are ignored so it never errors on typos.
 */
export async function markPaidByMatric(matricNumbers, method) {
  const clean = [...new Set(matricNumbers.map((m) => String(m).toUpperCase().trim()))].filter(Boolean)
  if (!clean.length) return []
  const all = await listStudents()
  const matched = all.filter((s) => clean.includes(s.matric_number))
  if (!matched.length) return []
  // `paid_at` is stamped by a database trigger (see migration), so it stays
  // correct even for bulk updates and manual edits.
  return updateStudents(
    matched.map((s) => s.id),
    { has_paid: true, payment_method: method }
  )
}

/* -------------------------------------------------------------- result release */

/**
 * The lecturer-in-charge releases results → raises a request for the admin to
 * approve. Nothing is shown to the student yet.
 */
export async function requestResultRelease(studentIds) {
  if (!studentIds.length) return []
  return updateStudents(studentIds, { result_release_requested: true })
}

/** The admin approves → the result becomes visible to the students. */
export async function publishResults(studentIds) {
  if (!studentIds.length) return []
  return updateStudents(studentIds, { result_released: true, result_release_requested: false })
}

/* -------------------------------------------------------------------- groups */

export async function listGroups() {
  return unwrap(await afribase.from('class_groups').select())
}

export async function clearGroups() {
  // PostgREST requires a filter on DELETE. `neq('id', '')` breaks on uuid columns
  // (empty string can't be cast), so we use `id IS NOT NULL`, which matches all.
  return unwrap(await afribase.from('class_groups').delete().not('id', 'is', null))
}

export async function createGroups(groups) {
  if (!groups.length) return []
  return unwrap(await afribase.from('class_groups').insert(groups))
}

export async function setGroupProject(groupId, projectId) {
  return unwrap(await afribase.from('class_groups').update({ project_id: projectId }).eq('id', groupId))
}

export async function setGroupProjectApproved(groupId, approved) {
  return unwrap(
    await afribase.from('class_groups').update({ project_approved: approved }).eq('id', groupId)
  )
}

/* ----------------------------------------------------------------- attendance */

export async function listAttendance() {
  return unwrap(await afribase.from('class_attendance').select())
}

/** Sets attendance for a (student, week) row, inserting if missing. */
export async function setAttendance(studentId, week, present) {
  return unwrap(
    await afribase.from('class_attendance').upsert({ student_id: studentId, week, present }, { onConflict: 'student_id,week' })
  )
}

/** Per-session attendance — 3 sessions per week (Mon/Tue virtual, Thu physical). */
export async function listSessionAttendance() {
  return unwrap(await afribase.from('class_session_attendance').select())
}

/** Sets attendance for a (student, week, session) row, inserting if missing. */
export async function setSessionAttendance(studentId, week, sessionNo, present) {
  return unwrap(
    await afribase
      .from('class_session_attendance')
      .upsert(
        { student_id: studentId, week, session_no: sessionNo, present },
        { onConflict: 'student_id,week,session_no' }
      )
  )
}

/** Removes all weekly attendance rows for the given students (used by Reset). */
export async function clearAttendance(studentIds) {
  if (!studentIds.length) return []
  return unwrap(await afribase.from('class_attendance').delete().in('student_id', studentIds))
}

/** Removes all per-session attendance rows for the given students (used by Reset). */
export async function clearSessionAttendance(studentIds) {
  if (!studentIds.length) return []
  return unwrap(await afribase.from('class_session_attendance').delete().in('student_id', studentIds))
}

/* ----------------------------------------------------------------------- quiz */

/** Quiz attempts (score, timings). Questions/answers are marked by /api/quiz. */
export async function listQuizAttempts() {
  return unwrap(
    await afribase
      .from('class_quiz_attempts')
      .select('id,student_id,score,total,started_at,deadline,submitted_at,leave_count')
  )
}

/** Lets one student take the quiz again (removes their attempt). */
export async function resetQuizAttempt(studentId) {
  return unwrap(await afribase.from('class_quiz_attempts').delete().eq('student_id', studentId))
}

/** Removes every quiz attempt (fresh start for a new quiz sitting). */
export async function clearQuizAttempts() {
  return unwrap(await afribase.from('class_quiz_attempts').delete().not('id', 'is', null))
}

/**
 * Adds minutes to a running attempt's deadline (used to recover from a glitch).
 * Extends from now if the deadline already passed, so the time is actually
 * gained. Returns the new deadline.
 */
export async function extendQuizAttempt(studentId, minutes) {
  const rows = unwrap(
    await afribase
      .from('class_quiz_attempts')
      .select('id,deadline,submitted_at')
      .eq('student_id', studentId)
  )
  const attempt = rows?.[0]
  if (!attempt) throw new Error('This student has not started the quiz.')
  if (attempt.submitted_at) throw new Error('This attempt has already been submitted.')
  const base = Math.max(new Date(attempt.deadline).getTime(), Date.now())
  const deadline = new Date(base + Math.round(minutes) * 60 * 1000).toISOString()
  await unwrap(await afribase.from('class_quiz_attempts').update({ deadline }).eq('id', attempt.id))
  return deadline
}

/* ------------------------------------------------------------------- settings */

export async function listSettings() {
  const rows = unwrap(await afribase.from('class_settings').select())
  const map = {}
  for (const { key, value } of rows || []) map[key] = value
  return map
}

export async function setSetting(key, value) {
  return unwrap(
    await afribase.from('class_settings').upsert({ key, value }, { onConflict: 'key' })
  )
}

/* ---------------------------------------------------------------- school users */

/** Named sign-in accounts for the school role (created by the admin). */
export async function listSchoolUsers() {
  return unwrap(await afribase.from('class_users').select())
}

export async function createSchoolUser(user) {
  return unwrap(await afribase.from('class_users').insert(user))
}

export async function deleteSchoolUser(id) {
  return unwrap(await afribase.from('class_users').delete().eq('id', id))
}

/** Looks up one school account by username (stored lowercase). */
export async function findSchoolUser(username) {
  const rows = unwrap(
    await afribase.from('class_users').select().eq('username', String(username).toLowerCase())
  )
  return Array.isArray(rows) ? rows[0] || null : rows || null
}

/* ---------------------------------------------------------------- activity log */

/**
 * Records one action for the audit log. Never throws — logging must not break the
 * action it is describing, so a missing table (migration not run) just no-ops.
 */
export async function logActivity(entry) {
  try {
    return unwrap(await afribase.from('class_activity_log').insert(entry))
  } catch {
    return null
  }
}

/** Most recent activity first. */
export async function listActivity(limit = 300) {
  const rows = unwrap(await afribase.from('class_activity_log').select())
  return (rows || [])
    .slice()
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .slice(0, limit)
}
