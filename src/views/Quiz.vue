<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import BaseButton from '@/components/BaseButton.vue'
import ConfirmModal from '@/components/ConfirmModal.vue'
import Logo from '@/components/Logo.vue'
import { QUIZ_MAX } from '@/lib/grading'
import { quizStatus, reportLeftQuiz, saveQuizAnswers, startQuiz, submitQuiz } from '@/lib/quiz'
import { toast } from '@/lib/toast'

const route = useRoute()
const matric = String(route.params.matric || '').toUpperCase()

const state = ref('loading') // loading | error | closed | blocked | ready | in_progress | done
// Opened from a direct link (not the portal's Start button): ask before starting.
const confirmStartOpen = ref(false)
const quizInfo = ref(null)
const notForYou = ref(false)
const blocked = ref(null) // 'unpaid' | 'group' when the student may not start yet
const error = ref('')
const studentName = ref('')
const questions = ref([])
const answers = ref({})
const result = ref(null)
const submitting = ref(false)
// One question at a time: the student must answer before moving on, and
// can't go back once they press Next.
const current = ref(0)
// Leaving the page: first time a warning + 2 minutes off, second time it ends.
const leaveCount = ref(0)
const warningOpen = ref(false)
const penaltyMinutes = ref(2)
let reportingLeave = false
// True when we come back to an attempt that already has answers (a refresh or
// reconnect), so we can reassure the student nothing was lost.
const resumed = ref(false)

// Timer: the server owns the deadline; we only correct for clock differences.
const deadline = ref(0)
const clockOffset = ref(0)
const now = ref(Date.now())
let ticker = null
let saveTimer = null
let autoSubmitted = false

const LETTERS = ['A', 'B', 'C', 'D']
const draftKey = `aapoly-quiz-${matric}`

const secondsLeft = computed(() =>
  Math.max(0, Math.floor((deadline.value - (now.value + clockOffset.value)) / 1000))
)
const timeLabel = computed(() => {
  const s = secondsLeft.value
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
})
const question = computed(() => questions.value[current.value] || null)
const isLast = computed(() => current.value === questions.value.length - 1)
const currentAnswered = computed(() => question.value && answers.value[question.value.id] !== undefined)
const progress = computed(() =>
  questions.value.length ? ((current.value + (currentAnswered.value ? 1 : 0)) / questions.value.length) * 100 : 0
)

function readDraft() {
  try {
    return JSON.parse(localStorage.getItem(draftKey) || '{}')
  } catch {
    return {}
  }
}
function writeDraft() {
  try {
    localStorage.setItem(draftKey, JSON.stringify(answers.value))
  } catch {
    /* private mode — the server copy is enough */
  }
}
function clearDraft() {
  try {
    localStorage.removeItem(draftKey)
  } catch {
    /* ignore */
  }
}

function showResult(data) {
  result.value = data
  state.value = 'done'
  clearDraft()
  stopTimers()
}

function stopTimers() {
  clearInterval(ticker)
  clearTimeout(saveTimer)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  for (const type of BLOCKED_EVENTS) document.removeEventListener(type, blockCopying, true)
}

// No copying questions out or pasting answers in while the quiz is running.
const BLOCKED_EVENTS = ['copy', 'cut', 'paste', 'contextmenu', 'selectstart', 'dragstart']
let lastCopyToast = 0
function blockCopying(event) {
  if (state.value !== 'in_progress') return
  event.preventDefault()
  if (['copy', 'cut', 'paste'].includes(event.type) && Date.now() - lastCopyToast > 3000) {
    lastCopyToast = Date.now()
    toast.info('Copy and paste are turned off during the quiz.')
  }
}

function applyDeadline(data) {
  deadline.value = new Date(data.deadline).getTime()
  clockOffset.value = new Date(data.serverNow).getTime() - Date.now()
}

