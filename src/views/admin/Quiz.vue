<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import BaseButton from '@/components/BaseButton.vue'
import ConfigNotice from '@/components/ConfigNotice.vue'
import ConfirmModal from '@/components/ConfirmModal.vue'
import StatCard from '@/components/StatCard.vue'
import {
  extendQuizAttempt,
  listGroups,
  listQuizAttempts,
  listSettings,
  listStudents,
  resetQuizAttempt,
  setSetting,
  updateStudent
} from '@/lib/api'
import { compareMatricNumbers, isLastYear } from '@/lib/departments'
import { QUIZ_DEFAULT_MINUTES, QUIZ_MAX, QUIZ_QUESTIONS } from '@/lib/grading'
import { toast } from '@/lib/toast'

const loading = ref(true)
const students = ref([])
const attempts = ref([])
const settings = ref({})
const minutes = ref(QUIZ_DEFAULT_MINUTES)
const toggling = ref(false)
const search = ref('')
const filter = ref('all') // all | done | in_progress | not_started
const confirmClear = ref(false)
const clearing = ref(false)
const resetTarget = ref(null)
const resetting = ref(false)
const extendTarget = ref(null)
const extendMinutes = ref(5)
const extending = ref(false)
let refreshTimer = null

const isOpen = computed(() => settings.value.quiz_open === 'true')

// Year picker, the same as the Attendance page. The year chosen here is the
// one shown below, and the one Start quiz opens the quiz for.
const COHORTS = {
  current: 'This year',
  last: 'Last year (HND)'
}
const YEAR_PHRASE = { current: 'this year', last: 'last year (HND)' }
const cohort = ref(null) // null until a year is picked | 'current' | 'last'
/** The year the running quiz is open for. */
const openCohort = computed(() => (settings.value.quiz_cohort === 'last' ? 'last' : 'current'))
const inCohort = (s) => cohort.value !== null && (cohort.value === 'last') === isLastYear(s.matric_number)
const yearCounts = computed(() => {
  const last = students.value.filter((s) => isLastYear(s.matric_number)).length
  return { current: students.value.length - last, last }
})
const cohortCount = computed(() => (cohort.value ? yearCounts.value[cohort.value] : 0))

function selectYear(value) {
  cohort.value = value
  search.value = ''
}

const groups = ref([])
/** Why a student can't start the quiz yet (same rule as the server), or null. */
function blockedReason(s) {
  if (!s.has_paid) return 'unpaid'
  const groupDone =
    s.certificate_approved || Boolean(groups.value.find((g) => g.id === s.group_id)?.project_approved)
  return groupDone ? null : 'group'
}
const BLOCKED_LABEL = { unpaid: 'Not paid', group: 'Group not complete' }

const attemptFor = (studentId) => attempts.value.find((a) => a.student_id === studentId) || null
function statusOf(attempt, student) {
  if (!attempt) return blockedReason(student) || 'not_started'
  if (attempt.submitted_at) return 'done'
  // Past the deadline but not yet marked: the server marks it on the next request.
  return new Date(attempt.deadline).getTime() < Date.now() ? 'expired' : 'in_progress'
}
const STATUS_LABEL = {
  done: 'Submitted',
  in_progress: 'Taking it now',
  expired: 'Time ran out',
  not_started: 'Not started',
  ...BLOCKED_LABEL
}

const rows = computed(() =>
  students.value
    .filter(inCohort)
    .map((s) => {
      const attempt = attemptFor(s.id)
      // A mark edited on the Performance page (quiz_override) replaces the
      // automatically marked score, so the results here stay in step.
      const override =
        s.quiz_override !== null && s.quiz_override !== undefined ? Number(s.quiz_override) : null
      const score = override !== null ? override : attempt?.submitted_at ? Number(attempt.score) || 0 : null
      return { student: s, attempt, status: statusOf(attempt, s), score }
    })
    .sort((a, b) => compareMatricNumbers(a.student.matric_number, b.student.matric_number))
)
const visibleRows = computed(() => {
  const q = search.value.trim().toLowerCase()
  return rows.value.filter((r) => {
    if (filter.value === 'done' && r.status !== 'done') return false
    if (filter.value === 'in_progress' && !['in_progress', 'expired'].includes(r.status)) return false
    if (filter.value === 'not_started' && r.status !== 'not_started') return false
    if (filter.value === 'blocked' && !BLOCKED_LABEL[r.status]) return false
    if (!q) return true
    return (
      r.student.full_name.toLowerCase().includes(q) ||
      r.student.matric_number.toLowerCase().includes(q)
    )
  })
})

