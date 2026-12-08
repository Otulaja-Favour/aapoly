<script setup>
import { computed, onMounted, ref } from 'vue'
import BaseButton from '@/components/BaseButton.vue'
import ConfigNotice from '@/components/ConfigNotice.vue'
import StatCard from '@/components/StatCard.vue'
import {
  listAttendance,
  listQuizAttempts,
  listSessionAttendance,
  listStudents
} from '@/lib/api'
import { compareMatricNumbers, departmentCode, isLastYear } from '@/lib/departments'
import {
  ATTENDANCE_MAX,
  attendanceSummary,
  finalGrade,
  PASS_MARK,
  PROJECT_MAX,
  PROJECT_PARTS,
  projectMark,
  QUIZ_MAX,
  quizMark,
  TOTAL_MAX,
  TOTAL_SESSIONS
} from '@/lib/grading'
import { toast } from '@/lib/toast'

const loading = ref(true)
const students = ref([])
const weekly = ref([])
const sessions = ref([])
const attempts = ref([])

const search = ref('')
const cohort = ref('all') // all | current | last
const department = ref('all')
const outcome = ref('all') // all | passed | failed | incomplete
const sortKey = ref('total')
const sortDir = ref('desc')
const expanded = ref(null)

async function load() {
  loading.value = true
  try {
    const [s, w] = await Promise.all([listStudents(), listAttendance()])
    students.value = s || []
    weekly.value = w || []
    // Tables added by later migrations: keep the page usable until they exist.
    sessions.value = (await listSessionAttendance().catch(() => [])) || []
    attempts.value = (await listQuizAttempts().catch(() => [])) || []
  } catch (err) {
    toast.error(err.message || 'Could not load performance data.')
  } finally {
    loading.value = false
  }
}

const byStudent = (rows) => {
  const map = new Map()
  for (const row of rows) {
    if (!map.has(row.student_id)) map.set(row.student_id, [])
    map.get(row.student_id).push(row)
  }
  return map
}

/** One row per student with every mark that feeds the final grade. */
const records = computed(() => {
  const weeklyBy = byStudent(weekly.value)
  const sessionsBy = byStudent(sessions.value)
  const attemptBy = new Map(attempts.value.map((a) => [a.student_id, a]))
  return students.value.map((student) => {
    const att = attendanceSummary(sessionsBy.get(student.id) || [], weeklyBy.get(student.id) || [])
    const attendance = att.recorded ? att.mark : null
    const quiz = quizMark(attemptBy.get(student.id))
    const project = projectMark(student)
    const grade = finalGrade({ attendance, quiz, project })
    return {
      student,
      dept: isLastYear(student.matric_number) ? 'HND' : departmentCode(student.matric_number),
      sessionsPresent: att.sessionsPresent,
      attendance,
      quiz,
      project,
      ...grade
    }
  })
})

const departments = computed(() => [...new Set(records.value.map((r) => r.dept).filter(Boolean))].sort())

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase()
  return records.value.filter((r) => {
    const last = isLastYear(r.student.matric_number)
    if (cohort.value === 'current' && last) return false
    if (cohort.value === 'last' && !last) return false
    if (department.value !== 'all' && r.dept !== department.value) return false
    if (outcome.value === 'passed' && !(r.complete && r.passed)) return false
    if (outcome.value === 'failed' && !(r.complete && !r.passed)) return false
    if (outcome.value === 'incomplete' && r.complete) return false
    if (!q) return true
    return (
      r.student.full_name.toLowerCase().includes(q) ||
      r.student.matric_number.toLowerCase().includes(q)
    )
  })
})

const sorted = computed(() => {
  const dir = sortDir.value === 'asc' ? 1 : -1
  const key = sortKey.value
  return [...filtered.value].sort((a, b) => {
    if (key === 'name') return dir * a.student.full_name.localeCompare(b.student.full_name)
    if (key === 'matric') return dir * compareMatricNumbers(a.student.matric_number, b.student.matric_number)
    // Missing marks always sink to the bottom.
    const av = a[key] ?? -1
    const bv = b[key] ?? -1
    return dir * (av - bv) || compareMatricNumbers(a.student.matric_number, b.student.matric_number)
  })
})