/** Hiding the page (other tab/app, minimise, refresh) counts as leaving. */
async function onVisibilityChange() {
  if (!document.hidden || state.value !== 'in_progress' || submitting.value || reportingLeave) return
  reportingLeave = true
  try {
    const data = await reportLeftQuiz(matric, answers.value)
    if (data.status === 'done') {
      showResult(data)
      return
    }
    leaveCount.value = data.leaveCount
    penaltyMinutes.value = Math.round((data.penaltySeconds || 120) / 60)
    applyDeadline(data)
    warningOpen.value = true
  } catch {
    /* offline: the server still enforces the deadline */
  } finally {
    reportingLeave = false
  }
}

async function load(confirmed = false) {
  state.value = 'loading'
  confirmStartOpen.value = false
  try {
    if (!confirmed && route.query.start !== '1') {
      const info = await quizStatus(matric)
      quizInfo.value = info
      if (!info.attempt && info.open && info.blocked) {
        blocked.value = info.blocked
        state.value = 'blocked'
        return
      }
      if (!info.attempt && info.open) {
        state.value = 'ready'
        confirmStartOpen.value = true
        return
      }
    }
    const data = await startQuiz(matric)
    if (data.status === 'done') return showResult(data)
    if (data.status === 'closed') {
      notForYou.value = Boolean(data.notForYou)
      state.value = 'closed'
      return
    }
    if (data.status === 'blocked') {
      blocked.value = data.blocked
      state.value = 'blocked'
      return
    }
    studentName.value = data.studentName
    questions.value = data.questions
    answers.value = { ...data.answers, ...readDraft() }
    resumed.value = Object.keys(answers.value).length > 0
    leaveCount.value = data.leaveCount || 0
    applyDeadline(data)
    // Resume on the first question not answered yet.
    const firstOpen = questions.value.findIndex((q) => answers.value[q.id] === undefined)
    current.value = firstOpen === -1 ? questions.value.length - 1 : firstOpen
    state.value = 'in_progress'
    document.addEventListener('visibilitychange', onVisibilityChange)
    for (const type of BLOCKED_EVENTS) document.addEventListener(type, blockCopying, true)
    ticker = setInterval(() => {
      now.value = Date.now()
      if (secondsLeft.value === 0 && !autoSubmitted) {
        autoSubmitted = true
        toast.info("Time's up — submitting your answers.")
        submit()
      }
    }, 500)
  } catch (err) {
    error.value = err.message
    state.value = 'error'
  }
}

function choose(questionId, position) {
  if (state.value !== 'in_progress' || submitting.value) return
  if (questionId !== question.value?.id) return // only the current question can be answered
  answers.value = { ...answers.value, [questionId]: position }
  writeDraft()
  // Save to the server shortly after the student stops clicking.
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveQuizAnswers(matric, answers.value).catch(() => {
      /* kept locally and sent again on submit */
    })
  }, 1200)
}

function next() {
  if (!currentAnswered.value) return
  if (isLast.value) {
    submit()
    return
  }
  clearTimeout(saveTimer)
  saveQuizAnswers(matric, answers.value).catch(() => {})
  current.value += 1
  window.scrollTo({ top: 0 })
}

async function submit() {
  if (submitting.value) return
  submitting.value = true
  clearTimeout(saveTimer)
  try {
    showResult(await submitQuiz(matric, answers.value))
  } catch (err) {
    toast.error(err.message || 'Could not submit. Check your connection and try again.')
    autoSubmitted = false
  } finally {
    submitting.value = false
  }
}

onMounted(load)
onBeforeUnmount(stopTimers)
</script>

