/**
 * Vercel serverless function — the student quiz.
 *
 * Everything that decides a mark happens here, server-side: which 30 questions
 * a student gets, the option order, the timer, and the marking. The answer key
 * (api/_quiz-bank.js) is only ever loaded by this function, never by the app.
 *
 * POST /api/quiz  { action, matric, answers? }
 *   status  → is the quiz open, and has this student taken it
 *   start   → begin (or resume) the student's attempt and return the questions
 *   save    → store answers picked so far (so nothing is lost on a refresh)
 *   submit  → mark the attempt and return the score
 *
 * Answers are sent as the position of the option on the student's screen
 * (0–3). Positions are mapped back to the bank on the server, so the payload
 * never reveals which option is correct.
 */
import { QUESTIONS } from './_quiz-bank.js'

const AFRIBASE_URL = String(process.env.AFRIBASE_URL || process.env.VITE_AFRIBASE_URL || '').replace(/\/+$/, '')
const AFRIBASE_ANON_KEY = process.env.AFRIBASE_ANON_KEY || process.env.VITE_AFRIBASE_ANON_KEY || ''

const QUESTION_COUNT = 30
const DEFAULT_MINUTES = 10
/** Extra seconds accepted after the deadline, to cover network delay on auto-submit. */
const GRACE_SECONDS = 30
/** Leaving the quiz page: the first time costs this many seconds, the second ends the quiz. */
const LEAVE_PENALTY_SECONDS = 120
const MAX_LEAVES = 2

const BY_ID = new Map(QUESTIONS.map((q) => [q.id, q]))

function json(res, status, payload) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(payload))
}

async function afribase(path, init = {}) {
  const response = await fetch(`${AFRIBASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: AFRIBASE_ANON_KEY,
      Authorization: `Bearer ${AFRIBASE_ANON_KEY}`,
      'Content-Type': 'application/json',
      ...(init.headers || {})
    }
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`AfriBase ${response.status}: ${detail}`)
  }
  return response.json().catch(() => null)
}

function readBody(req) {
  if (req.body && typeof req.body === 'object') return Promise.resolve(req.body)
  if (typeof req.body === 'string') {
    try {
      return Promise.resolve(JSON.parse(req.body))
    } catch {
      return Promise.resolve({})
    }
  }
  return new Promise((resolve) => {
    let data = ''
    req.on('data', (chunk) => (data += chunk))
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {})
      } catch {
        resolve({})
      }
    })
  })
}

function shuffle(list) {
  const copy = [...list]
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy
}

/** Questions as the student sees them: text and options in their shuffled order, no key. */
function publicQuestions(attempt) {
  return attempt.questions.map((entry, index) => {
    const q = BY_ID.get(entry.id)
    return {
      id: entry.id,
      number: index + 1,
      question: q.question,
      options: entry.order.map((original) => q.options[original])
    }
  })
}

/** Keeps only valid answers: a question in this attempt → a position 0–3. */
function cleanAnswers(attempt, incoming) {
  const allowed = new Set(attempt.questions.map((q) => String(q.id)))
  const clean = {}
  for (const [id, value] of Object.entries(incoming || {})) {
    const position = Number(value)
    if (allowed.has(String(id)) && Number.isInteger(position) && position >= 0 && position <= 3) {
      clean[id] = position
    }
  }
  return clean
}

function markAttempt(attempt, answers) {
  return attempt.questions.reduce((score, entry) => {
    const position = answers[String(entry.id)]
    // options[0] in the bank is the right answer.
    return position !== undefined && entry.order[position] === 0 ? score + 1 : score
  }, 0)
}

const isExpired = (attempt, now = Date.now()) =>
  now > new Date(attempt.deadline).getTime() + GRACE_SECONDS * 1000

async function finish(attempt, answers) {
  const score = markAttempt(attempt, answers)
  const rows = await afribase(`class_quiz_attempts?id=eq.${attempt.id}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ answers, score, submitted_at: new Date().toISOString() })
  })
  return rows?.[0] || { ...attempt, answers, score }
}

