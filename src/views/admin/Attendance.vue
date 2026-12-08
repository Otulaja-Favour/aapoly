<script setup>
import { computed, onMounted, ref } from 'vue'
import BaseButton from '@/components/BaseButton.vue'
import ConfigNotice from '@/components/ConfigNotice.vue'
import ConfirmModal from '@/components/ConfirmModal.vue'
import {
  clearAttendance,
  clearSessionAttendance,
  listAttendance,
  listSessionAttendance,
  listStudents,
  setAttendance,
  setSessionAttendance
} from '@/lib/api'
import { compareMatricNumbers, departmentFromMatric, isLastYear } from '@/lib/departments'
import {
  ATTENDANCE_MAX,
  attendanceMark,
  attendancePassed,
  countActiveWeeks,
  SESSIONS_PER_WEEK,
  TOTAL_SESSIONS,
  WEEKS as WEEK_COUNT
} from '@/lib/grading'
import { toast } from '@/lib/toast'
import { downloadXlsx } from '@/lib/xlsx'

const WEEKS = Array.from({ length: WEEK_COUNT }, (_, i) => i + 1)

// Training runs 12 weeks from Monday 14 Sept 2026.
// Each week has 3 sessions: Mon (Virtual), Tue (Virtual), Thu (Physical).
const TRAINING_START = new Date(2026, 8, 14) // 14 Sept 2026 (month is 0-based)
const SESSION_PLAN = [
  { no: 1, dayOffset: 0, mode: 'virtual', weekday: 'Mon' },
  { no: 2, dayOffset: 1, mode: 'virtual', weekday: 'Tue' },
  { no: 3, dayOffset: 3, mode: 'physical', weekday: 'Thu' }
]

const SESSIONS = WEEKS.flatMap((week) =>
  SESSION_PLAN.map((plan) => {
    const date = new Date(TRAINING_START)
    date.setDate(date.getDate() + (week - 1) * 7 + plan.dayOffset)
    return {
      key: `${week}:${plan.no}`,
      week,
      no: plan.no,
      mode: plan.mode,
      weekday: plan.weekday,
      date,
      label: date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }),
      fullLabel: date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
    }
  })
)

const students = ref([])
const attendance = ref([])
const sessionAttendance = ref([])
const loading = ref(true)
const saving = ref(false)

// 'weekly' keeps the original 12-week grid; 'sessions' adds the per-date detail.
const view = ref('weekly')

// '' until a year is picked; marking is gated behind this choice.
const yearFilter = ref('')

const exporting = ref(false)
const confirmReset = ref(false)
const resetting = ref(false)

const cohortStudents = computed(() =>
  students.value.filter((s) =>
    yearFilter.value === 'last' ? isLastYear(s.matric_number) : !isLastYear(s.matric_number)
  )
)
// Quick search so a single student can be found and marked without scrolling.
const search = ref('')
const visibleStudents = computed(() => {
  const q = search.value.trim().toLowerCase()
  if (!q) return cohortStudents.value
  return cohortStudents.value.filter(
    (s) =>
      s.full_name.toLowerCase().includes(q) || s.matric_number.toLowerCase().includes(q)
  )
})
const yearCounts = computed(() => ({
  current: students.value.filter((s) => !isLastYear(s.matric_number)).length,
  last: students.value.filter((s) => isLastYear(s.matric_number)).length
}))

const byKey = computed(() => {
  const map = {}
  for (const row of attendance.value) map[`${row.student_id}:${row.week}`] = row.present
  return map
})

const sessionKey = computed(() => {
  const map = {}
  for (const row of sessionAttendance.value) {
    map[`${row.student_id}:${row.week}:${row.session_no}`] = row.present
  }
  return map
})

/** True when the student attended at least one session in that week. */
const weekHasSession = (studentId, week) =>
  SESSION_PLAN.some((p) => sessionKey.value[`${studentId}:${week}:${p.no}`])
/** How many of the week's three sessions the student attended. */
const weekSessionCount = (studentId, week) =>
  SESSION_PLAN.filter((p) => sessionKey.value[`${studentId}:${week}:${p.no}`]).length