function sortBy(key) {
  if (sortKey.value === key) sortDir.value = sortDir.value === 'asc' ? 'desc' : 'asc'
  else {
    sortKey.value = key
    sortDir.value = key === 'name' || key === 'matric' ? 'asc' : 'desc'
  }
}
const arrow = (key) => (sortKey.value === key ? (sortDir.value === 'asc' ? '↑' : '↓') : '')

// ---- Analysis (always over the filtered set) ----
const avg = (values) => {
  const list = values.filter((v) => v !== null && v !== undefined)
  return list.length ? list.reduce((t, v) => t + v, 0) / list.length : null
}
const fmt = (v, digits = 1) => (v === null ? '—' : v.toFixed(digits))

const complete = computed(() => filtered.value.filter((r) => r.complete))
const passed = computed(() => complete.value.filter((r) => r.passed))
const passRate = computed(() =>
  complete.value.length ? Math.round((passed.value.length / complete.value.length) * 100) : null
)

const components = computed(() => [
  { label: 'Attendance', max: ATTENDANCE_MAX, avg: avg(filtered.value.map((r) => r.attendance)), count: filtered.value.filter((r) => r.attendance !== null).length },
  { label: 'Quiz', max: QUIZ_MAX, avg: avg(filtered.value.map((r) => r.quiz)), count: filtered.value.filter((r) => r.quiz !== null).length },
  { label: 'Project', max: PROJECT_MAX, avg: avg(filtered.value.map((r) => r.project)), count: filtered.value.filter((r) => r.project !== null).length }
])

const projectParts = computed(() =>
  PROJECT_PARTS.map((part) => ({
    ...part,
    avg: avg(filtered.value.map((r) => (r.student[part.key] ?? null)))
  }))
)

/** Total marks in bands of 10, for the distribution chart. */
const BANDS = [
  [0, 39, '0–39'],
  [40, 49, '40–49'],
  [50, 59, '50–59'],
  [60, 69, '60–69'],
  [70, 79, '70–79'],
  [80, 100, '80–100']
]
const distribution = computed(() => {
  const totals = complete.value.map((r) => r.total)
  const bands = BANDS.map(([lo, hi, label]) => ({
    label,
    passing: lo >= PASS_MARK,
    count: totals.filter((t) => t >= lo && t <= hi).length
  }))
  const peak = Math.max(1, ...bands.map((b) => b.count))
  return bands.map((b) => ({ ...b, pct: (b.count / peak) * 100 }))
})

const topStudents = computed(() =>
  [...complete.value].sort((a, b) => b.total - a.total).slice(0, 5)
)
const missing = computed(() => ({
  attendance: filtered.value.filter((r) => r.attendance === null).length,
  quiz: filtered.value.filter((r) => r.quiz === null).length,
  project: filtered.value.filter((r) => r.project === null).length
}))

const pct = (value, max) => (value === null ? 0 : Math.round((value / max) * 100))

