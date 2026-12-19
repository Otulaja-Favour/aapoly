<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import BaseButton from '@/components/BaseButton.vue'
import ConfigNotice from '@/components/ConfigNotice.vue'
import ConfirmModal from '@/components/ConfirmModal.vue'
import Logo from '@/components/Logo.vue'
import PoweredBy from '@/components/PoweredBy.vue'
import {
  findStudentByMatric,
  listAttendance,
  listGroups,
  listProjects,
  listSessionAttendance,
  listSettings,
  listStudents
} from '@/lib/api'
import { isLastYear } from '@/lib/departments'
import {
  ATTENDANCE_MAX,
  attendancePassed,
  attendanceSummary as summariseAttendance,
  finalGrade,
  PASS_MARK,
  PROJECT_MAX,
  PROJECT_PARTS,
  projectMark,
  QUIZ_MAX,
  TOTAL_MAX,
  TOTAL_SESSIONS,
  WEEKS as WEEK_COUNT
} from '@/lib/grading'
import { quizStatus } from '@/lib/quiz'
import { isPaystackConfigured, makeReference, payWithPaystack, verifyPayment } from '@/lib/paystack'
import { toast } from '@/lib/toast'

const matric = ref('')
const loading = ref(false)
const searched = ref(false)

// ND matric:  FH-XXX-25-0001      → groups [2, 3, 2, 4]
// HND matric: HND24-01-04-0001    → groups [5, 2, 2, 4]
const ND_GROUPS = [2, 3, 2, 4]
const HND_GROUPS = [5, 2, 2, 4]

/** Uppercases the input and inserts the hyphens as they type, for both shapes. */
function formatMatric(value) {
  const clean = String(value).toUpperCase().replace(/[^A-Z0-9]/g, '')
  const groups = clean.startsWith('HND') ? HND_GROUPS : ND_GROUPS
  const parts = []
  let index = 0
  for (const size of groups) {
    if (index >= clean.length) break
    parts.push(clean.slice(index, index + size))
    index += size
  }
  if (index < clean.length) parts.push(clean.slice(index))
  return parts.join('-')
}

async function onMatricInput(event) {
  const el = event.target
  const caret = el.selectionStart ?? el.value.length
  const typedBefore = (el.value.slice(0, caret).match(/[A-Za-z0-9]/g) || []).length
  const formatted = formatMatric(el.value)

  matric.value = formatted
  await nextTick()

  if (el.value !== formatted) el.value = formatted

  let seen = 0
  let position = formatted.length
  for (let i = 0; i < formatted.length; i += 1) {
    if (seen === typedBefore) {
      position = i
      break
    }
    if (/[A-Z0-9]/.test(formatted[i])) seen += 1
  }
  el.setSelectionRange(position, position)
}

const student = ref(null)
const allGroups = ref([])
const allProjects = ref([])
const settings = ref({})
const attendance = ref([])
const sessionAttendance = ref([])

const payOpen = ref(false)
const payEmail = ref('')
const paying = ref(false)

const myGroup = computed(
  () => allGroups.value.find((g) => g.id === student.value?.group_id) || null
)
const teammates = computed(() => myGroup.value?.members || [])

// ---- Attendance / project score ----
const myAttendanceRows = computed(() =>
  attendance.value.filter((r) => r.student_id === student.value?.id)
)
const mySessionRows = computed(() =>
  sessionAttendance.value.filter((r) => r.student_id === student.value?.id)
)

/** Attendance mark, using the same rules as the admin sheet. */
const attendanceSummary = computed(() =>
  student.value ? summariseAttendance(mySessionRows.value, myAttendanceRows.value) : null
)

// ---- Quiz ----
// Status comes from /api/quiz so the score is the one the server marked.
const quiz = ref(null)
const quizError = ref('')
async function loadQuizStatus(matricNumber) {
  quizError.value = ''
  try {
    quiz.value = await quizStatus(matricNumber)
  } catch (err) {
    quiz.value = null
    quizError.value = err.message
  }
}
// The portal is a single page. If the quiz is started from another tab while
// this one sits idle, re-check when the student returns so the card shows the
// running quiz instead of a stale "Start quiz" button.
function refreshQuizOnReturn() {
  if (document.visibilityState === 'visible' && student.value) {
    loadQuizStatus(student.value.matric_number)
  }
}
onMounted(() => {
  document.addEventListener('visibilitychange', refreshQuizOnReturn)
  window.addEventListener('focus', refreshQuizOnReturn)
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', refreshQuizOnReturn)
  window.removeEventListener('focus', refreshQuizOnReturn)
})
// Starting the quiz starts the clock, so ask first. "Continue" skips the question.
const router = useRouter()
const confirmQuizOpen = ref(false)
function openQuiz(confirmed = false) {
  if (!quiz.value?.attempt && !confirmed) {
    confirmQuizOpen.value = true
    return
  }
  confirmQuizOpen.value = false
  router.push({
    name: 'quiz',
    params: { matric: student.value.matric_number },
    query: quiz.value?.attempt ? {} : { start: '1' }
  })
}