/**
 * The weekly grid and the session grid stay in step: a week reads as attended
 * when it has a weekly row OR any of its three sessions marked present.
 */
const weekMarked = (studentId, week) =>
  Boolean(byKey.value[`${studentId}:${week}`]) || weekHasSession(studentId, week)
const presentCount = (studentId) => WEEKS.filter((w) => weekMarked(studentId, w)).length

const sessionPresentCount = (studentId) =>
  SESSIONS.filter((s) => sessionKey.value[`${studentId}:${s.week}:${s.no}`]).length

/** Week → sessions attended for one student, from the loaded session map. */
const studentWeekCounts = (studentId) => {
  const counts = {}
  for (const s of SESSIONS) {
    if (sessionKey.value[`${studentId}:${s.week}:${s.no}`]) {
      counts[s.week] = (counts[s.week] || 0) + 1
    }
  }
  return counts
}
/**
 * Sessions attended, preferring the per-session grid. When a cohort is marked
 * only on the weekly grid, each present week is treated as a full 3-session week
 * so the attendance mark still works.
 */
const studentSessionsPresent = (studentId) => {
  const fromSessions = sessionPresentCount(studentId)
  if (fromSessions > 0) return fromSessions
  return Math.min(presentCount(studentId) * SESSIONS_PER_WEEK, TOTAL_SESSIONS)
}
const studentActiveWeeks = (studentId) => {
  const counts = studentWeekCounts(studentId)
  // Weekly-only marking can't show sessions, so every present week counts as active.
  if (!Object.keys(counts).length) return presentCount(studentId)
  return countActiveWeeks(counts)
}
const studentMark = (studentId) => attendanceMark(studentSessionsPresent(studentId))
const studentPassed = (studentId) => attendancePassed(studentMark(studentId))

async function load() {
  try {
    const [s, a] = await Promise.all([listStudents(), listAttendance()])
    students.value = (s || [])
      .slice()
      .sort((a, b) => compareMatricNumbers(a.matric_number, b.matric_number))
    attendance.value = a || []
  } catch (err) {
    toast.error(err.message || 'Could not load attendance.')
  }
  // Session table is added by a later migration; keep the page usable until then.
  try {
    sessionAttendance.value = (await listSessionAttendance()) || []
  } catch {
    sessionAttendance.value = []
  } finally {
    loading.value = false
  }
}

async function toggle(student, week) {
  const next = !weekMarked(student.id, week)

  // Optimistic: update the weekly row…
  attendance.value = attendance.value.filter((r) => !(r.student_id === student.id && r.week === week))
  attendance.value.push({ student_id: student.id, week, present: next })

  // …and the week's three sessions, so both grids stay in step.
  sessionAttendance.value = sessionAttendance.value.filter(
    (r) => !(r.student_id === student.id && r.week === week)
  )
  for (const plan of SESSION_PLAN) {
    sessionAttendance.value.push({
      student_id: student.id,
      week,
      session_no: plan.no,
      present: next
    })
  }

  try {
    await setAttendance(student.id, week, next)
  } catch (err) {
    toast.error(err.message || 'Could not save attendance.')
    load()
    return
  }
  try {
    await Promise.all(
      SESSION_PLAN.map((plan) => setSessionAttendance(student.id, week, plan.no, next))
    )
  } catch {
    // Session table may not exist yet; the weekly mark is still saved.
  }
}

async function markAllPresent(week) {
  saving.value = true
  try {
    await Promise.all(cohortStudents.value.map((s) => setAttendance(s.id, week, true)))
    try {
      await Promise.all(
        cohortStudents.value.flatMap((s) =>
          SESSION_PLAN.map((plan) => setSessionAttendance(s.id, week, plan.no, true))
        )
      )
    } catch {
      // Session table may not exist yet; the weekly marks are still saved.
    }
    await load()
    toast.success(`Week ${week} marked present for all ${cohortStudents.value.length} students.`)
  } catch (err) {
    toast.error(err.message || 'Could not mark attendance.')
  } finally {
    saving.value = false
  }
}

