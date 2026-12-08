<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import BaseButton from '@/components/BaseButton.vue'
import ConfigNotice from '@/components/ConfigNotice.vue'
import ConfirmModal from '@/components/ConfirmModal.vue'
import StatCard from '@/components/StatCard.vue'
import {
  clearQuizAttempts,
  listQuizAttempts,
  listSettings,
  listStudents,
  resetQuizAttempt,
  setSetting
} from '@/lib/api'
import { compareMatricNumbers } from '@/lib/departments'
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
let refreshTimer = null

const isOpen = computed(() => settings.value.quiz_open === 'true')

const attemptFor = (studentId) => attempts.value.find((a) => a.student_id === studentId) || null
function statusOf(attempt) {
  if (!attempt) return 'not_started'
  if (attempt.submitted_at) return 'done'
  // Past the deadline but not yet marked: the server marks it on the next request.
  return new Date(attempt.deadline).getTime() < Date.now() ? 'expired' : 'in_progress'
}
const STATUS_LABEL = {
  done: 'Submitted',
  in_progress: 'Taking it now',
  expired: 'Time ran out',
  not_started: 'Not started'
}

const rows = computed(() =>
  students.value
    .map((s) => {
      const attempt = attemptFor(s.id)
      return { student: s, attempt, status: statusOf(attempt) }
    })
    .sort((a, b) => compareMatricNumbers(a.student.matric_number, b.student.matric_number))
)
const visibleRows = computed(() => {
  const q = search.value.trim().toLowerCase()
  return rows.value.filter((r) => {
    if (filter.value === 'done' && r.status !== 'done') return false
    if (filter.value === 'in_progress' && !['in_progress', 'expired'].includes(r.status)) return false
    if (filter.value === 'not_started' && r.status !== 'not_started') return false
    if (!q) return true
    return (
      r.student.full_name.toLowerCase().includes(q) ||
      r.student.matric_number.toLowerCase().includes(q)
    )
  })
})

const submitted = computed(() => rows.value.filter((r) => r.status === 'done'))
const inProgress = computed(() => rows.value.filter((r) => r.status === 'in_progress').length)
const average = computed(() => {
  if (!submitted.value.length) return '—'
  const sum = submitted.value.reduce((t, r) => t + (r.attempt.score || 0), 0)
  return (sum / submitted.value.length).toFixed(1)
})

const time = (iso) =>
  iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—'

async function load(quiet = false) {
  try {
    const [s, a, st] = await Promise.all([listStudents(), listQuizAttempts(), listSettings()])
    students.value = s || []
    attempts.value = a || []
    settings.value = st || {}
    if (!quiet) minutes.value = Number(st.quiz_duration_minutes) || QUIZ_DEFAULT_MINUTES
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
    if (!isOpen.value && !(await saveMinutes())) return
    const next = isOpen.value ? 'false' : 'true'
    await setSetting('quiz_open', next)
    settings.value = { ...settings.value, quiz_open: next }
    toast.success(
      next === 'true'
        ? `Quiz started. Students can now take it from the student portal (${minutes.value} minutes each).`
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
    await resetQuizAttempt(target.id)
    attempts.value = attempts.value.filter((a) => a.student_id !== target.id)
    toast.success(`${target.full_name} can take the quiz again.`)
    resetTarget.value = null
  } catch (err) {
    toast.error(err.message || 'Could not reset the attempt.')
  } finally {
    resetting.value = false
  }
}

async function confirmClearAll() {
  clearing.value = true
  try {
    await clearQuizAttempts()
    attempts.value = []
    confirmClear.value = false
    toast.success('All quiz attempts cleared.')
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
          {{ isOpen ? 'Quiz is open' : 'Quiz is closed' }}
        </span>
        <h3>Web Development quiz</h3>
        <p class="muted">
          Each student gets {{ QUIZ_QUESTIONS }} random questions from the 300-question bank, with the
          options shuffled. They enter their matric number on the student portal, press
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
        <BaseButton :variant="isOpen ? 'danger' : 'primary'" :loading="toggling" @click="toggleQuiz">
          {{ isOpen ? 'Stop quiz' : 'Start quiz' }}
        </BaseButton>
      </div>
    </section>

    <section class="stats">
      <StatCard label="Submitted" :value="submitted.length" accent="success" :hint="`of ${students.length} students`" />
      <StatCard label="Taking it now" :value="inProgress" accent="muted" hint="timer running" />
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
          </select>
          <BaseButton size="sm" variant="ghost" :disabled="!attempts.length" @click="confirmClear = true">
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
                  warn: row.status === 'expired',
                  'faint-badge': row.status === 'not_started'
                }">{{ STATUS_LABEL[row.status] }}</span>
                <span v-if="row.attempt?.leave_count" class="left-note">
                  {{ row.attempt.leave_count >= 2 ? 'Ended: left the page twice' : 'Left the page once (−2 min)' }}
                </span>
              </td>
              <td class="num">
                <strong v-if="row.status === 'done'">{{ row.attempt.score }}</strong>
                <span v-else class="faint">—</span>
                <span class="faint">/{{ QUIZ_MAX }}</span>
              </td>
              <td>{{ time(row.attempt?.started_at) }}</td>
              <td>{{ time(row.attempt?.submitted_at) }}</td>
              <td class="actions">
                <BaseButton
                  v-if="row.attempt"
                  size="sm"
                  variant="ghost"
                  @click="resetTarget = row.student"
                >
                  Allow retake
                </BaseButton>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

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
      title="Clear every quiz attempt?"
      message="All quiz scores will be deleted and every student can take the quiz again. This can't be undone."
      confirm-label="Clear all"
      :loading="clearing"
      @confirm="confirmClearAll"
      @cancel="confirmClear = false"
    />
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
</style>
