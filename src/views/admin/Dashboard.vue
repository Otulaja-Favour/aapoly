<script setup>
import { computed, onMounted, ref } from 'vue'
import ConfigNotice from '@/components/ConfigNotice.vue'
import StatCard from '@/components/StatCard.vue'
import {
  listGroups,
  listProjects,
  listSettings,
  listStudents,
  publishResults,
  setSetting,
  updateStudent
} from '@/lib/api'
import { PROJECTS } from '@/data/projects'
import { toast } from '@/lib/toast'

const loading = ref(true)
const students = ref([])
const groups = ref([])
const projects = ref([])
const settings = ref({})
const savingSig = ref(false)
const certDate = ref('17th December 2025')
const certProgram = ref(
  'Mandatory Skills Qualification (MSQ) Programme at Abraham Adesanya Polytechnic (AAPOLY), in partnership with the Ijebu Tech Community (ITC)'
)
// Certificate download fee per cohort, in whole Naira. Blank = not set (payment blocked).
const certFeeCurrent = ref('')
const certFeeLast = ref('')
// Title printed under the middle (third) signature on the certificate.
const thirdSigTitle = ref('')

const unassigned = computed(
  () => students.value.filter((s) => !s.group_id).length
)
const paidCount = computed(() => students.value.filter((s) => s.has_paid).length)
/** Students marked paid since midnight (local time) — today's approvals. */
const paidToday = computed(() => {
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  const since = start.getTime()
  return students.value.filter((s) => s.paid_at && new Date(s.paid_at).getTime() >= since).length
})
const certReady = computed(() => students.value.filter((s) => s.certificate_approved).length)
/** Results the lecturer has released that are waiting for admin approval. */
const releaseRequests = computed(() =>
  students.value.filter((s) => s.result_release_requested && !s.result_released)
)
const resultsReleased = computed(() => students.value.filter((s) => s.result_released).length)
const approving = ref(false)
const approvingId = ref(null)
const projectName = (id) => projects.value.find((p) => p.id === id)?.name || '—'
const groupSize = (id) => students.value.filter((s) => s.group_id === id).length

onMounted(async () => {
  try {
    const [s, g, p, st] = await Promise.all([
      listStudents(),
      listGroups(),
      listProjects(),
      listSettings()
    ])
    students.value = s || []
    groups.value = g || []
    projects.value = p || []
    settings.value = st || {}
    certDate.value = st.certificate_date || certDate.value
    certProgram.value = st.certificate_program || certProgram.value
    certFeeCurrent.value = st.certificate_fee_current || ''
    certFeeLast.value = st.certificate_fee_last || ''
    thirdSigTitle.value = st.signature_third_title || ''
  } catch (err) {
    toast.error(err.message || 'Could not load dashboard data.')
  } finally {
    loading.value = false
  }
})

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

async function uploadSignature(key, label, event) {
  const file = event.target.files?.[0]
  if (!file) return
  if (!file.type.startsWith('image/')) {
    toast.error('Please upload an image file (PNG with transparent background works best).')
    return
  }
  savingSig.value = true
  try {
    const dataUrl = await fileToDataUrl(file)
    await setSetting(key, dataUrl)
    settings.value = { ...settings.value, [key]: dataUrl }
    toast.success(`${label} signature uploaded.`)
  } catch (err) {
    toast.error(err.message || 'Could not upload signature.')
  } finally {
    savingSig.value = false
    event.target.value = ''
  }
}

async function saveCertSettings() {
  const current = Number(certFeeCurrent.value)
  const last = Number(certFeeLast.value)
  if (!Number.isFinite(current) || current <= 0) {
    toast.error('Enter a certificate fee for this year (in Naira).')
    return
  }
  if (!Number.isFinite(last) || last <= 0) {
    toast.error('Enter a certificate fee for last year (in Naira).')
    return
  }

  const fees = {
    certificate_fee_current: String(Math.round(current)),
    certificate_fee_last: String(Math.round(last))
  }
  try {
    await Promise.all([
      setSetting('certificate_date', certDate.value),
      setSetting('certificate_program', certProgram.value),
      setSetting('certificate_fee_current', fees.certificate_fee_current),
      setSetting('certificate_fee_last', fees.certificate_fee_last),
      setSetting('signature_third_title', thirdSigTitle.value.trim())
    ])
    settings.value = {
      ...settings.value,
      certificate_date: certDate.value,
      certificate_program: certProgram.value,
      signature_third_title: thirdSigTitle.value.trim(),
      ...fees
    }
    toast.success('Certificate settings saved.')
  } catch (err) {
    toast.error(err.message || 'Could not save certificate settings.')
  }
}

/** Approves the lecturer's release → the result becomes visible to the student. */
async function approveResult(student) {
  approvingId.value = student.id
  try {
    await updateStudent(student.id, { result_released: true, result_release_requested: false })
    student.result_released = true
    student.result_release_requested = false
    toast.success(`Result released for ${student.full_name}.`)
  } catch (err) {
    toast.error(err.message || 'Could not release the result.')
  } finally {
    approvingId.value = null
  }
}