// A mark the admin edited on the Performance page replaces the calculated one.
const isSet = (v) => v !== null && v !== undefined
const quizScore = computed(() => {
  if (isSet(student.value?.quiz_override)) return Number(student.value.quiz_override)
  return quiz.value?.attempt?.status === 'done' ? quiz.value.attempt.score : null
})
const attendanceScore = computed(() => {
  if (isSet(student.value?.attendance_override)) return Number(student.value.attendance_override)
  return attendanceSummary.value?.recorded ? attendanceSummary.value.mark : null
})
const attendanceOk = computed(() => attendanceScore.value !== null && attendancePassed(attendanceScore.value))

const projectScore = computed(() => projectMark(student.value))
const grade = computed(() =>
  finalGrade({
    attendance: attendanceScore.value,
    quiz: quizScore.value,
    project: projectScore.value
  })
)
const hasScoreData = computed(
  () => attendanceScore.value !== null || quizScore.value !== null || projectScore.value !== null
)

// The result stays hidden until the admin has approved and released it (after the
// lecturer releases it). Until then the student only sees that it's being reviewed.
const resultReleased = computed(() => Boolean(student.value?.result_released))

// The certificate is ready only once the admin has explicitly released it for
// this student. Group project approval alone no longer unlocks the download.
const certificateReady = computed(() => Boolean(student.value?.certificate_approved))

// …and it can only be opened once the certificate fee has been paid.
const certificatePaid = computed(() => Boolean(student.value?.certificate_paid))
const certificateUnlocked = computed(() => certificateReady.value && certificatePaid.value)

// The fee is per cohort: HND (last year) or ND (this year).
const certificateFee = computed(() => {
  const key = isLastYear(student.value?.matric_number)
    ? 'certificate_fee_last'
    : 'certificate_fee_current'
  const amount = Number(settings.value[key])
  return Number.isFinite(amount) && amount > 0 ? amount : 0
})
const feeLabel = computed(() =>
  new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    maximumFractionDigits: 0
  }).format(certificateFee.value)
)

function openPay() {
  if (!isPaystackConfigured) {
    toast.error('Card payment is not set up yet. Please contact your lecturer.')
    return
  }
  if (!certificateFee.value) {
    toast.error('The certificate fee has not been set yet. Please contact your lecturer.')
    return
  }
  payOpen.value = true
}

async function refreshStudent() {
  const found = await findStudentByMatric(student.value.matric_number)
  if (found) student.value = found
}

async function startPayment() {
  const email = payEmail.value.trim()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    toast.error('Enter a valid email address for your receipt.')
    return
  }

  paying.value = true
  try {
    const reference = makeReference(student.value.matric_number)
    await payWithPaystack({
      email,
      amountNaira: certificateFee.value,
      reference,
      matricNumber: student.value.matric_number
    })
    // Only the server can confirm the money — never trust the popup alone.
    await verifyPayment({ reference, matricNumber: student.value.matric_number })
    await refreshStudent()
    payOpen.value = false
    payEmail.value = ''
    toast.success('Payment confirmed — your certificate is unlocked.')
  } catch (err) {
    if (err?.cancelled) toast.info('Payment cancelled.')
    else toast.error(err.message || 'Could not complete the payment.')
  } finally {
    paying.value = false
  }
}