<template>
  <div class="page">
    <header class="nav">
      <div class="wrap nav-inner">
        <RouterLink class="brand" to="/"><Logo /></RouterLink>
        <RouterLink class="back-link" to="/student">← Student portal</RouterLink>
      </div>
    </header>

    <main class="wrap main">
      <div v-if="state === 'loading'" class="card state">Loading quiz…</div>

      <div v-else-if="state === 'error'" class="card state">
        <h3>Can't open the quiz</h3>
        <p class="muted">{{ error }}</p>
        <BaseButton variant="secondary" size="sm" @click="load">Try again</BaseButton>
      </div>

      <div v-else-if="state === 'ready'" class="card state">
        <h3>Ready when you are</h3>
        <p class="muted">The timer starts as soon as you press Start quiz.</p>
        <BaseButton @click="confirmStartOpen = true">Start quiz</BaseButton>
      </div>

      <div v-else-if="state === 'closed'" class="card state">
        <template v-if="notForYou">
          <h3>This quiz isn't for your set</h3>
          <p class="muted">The quiz running now is for another set of students. Your lecturer will open yours.</p>
        </template>
        <template v-else>
          <h3>The quiz hasn't started yet</h3>
          <p class="muted">Wait for your lecturer to start the quiz, then try again.</p>
        </template>
        <BaseButton variant="secondary" size="sm" @click="load">Check again</BaseButton>
      </div>

      <div v-else-if="state === 'blocked'" class="card state">
        <template v-if="blocked === 'unpaid'">
          <h3>Your payment hasn't been received</h3>
          <p class="muted">Only students whose payment has been received can take the quiz. Contact your lecturer if you've paid.</p>
        </template>
        <template v-else>
          <h3>Your group's project isn't complete yet</h3>
          <p class="muted">You can take the quiz once your lecturer marks your group's project as complete.</p>
        </template>
        <BaseButton variant="secondary" size="sm" @click="load()">Check again</BaseButton>
      </div>

      <div v-else-if="state === 'done'" class="card state result">
        <span class="badge success">Submitted</span>
        <h3>Your quiz score</h3>
        <p class="big-score">
          {{ result.score }}<small>/{{ result.total || QUIZ_MAX }}</small>
        </p>
        <p v-if="result.endedForLeaving" class="muted ended">
          Your quiz was ended because you left the quiz page twice.
        </p>
        <p class="muted">This counts towards your final grade. You can only take the quiz once.</p>
        <RouterLink class="back-link" to="/student">← Back to student portal</RouterLink>
      </div>

      <template v-else>
        <div v-if="resumed" class="resume-note card">
          <span>
            You're back — nothing was lost. The clock kept running while you were away, so you have
            <strong>{{ timeLabel }}</strong> left.
          </span>
          <button type="button" class="link" @click="resumed = false">Dismiss</button>
        </div>

        <div class="quiz-bar card">
          <div class="who">
            <strong>{{ studentName }}</strong>
            <span class="faint">{{ matric }}</span>
          </div>
          <div class="progress faint">Question {{ current + 1 }} of {{ questions.length }}</div>
          <div class="timer" :class="{ low: secondsLeft <= 60 }" aria-live="polite">{{ timeLabel }}</div>
          <div class="bar" aria-hidden="true"><span :style="{ width: `${progress}%` }" /></div>
        </div>

        <p class="rule faint">
          Answer each question to move on — you can't go back. Stay on this page: leaving it once
          takes {{ penaltyMinutes }} minutes off your time, leaving twice ends your quiz.
        </p>

        <article v-if="question" :key="question.id" class="card question">
          <p class="q-text"><span class="q-num">{{ current + 1 }}.</span> {{ question.question }}</p>
          <div class="options" role="radiogroup" :aria-label="`Question ${current + 1}`">
            <button
              v-for="(option, i) in question.options"
              :key="i"
              type="button"
              role="radio"
              class="option"
              :class="{ picked: answers[question.id] === i }"
              :aria-checked="answers[question.id] === i"
              @click="choose(question.id, i)"
            >
              <span class="letter">{{ LETTERS[i] }}</span>
              <span class="option-text">{{ option }}</span>
            </button>
          </div>
          <div class="end">
            <span v-if="!currentAnswered" class="faint hint">Pick an answer to continue</span>
            <BaseButton :disabled="!currentAnswered" :loading="submitting" @click="next">
              {{ isLast ? 'Submit quiz' : 'Next question →' }}
            </BaseButton>
          </div>
        </article>
      </template>
    </main>

    <ConfirmModal
      :open="warningOpen"
      title="You left the quiz page"
      :message="`${penaltyMinutes} minutes have been taken off your time. If you leave this page again, your quiz will end and be marked with the answers you've given so far.`"
      confirm-label="I understand"
      cancel-label="Back to quiz"
      variant="primary"
      @confirm="warningOpen = false"
      @cancel="warningOpen = false"
    />
    <ConfirmModal
      :open="confirmStartOpen"
      title="Do you want to start the quiz?"
      :message="quizInfo ? `You'll get ${quizInfo.questionCount} questions and ${quizInfo.minutes} minutes, starting as soon as you press Start. Answer one question at a time — you can't go back. Copy and paste are off, and leaving the quiz page once costs 2 minutes; leaving twice ends your quiz. You can only take it once.` : ''"
      confirm-label="Start quiz"
      cancel-label="Not yet"
      variant="primary"
      @confirm="load(true)"
      @cancel="confirmStartOpen = false"
    />
  </div>