async function approveAllResults() {
  if (!releaseRequests.value.length) return
  approving.value = true
  const targets = releaseRequests.value
  try {
    await publishResults(targets.map((s) => s.id))
    for (const s of targets) {
      s.result_released = true
      s.result_release_requested = false
    }
    toast.success(`${targets.length} result${targets.length === 1 ? '' : 's'} released to students.`)
  } catch (err) {
    toast.error(err.message || 'Could not release the results.')
  } finally {
    approving.value = false
  }
}
</script>

<template>
  <div class="stack page">
    <ConfigNotice />

    <section class="stats">
      <StatCard label="Students" :value="students.length" hint="uploaded to the class" />
      <StatCard label="Paid" :value="paidCount" accent="success" hint="students who paid" />
      <StatCard label="Paid today" :value="paidToday" accent="success" hint="approvals made today" />
      <StatCard label="Groups" :value="groups.length" accent="muted" hint="generated so far" />
      <StatCard label="Certificates" :value="certReady" accent="muted" hint="released to students" />
      <StatCard
        label="Results released"
        :value="resultsReleased"
        accent="muted"
        :hint="releaseRequests.length ? `${releaseRequests.length} awaiting approval` : 'none awaiting approval'"
      />
    </section>

    <section class="actions">
      <RouterLink class="action card" :to="{ name: 'admin-students' }">
        <h3>Upload students</h3>
        <p class="muted">Add the class list by full name and matric number.</p>
        <span class="cta">Open →</span>
      </RouterLink>
      <RouterLink class="action card" :to="{ name: 'admin-groups' }">
        <h3>Generate groups</h3>
        <p class="muted">Shuffle the class into random teams and assign projects.</p>
        <span class="cta">Open →</span>
      </RouterLink>
      <RouterLink class="action card" :to="{ name: 'admin-attendance' }">
        <h3>Attendance</h3>
        <p class="muted">Track weekly and per-session (physical/virtual) attendance.</p>
        <span class="cta">Open →</span>
      </RouterLink>
      <RouterLink class="action card" :to="{ name: 'admin-projects' }">
        <h3>Project catalogue</h3>
        <p class="muted">Review the projects that can be handed out.</p>
        <span class="cta">Open →</span>
      </RouterLink>
    </section>

    <section v-if="releaseRequests.length" class="card release-card">
      <div class="table-head">
        <div>
          <h3>Results awaiting your approval</h3>
          <p class="muted release-hint">
            The lecturer released these results. Approve to make them visible to the students.
          </p>
        </div>
        <button type="button" class="approve-all" :disabled="approving" @click="approveAllResults">
          {{ approving ? 'Releasing…' : `Approve all (${releaseRequests.length})` }}
        </button>
      </div>
      <ul class="release-list">
        <li v-for="s in releaseRequests" :key="s.id">
          <span class="r-who">
            <span class="r-name">{{ s.full_name }}</span>
            <span class="faint r-matric">{{ s.matric_number }}</span>
          </span>
          <span class="badge brand">Requested</span>
          <button type="button" class="approve" :disabled="approvingId === s.id" @click="approveResult(s)">
            {{ approvingId === s.id ? '…' : 'Approve' }}
          </button>
        </li>
      </ul>
    </section>

    <section v-if="groups.length" class="card table-card">
      <div class="table-head">
        <h3>Current groups</h3>
        <span class="muted">{{ groups.length }} total</span>
      </div>
      <ul class="group-list">
        <li v-for="group in groups" :key="group.id">
          <span class="g-name">{{ group.name }}</span>
          <span class="badge brand">{{ projectName(group.project_id) }}</span>
          <span class="muted g-size">{{ groupSize(group.id) }} members</span>
          <span class="badge" :class="group.project_approved ? 'success' : 'faint-badge'">
            {{ group.project_approved ? 'Project complete' : 'Project pending' }}
          </span>
        </li>
      </ul>
    </section>

    <section class="card cert-settings">
      <h3>Certificate settings</h3>
      <p class="muted">
        Upload signatures and set the text that appears on every certificate. Use a PNG with a
        transparent background for signatures so they merge cleanly over the line.
      </p>

      <div class="sig-grid">
        <div class="sig-box">
          <label class="sig-label">AAPOLY Management signature</label>
          <div class="sig-preview">
            <img v-if="settings.signature_aapoly" :src="settings.signature_aapoly" alt="AAPOLY signature" />
            <span v-else class="placeholder">No signature uploaded</span>
          </div>
          <input
            type="file"
            accept="image/*"
            :disabled="savingSig"
            @change="(e) => uploadSignature('signature_aapoly', 'AAPOLY', e)"
          />
        </div>

        <div class="sig-box">
          <label class="sig-label">ITC Coordinator signature</label>
          <div class="sig-preview">
            <img v-if="settings.signature_itc" :src="settings.signature_itc" alt="ITC signature" />
            <span v-else class="placeholder">No signature uploaded</span>
          </div>
          <input
            type="file"
            accept="image/*"
            :disabled="savingSig"
            @change="(e) => uploadSignature('signature_itc', 'ITC', e)"
          />
        </div>

        <div class="sig-box">
          <label class="sig-label">Third signatory (middle of certificate)</label>
          <input
            v-model="thirdSigTitle"
            class="input"
            placeholder="Title printed under the signature"
          />
          <div class="sig-preview">
            <img v-if="settings.signature_third" :src="settings.signature_third" alt="Third signature" />
            <span v-else class="placeholder">No signature uploaded</span>
          </div>
          <input
            type="file"
            accept="image/*"
            :disabled="savingSig"
            @change="(e) => uploadSignature('signature_third', 'Third', e)"
          />
        </div>
      </div>

      <div class="text-fields">
        <label>
          <span>Certificate date</span>
          <input v-model="certDate" class="input" placeholder="17th December 2025" />
        </label>
        <label>
          <span>Programme text</span>
          <textarea v-model="certProgram" class="input" rows="3"></textarea>
        </label>
      </div>

      <div class="fee-grid">
        <label>
          <span>Certificate download fee — this year (₦)</span>
          <input v-model="certFeeCurrent" class="input" type="number" min="0" step="50" placeholder="2000" />
        </label>
        <label>
          <span>Certificate download fee — last year (₦)</span>
          <input v-model="certFeeLast" class="input" type="number" min="0" step="50" placeholder="2000" />
        </label>
      </div>
      <p class="muted fee-hint">
        Students pay this to unlock and download their certificate. Payment is verified with
        Paystack before the certificate is released.
      </p>

      <button class="save-btn" @click="saveCertSettings">Save certificate settings</button>
    </section>
  </div>
