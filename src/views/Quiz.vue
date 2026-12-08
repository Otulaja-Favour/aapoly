<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import BaseButton from '@/components/BaseButton.vue'
import ConfirmModal from '@/components/ConfirmModal.vue'
import Logo from '@/components/Logo.vue'
import { QUIZ_MAX } from '@/lib/grading'
import { saveQuizAnswers, startQuiz, submitQuiz } from '@/lib/quiz'
import { toast } from '@/lib/toast'

const route = useRoute()
const matric = String(route.params.matric || '').toUpperCase()

const state = ref('loading') // loading | error | closed | in_progress | done
const error = ref('')
const studentName = ref('')
const questions = ref([])
const answers = ref({})
const result = ref(null)
const submitting = ref(false)
const confirmOpen = ref(false)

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
const answeredCount = computed(() => Object.keys(answers.value).length)
const unanswered = computed(() => questions.value.length - answeredCount.value)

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
}

async function load() {
  state.value = 'loading'
  try {
    const data = await startQuiz(matric)
    if (data.status === 'done') return showResult(data)
    if (data.status === 'closed') {
      state.value = 'closed'
      return
    }
    studentName.value = data.studentName
    questions.value = data.questions
    answers.value = { ...data.answers, ...readDraft() }
    deadline.value = new Date(data.deadline).getTime()
    clockOffset.value = new Date(data.serverNow).getTime() - Date.now()
    state.value = 'in_progress'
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

function askSubmit() {
  if (unanswered.value > 0) confirmOpen.value = true
  else submit()
}

async function submit() {
  confirmOpen.value = false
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

      <div v-else-if="state === 'closed'" class="card state">
        <h3>The quiz hasn't started yet</h3>
        <p class="muted">Wait for your lecturer to start the quiz, then try again.</p>
        <BaseButton variant="secondary" size="sm" @click="load">Check again</BaseButton>
      </div>

      <div v-else-if="state === 'done'" class="card state result">
        <span class="badge success">Submitted</span>
        <h3>Your quiz score</h3>
        <p class="big-score">
          {{ result.score }}<small>/{{ result.total || QUIZ_MAX }}</small>
        </p>
        <p class="muted">This counts towards your final grade. You can only take the quiz once.</p>
        <RouterLink class="back-link" to="/student">← Back to student portal</RouterLink>
      </div>

      <template v-else>
        <div class="quiz-bar card">
          <div class="who">
            <strong>{{ studentName }}</strong>
            <span class="faint">{{ matric }}</span>
          </div>
          <div class="progress faint">{{ answeredCount }}/{{ questions.length }} answered</div>
          <div class="timer" :class="{ low: secondsLeft <= 60 }" aria-live="polite">{{ timeLabel }}</div>
          <BaseButton size="sm" :loading="submitting" @click="askSubmit">Submit</BaseButton>
        </div>

        <ol class="questions">
          <li v-for="q in questions" :key="q.id" class="card question">
            <p class="q-text"><span class="q-num">{{ q.number }}.</span> {{ q.question }}</p>
            <div class="options" role="radiogroup" :aria-label="`Question ${q.number}`">
              <button
                v-for="(option, i) in q.options"
                :key="i"
                type="button"
                role="radio"
                class="option"
                :class="{ picked: answers[q.id] === i }"
                :aria-checked="answers[q.id] === i"
                @click="choose(q.id, i)"
              >
                <span class="letter">{{ LETTERS[i] }}</span>
                <span class="option-text">{{ option }}</span>
              </button>
            </div>
          </li>
        </ol>

        <div class="end">
          <BaseButton :loading="submitting" @click="askSubmit">Submit quiz</BaseButton>
        </div>
      </template>
    </main>

    <ConfirmModal
      :open="confirmOpen"
      title="Submit with unanswered questions?"
      :message="`You have ${unanswered} unanswered question${unanswered === 1 ? '' : 's'}. You can't change your answers after submitting.`"
      confirm-label="Submit anyway"
      cancel-label="Keep answering"
      variant="primary"
      :loading="submitting"
      @confirm="submit"
      @cancel="confirmOpen = false"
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

.questions {
  list-style: none;
  padding: 0;
  margin: 16px 0 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.question {
  padding: 18px;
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
  justify-content: flex-end;
  margin-top: 16px;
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
  .progress {
    flex: 1;
  }
}
</style>