async function lookup() {
  const query = matric.value.trim()
  if (!query) {
    toast.error('Enter your matric number first.')
    return
  }

  loading.value = true
  searched.value = false
  try {
    const [found, groups, students, projects, config, weekly] = await Promise.all([
      findStudentByMatric(query),
      listGroups(),
      listStudents(),
      listProjects(),
      listSettings(),
      listAttendance()
    ])

    student.value = found
    settings.value = config || {}
    if (found) loadQuizStatus(found.matric_number)
    allProjects.value = projects || []
    attendance.value = weekly || []
    // Session table is added by a later migration; keep the portal usable until then.
    try {
      sessionAttendance.value = (await listSessionAttendance()) || []
    } catch {
      sessionAttendance.value = []
    }
    allGroups.value = (groups || [])
      .map((group) => ({
        ...group,
        project: (projects || []).find((p) => p.id === group.project_id) || null,
        members: (students || []).filter((s) => s.group_id === group.id)
      }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
  } catch (err) {
    toast.error(err.message || 'Could not reach the server.')
  } finally {
    loading.value = false
    searched.value = true
  }
}

function reset() {
  matric.value = ''
  student.value = null
  allGroups.value = []
  allProjects.value = []
  settings.value = {}
  attendance.value = []
  sessionAttendance.value = []
  quiz.value = null
  payOpen.value = false
  searched.value = false
}
</script>

<template>
  <div class="page">
    <header class="nav">
      <div class="wrap nav-inner">
        <RouterLink class="brand" to="/">
          <Logo />
        </RouterLink>
        <RouterLink class="back" to="/" aria-label="Back home">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M19 12H5M12 19l-7-7 7-7" />
          </svg>
        </RouterLink>
      </div>
    </header>

    <main class="wrap main">
      <ConfigNotice />

      <div class="head">
        <h1>Student portal</h1>
        <p class="muted">
          Enter your matric number to find your group, and browse every project and group in the class.
        </p>
      </div>

      <form class="search card" @submit.prevent="lookup">
        <div class="field">
          <label for="matric">Matric number</label>
          <input
            id="matric"
            :value="matric"
            class="input"
            placeholder="e.g. FH-SWD-25-0001 or HND24-01-04-0001"
            autocomplete="off"
            spellcheck="false"
            @input="onMatricInput"
          />
        </div>
        <BaseButton type="submit" :loading="loading">See my group</BaseButton>
      </form>

      <Transition name="fade">
        <section v-if="searched && !student" class="empty card">
          <h3>No match found</h3>
          <p class="muted">
            We couldn't find <strong>{{ matric }}</strong> in the class list. Double-check the matric
            number with your lecturer.
          </p>
          <BaseButton variant="secondary" size="sm" @click="reset">Try again</BaseButton>
        </section>
      </Transition>

      <template v-if="student">
        <section v-if="myGroup" class="mine">
          <div class="mine-head">
            <span class="badge success">You're in</span>
            <h2>{{ myGroup.name }}</h2>
            <p class="muted">{{ student.full_name }} · {{ student.matric_number }}</p>
          </div>

          <div class="status-row">
            <span class="badge" :class="student.has_paid ? 'success' : 'warn'">
              {{ student.has_paid ? 'Payment received' : 'Payment pending' }}
            </span>
            <RouterLink
              v-if="certificateUnlocked"
              :to="{ name: 'certificate', params: { matric: student.matric_number } }"
              class="cert-btn"
              target="_blank"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <path d="M14 2v6h6M9 13h6M9 17h6" />
              </svg>
              Download my certificate
            </RouterLink>
            <button
              v-else-if="certificateReady && certificateFee"
              type="button"
              class="cert-btn"
              :disabled="paying"
              @click="openPay"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect x="2" y="5" width="20" height="14" rx="2" />
                <path d="M2 10h20" />
              </svg>
              Pay {{ feeLabel }} to unlock certificate
            </button>
            <span v-else-if="certificateReady" class="muted cert-note">
              Certificate fee not set yet — contact your lecturer.
            </span>
          </div>

          <div class="grid">
            <article class="card panel">
              <span class="badge brand">Your project</span>
              <h3>{{ myGroup.project ? myGroup.project.name : 'To be announced' }}</h3>
              <p v-if="myGroup.project" class="muted">{{ myGroup.project.description }}</p>
              <div v-if="myGroup.project" class="tags">
                <span v-if="myGroup.project.difficulty" class="badge">
                  {{ myGroup.project.difficulty }}
                </span>
                <span v-for="tag in myGroup.project.tags || []" :key="tag" class="badge">{{ tag }}</span>
              </div>
              <a
                v-if="myGroup.project"
                :href="`/downloads/${myGroup.project.slug}.zip`"
                class="download-btn"
                :download="`${myGroup.project.slug}.zip`"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" />
                </svg>
                Download project files
              </a>
            </article>

            <article class="card panel">
              <span class="badge">Your teammates ({{ teammates.length }})</span>
              <ul class="members">
                <li v-for="mate in teammates" :key="mate.id">
                  <span class="avatar">{{ mate.full_name.charAt(0).toUpperCase() }}</span>
                  <span class="who">
                    <span class="name">
                      {{ mate.full_name }}
                      <span v-if="mate.id === student.id" class="you">you</span>
                    </span>
                    <span class="faint matric">{{ mate.matric_number }}</span>
                  </span>
                <span class="badge payment-state" :class="mate.has_paid ? 'success' : 'warn'">
                  {{ mate.has_paid ? 'Paid' : 'Unpaid' }}
                </span>
                </li>
              </ul>
            </article>
          </div>
        </section>

        <section v-else class="empty card">
          <h3>Hi {{ student.full_name.split(' ')[0] }} 👋</h3>
          <p class="muted">
            You're on the class list, but your group hasn't been published yet. Meanwhile you can
            see all the projects below.
          </p>
          <div class="status-row">
            <span class="badge" :class="student.has_paid ? 'success' : 'warn'">
              {{ student.has_paid ? 'Payment received' : 'Payment pending' }}
            </span>
            <RouterLink
              v-if="certificateUnlocked"
              :to="{ name: 'certificate', params: { matric: student.matric_number } }"
              class="cert-btn"
              target="_blank"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <path d="M14 2v6h6M9 13h6M9 17h6" />
              </svg>
              Download my certificate
            </RouterLink>
            <button
              v-else-if="certificateReady && certificateFee"
              type="button"
              class="cert-btn"
              :disabled="paying"
              @click="openPay"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect x="2" y="5" width="20" height="14" rx="2" />
                <path d="M2 10h20" />
              </svg>
              Pay {{ feeLabel }} to unlock certificate
            </button>
            <span v-else-if="certificateReady" class="muted cert-note">
              Certificate fee not set yet — contact your lecturer.
            </span>
          </div>
        </section>

        <section v-if="quiz || quizError" class="card quiz-card">
          <div>
            <span class="badge brand">
              {{ quiz?.attempt?.status === 'in_progress' ? 'Quiz in progress' : 'Quiz' }}
            </span>
            <h3>Web Development quiz</h3>
            <p v-if="quizError" class="muted">{{ quizError }}</p>
            <p v-else-if="quiz.attempt?.status === 'done'" class="muted">
              You scored <strong>{{ quizScore }}/{{ QUIZ_MAX }}</strong>. The quiz can only be taken once.
            </p>
            <p v-else-if="quiz.attempt?.status === 'in_progress'" class="muted">
              Quiz in progress — you've started, so head back in before your time runs out.
            </p>
            <p v-else-if="quiz.open && quiz.blocked === 'unpaid'" class="muted">
              The quiz is open, but only students whose payment has been received can take it. Contact your lecturer if you've paid.
            </p>
            <p v-else-if="quiz.open && quiz.blocked === 'group'" class="muted">
              The quiz is open, but you can only take it once your group's project is marked complete by your lecturer.
            </p>
            <p v-else-if="quiz.open" class="muted">
              {{ quiz.questionCount }} questions · {{ quiz.minutes }} minutes · {{ QUIZ_MAX }} marks.
              The timer starts as soon as you press Start, and you can only take it once.
            </p>
            <p v-else-if="quiz.notForYou" class="muted">
              The quiz running now is for another set of students. Your lecturer will open yours.
            </p>
            <p v-else class="muted">The quiz hasn't been opened yet. Your lecturer will start it.</p>
          </div>
          <button
            v-if="!quizError && (quiz.attempt?.status === 'in_progress' || (quiz.open && !quiz.attempt && !quiz.blocked))"
            type="button"
            class="quiz-start"
            @click="openQuiz()"
          >
            {{ quiz.attempt ? 'Continue quiz' : 'Start quiz' }}
          </button>
          <span v-else-if="quiz?.attempt?.status === 'done'" class="quiz-done">{{ quizScore }}<small>/{{ QUIZ_MAX }}</small></span>
        </section>

        <section v-if="resultReleased && hasScoreData" class="card score-card">
          <div class="score-head">
            <div>
              <span class="badge brand">Your grade</span>
              <h3>Your score</h3>
            </div>
            <span v-if="!grade.complete" class="badge">In progress</span>
            <span v-else class="badge" :class="grade.passed ? 'success' : 'danger'">
              {{ grade.passed ? 'Passed' : 'Not passed' }}
            </span>
          </div>
          <div class="score-grid">
            <div class="score-cell">
              <span class="score-label">Attendance</span>
              <span class="score-value" :class="attendanceOk ? 'pass' : 'fail'">
                {{ attendanceScore ?? '—' }}<small>/{{ ATTENDANCE_MAX }}</small>
              </span>
              <span class="faint score-note">
                {{ attendanceSummary.sessionsPresent }}/{{ TOTAL_SESSIONS }} sessions ·
                {{ attendanceSummary.activeWeeks }}/{{ WEEK_COUNT }} active weeks
              </span>
            </div>
            <div class="score-cell">
              <span class="score-label">Quiz</span>
              <span class="score-value">
                {{ quizScore === null ? '—' : quizScore }}<small>/{{ QUIZ_MAX }}</small>
              </span>
              <span class="faint score-note">{{ quizScore === null ? 'Not taken yet' : 'Marked automatically' }}</span>
            </div>
            <div class="score-cell">
              <span class="score-label">Project</span>
              <span class="score-value">
                {{ projectScore === null ? '—' : projectScore }}<small>/{{ PROJECT_MAX }}</small>
              </span>
              <span class="faint score-note">
                <template v-if="projectScore === null">Not graded yet</template>
                <template v-else>
                  <span v-for="(part, i) in PROJECT_PARTS" :key="part.key">{{ i ? ' · ' : '' }}{{ part.label }} {{ student[part.key] ?? '—' }}</span>
                </template>
              </span>
            </div>
            <div class="score-cell">
              <span class="score-label">Total</span>
              <span class="score-value">{{ grade.total }}<small>/{{ TOTAL_MAX }}</small></span>
              <span class="faint score-note">Pass mark {{ PASS_MARK }}</span>
            </div>
          </div>
        </section>

        <section v-else-if="hasScoreData" class="card score-card">
          <div class="score-head">
            <div>
              <span class="badge brand">Your grade</span>
              <h3>Your result</h3>
            </div>
            <span class="badge">Awaiting release</span>
          </div>
          <p class="muted score-note">
            Your marks have been recorded and are being reviewed. They'll show here as soon as
            they're approved and released by the school.
          </p>
        </section>

        <section class="block">
          <div class="block-head">
            <h3>All groups</h3>
            <span class="muted">{{ allGroups.length }} group{{ allGroups.length === 1 ? '' : 's' }}</span>
          </div>
          <p v-if="!allGroups.length" class="muted">No groups have been published yet.</p>
          <div v-else class="group-grid">
            <article
              v-for="group in allGroups"
              :key="group.id"
              class="card group"
              :class="{ highlight: group.id === student.group_id, dim: myGroup && group.id !== myGroup.id }"
            >
              <div class="group-head">
                <h4>
                  {{ group.name }}
                  <span v-if="group.id === student.group_id" class="badge success">yours</span>
                </h4>
                <span class="badge brand">{{ group.project?.name || 'No project' }}</span>
              </div>
              <ul class="members">
                <li v-for="member in group.members" :key="member.id">
                  <span class="avatar">{{ member.full_name.charAt(0).toUpperCase() }}</span>
                  <span class="who">
                    <span class="name">{{ member.full_name }}</span>
                    <span class="faint matric">{{ member.matric_number }}</span>
                  </span>
                </li>
              </ul>
            </article>
          </div>
        </section>

        <section class="block">
          <div class="block-head">
            <h3>All projects</h3>
            <span class="muted">{{ allProjects.length }} available</span>
          </div>
          <p v-if="!allProjects.length" class="muted">No projects have been added yet.</p>
          <div v-else class="project-grid">
            <article
              v-for="project in allProjects"
              :key="project.id"
              class="card project"
              :class="{ highlight: myGroup && project.id === myGroup.project_id }"
            >
              <div class="project-head">
                <h4>{{ project.name }}</h4>
                <span v-if="myGroup && project.id === myGroup.project_id" class="badge success">
                  assigned to you
                </span>
              </div>
              <p class="muted">{{ project.description }}</p>
              <div class="tags">
                <span v-if="project.difficulty" class="badge">{{ project.difficulty }}</span>
                <span v-for="tag in project.tags || []" :key="tag" class="badge">{{ tag }}</span>
              </div>
            </article>
          </div>
        </section>
      </template>
    </main>

    <footer class="site-footer">
      <div class="wrap footer-inner">
        <span class="muted">AAPoly · student portal</span>
        <PoweredBy />
      </div>
    </footer>

    <Teleport to="body">
      <Transition name="fade">
        <div v-if="payOpen" class="pay-overlay" @click.self="paying || (payOpen = false)">
          <div class="pay-dialog" role="dialog" aria-modal="true" aria-label="Certificate payment">
            <h3>Unlock your certificate</h3>
            <p class="muted">
              Pay <strong>{{ feeLabel }}</strong> to download your certificate. A receipt is
              sent to the email you enter below.
            </p>
            <label class="pay-field">
              <span>Email for your receipt</span>
              <input
                v-model="payEmail"
                class="input"
                type="email"
                placeholder="you@example.com"
                autocomplete="email"
                @keyup.enter="startPayment"
              />
            </label>
            <div class="pay-actions">
              <BaseButton variant="ghost" :disabled="paying" @click="payOpen = false">
                Cancel
              </BaseButton>
              <BaseButton :loading="paying" @click="startPayment">
                Pay {{ feeLabel }}
              </BaseButton>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>
    <ConfirmModal
      :open="confirmQuizOpen"
      title="Do you want to start the quiz?"
      :message="quiz ? `You'll get ${quiz.questionCount} questions and ${quiz.minutes} minutes, starting as soon as you press Start. Answer one question at a time — you can't go back. Copy and paste are off, and leaving the quiz page once costs 2 minutes; leaving twice ends your quiz. You can only take it once.` : ''"
      confirm-label="Start quiz"
      cancel-label="Not yet"
      variant="primary"
      @confirm="openQuiz(true)"
      @cancel="confirmQuizOpen = false"
    />
  </div>
</template>

<style scoped>
.page {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
}

.wrap {
  width: 100%;
  max-width: 980px;
  margin: 0 auto;
  padding: 0 24px;
}

.nav {
  border-bottom: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.8);
  backdrop-filter: blur(8px);
}

.nav-inner {
  height: 64px;
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
}
.back {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: var(--radius);
  color: var(--muted);
  transition: background 0.15s ease, color 0.15s ease;
}
.back:hover {
  background: var(--surface-2);
  color: var(--text);
}

.main {
  flex: 1;
  padding-top: 40px;
  padding-bottom: 64px;
  display: flex;
  flex-direction: column;
  gap: 26px;
}

.site-footer {
  border-top: 1px solid var(--border);
  padding: 22px 0;
  font-size: 13.5px;
}

.footer-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.head h1 {
  font-size: 30px;
}
.head p {
  margin: 6px 0 0;
}

.search {
  padding: 20px;
  display: flex;
  align-items: flex-end;
  gap: 14px;
}
.search .field {
  flex: 1;
}

.empty {
  padding: 28px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  align-items: flex-start;
}
.empty p {
  margin: 0;
}

.mine {
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.mine-head h2 {
  font-size: 26px;
  margin-top: 10px;
}
.mine-head p {
  margin: 4px 0 0;
}

.status-row {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
}
.badge.warn {
  background: var(--warning-soft, #fff4e0);
  color: var(--warning, #b26a00);
}
.badge.success {
  background: var(--success-soft, #e3f7e8);
  color: var(--success, #1a7f37);
}
.badge.danger {
  background: var(--danger-soft, #fdecec);
  color: var(--danger, #e5484d);
}

.quiz-card {
  padding: 20px 22px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.quiz-card > div {
  flex: 1 1 320px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
}
.quiz-card h3 {
  margin: 0;
}
.quiz-card p {
  margin: 0;
  font-size: 14px;
}
.quiz-start {
  border: 0;
  font: inherit;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  padding: 11px 22px;
  border-radius: var(--radius);
  background: var(--brand);
  color: #fff;
  font-weight: 600;
  text-decoration: none;
}
.quiz-start:hover {
  background: var(--brand-strong);
}
.quiz-done {
  font-family: var(--font-heading);
  font-size: 32px;
  font-weight: 700;
  color: var(--brand);
}
.quiz-done small {
  font-size: 15px;
  color: var(--muted);
}
.score-card {
  padding: 22px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.score-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.score-head h3 {
  font-size: 20px;
  margin-top: 8px;
}
.score-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 14px;
}
@media (max-width: 900px) {
  .score-grid {
    grid-template-columns: repeat(2, 1fr);
  }
}
.score-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface-2);
}
.score-label {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.03em;
  text-transform: uppercase;
  color: var(--faint);
}
.score-value {
  font-family: var(--font-heading);
  font-size: 26px;
  font-weight: 700;
  line-height: 1.1;
}
.score-value small {
  font-size: 14px;
  color: var(--faint);
  font-weight: 600;
}
.score-value.pass {
  color: var(--success, #1a7f37);
}
.score-value.fail {
  color: var(--danger, #e5484d);
}
.score-note {
  font-size: 12px;
}
.cert-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 10px 18px;
  border-radius: var(--radius);
  background: var(--brand);
  color: var(--brand-contrast);
  font-weight: 600;
  font-size: 14px;
  text-decoration: none;
  border: 1px solid transparent;
  transition: background 0.15s ease;
}
.cert-btn:hover {
  background: var(--brand-strong);
}

.grid {
  display: grid;
  grid-template-columns: 1.15fr 1fr;
  gap: 20px;
  align-items: start;
}

.panel {
  padding: 22px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.panel h3 {
  font-size: 20px;
}
.panel p {
  margin: 0;
  font-size: 14.5px;
}

.tags {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.download-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  align-self: flex-start;
  margin-top: 4px;
  padding: 11px 18px;
  border-radius: var(--radius);
  background: var(--brand);
  color: var(--brand-contrast);
  font-weight: 600;
  font-size: 14.5px;
  cursor: pointer;
  border: 1px solid transparent;
  transition: background 0.15s ease;
}
.download-btn:hover {
  background: var(--brand-strong);
}

.block {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.block-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}
.block-head h3 {
  font-size: 19px;
}

.group-grid,
.project-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 16px;
}

.group,
.project {
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.group.highlight,
.project.highlight {
  border-color: var(--brand);
  box-shadow: 0 0 0 3px var(--brand-soft);
}

/* Other groups fade back so the student's own group stands out. */
.group.dim {
  opacity: 0.45;
  filter: grayscale(0.6);
  transition: opacity 0.15s ease, filter 0.15s ease;
}
.group.dim:hover {
  opacity: 1;
  filter: none;
}

.group-head,
.project-head {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.group-head h4,
.project-head h4 {
  font-size: 16px;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.project p {
  margin: 0;
  font-size: 14px;
}

.members {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}
.members li {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 0;
  border-bottom: 1px solid var(--border);
}
.members li:last-child {
  border-bottom: none;
}

.avatar {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  background: var(--brand-soft);
  color: var(--brand-strong);
  display: grid;
  place-items: center;
  font-weight: 700;
  font-family: var(--font-heading);
  font-size: 13px;
  flex: none;
}

.who {
  display: flex;
  flex-direction: column;
  line-height: 1.3;
  min-width: 0;
}
.name {
  font-weight: 600;
  font-size: 14px;
}
.matric {
  font-size: 12px;
}

.you {
  margin-left: 6px;
  padding: 1px 7px;
  border-radius: var(--radius-pill);
  background: var(--brand-soft);
  color: var(--brand-strong);
  font-size: 11px;
  font-weight: 700;
}
.payment-state {
  flex: none;
  margin-left: auto;
}

.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.25s ease, transform 0.25s ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
  transform: translateY(6px);
}

.cert-note {
  font-size: 13.5px;
}
.pay-overlay {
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
.pay-dialog {
  width: 100%;
  max-width: 420px;
  padding: 24px;
  border-radius: var(--radius-lg);
  background: var(--surface);
  box-shadow: var(--shadow-lg);
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.pay-dialog h3 {
  font-size: 19px;
}
.pay-dialog p {
  margin: 0;
  font-size: 14.5px;
}
.pay-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 13.5px;
  font-weight: 600;
}
.pay-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 4px;
}

@media (max-width: 720px) {
  .grid {
    grid-template-columns: 1fr;
  }
  .search {
    flex-direction: column;
    align-items: stretch;
  }
  .score-grid {
    grid-template-columns: 1fr;
  }
}
</style>
