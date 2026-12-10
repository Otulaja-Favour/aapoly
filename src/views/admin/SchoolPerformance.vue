<script setup>
import { computed, onMounted, ref } from 'vue'
import BaseButton from '@/components/BaseButton.vue'
import ConfigNotice from '@/components/ConfigNotice.vue'
import StatCard from '@/components/StatCard.vue'
import {
  listAttendance,
  listQuizAttempts,
  listSessionAttendance,
  listStudents,
  logActivity,
  updateStudent
} from '@/lib/api'
import { compareMatricNumbers, departmentCode, isLastYear } from '@/lib/departments'
import {
  ATTENDANCE_MAX,
  attendanceSummary,
  effectiveMarks,
  finalGrade,
  PASS_MARK,
  PROJECT_MAX,
  PROJECT_PARTS,
  projectMark,
  QUIZ_MAX,
  TOTAL_MAX,
  TOTAL_SESSIONS
} from '@/lib/grading'
import { useAuthStore } from '@/stores/auth'
import { toast } from '@/lib/toast'
import { downloadXlsx } from '@/lib/xlsx'

// Read-only screen for the "school" role: student performance, who has paid and
// who has not, and certificate status. The only thing they can change is the
// presentation score (the four project parts). Every action is written to the
// activity log so the admin can review exactly what they did.
const auth = useAuthStore()

const loading = ref(true)
const students = ref([])
const weekly = ref([])
const sessions = ref([])
const attempts = ref([])

const search = ref('')
const cohort = ref('all') // all | current | last
const department = ref('all')
const payFilter = ref('all') // all | paid | unpaid
const outcome = ref('all') // all | passed | failed | incomplete
const sortKey = ref('total')
const sortDir = ref('desc')
const expanded = ref(null)

/** Records what the school account did. Admin views are not logged. */
function log(action, detail = null) {
  const u = auth.user
  if (!u || u.role !== 'school') return
  logActivity({ user_id: u.id || null, user_name: u.name, role: 'school', action, detail })
}

async function load() {
  loading.value = true
  try {
    const [s, w] = await Promise.all([listStudents(), listAttendance()])
    students.value = s || []
    weekly.value = w || []
    // Tables added by later migrations: keep the page usable until they exist.
    sessions.value = (await listSessionAttendance().catch(() => [])) || []
    attempts.value = (await listQuizAttempts().catch(() => [])) || []
    log('Viewed performance', `${students.value.length} students`)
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
    const marks = effectiveMarks(student, att, attemptBy.get(student.id))
    const grade = finalGrade(marks)
    return {
      student,
      dept: isLastYear(student.matric_number) ? 'HND' : departmentCode(student.matric_number),
      sessionsPresent: att.sessionsPresent,
      ...marks,
      ...grade
    }
  })
})

// ---- Presentation score (the only editable field) ----
const editing = ref(null) // student id
const editForm = ref({})
const savingEdit = ref(false)

function startEdit(record) {
  editing.value = record.student.id
  editForm.value = Object.fromEntries(
    PROJECT_PARTS.map((p) => [p.key, record.student[p.key] ?? ''])
  )
}

const asMark = (raw) => (raw === '' || raw === null || raw === undefined ? null : Math.round(Number(raw)))

async function savePresentation(record) {
  const fields = {}
  for (const p of PROJECT_PARTS) {
    const value = asMark(editForm.value[p.key])
    if (value !== null && (!Number.isFinite(value) || value < 0 || value > p.max)) {
      toast.error(`${p.label} must be between 0 and ${p.max}.`)
      return
    }
    fields[p.key] = value
  }
  fields.project_score = projectMark(fields)

  savingEdit.value = true
  try {
    await updateStudent(record.student.id, fields)
    Object.assign(record.student, fields)
    editing.value = null
    log(
      'Set presentation score',
      `${record.student.full_name} (${record.student.matric_number}): ${PROJECT_PARTS.map(
        (p) => `${p.label} ${fields[p.key] ?? '—'}`
      ).join(', ')} → ${fields.project_score ?? 0}/${PROJECT_MAX}`
    )
    toast.success(`Presentation score saved for ${record.student.full_name}.`)
  } catch (err) {
    toast.error(err.message || 'Could not save the presentation score.')
  } finally {
    savingEdit.value = false
  }
}