async function toggleSession(student, session) {
  const key = `${student.id}:${session.week}:${session.no}`
  const next = !sessionKey.value[key]
  // Optimistic update.
  sessionAttendance.value = sessionAttendance.value.filter(
    (r) => !(r.student_id === student.id && r.week === session.week && r.session_no === session.no)
  )
  sessionAttendance.value.push({
    student_id: student.id,
    week: session.week,
    session_no: session.no,
    present: next
  })
  try {
    await setSessionAttendance(student.id, session.week, session.no, next)
  } catch (err) {
    toast.error(err.message || 'Could not save session attendance.')
    load()
  }
}

async function markSessionPresent(session) {
  saving.value = true
  try {
    await Promise.all(
      cohortStudents.value.map((s) => setSessionAttendance(s.id, session.week, session.no, true))
    )
    await load()
    toast.success(
      `${session.weekday} ${session.fullLabel} marked present for all ${cohortStudents.value.length} students.`
    )
  } catch (err) {
    toast.error(err.message || 'Could not mark session attendance.')
  } finally {
    saving.value = false
  }
}

const totalPresent = computed(() =>
  cohortStudents.value.reduce((sum, s) => sum + presentCount(s.id), 0)
)
const totalPossible = computed(() => cohortStudents.value.length * WEEKS.length)

const sessionTotalPresent = computed(() =>
  cohortStudents.value.reduce((sum, s) => sum + sessionPresentCount(s.id), 0)
)
const sessionTotalPossible = computed(() => cohortStudents.value.length * SESSIONS.length)

const PRESENT = { v: 'Present', s: 'pass' }
const ABSENT = { v: 'Absent', s: 'muted' }

/** Downloads the active view as an Excel spreadsheet (.xlsx). */
function exportSheet() {
  if (!yearFilter.value || !cohortStudents.value.length) return
  exporting.value = true
  try {
    const cohort = yearFilter.value === 'last' ? 'last-year' : 'this-year'
    const stamp = new Date().toISOString().slice(0, 10)
    let header
    let rows
    let filename

    if (view.value === 'sessions') {
      header = [
        'Student',
        'Matric Number',
        'Department',
        ...SESSIONS.map((s) => `W${s.week} ${s.weekday} ${s.fullLabel} (${s.mode})`),
        'Total Present',
        'Active Weeks',
        `Mark /${ATTENDANCE_MAX}`,
        'Result'
      ]
      rows = cohortStudents.value.map((s) => {
        const present = sessionPresentCount(s.id)
        const mark = studentMark(s.id)
        return [
          s.full_name,
          s.matric_number,
          departmentFromMatric(s.matric_number) || '',
          ...SESSIONS.map((sess) =>
            sessionKey.value[`${s.id}:${sess.week}:${sess.no}`] ? PRESENT : ABSENT
          ),
          present,
          studentActiveWeeks(s.id),
          mark,
          studentPassed(s.id) ? { v: 'PASS', s: 'pass' } : { v: 'FAIL', s: 'fail' }
        ]
      })
      filename = `attendance-sessions-${cohort}-${stamp}.xlsx`
    } else {
      header = [
        'Student',
        'Matric Number',
        'Department',
        ...WEEKS.map((w) => `Week ${w}`),
        'Total Present',
        'Active Weeks',
        `Mark /${ATTENDANCE_MAX}`,
        'Result'
      ]
      rows = cohortStudents.value.map((s) => {
        const present = presentCount(s.id)
        const mark = studentMark(s.id)
        return [
          s.full_name,
          s.matric_number,
          departmentFromMatric(s.matric_number) || '',
          ...WEEKS.map((w) => (byKey.value[`${s.id}:${w}`] ? PRESENT : ABSENT)),
          present,
          studentActiveWeeks(s.id),
          mark,
          studentPassed(s.id) ? { v: 'PASS', s: 'pass' } : { v: 'FAIL', s: 'fail' }
        ]
      })
      filename = `attendance-weekly-${cohort}-${stamp}.xlsx`
    }

    const headerRow = header.map((v) => ({ v, s: 'header' }))
    headerRow.height = view.value === 'sessions' ? 48 : 30
    const middle = header.length - 7 // the per-week / per-session columns
    downloadXlsx(filename, [
      {
        name: view.value === 'sessions' ? 'Sessions' : 'Weekly',
        rows: [headerRow, ...rows],
        columns: [
          { width: 32 },
          { width: 20 },
          { width: 28 },
          ...Array.from({ length: middle }, () => ({ width: view.value === 'sessions' ? 11 : 9 })),
          { width: 13 },
          { width: 12 },
          { width: 11 },
          { width: 10 }
        ],
        freezeRow: 1,
        autoFilter: true
      }
    ])
    toast.success('Attendance spreadsheet downloaded.')
  } finally {
    exporting.value = false
  }
}