const submitted = computed(() => rows.value.filter((r) => r.status === 'done'))
const inProgress = computed(() => rows.value.filter((r) => r.status === 'in_progress').length)
const blockedCount = computed(() => rows.value.filter((r) => BLOCKED_LABEL[r.status]).length)
const average = computed(() => {
  if (!submitted.value.length) return '—'
  const sum = submitted.value.reduce((t, r) => t + (Number(r.score) || 0), 0)
  return (sum / submitted.value.length).toFixed(1)
})

const time = (iso) =>
  iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—'

async function load(quiet = false) {
  try {
    const [s, a, st, g] = await Promise.all([listStudents(), listQuizAttempts(), listSettings(), listGroups()])
    students.value = s || []
    groups.value = g || []
    attempts.value = a || []
    settings.value = st || {}
    if (!quiet) {
      minutes.value = Number(st.quiz_duration_minutes) || QUIZ_DEFAULT_MINUTES
      // A running quiz opens on the year taking it.
      if (st.quiz_open === 'true') cohort.value = st.quiz_cohort === 'last' ? 'last' : 'current'
    }
  } catch (err) {
    if (!quiet) {
      toast.error(
        /class_quiz_attempts/.test(err.message)
          ? 'The quiz table is missing. Run db/quiz-and-grading.sql in the AfriBase SQL editor.'
          : err.message || 'Could not load the quiz.'
      )
    }
  } finally {
    loading.value = false
  }
}

async function saveMinutes() {
  const value = Math.round(Number(minutes.value))
  if (!Number.isFinite(value) || value < 1 || value > 180) {
    toast.error('Enter a duration between 1 and 180 minutes.')
    return false
  }
  await setSetting('quiz_duration_minutes', String(value))
  settings.value = { ...settings.value, quiz_duration_minutes: String(value) }
  return true
}

async function toggleQuiz() {
  toggling.value = true
  try {
    if (!isOpen.value) {
      if (!cohort.value) {
        toast.error('Choose a year first.')
        return
      }
      if (!(await saveMinutes())) return
      await setSetting('quiz_cohort', cohort.value)
      settings.value = { ...settings.value, quiz_cohort: cohort.value }
    }
    const next = isOpen.value ? 'false' : 'true'
    await setSetting('quiz_open', next)
    settings.value = { ...settings.value, quiz_open: next }
    toast.success(
      next === 'true'
        ? `Quiz started for ${YEAR_PHRASE[cohort.value]}. Those students can take it from the student portal (${minutes.value} minutes each).`
        : 'Quiz stopped. Students already taking it can still finish within their time.'
    )
  } catch (err) {
    toast.error(err.message || 'Could not change the quiz.')
  } finally {
    toggling.value = false
  }
}

async function onSaveMinutes() {
  try {
    if (await saveMinutes()) toast.success(`Each student now gets ${minutes.value} minutes.`)
  } catch (err) {
    toast.error(err.message || 'Could not save the duration.')
  }
}

async function confirmReset() {
  const target = resetTarget.value
  resetting.value = true
  try {
    const removed = await resetQuizAttempt(target.id)
    // If the delete was silently refused (a row was there but nothing came back),
    // say so instead of pretending it worked.
    if (Array.isArray(removed) && removed.length === 0) {
      throw new Error(
        'The database did not delete the attempt. Re-run db/quiz-and-grading.sql in the AfriBase SQL editor, then try again.'
      )
    }
    // A retake starts the student's quiz mark fresh, so drop any mark that was
    // set on the student — otherwise the old score would stick around.
    if (target.quiz_override !== null && target.quiz_override !== undefined) {
      await updateStudent(target.id, { quiz_override: null })
      target.quiz_override = null
    }
    attempts.value = attempts.value.filter((a) => a.student_id !== target.id)
    toast.success(`${target.full_name} can take the quiz again.`)
    resetTarget.value = null
  } catch (err) {
    toast.error(err.message || 'Could not reset the attempt.')
  } finally {
    resetting.value = false
  }
}