function exportCsv() {
  const header = [
    'Matric', 'Name', 'Department', 'Sessions attended',
    `Attendance /${ATTENDANCE_MAX}`, `Quiz /${QUIZ_MAX}`,
    ...PROJECT_PARTS.map((p) => `${p.label} /${p.max}`),
    `Project /${PROJECT_MAX}`, `Total /${TOTAL_MAX}`, 'Result'
  ]
  const cell = (v) => {
    const s = v === null || v === undefined ? '' : String(v)
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const lines = sorted.value.map((r) =>
    [
      r.student.matric_number, r.student.full_name, r.dept, `${r.sessionsPresent}/${TOTAL_SESSIONS}`,
      r.attendance, r.quiz, ...PROJECT_PARTS.map((p) => r.student[p.key]), r.project, r.total,
      r.complete ? (r.passed ? 'Pass' : 'Fail') : 'Incomplete'
    ].map(cell).join(',')
  )
  const blob = new Blob([[header.map(cell).join(','), ...lines].join('\n')], { type: 'text/csv' })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = `aapoly-performance-${new Date().toISOString().slice(0, 10)}.csv`
  link.click()
  URL.revokeObjectURL(link.href)
}

onMounted(load)
</script>

<template>
  <div class="stack page">
    <ConfigNotice />

    <section class="card intro">
      <div>
        <h3>Student performance</h3>
        <p class="muted">
          Final grade out of {{ TOTAL_MAX }}: attendance {{ ATTENDANCE_MAX }} + quiz {{ QUIZ_MAX }} +
          project presentation {{ PROJECT_MAX }} (dressing, participation, contribution and team work,
          10 each). A student passes with {{ PASS_MARK }} or more once all three are in.
        </p>
      </div>
      <div class="intro-actions">
        <BaseButton size="sm" variant="secondary" :loading="loading" @click="load">Refresh</BaseButton>
        <BaseButton size="sm" :disabled="!sorted.length" @click="exportCsv">Export CSV</BaseButton>
      </div>
    </section>

    <section class="filters card">
      <input v-model="search" class="input" placeholder="Search name or matric" />
      <select v-model="cohort" class="input">
        <option value="all">All years</option>
        <option value="current">This year (ND)</option>
        <option value="last">Last year (HND)</option>
      </select>
      <select v-model="department" class="input">
        <option value="all">All departments</option>
        <option v-for="d in departments" :key="d" :value="d">{{ d }}</option>
      </select>
      <select v-model="outcome" class="input">
        <option value="all">All results</option>
        <option value="passed">Passed</option>
        <option value="failed">Failed</option>
        <option value="incomplete">Marks missing</option>
      </select>
    </section>

    <section class="stats">
      <StatCard label="Students" :value="filtered.length" hint="in this view" />
      <StatCard label="Pass rate" :value="passRate === null ? '—' : `${passRate}%`" accent="success" :hint="`${passed.length} of ${complete.length} fully graded`" />
      <StatCard label="Average total" :value="fmt(avg(complete.map((r) => r.total)))" accent="muted" :hint="`out of ${TOTAL_MAX}`" />
      <StatCard label="Marks missing" :value="filtered.length - complete.length" accent="muted" hint="not fully graded yet" />
    </section>

    <section class="analysis">
      <article class="card panel">
        <h4>Average by component</h4>
        <ul class="bars">
          <li v-for="c in components" :key="c.label">
            <span class="bar-label">{{ c.label }}</span>
            <span class="bar-track"><span class="bar-fill" :style="{ width: `${c.avg === null ? 0 : (c.avg / c.max) * 100}%` }" /></span>
            <span class="bar-value">{{ fmt(c.avg) }}<small>/{{ c.max }}</small></span>
          </li>
        </ul>
        <h4 class="sub">Project presentation</h4>
        <ul class="bars">
          <li v-for="p in projectParts" :key="p.key">
            <span class="bar-label">{{ p.label }}</span>
            <span class="bar-track"><span class="bar-fill alt" :style="{ width: `${p.avg === null ? 0 : (p.avg / p.max) * 100}%` }" /></span>
            <span class="bar-value">{{ fmt(p.avg) }}<small>/{{ p.max }}</small></span>
          </li>
        </ul>
      </article>

      <article class="card panel">
        <h4>Grade distribution</h4>
        <p v-if="!complete.length" class="muted small">No student has all three marks yet.</p>
        <div v-else class="histogram" role="img" :aria-label="distribution.map((b) => `${b.label}: ${b.count}`).join(', ')">
          <div v-for="b in distribution" :key="b.label" class="col">
            <span class="col-count">{{ b.count || '' }}</span>
            <span class="col-bar" :class="{ passing: b.passing }" :style="{ height: `${Math.max(b.pct, b.count ? 4 : 0)}%` }" />
            <span class="col-label">{{ b.label }}</span>
          </div>
        </div>
        <p class="muted small legend">
          <span class="swatch fail" /> below {{ PASS_MARK }} <span class="swatch pass" /> pass
        </p>
      </article>

      <article class="card panel">
        <h4>Top performers</h4>
        <p v-if="!topStudents.length" class="muted small">Appears once students are fully graded.</p>
        <ol v-else class="top">
          <li v-for="r in topStudents" :key="r.student.id">
            <span class="top-name">{{ r.student.full_name }}</span>
            <strong>{{ r.total }}</strong>
          </li>
        </ol>
        <h4 class="sub">Still to grade</h4>
        <ul class="missing">
          <li><span>Attendance not recorded</span><strong>{{ missing.attendance }}</strong></li>
          <li><span>Quiz not taken</span><strong>{{ missing.quiz }}</strong></li>
          <li><span>Project not scored</span><strong>{{ missing.project }}</strong></li>
        </ul>
      </article>
    </section>

    <section class="card table-card">
      <p v-if="loading" class="muted">Loading…</p>
      <p v-else-if="!sorted.length" class="muted">No students match these filters.</p>
      <div v-else class="table-wrap">
        <table>
          <thead>
            <tr>
              <th><button class="sort" @click="sortBy('name')">Student {{ arrow('name') }}</button></th>
              <th class="num"><button class="sort" @click="sortBy('attendance')">Attendance {{ arrow('attendance') }}</button></th>
              <th class="num"><button class="sort" @click="sortBy('quiz')">Quiz {{ arrow('quiz') }}</button></th>
              <th class="num"><button class="sort" @click="sortBy('project')">Project {{ arrow('project') }}</button></th>
              <th class="num"><button class="sort" @click="sortBy('total')">Total {{ arrow('total') }}</button></th>
              <th>Result</th>
            </tr>
          </thead>
          <tbody>
            <template v-for="r in sorted" :key="r.student.id">
              <tr class="perf-row" :class="{ open: expanded === r.student.id }" @click="expanded = expanded === r.student.id ? null : r.student.id">
                <td>
                  <span class="name">{{ r.student.full_name }}</span>
                  <span class="faint matric">{{ r.student.matric_number }}</span>
                </td>
                <td class="num">{{ r.attendance ?? '—' }}<span class="faint">/{{ ATTENDANCE_MAX }}</span></td>
                <td class="num">{{ r.quiz ?? '—' }}<span class="faint">/{{ QUIZ_MAX }}</span></td>
                <td class="num">{{ r.project ?? '—' }}<span class="faint">/{{ PROJECT_MAX }}</span></td>
                <td class="num total">{{ r.total }}<span class="faint">/{{ TOTAL_MAX }}</span></td>
                <td>
                  <span v-if="!r.complete" class="badge faint-badge">Incomplete</span>
                  <span v-else class="badge" :class="r.passed ? 'success' : 'fail'">{{ r.passed ? 'Pass' : 'Fail' }}</span>
                </td>
              </tr>
              <tr v-if="expanded === r.student.id" class="detail">
                <td colspan="6">
                  <div class="detail-grid">
                    <div>
                      <span class="d-label">Attendance</span>
                      <span>{{ r.sessionsPresent }} of {{ TOTAL_SESSIONS }} sessions</span>
                      <span class="mini-track"><span :style="{ width: `${pct(r.attendance, ATTENDANCE_MAX)}%` }" /></span>
                    </div>
                    <div>
                      <span class="d-label">Quiz</span>
                      <span>{{ r.quiz === null ? 'Not taken' : `${r.quiz} of ${QUIZ_MAX} correct` }}</span>
                      <span class="mini-track"><span :style="{ width: `${pct(r.quiz, QUIZ_MAX)}%` }" /></span>
                    </div>
                    <div v-for="p in PROJECT_PARTS" :key="p.key">
                      <span class="d-label">{{ p.label }}</span>
                      <span>{{ r.student[p.key] ?? '—' }} / {{ p.max }}</span>
                      <span class="mini-track"><span class="alt" :style="{ width: `${pct(r.student[p.key] ?? null, p.max)}%` }" /></span>
                    </div>
                  </div>
                  <p v-if="r.complete && !r.passed" class="muted small gap">
                    Needs {{ PASS_MARK - r.total }} more mark{{ PASS_MARK - r.total === 1 ? '' : 's' }} to pass.
                  </p>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>

<style scoped>
.page {
  gap: 20px;
}
.intro {
  padding: 20px 22px;
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
  flex-wrap: wrap;
}
.intro > div:first-child {
  flex: 1 1 420px;
}
.intro h3 {
  font-size: 18px;
}
.intro p {
  margin: 6px 0 0;
  font-size: 14px;
  line-height: 1.5;
}
.intro-actions {
  display: flex;
  gap: 8px;
}
.filters {
  padding: 14px;
  display: grid;
  grid-template-columns: 2fr repeat(3, 1fr);
  gap: 10px;
}
.stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 16px;
}
.analysis {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 16px;
}
.panel {
  padding: 18px 20px;
}
.panel h4 {
  font-size: 15px;
  margin: 0 0 12px;
}
.panel h4.sub {
  margin-top: 18px;
}
.small {
  font-size: 13px;
}
.bars {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.bars li {
  display: grid;
  grid-template-columns: 96px 1fr 64px;
  align-items: center;
  gap: 10px;
  font-size: 13.5px;
}
.bar-track,
.mini-track {
  height: 8px;
  border-radius: 999px;
  background: var(--surface-2);
  overflow: hidden;
  display: block;
}
.bar-fill,
.mini-track > span {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--brand);
}
.bar-fill.alt,
.mini-track > span.alt {
  background: var(--success);
}
.bar-value {
  text-align: right;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.bar-value small {
  color: var(--faint);
  font-weight: 400;
}

.histogram {
  display: flex;
  align-items: stretch;
  gap: 8px;
  height: 170px;
}
.col {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  align-items: center;
  gap: 4px;
}
.col-count {
  font-size: 12px;
  font-weight: 600;
}
.col-bar {
  width: 100%;
  border-radius: 6px 6px 0 0;
  background: var(--danger);
  opacity: 0.75;
}
.col-bar.passing {
  background: var(--success);
}
.col-label {
  font-size: 11px;
  color: var(--muted);
  white-space: nowrap;
}
.legend {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 10px 0 0;
}
.swatch {
  width: 10px;
  height: 10px;
  border-radius: 3px;
  display: inline-block;
}
.swatch.fail {
  background: var(--danger);
  opacity: 0.75;
}
.swatch.pass {
  background: var(--success);
  margin-left: 8px;
}

.top,
.missing {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 14px;
}
.top {
  counter-reset: rank;
}
.top li,
.missing li {
  display: flex;
  justify-content: space-between;
  gap: 10px;
}
.top li::before {
  counter-increment: rank;
  content: counter(rank) '.';
  color: var(--faint);
  width: 18px;
}
.top-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.table-card {
  padding: 8px 12px;
}
.table-wrap {
  overflow-x: auto;
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 14px;
}
th {
  text-align: left;
  padding: 10px;
  border-bottom: 1px solid var(--border);
}
.sort {
  border: 0;
  background: none;
  padding: 0;
  font: inherit;
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--muted);
  font-weight: 600;
  cursor: pointer;
}
td {
  padding: 10px;
  border-bottom: 1px solid var(--border);
}
.perf-row {
  cursor: pointer;
}
.perf-row:hover,
.perf-row.open {
  background: var(--surface-2);
}
.num {
  text-align: right;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.num .sort {
  text-align: right;
}
.total {
  font-weight: 700;
}
.name {
  display: block;
  font-weight: 600;
}
.matric {
  font-size: 12.5px;
}
.badge.faint-badge {
  background: var(--surface-2);
  color: var(--faint);
}
.badge.success {
  background: var(--success-soft);
  color: var(--success);
}
.badge.fail {
  background: var(--danger-soft);
  color: var(--danger);
}
.detail td {
  background: var(--surface-2);
  padding: 12px 16px 16px;
}
.detail-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 14px;
}
.detail-grid > div {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 13.5px;
}
.d-label {
  font-size: 11.5px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--muted);
  font-weight: 600;
}
.mini-track {
  background: var(--surface);
}
.gap {
  margin: 12px 0 0;
}

@media (max-width: 720px) {
  .filters {
    grid-template-columns: 1fr 1fr;
  }
  .filters .input:first-child {
    grid-column: 1 / -1;
  }
}
</style>
