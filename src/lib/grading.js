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

export const ATTENDANCE_MAX = 50
export const PROJECT_MAX = 50
export const TOTAL_MAX = ATTENDANCE_MAX + PROJECT_MAX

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

/** Sessions attended → mark out of 50. */
export function attendanceMark(sessionsPresent) {
  return Math.round((sessionsPresent / TOTAL_SESSIONS) * ATTENDANCE_MAX)
}

export function attendancePassed(mark) {
  return mark >= ATTENDANCE_PASS
}