function openExtend(student) {
  extendMinutes.value = 5
  extendTarget.value = student
}

function closeExtend() {
  if (!extending.value) extendTarget.value = null
}

async function confirmExtend() {
  const target = extendTarget.value
  const mins = Math.round(Number(extendMinutes.value))
  if (!Number.isFinite(mins) || mins < 1 || mins > 180) {
    toast.error('Enter between 1 and 180 minutes.')
    return
  }
  extending.value = true
  try {
    const deadline = await extendQuizAttempt(target.id, mins)
    const attempt = attempts.value.find((a) => a.student_id === target.id)
    if (attempt) attempt.deadline = deadline
    toast.success(
      `Added ${mins} minute${mins === 1 ? '' : 's'} for ${target.full_name.split(' ')[0]}. They can carry on now.`
    )
    extendTarget.value = null
  } catch (err) {
    toast.error(err.message || 'Could not add time.')
  } finally {
    extending.value = false
  }
}

async function confirmClearAll() {
  clearing.value = true
  try {
    // Only this year's attempts; the other year's scores stay.
    const ids = new Set(rows.value.filter((r) => r.attempt).map((r) => r.student.id))
    await Promise.all([...ids].map((id) => resetQuizAttempt(id)))
    attempts.value = attempts.value.filter((a) => !ids.has(a.student_id))
    confirmClear.value = false
    toast.success(`Quiz attempts cleared for ${YEAR_PHRASE[cohort.value]}.`)
  } catch (err) {
    toast.error(err.message || 'Could not clear the attempts.')
  } finally {
    clearing.value = false
  }
}

onMounted(() => {
  load()
  // Keep results live while the quiz is running.
  refreshTimer = setInterval(() => load(true), 15000)
})
onBeforeUnmount(() => clearInterval(refreshTimer))
</script>