/** Clears ALL weekly + per-session attendance for the currently selected year. */
async function resetAttendance() {
  resetting.value = true
  try {
    const ids = cohortStudents.value.map((s) => s.id)
    await clearAttendance(ids)
    try {
      await clearSessionAttendance(ids)
    } catch {
      // Session table may not exist yet; the weekly reset still succeeded.
    }
    await load()
    confirmReset.value = false
    toast.info('Attendance reset for the selected year.')
  } catch (err) {
    toast.error(err.message || 'Could not reset attendance.')
  } finally {
    resetting.value = false
  }
}

/** Switches cohort and clears any active search. */
function selectYear(value) {
  yearFilter.value = value
  search.value = ''
}

onMounted(load)
</script>

<template>
  <div class="stack page">
    <ConfigNotice />

    <section class="card head">
      <div>
        <h3>Attendance · 12 weeks</h3>
        <p class="muted">
          First choose which year you're marking, then click a cell to toggle present / absent.
          Green = present, grey = absent.
        </p>
      </div>
      <div class="head-actions">
        <div class="view-tabs" role="tablist">
          <button
            type="button"
            class="view-tab"
            :class="{ active: view === 'weekly' }"
            @click="view = 'weekly'"
          >
            Weekly
          </button>
          <button
            type="button"
            class="view-tab"
            :class="{ active: view === 'sessions' }"
            @click="view = 'sessions'"
          >
            Sessions (P/V)
          </button>
        </div>
        <p v-if="yearFilter && view === 'weekly'" class="muted rate">
          {{ totalPresent }} / {{ totalPossible }} check-ins
          ({{ totalPossible ? Math.round((totalPresent / totalPossible) * 100) : 0 }}%)
        </p>
        <p v-else-if="yearFilter" class="muted rate">
          {{ sessionTotalPresent }} / {{ sessionTotalPossible }} sessions
          ({{ sessionTotalPossible ? Math.round((sessionTotalPresent / sessionTotalPossible) * 100) : 0 }}%)
        </p>
        <BaseButton
          variant="danger"
          size="sm"
          :disabled="!yearFilter || !cohortStudents.length"
          @click="confirmReset = true"
        >
          Reset attendance
        </BaseButton>
        <BaseButton
          variant="secondary"
          size="sm"
          :loading="exporting"
          :disabled="!yearFilter || !cohortStudents.length"
          @click="exportSheet"
        >
          Export spreadsheet
        </BaseButton>
      </div>
    </section>

    <section class="card choose">
      <div class="choose-head">
        <span class="step-label">Step 1 · Choose a year</span>
        <p v-if="!yearFilter" class="muted">Pick a year to load its attendance sheet.</p>
        <p v-else class="muted">
          Marking <strong>{{ yearFilter === 'last' ? 'last year (HND)' : 'this year' }}</strong> ·
          {{ cohortStudents.length }} student{{ cohortStudents.length === 1 ? '' : 's' }}<template v-if="search"> · showing {{ visibleStudents.length }}</template>
        </p>
      </div>
      <div class="choose-actions">
        <div v-if="yearFilter" class="search-box">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="M21 21l-4.3-4.3" />
          </svg>
          <input
            v-model="search"
            class="search-input"
            type="search"
            placeholder="Search a name or matric…"
            autocomplete="off"
            spellcheck="false"
            @keydown.esc="search = ''"
          />
          <button
            v-if="search"
            type="button"
            class="search-clear"
            aria-label="Clear search"
            @click="search = ''"
          >
            ✕
          </button>
        </div>
        <div class="year-tabs" role="tablist">
          <button
            type="button"
            class="year-tab"
            :class="{ active: yearFilter === 'current' }"
            @click="selectYear('current')"
          >
            This year ({{ yearCounts.current }})
          </button>
          <button
            type="button"
            class="year-tab"
            :class="{ active: yearFilter === 'last' }"
            @click="selectYear('last')"
          >
            Last year ({{ yearCounts.last }})
          </button>
        </div>
      </div>
    </section>

    <p v-if="loading" class="muted">Loading…</p>
    <p v-else-if="!students.length" class="muted">No students in the class list yet.</p>
    <p v-else-if="!yearFilter" class="muted pad-hint">
      Choose a year above to start marking attendance.
    </p>
    <p v-else-if="!cohortStudents.length" class="muted pad-hint">
      No {{ yearFilter === 'last' ? 'last-year' : 'this-year' }} students in the class list.
    </p>
    <p v-else-if="!visibleStudents.length" class="muted pad-hint">
      No students match “{{ search }}”.
    </p>

    <div v-else class="table-wrap">
      <!-- Weekly overview (unchanged) -->
      <table v-if="view === 'weekly'" class="table">
        <thead>
          <tr>
            <th class="sticky">Student</th>
            <th
              v-for="week in WEEKS"
              :key="week"
              class="week"
              :title="`Week ${week} — click to mark all present`"
            >
              <button type="button" class="week-head" @click="markAllPresent(week)">
                W{{ week }}
              </button>
            </th>
            <th class="count">Count</th>
            <th class="count">Mark</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="student in visibleStudents" :key="student.id">
            <td class="sticky">
              <span class="name">{{ student.full_name }}</span>
              <span class="faint matric">
                {{ student.matric_number }}<template v-if="departmentFromMatric(student.matric_number)"> · {{ departmentFromMatric(student.matric_number) }}</template>
              </span>
            </td>
            <td v-for="week in WEEKS" :key="week" class="cell">
              <button
                type="button"
                class="dot"
                :class="{
                  on: weekMarked(student.id, week),
                  partial:
                    weekSessionCount(student.id, week) > 0 &&
                    weekSessionCount(student.id, week) < SESSION_PLAN.length
                }"
                :title="`${student.full_name} · Week ${week} — ${
                  weekSessionCount(student.id, week)
                    ? `${weekSessionCount(student.id, week)}/${SESSION_PLAN.length} sessions present`
                    : weekMarked(student.id, week)
                      ? 'Present'
                      : 'Absent'
                }`"
                @click="toggle(student, week)"
              />
            </td>
            <td class="count">{{ presentCount(student.id) }}/{{ WEEKS.length }}</td>
            <td class="count">
              <span class="mark" :class="studentPassed(student.id) ? 'pass' : 'fail'">{{ studentMark(student.id) }}</span>
              <span class="faint">/{{ ATTENDANCE_MAX }}</span>
            </td>
          </tr>
        </tbody>
      </table>

      <!-- Per-session detail: 3 dated sessions per week (Mon/Tue virtual, Thu physical) -->
      <table v-else class="table table-sessions">
        <thead>
          <tr>
            <th class="sticky" rowspan="2">Student</th>
            <th v-for="week in WEEKS" :key="week" :colspan="SESSION_PLAN.length" class="week-group">
              Week {{ week }}
            </th>
            <th class="count" rowspan="2">Count</th>
            <th class="count" rowspan="2">Active wks</th>
            <th class="count" rowspan="2">Mark</th>
          </tr>
          <tr>
            <template v-for="session in SESSIONS" :key="session.key">
              <th class="session-head">
                <button
                  type="button"
                  class="session-btn"
                  :title="`${session.weekday} ${session.fullLabel} — ${session.mode} · click to mark all present`"
                  @click="markSessionPresent(session)"
                >
                  <span class="session-date">{{ session.weekday }} {{ session.label }}</span>
                  <span class="mode" :class="session.mode">
                    {{ session.mode === 'physical' ? 'P · physical' : 'V · virtual' }}
                  </span>
                </button>
              </th>
            </template>
          </tr>
        </thead>
        <tbody>
          <tr v-for="student in visibleStudents" :key="student.id">
            <td class="sticky">
              <span class="name">{{ student.full_name }}</span>
              <span class="faint matric">
                {{ student.matric_number }}<template v-if="departmentFromMatric(student.matric_number)"> · {{ departmentFromMatric(student.matric_number) }}</template>
              </span>
            </td>
            <td v-for="session in SESSIONS" :key="session.key" class="cell">
              <button
                type="button"
                class="dot"
                :class="{ on: sessionKey[`${student.id}:${session.week}:${session.no}`] }"
                :title="`${student.full_name} · ${session.weekday} ${session.fullLabel} (${session.mode}) — ${sessionKey[`${student.id}:${session.week}:${session.no}`] ? 'Present' : 'Absent'}`"
                @click="toggleSession(student, session)"
              />
            </td>
            <td class="count">{{ sessionPresentCount(student.id) }}/{{ SESSIONS.length }}</td>
            <td class="count">{{ studentActiveWeeks(student.id) }}/{{ WEEKS.length }}</td>
            <td class="count">
              <span class="mark" :class="studentPassed(student.id) ? 'pass' : 'fail'">{{ studentMark(student.id) }}</span>
              <span class="faint">/{{ ATTENDANCE_MAX }}</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <ConfirmModal
      :open="confirmReset"
      title="Reset attendance?"
      :message="`This clears ALL weekly and per-session attendance for the ${cohortStudents.length} ${yearFilter === 'last' ? 'last-year' : 'this-year'} students. This can't be undone.`"
      confirm-label="Yes, reset"
      :loading="resetting"
      @confirm="resetAttendance"
      @cancel="confirmReset = false"
    />
  </div>