</template>

<style scoped>
.page {
  gap: 22px;
}

.stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 16px;
}

.actions {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
  gap: 16px;
}

.action {
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  transition: transform 0.15s ease, box-shadow 0.15s ease;
}
.action:hover {
  transform: translateY(-2px);
  box-shadow: var(--shadow);
}
.action h3 {
  font-size: 17px;
}
.action p {
  margin: 0;
  font-size: 14px;
}
.cta {
  margin-top: 6px;
  font-weight: 600;
  color: var(--brand);
  font-size: 14px;
}

.table-card {
  padding: 20px 22px;
}
.table-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: 12px;
}

.group-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}
.group-list li {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 11px 0;
  border-bottom: 1px solid var(--border);
}
.group-list li:last-child {
  border-bottom: none;
}
.g-name {
  font-weight: 600;
  min-width: 96px;
}
.g-size {
  margin-left: auto;
  font-size: 13.5px;
}
.badge.faint-badge {
  background: var(--surface-2);
  color: var(--faint);
}
.badge.success {
  background: var(--success-soft, #e3f7e8);
  color: var(--success, #1a7f37);
}

.release-card {
  padding: 20px 22px;
}
.release-hint {
  margin: 4px 0 0;
  font-size: 13.5px;
}
.approve-all,
.approve {
  border: none;
  border-radius: var(--radius);
  background: var(--brand);
  color: #fff;
  font-weight: 600;
  cursor: pointer;
}
.approve-all {
  padding: 9px 16px;
  font-size: 13.5px;
}
.approve {
  padding: 6px 14px;
  font-size: 13px;
}
.approve-all:disabled,
.approve:disabled {
  opacity: 0.6;
  cursor: default;
}
.release-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.release-list li {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 0;
  border-top: 1px solid var(--border);
}
.r-who {
  display: flex;
  flex-direction: column;
  margin-right: auto;
  line-height: 1.35;
}
.r-name {
  font-weight: 600;
  font-size: 14.5px;
}
.r-matric {
  font-size: 12.5px;
}

.cert-settings {
  padding: 22px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.cert-settings h3 {
  font-size: 18px;
}
.cert-settings > p {
  margin: 0;
  font-size: 13.5px;
}

.sig-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 18px;
}
.sig-box {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.sig-label {
  font-weight: 600;
  font-size: 14px;
}
.sig-preview {
  min-height: 70px;
  border: 1px dashed var(--border);
  border-radius: var(--radius);
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--surface-2);
  padding: 10px;
}
.sig-preview img {
  max-height: 60px;
  max-width: 100%;
  object-fit: contain;
}
.placeholder {
  color: var(--faint);
  font-size: 13px;
}

.text-fields {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.text-fields label,
.fee-grid label {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 13.5px;
  font-weight: 600;
}
.fee-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px;
}
.fee-hint {
  margin: -6px 0 0;
  font-size: 13px;
}
.save-btn {
  align-self: flex-start;
  padding: 10px 20px;
  border: none;
  border-radius: var(--radius);
  background: var(--brand);
  color: #fff;
  font-weight: 600;
  cursor: pointer;
}
</style>