const doneReply = (attempt) => ({
  status: 'done',
  score: attempt.score,
  total: attempt.total || QUESTION_COUNT,
  submittedAt: attempt.submitted_at,
  endedForLeaving: (attempt.leave_count || 0) >= MAX_LEAVES
})

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed.' })
  if (!AFRIBASE_URL || !AFRIBASE_ANON_KEY) {
    return json(res, 500, { error: 'The database is not configured on the server yet.' })
  }

  const body = await readBody(req)
  const action = String(body.action || '')
  const matric = String(body.matric || '').trim().toUpperCase()
  if (!matric) return json(res, 400, { error: 'Enter your matric number.' })

  try {
    const [students, settingRows] = await Promise.all([
      afribase(
        `class_students?select=id,full_name,matric_number,has_paid,group_id,certificate_approved&matric_number=eq.${encodeURIComponent(matric)}`
      ),
      afribase('class_settings?select=key,value&key=in.(quiz_open,quiz_duration_minutes,quiz_cohort)')
    ])
    const student = students?.[0]
    if (!student) return json(res, 404, { error: 'That matric number is not on the class list.' })

    const settings = Object.fromEntries((settingRows || []).map((r) => [r.key, r.value]))
    // Which year the quiz is for: 'current' (this year, ND, the default) or 'last' (HND).
    const cohort = settings.quiz_cohort === 'last' ? 'last' : 'current'
    const isHnd = student.matric_number.toUpperCase().startsWith('HND')
    const inCohort = (cohort === 'last') === isHnd
    const notForYou = settings.quiz_open === 'true' && !inCohort
    const open = settings.quiz_open === 'true' && inCohort

    // Only students who have paid, and whose group project is marked complete,
    // may start. Students without a group (HND) use the certificate approval
    // switch instead, the same rule as the certificate.
    let groupDone = Boolean(student.certificate_approved)
    if (!groupDone && student.group_id) {
      const groups = await afribase(`class_groups?select=project_approved&id=eq.${student.group_id}`)
      groupDone = Boolean(groups?.[0]?.project_approved)
    }
    const blocked = !student.has_paid ? 'unpaid' : !groupDone ? 'group' : null
    const minutes = Number(settings.quiz_duration_minutes) > 0 ? Number(settings.quiz_duration_minutes) : DEFAULT_MINUTES

    let attempt = (await afribase(`class_quiz_attempts?student_id=eq.${student.id}`))?.[0] || null

    // An attempt left open past its deadline (closed tab, lost power) is marked
    // with whatever answers were saved.
    if (attempt && !attempt.submitted_at && isExpired(attempt)) {
      attempt = await finish(attempt, attempt.answers || {})
    }

    if (action === 'status') {
      return json(res, 200, {
        open,
        notForYou,
        blocked,
        minutes,
        questionCount: QUESTION_COUNT,
        attempt: attempt
          ? attempt.submitted_at
            ? doneReply(attempt)
            : { status: 'in_progress', deadline: attempt.deadline }
          : null
      })
    }

    if (action === 'start') {
      if (attempt?.submitted_at) return json(res, 200, doneReply(attempt))

      if (!attempt) {
        if (!open) return json(res, 200, { status: 'closed', notForYou })
        if (blocked) return json(res, 200, { status: 'blocked', blocked })
        const picked = shuffle(QUESTIONS).slice(0, QUESTION_COUNT)
        const now = Date.now()
        const row = {
          student_id: student.id,
          questions: picked.map((q) => ({ id: q.id, order: shuffle([0, 1, 2, 3]) })),
          answers: {},
          total: QUESTION_COUNT,
          started_at: new Date(now).toISOString(),
          deadline: new Date(now + minutes * 60 * 1000).toISOString()
        }
        try {
          attempt = (await afribase('class_quiz_attempts', {
            method: 'POST',
            headers: { Prefer: 'return=representation' },
            body: JSON.stringify(row)
          }))?.[0]
        } catch (error) {
          // Two tabs pressed Start together: the unique student_id lets one win.
          attempt = (await afribase(`class_quiz_attempts?student_id=eq.${student.id}`))?.[0]
          if (!attempt) throw error
        }
      }

      return json(res, 200, {
        status: 'in_progress',
        studentName: student.full_name,
        deadline: attempt.deadline,
        serverNow: new Date().toISOString(),
        questions: publicQuestions(attempt),
        answers: attempt.answers || {},
        leaveCount: attempt.leave_count || 0
      })
    }

    // The student left the quiz page (switched tab/app, minimised, refreshed).
    // First time: 2 minutes off their deadline. Second time: the quiz ends.
    if (action === 'leave') {
      if (!attempt) return json(res, 400, { error: 'You have not started the quiz.' })
      if (attempt.submitted_at) return json(res, 200, doneReply(attempt))

      const answers = { ...(attempt.answers || {}), ...cleanAnswers(attempt, body.answers) }
      const leaveCount = (attempt.leave_count || 0) + 1
      const deadline = new Date(new Date(attempt.deadline).getTime() - LEAVE_PENALTY_SECONDS * 1000)

      if (leaveCount >= MAX_LEAVES || deadline.getTime() <= Date.now()) {
        await afribase(`class_quiz_attempts?id=eq.${attempt.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ leave_count: leaveCount })
        })
        return json(res, 200, doneReply(await finish({ ...attempt, leave_count: leaveCount }, answers)))
      }

      await afribase(`class_quiz_attempts?id=eq.${attempt.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ answers, leave_count: leaveCount, deadline: deadline.toISOString() })
      })
      return json(res, 200, {
        status: 'in_progress',
        leaveCount,
        penaltySeconds: LEAVE_PENALTY_SECONDS,
        deadline: deadline.toISOString(),
        serverNow: new Date().toISOString()
      })
    }

    if (action === 'save' || action === 'submit') {
      if (!attempt) return json(res, 400, { error: 'You have not started the quiz.' })
      if (attempt.submitted_at) return json(res, 200, doneReply(attempt))

      const answers = { ...(attempt.answers || {}), ...cleanAnswers(attempt, body.answers) }

      if (action === 'save') {
        await afribase(`class_quiz_attempts?id=eq.${attempt.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ answers })
        })
        return json(res, 200, { status: 'in_progress', saved: Object.keys(answers).length })
      }

      return json(res, 200, doneReply(await finish(attempt, answers)))
    }

    return json(res, 400, { error: 'Unknown quiz action.' })
  } catch (error) {
    return json(res, 500, { error: error.message || 'Could not reach the quiz.' })
  }
}
