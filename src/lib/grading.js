/**
 * Shared attendance rules for the 12-week programme.
 * Each week runs 3 sessions (Mon + Tue virtual, Thu physical) → 36 sessions total.
 * Used by both the admin attendance sheet and the student portal so the numbers match.
 */

export const WEEKS = 12
export const SESSIONS_PER_WEEK = 3
export const TOTAL_SESSIONS = WEEKS * SESSIONS_PER_WEEK

/** A week counts as "active" when at least this many of its sessions were attended. */
export const SESSIONS_FOR_ACTIVE_WEEK = 2

/**
 * Final grade (out of 100):
 *   Attendance  30  — from sessions attended
 *   Quiz        30  — 30 multiple-choice questions, 1 mark each
 *   Project     40  — presentation, scored by the lecturer in four parts of 10
 */
export const ATTENDANCE_MAX = 30
export const QUIZ_MAX = 30
export const PROJECT_MAX = 40
export const TOTAL_MAX = ATTENDANCE_MAX + QUIZ_MAX + PROJECT_MAX

/** Overall mark (out of TOTAL_MAX) needed to pass the programme. */
export const PASS_MARK = 50

/** The four presentation criteria that make up the project mark. */
export const PROJECT_PARTS = [
  { key: 'project_dressing', label: 'Dressing', max: 10 },
  { key: 'project_participation', label: 'Participation', max: 10 },
  { key: 'project_contribution', label: 'Contribution', max: 10 },
  { key: 'project_teamwork', label: 'Team work', max: 10 }
]

/** Quiz defaults; the admin can change duration from the Quiz page. */
export const QUIZ_QUESTIONS = 30
export const QUIZ_DEFAULT_MINUTES = 10

/** Attendance mark needed to pass (50%). */
export const ATTENDANCE_PASS = Math.round(ATTENDANCE_MAX / 2)

/** Sessions attended, from a flat list of session rows. */
export function countSessionsPresent(rows) {
  return rows.reduce((total, row) => (row.present ? total + 1 : total), 0)
}

/** Maps week → number of sessions attended that week. */
export function weekAttendanceCounts(rows) {
  const counts = {}
  for (const row of rows) {
    if (row.present) counts[row.week] = (counts[row.week] || 0) + 1
  }
  return counts
}

/** Weeks that reached the active threshold, from a week → count map. */
export function countActiveWeeks(counts) {
  return Object.values(counts).filter((n) => n >= SESSIONS_FOR_ACTIVE_WEEK).length
}

/** Sessions attended → mark out of ATTENDANCE_MAX. */
export function attendanceMark(sessionsPresent) {
  return Math.round((sessionsPresent / TOTAL_SESSIONS) * ATTENDANCE_MAX)
}

export function attendancePassed(mark) {
  return mark >= ATTENDANCE_PASS
}

/**
 * Attendance for one student, preferring the per-session grid and falling back
 * to the older weekly grid (a present week counts as all its sessions).
 */
export function attendanceSummary(sessionRows, weeklyRows) {
  const hasSessions = sessionRows.length > 0
  const presentWeeks = weeklyRows.filter((r) => r.present)
  const sessionsPresent = hasSessions
    ? countSessionsPresent(sessionRows)
    : Math.min(presentWeeks.length * SESSIONS_PER_WEEK, TOTAL_SESSIONS)
  const counts = hasSessions
    ? weekAttendanceCounts(sessionRows)
    : Object.fromEntries(presentWeeks.map((r) => [r.week, SESSIONS_PER_WEEK]))
  const mark = attendanceMark(sessionsPresent)
  return {
    sessionsPresent,
    activeWeeks: countActiveWeeks(counts),
    mark,
    passed: attendancePassed(mark),
    recorded: hasSessions || weeklyRows.length > 0
  }
}

/** Project mark out of 40 from the four parts, or null if none are scored yet. */
export function projectMark(student) {
  const parts = PROJECT_PARTS.map((p) => student?.[p.key])
  if (parts.every((v) => v === null || v === undefined)) return null
  return parts.reduce((sum, v) => sum + (Number(v) || 0), 0)
}

/** Quiz mark out of 30 from a submitted attempt, or null if not taken. */
export function quizMark(attempt) {
  return attempt?.submitted_at ? Number(attempt.score) || 0 : null
}

/**
 * The marks that count, after any admin override: attendance_override and
 * quiz_override (set from the Performance page) replace the calculated marks.
 */
export function effectiveMarks(student, attendance, attempt) {
  const calcAttendance = attendance?.recorded ? attendance.mark : null
  const calcQuiz = quizMark(attempt)
  const hasAttOverride = student?.attendance_override !== null && student?.attendance_override !== undefined
  const hasQuizOverride = student?.quiz_override !== null && student?.quiz_override !== undefined
  return {
    attendance: hasAttOverride ? Number(student.attendance_override) : calcAttendance,
    quiz: hasQuizOverride ? Number(student.quiz_override) : calcQuiz,
    project: projectMark(student),
    calcAttendance,
    calcQuiz,
    attendanceEdited: hasAttOverride,
    quizEdited: hasQuizOverride
  }
}

/** Everything that makes up one student's final grade. */
export function finalGrade({ attendance, quiz, project }) {
  const total = (attendance ?? 0) + (quiz ?? 0) + (project ?? 0)
  const complete = attendance !== null && quiz !== null && project !== null
  return { total, complete, passed: total >= PASS_MARK }
}