</template>

<style scoped>
.page {
  gap: 20px;
}

.head {
  padding: 22px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.head h3 {
  font-size: 18px;
}
.head p {
  margin: 4px 0 0;
  font-size: 13.5px;
}
.rate {
  font-weight: 600;
}
.head-actions {
  display: flex;
  align-items: center;
  gap: 14px;
  margin: 0;
  flex-wrap: wrap;
}
.head-actions p {
  margin: 0;
}

.view-tabs {
  display: inline-flex;
  background: var(--surface-2);
  border-radius: var(--radius-sm);
  padding: 3px;
  gap: 2px;
}
.view-tab {
  border: none;
  background: transparent;
  padding: 6px 12px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--faint);
  border-radius: calc(var(--radius-sm) - 2px);
  cursor: pointer;
  white-space: nowrap;
}
.view-tab.active {
  background: var(--brand, #2563eb);
  color: #fff;
}

.choose {
  padding: 18px 22px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.choose-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.choose-head p {
  margin: 0;
  font-size: 13.5px;
}
.choose-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.search-box {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--faint);
}
.search-box:focus-within {
  border-color: var(--brand);
  box-shadow: var(--ring);
}
.search-input {
  border: none;
  outline: none;
  background: transparent;
  color: var(--text);
  font-size: 14px;
  padding: 9px 0;
  width: 210px;
}
.search-input::-webkit-search-cancel-button {
  display: none;
}
.search-clear {
  border: none;
  background: transparent;
  color: var(--faint);
  cursor: pointer;
  font-size: 12px;
  padding: 4px;
  line-height: 1;
  border-radius: 999px;
}
.search-clear:hover {
  color: var(--text);
}
.step-label {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--faint);
}
.year-tabs {
  display: inline-flex;
  background: var(--surface-2);
  border-radius: var(--radius-sm);
  padding: 3px;
  gap: 2px;
}
.year-tab {
  border: none;
  background: transparent;
  padding: 8px 14px;
  font-size: 13px;
  font-weight: 600;
  color: var(--faint);
  border-radius: calc(var(--radius-sm) - 2px);
  cursor: pointer;
  white-space: nowrap;
}
.year-tab.active {
  background: var(--brand, #2563eb);
  color: #fff;
}
.pad-hint {
  padding: 18px 2px;
  font-size: 14px;
}

.table-wrap {
  overflow: auto;
  max-height: calc(100vh - 260px);
  max-height: calc(100dvh - 260px);
  min-height: 220px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
}
.table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  font-size: 13px;
}
.table th,
.table td {
  padding: 10px 8px;
  text-align: center;
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}
/* Header stays visible while scrolling the grid down. */
.table thead th {
  position: sticky;
  top: 0;
  z-index: 2;
  background: var(--surface-2);
  font-weight: 600;
  font-size: 12px;
  color: var(--muted);
}
.table thead tr:first-child th {
  height: 34px;
}
/* Second header row (session detail) parks just under the first. */
.table thead tr:nth-child(2) th {
  top: 34px;
}
.sticky {
  position: sticky;
  left: 0;
  z-index: 1;
  background: var(--surface);
  text-align: left;
  min-width: 170px;
}
/* Let long names wrap instead of stretching the frozen column off-screen. */
.table .sticky {
  white-space: normal;
}
.table thead .sticky {
  z-index: 3;
  background: var(--surface-2);
}
.name {
  display: block;
  font-weight: 600;
}
.matric {
  font-size: 11.5px;
}
.week-head {
  border: none;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
  font-weight: 600;
  font-size: 12px;
  padding: 4px 6px;
  border-radius: var(--radius-sm);
}
.week-head:hover {
  background: var(--surface);
  color: var(--text);
}
.cell {
  padding: 6px;
}
.dot {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--surface-2);
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease;
}
.dot.on {
  background: var(--success, #2e7d32);
  border-color: var(--success, #2e7d32);
}
/* Partially attended week: some — but not all — of the three sessions were marked. */
.dot.partial {
  background: #a7e3c1;
  border-color: var(--success, #2e7d32);
}
.count {
  font-weight: 600;
  color: var(--muted);
}
.mark {
  font-weight: 700;
}
.mark.pass {
  color: var(--success, #2e7d32);
}
.mark.fail {
  color: var(--danger, #e5484d);
}

/* Session detail table */
.week-group {
  border-left: 2px solid var(--border);
}
.session-head {
  border-left: 1px solid var(--border);
  padding: 6px 4px;
}
.session-btn {
  border: none;
  background: transparent;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  padding: 4px 4px;
  border-radius: var(--radius-sm);
}
.session-btn:hover {
  background: var(--surface);
}
.session-date {
  font-size: 11px;
  font-weight: 600;
  color: var(--muted);
  white-space: nowrap;
}
.mode {
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.03em;
  padding: 1px 5px;
  border-radius: 999px;
  text-transform: uppercase;
  white-space: nowrap;
}
.mode.virtual {
  background: rgba(37, 99, 235, 0.14);
  color: #2563eb;
}
.mode.physical {
  background: rgba(46, 125, 50, 0.16);
  color: #2e7d32;
}

/* ---------- Mobile ---------- */
@media (max-width: 640px) {
  .head {
    padding: 16px;
    gap: 12px;
  }
  .head h3 {
    font-size: 16px;
  }
  .head-actions {
    width: 100%;
    gap: 10px;
  }
  .view-tabs {
    width: 100%;
  }
  .view-tab {
    flex: 1;
    padding: 8px;
  }
  .choose {
    padding: 14px 16px;
  }
  .choose-actions {
    width: 100%;
  }
  .search-box {
    width: 100%;
  }
  .search-input {
    width: 100%;
    flex: 1;
  }
  .year-tabs {
    width: 100%;
  }
  .year-tab {
    flex: 1;
    padding: 8px;
    font-size: 12px;
  }
  .table {
    font-size: 12px;
  }
  .table th,
  .table td {
    padding: 8px 6px;
  }
  .sticky {
    min-width: 130px;
  }
  .name {
    font-size: 12.5px;
  }
  .matric {
    font-size: 10.5px;
  }
  .cell {
    padding: 5px 4px;
  }
  .dot {
    width: 30px;
    height: 30px;
  }
  .mode {
    font-size: 8.5px;
    padding: 1px 4px;
  }
  .table-wrap {
    max-height: calc(100vh - 320px);
    max-height: calc(100dvh - 320px);
  }
}
</style>