<template>
  <div class="stack page">
    <ConfigNotice />

    <section class="card control">
      <div class="control-text">
        <span class="badge" :class="isOpen ? 'success' : 'faint-badge'">
          {{ isOpen ? `Quiz is open · ${COHORTS[openCohort]}` : 'Quiz is closed' }}
        </span>
        <h3>Web Development quiz</h3>
        <p class="muted">
          Each student gets {{ QUIZ_QUESTIONS }} random questions from the 300-question bank, with the
          options shuffled. Only students who have paid and whose group project is marked complete can take it.
          They enter their matric number on the student portal, press
          <strong>Start quiz</strong>, and answer one question at a time. It's marked automatically when
          they submit or the time runs out. Leaving the quiz page once costs 2 minutes; leaving twice ends it.
          The quiz is worth {{ QUIZ_MAX }} marks (1 per question).
        </p>
      </div>
      <div class="control-actions">
        <label class="minutes">
          <span>Minutes per student</span>
          <span class="minutes-row">
            <input v-model="minutes" class="input" type="number" min="1" max="180" />
            <BaseButton size="sm" variant="secondary" @click="onSaveMinutes">Save</BaseButton>
          </span>
        </label>
        <BaseButton
          :variant="isOpen ? 'danger' : 'primary'"
          :loading="toggling"
          :disabled="!isOpen && !cohort"
          @click="toggleQuiz"
        >
          {{ isOpen ? 'Stop quiz' : cohort ? `Start quiz for ${YEAR_PHRASE[cohort]}` : 'Start quiz' }}
        </BaseButton>
      </div>
    </section>

    <section class="card choose">
      <div class="choose-head">
        <span class="step-label">Step 1 · Choose a year</span>
        <p v-if="!cohort" class="muted">Pick a year to start its quiz and see its results.</p>
        <p v-else class="muted">
          Showing <strong>{{ YEAR_PHRASE[cohort] }}</strong> ·
          {{ cohortCount }} student{{ cohortCount === 1 ? '' : 's' }}
          <template v-if="isOpen && cohort !== openCohort"> · the running quiz is for {{ YEAR_PHRASE[openCohort] }}</template>
        </p>
      </div>
      <div class="year-tabs" role="tablist">
        <button
          v-for="(label, key) in COHORTS"
          :key="key"
          type="button"
          class="year-tab"
          :class="{ active: cohort === key }"
          @click="selectYear(key)"
        >
          {{ key === 'last' ? 'Last year' : 'This year' }} ({{ yearCounts[key] }})
        </button>
      </div>
    </section>

    <p v-if="!loading && !cohort" class="muted pad-hint">Choose a year above to start the quiz.</p>

    <template v-else>
    <section class="stats">
      <StatCard label="Submitted" :value="submitted.length" accent="success" :hint="`of ${cohortCount} students`" />
      <StatCard label="Taking it now" :value="inProgress" accent="muted" hint="timer running" />
      <StatCard label="Can't take it yet" :value="blockedCount" accent="muted" hint="not paid or group not complete" />
      <StatCard label="Average score" :value="average" accent="muted" :hint="`out of ${QUIZ_MAX}`" />
    </section>

    <section class="card table-card">
      <div class="table-head">
        <h3>Results</h3>
        <div class="tools">
          <input v-model="search" class="input" placeholder="Search name or matric" />
          <select v-model="filter" class="input">
            <option value="all">All students</option>
            <option value="done">Submitted</option>
            <option value="in_progress">Taking it now</option>
            <option value="not_started">Not started</option>
            <option value="blocked">Can't take it yet</option>
          </select>
          <BaseButton size="sm" variant="ghost" :disabled="!rows.some((r) => r.attempt)" @click="confirmClear = true">
            Clear all attempts
          </BaseButton>
        </div>
      </div>

      <p v-if="loading" class="muted">Loading…</p>
      <p v-else-if="!visibleRows.length" class="muted">No students match.</p>
      <div v-else class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Student</th>
              <th>Status</th>
              <th class="num">Score</th>
              <th>Started</th>
              <th>Submitted</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in visibleRows" :key="row.student.id">
              <td>
                <span class="name">{{ row.student.full_name }}</span>
                <span class="faint matric">{{ row.student.matric_number }}</span>
              </td>
              <td>
                <span class="badge" :class="{
                  success: row.status === 'done',
                  brand: row.status === 'in_progress',
                  warn: row.status === 'expired' || Boolean(BLOCKED_LABEL[row.status]),
                  'faint-badge': row.status === 'not_started'
                }">{{ STATUS_LABEL[row.status] }}</span>
                <span v-if="row.attempt?.leave_count" class="left-note">
                  {{ row.attempt.leave_count >= 2 ? 'Ended: left the page twice' : 'Left the page once (−2 min)' }}
                </span>
              </td>
              <td class="num">
                <strong v-if="row.score !== null">{{ row.score }}</strong>
                <span v-else class="faint">—</span>
                <span class="faint">/{{ QUIZ_MAX }}</span>
              </td>
              <td>{{ time(row.attempt?.started_at) }}</td>
              <td>{{ time(row.attempt?.submitted_at) }}</td>
              <td class="actions">
                <div class="row-actions">
                  <BaseButton
                    v-if="row.attempt && !row.attempt.submitted_at"
                    size="sm"
                    variant="secondary"
                    @click="openExtend(row.student)"
                  >
                    Add time
                  </BaseButton>
                  <BaseButton
                    v-if="row.attempt"
                    size="sm"
                    variant="ghost"
                    @click="resetTarget = row.student"
                  >
                    Allow retake
                  </BaseButton>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
    </template>

    <ConfirmModal
      :open="Boolean(resetTarget)"
      title="Let this student retake the quiz?"
      :message="resetTarget ? `${resetTarget.full_name}'s current attempt and score will be deleted. They'll get a fresh set of questions.` : ''"
      confirm-label="Delete attempt"
      :loading="resetting"
      @confirm="confirmReset"
      @cancel="resetTarget = null"
    />
    <ConfirmModal
      :open="confirmClear"
      :title="`Clear quiz attempts for ${YEAR_PHRASE[cohort] || ''}?`"
      :message="`Quiz scores for ${YEAR_PHRASE[cohort] || ''} will be deleted and those students can take the quiz again. This can't be undone.`"
      confirm-label="Clear all"
      :loading="clearing"
      @confirm="confirmClearAll"
      @cancel="confirmClear = false"
    />

    <Teleport to="body">
      <div v-if="extendTarget" class="overlay" @click.self="closeExtend">
        <div class="dialog" role="dialog" aria-modal="true" aria-label="Add time">
          <h3 class="dlg-title">Add time for {{ extendTarget.full_name.split(' ')[0] }}?</h3>
          <p class="dlg-msg">
            This adds to the student's current quiz timer so they can finish. Their clock keeps running.
          </p>
          <label class="dlg-field">
            <span>Minutes to add</span>
            <input v-model="extendMinutes" class="input" type="number" min="1" max="180" />
          </label>
          <div class="dlg-actions">
            <BaseButton variant="ghost" :disabled="extending" @click="closeExtend">Cancel</BaseButton>
            <BaseButton variant="primary" :loading="extending" @click="confirmExtend">Add time</BaseButton>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.page {
  gap: 20px;
}
.control {
  padding: 22px;
  display: flex;
  gap: 24px;
  align-items: flex-end;
  justify-content: space-between;
  flex-wrap: wrap;
}
.control-text {
  flex: 1 1 380px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}
