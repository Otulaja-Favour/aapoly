/**
 * Talks to the /api/quiz serverless function. The browser never sees the
 * answer key: it only gets question text and option text, and sends back the
 * position of the option the student picked.
 */
async function callQuiz(action, matric, extra = {}) {
  const response = await fetch('/api/quiz', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, matric, ...extra }),
    // Lets the "left the page" report finish even if the tab is closing.
    keepalive: action === 'leave'
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error || 'Could not reach the quiz.')
  return data
}

export const quizStatus = (matric) => callQuiz('status', matric)
export const startQuiz = (matric) => callQuiz('start', matric)
export const saveQuizAnswers = (matric, answers) => callQuiz('save', matric, { answers })
export const submitQuiz = (matric, answers) => callQuiz('submit', matric, { answers })
export const reportLeftQuiz = (matric, answers) => callQuiz('leave', matric, { answers })
