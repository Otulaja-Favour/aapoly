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

// Read-only analysis screen for the "school" (lecturer-in-charge) role: student
// scores, grades, who has paid and who has not, certificates, and class stats.
// The only thing they can change is the presentation score (the four project
// parts). Every action is written to the activity log for the admin to review.
const auth = useAuthStore()

const loading = ref(true)
const students = ref([])
const weekly = ref([])
const sessions = ref([])
const attempts = ref([])

const tab = ref('overview') // overview | students | fees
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
const round = (v) => (v === null ? null : Math.round(v * 10) / 10)

const complete = computed(() => filtered.value.filter((r) => r.complete))
const passed = computed(() => complete.value.filter((r) => r.passed))
const failedCount = computed(() => complete.value.length - passed.value.length)
const incompleteCount = computed(() => filtered.value.length - complete.value.length)
const passRate = computed(() =>
  complete.value.length ? Math.round((passed.value.length / complete.value.length) * 100) : null
)

const paidCount = computed(() => filtered.value.filter((r) => r.student.has_paid).length)
const unpaid = computed(() => filtered.value.filter((r) => !r.student.has_paid))
const paidPct = computed(() =>
  filtered.value.length ? Math.round((paidCount.value / filtered.value.length) * 100) : 0
)
const certReleased = computed(() => filtered.value.filter((r) => r.student.certificate_approved).length)
const certPct = computed(() =>
  filtered.value.length ? Math.round((certReleased.value / filtered.value.length) * 100) : 0
)