.control-text h3 {
  font-size: 18px;
}
.control-text p {
  margin: 0;
  font-size: 14px;
  line-height: 1.5;
}
.control-actions {
  display: flex;
  align-items: flex-end;
  gap: 14px;
  flex-wrap: wrap;
}
.minutes {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
}
.minutes-row {
  display: flex;
  gap: 6px;
}
.minutes input {
  width: 84px;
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
.step-label {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--faint);
}
.pad-hint {
  padding: 18px 2px;
  font-size: 14px;
  margin: 0;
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
  border-radius: var(--radius-sm);
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  color: var(--muted);
  cursor: pointer;
  white-space: nowrap;
}
.year-tab.active {
  background: var(--brand, #2563eb);
  color: #fff;
}
.stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 16px;
}
.table-card {
  padding: 20px 22px;
}
.table-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}
.tools {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.tools .input {
  width: auto;
  min-width: 180px;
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
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--muted);
  font-weight: 600;
  padding: 8px 10px;
  border-bottom: 1px solid var(--border);
}
td {
  padding: 10px;
  border-bottom: 1px solid var(--border);
  vertical-align: middle;
}
.num {
  text-align: right;
  white-space: nowrap;
}
.name {
  display: block;
  font-weight: 600;
}
.matric {
  font-size: 12.5px;
}
.actions {
  text-align: right;
}
.badge.faint-badge {
  background: var(--surface-2);
  color: var(--faint);
}
.badge.success {
  background: var(--success-soft);
  color: var(--success);
}
.left-note {
  display: block;
  margin-top: 4px;
  font-size: 12px;
  color: var(--warning);
}
.badge.warn {
  background: var(--warning-soft);
  color: var(--warning);
}
.row-actions {
  display: flex;
  gap: 6px;
  justify-content: flex-end;
  flex-wrap: wrap;
}
.overlay {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: rgba(18, 20, 31, 0.45);
  backdrop-filter: blur(2px);
}
.dialog {
  width: 100%;
  max-width: 380px;
  padding: 22px;
  border-radius: var(--radius-lg);
  background: var(--surface);
  box-shadow: var(--shadow-lg);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.dlg-title {
  font-size: 17px;
}
.dlg-msg {
  margin: 0;
  font-size: 14px;
  color: var(--muted);
}
.dlg-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
}
.dlg-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 6px;
}
</style>