/** Live presentation total in the edit form. */
const editTotal = computed(() =>
  PROJECT_PARTS.reduce((sum, p) => sum + (Number(asMark(editForm.value[p.key])) || 0), 0)
)

const departments = computed(() => [...new Set(records.value.map((r) => r.dept).filter(Boolean))].sort())

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase()
  return records.value.filter((r) => {
    const last = isLastYear(r.student.matric_number)
    if (cohort.value === 'current' && last) return false
    if (cohort.value === 'last' && !last) return false
    if (department.value !== 'all' && r.dept !== department.value) return false
    if (payFilter.value === 'paid' && !r.student.has_paid) return false
    if (payFilter.value === 'unpaid' && r.student.has_paid) return false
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

const paidCount = computed(() => filtered.value.filter((r) => r.student.has_paid).length)
const unpaid = computed(() => filtered.value.filter((r) => !r.student.has_paid))
const certReleased = computed(() => filtered.value.filter((r) => r.student.certificate_approved).length)

const components = computed(() => [
  { label: 'Attendance', max: ATTENDANCE_MAX, avg: avg(filtered.value.map((r) => r.attendance)) },
  { label: 'Quiz', max: QUIZ_MAX, avg: avg(filtered.value.map((r) => r.quiz)) },
  { label: 'Project', max: PROJECT_MAX, avg: avg(filtered.value.map((r) => r.project)) }
])

const missing = computed(() => ({
  attendance: filtered.value.filter((r) => r.attendance === null).length,
  quiz: filtered.value.filter((r) => r.quiz === null).length,
  project: filtered.value.filter((r) => r.project === null).length
}))

const pct = (value, max) => (value === null ? 0 : Math.round((value / max) * 100))

const FILTER_LABELS = {
  cohort: { all: 'All years', current: 'This year (ND)', last: 'Last year (HND)' },
  pay: { all: 'All fees', paid: 'Paid', unpaid: 'Unpaid' },
  outcome: { all: 'All results', passed: 'Passed', failed: 'Failed', incomplete: 'Marks missing' }
}

/** Downloads the current view as a spreadsheet: a student sheet and a summary. */
function exportSpreadsheet() {
  const today = new Date()
  const stamp = today.toISOString().slice(0, 10)
  const filters = [
    FILTER_LABELS.cohort[cohort.value],
    department.value === 'all' ? 'All departments' : department.value,
    FILTER_LABELS.pay[payFilter.value],
    FILTER_LABELS.outcome[outcome.value],
    search.value.trim() ? `search "${search.value.trim()}"` : ''
  ].filter(Boolean).join(' · ')

  const header = [
    'S/N', 'Matric number', 'Full name', 'Department', 'Fees', 'Certificate',
    'Sessions attended', `Attendance (/${ATTENDANCE_MAX})`, `Quiz (/${QUIZ_MAX})`,
    ...PROJECT_PARTS.map((p) => `${p.label} (/${p.max})`),
    `Project (/${PROJECT_MAX})`, `Total (/${TOTAL_MAX})`, 'Result', 'Notes'
  ].map((v) => ({ v, s: 'header' }))
  header.height = 32

  const mark = (value) => ({ v: value ?? '' })
  const rows = sorted.value.map((r, i) => {
    const notes = []
    if (r.complete && !r.passed) notes.push(`Needs ${PASS_MARK - r.total} more to pass`)
    return [
      i + 1,
      r.student.matric_number,
      r.student.full_name,
      r.dept,
      r.student.has_paid ? 'Paid' : 'Unpaid',
      r.student.certificate_approved ? 'Released' : 'Pending',
      `${r.sessionsPresent}/${TOTAL_SESSIONS}`,
      mark(r.attendance),
      mark(r.quiz),
      ...PROJECT_PARTS.map((p) => mark(r.student[p.key])),
      mark(r.project),
      { v: r.total, s: 'bold' },
      r.complete ? { v: r.passed ? 'Pass' : 'Fail', s: r.passed ? 'pass' : 'fail' } : { v: 'Incomplete', s: 'muted' },
      notes.join('; ')
    ]
  })

  const studentSheet = {
    name: 'Students',
    rows: [
      [{ v: 'AAPOLY MSQ — Student performance', s: 'title' }],
      [{ v: `Exported ${today.toLocaleString()} · ${filters} · Attendance ${ATTENDANCE_MAX} + Quiz ${QUIZ_MAX} + Project ${PROJECT_MAX} = ${TOTAL_MAX}, pass mark ${PASS_MARK}.`, s: 'subtitle' }],
      [],
      header,
      ...rows
    ],
    columns: [
      { width: 6 }, { width: 20 }, { width: 34 }, { width: 12 }, { width: 9 }, { width: 12 },
      { width: 11 }, { width: 13 }, { width: 11 },
      ...PROJECT_PARTS.map(() => ({ width: 13 })),
      { width: 12 }, { width: 11 }, { width: 12 }, { width: 46 }
    ],
    freezeRow: 4,
    headerRow: 4,
    autoFilter: true
  }

  const label = (v) => ({ v, s: 'bold' })
  const round = (n) => (n === null ? '' : Math.round(n * 10) / 10)
  const summarySheet = {
    name: 'Summary',
    rows: [
      [{ v: 'Summary', s: 'title' }],
      [{ v: filters, s: 'subtitle' }],
      [],
      [{ v: 'Overview', s: 'header' }, { v: '', s: 'header' }],
      [label('Students'), filtered.value.length],
      [label('Fully graded'), complete.value.length],
      [label('Passed'), passed.value.length],
      [label('Failed'), complete.value.length - passed.value.length],
      [label('Pass rate (%)'), passRate.value ?? ''],
      [label(`Average total (/${TOTAL_MAX})`), round(avg(complete.value.map((r) => r.total)))],
      [],
      [{ v: 'Fees & certificates', s: 'header' }, { v: 'Count', s: 'header' }],
      [label('Fees paid'), paidCount.value],
      [label('Fees unpaid'), unpaid.value.length],
      [label('Certificates released'), certReleased.value],
      [label('Certificates pending'), filtered.value.length - certReleased.value],
      [],
      [{ v: 'Average mark', s: 'header' }, { v: 'Average', s: 'header' }, { v: 'Out of', s: 'header' }],
      ...components.value.map((c) => [label(c.label), round(c.avg), c.max]),
      ...PROJECT_PARTS.map((p) => [label(`  ${p.label}`), round(avg(filtered.value.map((r) => (r.student[p.key] ?? null)))), p.max]),
      [],
      [{ v: 'Still to grade', s: 'header' }, { v: 'Count', s: 'header' }],
      [label('Attendance not recorded'), missing.value.attendance],
      [label('Quiz not taken'), missing.value.quiz],
      [label('Project not scored'), missing.value.project]
    ],
    columns: [{ width: 32 }, { width: 18 }, { width: 10 }]
  }

  downloadXlsx(`aapoly-performance-${stamp}.xlsx`, [studentSheet, summarySheet])
  log('Downloaded spreadsheet', filters)
  toast.success('Spreadsheet downloaded.')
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
          10 each). A student passes with {{ PASS_MARK }} or more once all three are in. You can view
          and download this sheet, and enter the presentation score — everything else is read-only.
        </p>
      </div>
      <div class="intro-actions">
        <BaseButton size="sm" variant="secondary" :loading="loading" @click="load">Refresh</BaseButton>
        <BaseButton size="sm" :disabled="!sorted.length" @click="exportSpreadsheet">Download spreadsheet</BaseButton>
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
      <select v-model="payFilter" class="input">
        <option value="all">All fees</option>
        <option value="paid">Paid</option>
        <option value="unpaid">Unpaid</option>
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
      <StatCard label="Fees paid" :value="paidCount" accent="success" :hint="`${unpaid.length} still unpaid`" />
      <StatCard label="Pass rate" :value="passRate === null ? '—' : `${passRate}%`" accent="muted" :hint="`${passed.length} of ${complete.length} graded`" />
      <StatCard label="Average total" :value="fmt(avg(complete.map((r) => r.total)))" accent="muted" :hint="`out of ${TOTAL_MAX}`" />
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
      </article>

      <article class="card panel">
        <h4>Fees &amp; certificates</h4>
        <ul class="missing">
          <li><span>Fees paid</span><strong>{{ paidCount }}</strong></li>
          <li><span>Fees unpaid</span><strong>{{ unpaid.length }}</strong></li>
          <li><span>Certificates released</span><strong>{{ certReleased }}</strong></li>
          <li><span>Certificates pending</span><strong>{{ filtered.length - certReleased }}</strong></li>
        </ul>
        <h4 class="sub">Unpaid students</h4>
        <p v-if="!unpaid.length" class="muted small">Everyone in this view has paid.</p>
        <ul v-else class="chips">
          <li v-for="r in unpaid" :key="r.student.id">{{ r.student.full_name }}</li>
        </ul>
      </article>

      <article class="card panel">
        <h4>Still to grade</h4>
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
              <th>Fees</th>
              <th>Certificate</th>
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
                <td>
                  <span class="badge" :class="r.student.has_paid ? 'success' : 'fail'">{{ r.student.has_paid ? 'Paid' : 'Unpaid' }}</span>
                </td>
                <td>
                  <span class="badge" :class="r.student.certificate_approved ? 'success' : 'faint-badge'">{{ r.student.certificate_approved ? 'Released' : 'Pending' }}</span>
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
                <td colspan="8">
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

                  <div v-if="editing !== r.student.id" class="edit-bar">
                    <BaseButton size="sm" variant="secondary" @click.stop="startEdit(r)">Add presentation score</BaseButton>
                  </div>

                  <form v-else class="edit-form" @click.stop @submit.prevent="savePresentation(r)">
                    <label v-for="f in PROJECT_PARTS" :key="f.key" class="edit-field">
                      <span>{{ f.label }} <small class="faint">/{{ f.max }}</small></span>
                      <input v-model="editForm[f.key]" class="input" type="number" min="0" :max="f.max" placeholder="—" />
                    </label>
                    <div class="edit-actions">
                      <span class="edit-total">Presentation <strong>{{ editTotal }}</strong><span class="faint">/{{ PROJECT_MAX }}</span></span>
                      <BaseButton size="sm" variant="ghost" type="button" @click="editing = null">Cancel</BaseButton>
                      <BaseButton size="sm" type="submit" :loading="savingEdit">Save score</BaseButton>
                    </div>
                  </form>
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
  grid-template-columns: 2fr repeat(4, 1fr);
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

.missing {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 14px;
}
.missing li {
  display: flex;
  justify-content: space-between;
  gap: 10px;
}
.chips {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  max-height: 132px;
  overflow: auto;
}
.chips li {
  font-size: 12.5px;
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--danger-soft);
  color: var(--danger);
  white-space: nowrap;
}

.table-card {
  padding: 8px 12px;
}
.table-wrap {
  overflow: auto;
  max-height: 62vh;
}
table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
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
/* Keep the header and the name column in view while scrolling the marks. */
thead th {
  position: sticky;
  top: 0;
  z-index: 2;
  background: var(--surface);
}
.perf-row td:first-child,
thead th:first-child {
  position: sticky;
  left: 0;
  z-index: 3;
  background: var(--surface);
}
.perf-row:hover td,
.perf-row.open td {
  background: var(--surface-2);
}
.perf-row {
  cursor: pointer;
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
.badge.success {
  background: var(--success-soft);
  color: var(--success);
}
.badge.fail {
  background: var(--danger-soft);
  color: var(--danger);
}
.badge.faint-badge {
  background: var(--surface-2);
  color: var(--faint);
}
.detail td {
  background: var(--surface-2);
  padding: 12px 16px 16px;
  position: static;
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
.edit-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-top: 14px;
}
.edit-form {
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px solid var(--border);
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(130px, 1fr));
  gap: 12px;
  cursor: default;
}
.edit-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 13px;
  font-weight: 600;
}
.edit-field small {
  font-weight: 400;
}
.edit-actions {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}
.edit-total {
  margin-right: auto;
  font-size: 14px;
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