const components = computed(() => [
  { label: 'Attendance', max: ATTENDANCE_MAX, avg: avg(filtered.value.map((r) => r.attendance)) },
  { label: 'Quiz', max: QUIZ_MAX, avg: avg(filtered.value.map((r) => r.quiz)) },
  { label: 'Project', max: PROJECT_MAX, avg: avg(filtered.value.map((r) => r.project)) }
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

/** Per-department summary: average total, pass rate and how many have paid. */
const deptBreakdown = computed(() => {
  const map = new Map()
  for (const r of filtered.value) {
    const key = r.dept || '—'
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(r)
  }
  return [...map.entries()]
    .map(([dept, rows]) => {
      const done = rows.filter((r) => r.complete)
      const pass = done.filter((r) => r.passed)
      return {
        dept,
        count: rows.length,
        avg: avg(done.map((r) => r.total)),
        passRate: done.length ? Math.round((pass.length / done.length) * 100) : null,
        paid: rows.filter((r) => r.student.has_paid).length
      }
    })
    .sort((a, b) => a.dept.localeCompare(b.dept))
})

const pct = (value, max) => (value === null || value === undefined ? 0 : Math.round((value / max) * 100))

const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'students', label: 'Students' },
  { key: 'fees', label: 'Fees & certificates' }
]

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
      [label('Failed'), failedCount.value],
      [label('Marks still missing'), incompleteCount.value],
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
      ...projectParts.value.map((p) => [label(`  ${p.label}`), round(p.avg), p.max]),
      [],
      [{ v: 'By department', s: 'header' }, { v: 'Students', s: 'header' }, { v: 'Avg total', s: 'header' }, { v: 'Pass rate (%)', s: 'header' }, { v: 'Paid', s: 'header' }],
      ...deptBreakdown.value.map((d) => [label(d.dept), d.count, round(d.avg), d.passRate ?? '', d.paid]),
      [],
      [{ v: 'Still to grade', s: 'header' }, { v: 'Count', s: 'header' }],
      [label('Attendance not recorded'), missing.value.attendance],
      [label('Quiz not taken'), missing.value.quiz],
      [label('Project not scored'), missing.value.project]
    ],
    columns: [{ width: 32 }, { width: 18 }, { width: 12 }, { width: 14 }, { width: 8 }]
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
          and download everything, and enter the presentation score — nothing else is editable.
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
      <StatCard label="Fees paid" :value="`${paidCount} · ${paidPct}%`" accent="success" :hint="`${unpaid.length} still unpaid`" />
      <StatCard label="Pass rate" :value="passRate === null ? '—' : `${passRate}%`" :hint="`${passed.length} of ${complete.length} graded`" />
      <StatCard label="Average total" :value="fmt(avg(complete.map((r) => r.total)))" accent="muted" :hint="`out of ${TOTAL_MAX}`" />
    </section>

    <nav class="tabs">
      <button
        v-for="t in TABS"
        :key="t.key"
        type="button"
        class="tab"
        :class="{ active: tab === t.key }"
        @click="tab = t.key"
      >
        {{ t.label }}
      </button>
    </nav>

    <p v-if="loading" class="muted">Loading…</p>

    <!-- Overview ------------------------------------------------------------- -->
    <template v-else-if="tab === 'overview'">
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
          <ul class="mini-stats">
            <li><span>Passed</span><strong class="ok">{{ passed.length }}</strong></li>
            <li><span>Failed</span><strong class="bad">{{ failedCount }}</strong></li>
            <li><span>Not fully graded</span><strong>{{ incompleteCount }}</strong></li>
          </ul>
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

      <section class="card panel">
        <h4>By department</h4>
        <p v-if="!deptBreakdown.length" class="muted small">No data in this view.</p>
        <div v-else class="dept-wrap">
          <table>
            <thead>
              <tr>
                <th>Department</th>
                <th class="num">Students</th>
                <th class="num">Average total</th>
                <th class="num">Pass rate</th>
                <th class="num">Paid</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="d in deptBreakdown" :key="d.dept">
                <td>{{ d.dept }}</td>
                <td class="num">{{ d.count }}</td>
                <td class="num">{{ fmt(d.avg) }}<small class="faint">/{{ TOTAL_MAX }}</small></td>
                <td class="num">{{ d.passRate === null ? '—' : `${d.passRate}%` }}</td>
                <td class="num">{{ d.paid }}<small class="faint">/{{ d.count }}</small></td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </template>

    <!-- Students ------------------------------------------------------------- -->
    <section v-else-if="tab === 'students'" class="card table-card">
      <p v-if="!sorted.length" class="muted">No students match these filters.</p>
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

    <!-- Fees & certificates -------------------------------------------------- -->
    <section v-else class="analysis">
      <article class="card panel">
        <h4>Fees</h4>
        <div class="gauge">
          <span class="gauge-track"><span class="gauge-fill success" :style="{ width: `${paidPct}%` }" /></span>
          <span class="gauge-label">{{ paidCount }} of {{ filtered.length }} paid · {{ paidPct }}%</span>
        </div>
        <ul class="missing">
          <li><span>Fees paid</span><strong class="ok">{{ paidCount }}</strong></li>
          <li><span>Fees unpaid</span><strong class="bad">{{ unpaid.length }}</strong></li>
        </ul>
        <h4 class="sub">Unpaid students</h4>
        <p v-if="!unpaid.length" class="muted small">Everyone in this view has paid.</p>
        <ul v-else class="chips">
          <li v-for="r in unpaid" :key="r.student.id">{{ r.student.full_name }}</li>
        </ul>
      </article>

      <article class="card panel">
        <h4>Certificates</h4>
        <div class="gauge">
          <span class="gauge-track"><span class="gauge-fill success" :style="{ width: `${certPct}%` }" /></span>
          <span class="gauge-label">{{ certReleased }} of {{ filtered.length }} released · {{ certPct }}%</span>
        </div>
        <ul class="missing">
          <li><span>Certificates released</span><strong class="ok">{{ certReleased }}</strong></li>
          <li><span>Certificates pending</span><strong>{{ filtered.length - certReleased }}</strong></li>
        </ul>
      </article>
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
.tabs {
  display: flex;
  gap: 4px;
  background: var(--surface-2);
  padding: 4px;
  border-radius: var(--radius);
  width: fit-content;
  max-width: 100%;
  overflow-x: auto;
}
.tab {
  border: 0;
  background: none;
  padding: 8px 16px;
  border-radius: var(--radius-sm);
  font: inherit;
  font-weight: 600;
  font-size: 14px;
  color: var(--muted);
  cursor: pointer;
  white-space: nowrap;
}
.tab.active {
  background: var(--surface);
  color: var(--brand-strong);
  box-shadow: var(--shadow-sm, 0 1px 2px rgba(0, 0, 0, 0.06));
}
.analysis {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 16px;
  align-items: start;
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
.mini-track,
.gauge-track {
  height: 8px;
  border-radius: 999px;
  background: var(--surface-2);
  overflow: hidden;
  display: block;
}
.bar-fill,
.mini-track > span,
.gauge-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--brand);
}
.bar-fill.alt,
.mini-track > span.alt {
  background: var(--success);
}
.gauge-fill.success {
  background: var(--success);
}
.bar-value {
  text-align: right;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.bar-value small,
.faint {
  color: var(--faint);
  font-weight: 400;
}

.histogram {
  display: flex;
  align-items: stretch;
  gap: 8px;
  height: 150px;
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
.mini-stats {
  list-style: none;
  margin: 14px 0 0;
  padding: 12px 0 0;
  border-top: 1px solid var(--border);
  display: flex;
  justify-content: space-between;
  gap: 10px;
  font-size: 13.5px;
}
.mini-stats strong {
  display: block;
  font-size: 16px;
}
.ok {
  color: var(--success);
}
.bad {
  color: var(--danger);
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

.gauge {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 14px;
}
.gauge-label {
  font-size: 13px;
  color: var(--muted);
}
.chips {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  max-height: 160px;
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

.dept-wrap {
  overflow-x: auto;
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
.num {
  text-align: right;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.num .sort {
  text-align: right;
}

.table-card {
  padding: 8px 12px;
}
.table-wrap {
  overflow: auto;
  max-height: 62vh;
}
/* Keep the header and the name column in view while scrolling the marks. */
.table-wrap thead th {
  position: sticky;
  top: 0;
  z-index: 2;
  background: var(--surface);
}
.table-wrap .perf-row td:first-child,
.table-wrap thead th:first-child {
  position: sticky;
  left: 0;
  z-index: 3;
  background: var(--surface);
}
.table-wrap .perf-row:hover td,
.table-wrap .perf-row.open td {
  background: var(--surface-2);
}
.perf-row {
  cursor: pointer;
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