</template>

<style scoped>
.page {
  min-height: 100vh;
}
.wrap {
  max-width: 820px;
  margin: 0 auto;
  padding: 0 16px;
}
.nav {
  border-bottom: 1px solid var(--border);
  background: var(--surface);
}
.nav-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 64px;
}
.brand {
  text-decoration: none;
  color: inherit;
}
.back-link {
  color: var(--brand);
  text-decoration: none;
  font-weight: 600;
  font-size: 14px;
}
.main {
  padding-top: 24px;
  padding-bottom: 48px;
}
.card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
}
.state {
  padding: 32px 24px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}
.state h3 {
  margin: 0;
}
.state p {
  margin: 0;
}
.big-score {
  font-family: var(--font-heading);
  font-size: 56px;
  font-weight: 700;
  color: var(--brand);
  line-height: 1;
}
.big-score small {
  font-size: 22px;
  color: var(--muted);
}

.resume-note {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  margin-bottom: 8px;
  font-size: 13.5px;
  line-height: 1.45;
  background: var(--brand-soft);
  border-color: var(--brand);
}
.resume-note .link {
  flex: none;
  border: 0;
  background: none;
  padding: 0;
  font: inherit;
  font-weight: 600;
  color: var(--brand);
  cursor: pointer;
}

.quiz-bar {
  position: sticky;
  top: 8px;
  z-index: 5;
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 12px 16px;
  box-shadow: var(--shadow);
}
.who {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}
.who strong {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.who .faint {
  font-size: 12.5px;
}
.progress {
  font-size: 13.5px;
  white-space: nowrap;
}
.timer {
  font-family: var(--font-heading);
  font-size: 22px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: var(--text);
  min-width: 70px;
  text-align: center;
}
.timer.low {
  color: var(--danger);
}

.quiz-bar {
  flex-wrap: wrap;
}
.bar {
  flex-basis: 100%;
  height: 6px;
  border-radius: 999px;
  background: var(--surface-2);
  overflow: hidden;
}
.bar span {
  display: block;
  height: 100%;
  background: var(--brand);
  transition: width 0.25s ease;
}
.rule {
  font-size: 13px;
  margin: 12px 2px;
  line-height: 1.5;
}
.ended {
  color: var(--danger);
}
.question {
  padding: 22px;
}
/* Questions and options can't be highlighted for copying. */
.question,
.quiz-bar {
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
}
.q-text {
  font-size: 17px;
}
.q-text {
  margin: 0 0 12px;
  font-weight: 600;
  line-height: 1.45;
}
.q-num {
  color: var(--brand);
}
.options {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.option {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface);
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.12s ease, background 0.12s ease;
}
.option:hover {
  border-color: var(--border-strong);
}
.option.picked {
  border-color: var(--brand);
  background: var(--brand-soft);
}
.letter {
  flex: none;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font-size: 12px;
  font-weight: 700;
  background: var(--surface-2);
  color: var(--muted);
}
.option.picked .letter {
  background: var(--brand);
  color: #fff;
}
.option-text {
  word-break: break-word;
}
.end {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 12px;
  margin-top: 18px;
}
.hint {
  font-size: 13px;
}

@media (max-width: 640px) {
  .options {
    grid-template-columns: 1fr;
  }
  .quiz-bar {
    flex-wrap: wrap;
    gap: 8px 12px;
  }
  .who {
    flex-basis: 100%;
  }
  .options {
    grid-template-columns: 1fr;
  }
  .progress {
    flex: 1;
  }
}
</style>
