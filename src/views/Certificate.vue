<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { findStudentByMatric, listGroups, listSettings } from '@/lib/api'
import { isLastYear } from '@/lib/departments'
import aapolyLogo from '@/assets/aapolys.webp'
import tops from '@/assets/tops.jpeg'
import itcLogo from '@/assets/ijebu.png'

const route = useRoute()
const matric = String(route.params.matric || '').toUpperCase()

const student = ref(null)
const group = ref(null)
const settings = ref({})
const loading = ref(true)
const error = ref('')

// A student can download their certificate when:
//  - the admin manually approved it (last-year / no-project students), or
//  - their group's project was marked complete.
const certificateReady = computed(
  () => Boolean(student.value?.certificate_approved || group.value?.project_approved)
)

// The certificate also stays locked until the download fee has been paid.
const certificatePaid = computed(() => Boolean(student.value?.certificate_paid))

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

const programName = computed(
  () =>
    settings.value.certificate_program ||
    'Mandatory Skills Qualification (MSQ) Programme at Abraham Adesanya Polytechnic (AAPOLY), in partnership with the Ijebu Tech Community (ITC)'
)
const certificateDate = computed(() => settings.value.certificate_date || '17th December 2025')

// Render "17th December 2025" with a raised ordinal ("17ᵗʰ"), as on the printed design.
const certificateDateHtml = computed(() =>
  certificateDate.value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/(\d)(st|nd|rd|th)\b/i, '$1<sup>$2</sup>')
)

// Names are stored in capitals; show them in title case for the script font, and
// shrink long names so they always stay on the single line above the rule.
const displayName = computed(() =>
  String(student.value?.full_name || '')
    .toLowerCase()
    .replace(/(^|[\s'-])\p{L}/gu, (m) => m.toUpperCase())
)
const nameStyle = computed(() => {
  const len = displayName.value.length
  return { fontSize: `${len > 30 ? Math.max(24, Math.round((38 * 30) / len)) : 38}px` }
})

// Three signatories across the bottom. The middle one's title is set by the admin.
const signatories = computed(() => [
  { key: 'aapoly', img: settings.value.signature_aapoly, title: 'AAPOLY Management' },
  { key: 'third', img: settings.value.signature_third, title: settings.value.signature_third_title || '' },
  { key: 'itc', img: settings.value.signature_itc, title: 'ITC Coordinator' }
])

onMounted(async () => {
  try {
    const [found, groups, s] = await Promise.all([
      findStudentByMatric(matric),
      listGroups(),
      listSettings()
    ])
    student.value = found
    settings.value = s || {}
    group.value = (groups || []).find((g) => g.id === found?.group_id) || null
    if (!found) error.value = 'Student not found.'
  } catch (err) {
    error.value = err.message || 'Could not load certificate.'
  } finally {
    loading.value = false
  }
})

function download() {
  window.print()
}
</script>

<template>
  <div class="cert-page">
    <div v-if="loading" class="state">Loading certificate…</div>

    <div v-else-if="error" class="state">
      <p>{{ error }}</p>
      <RouterLink to="/student" class="back-link">← Back to student portal</RouterLink>
    </div>

    <div v-else-if="!certificateReady" class="state">
      <p>
        Your certificate isn't ready yet.
        {{
          group
            ? 'Wait for your team project to be marked complete by your lecturer.'
            : 'Contact your lecturer to have your certificate approved.'
        }}
      </p>
      <RouterLink to="/student" class="back-link">← Back to student portal</RouterLink>
    </div>

    <div v-else-if="!certificatePaid" class="state">
      <p v-if="certificateFee">
        Your certificate is ready, but it stays locked until the
        <strong>{{ feeLabel }}</strong> download fee is paid.
      </p>
      <p v-else>
        Your certificate is ready, but the download fee hasn't been set yet. Please
        contact your lecturer.
      </p>
      <RouterLink to="/student" class="back-link">← Back to student portal</RouterLink>
    </div>

    <template v-else>
      <div class="toolbar no-print">
        <RouterLink to="/student" class="back-link">← Student portal</RouterLink>
        <button type="button" class="print-btn" @click="download">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v8H6z" />
          </svg>
          Download as PDF
        </button>
      </div>

      <div class="sheet">
        <div class="left-art" aria-hidden="true">
          <div class="facet top" />
          <div class="facet pale" />
          <div class="facet lower" />
          <div class="facet center" />
          <div class="facet bottom" />
        </div>
        <div class="gold-seal">
          <svg viewBox="0 0 100 100" aria-hidden="true">
            <circle cx="50" cy="50" r="46" fill="url(#gold)" stroke="#b8860b" stroke-width="2" />
            <circle cx="50" cy="50" r="38" fill="none" stroke="#fff6d5" stroke-width="1.2" opacity="0.55" />
            <path d="M50 27 L54.2 39.2 L67 39.4 L56.8 47.2 L60.6 59.5 L50 52.2 L39.4 59.5 L43.2 47.2 L33 39.4 L45.8 39.2 Z" fill="#fff8e1" />
            <g fill="#fff8e1" opacity="0.92">
              <ellipse cx="25.1" cy="52.2" rx="5.2" ry="2.1" transform="rotate(300 25.1 52.2)" />
              <ellipse cx="26.4" cy="58.1" rx="5.2" ry="2.1" transform="rotate(286 26.4 58.1)" />
              <ellipse cx="29.0" cy="63.6" rx="5.2" ry="2.1" transform="rotate(272 29.0 63.6)" />
              <ellipse cx="33.0" cy="68.3" rx="5.2" ry="2.1" transform="rotate(258 33.0 68.3)" />
              <ellipse cx="37.9" cy="71.9" rx="5.2" ry="2.1" transform="rotate(244 37.9 71.9)" />
              <ellipse cx="43.5" cy="74.1" rx="5.2" ry="2.1" transform="rotate(230 43.5 74.1)" />
              <ellipse cx="74.9" cy="52.2" rx="5.2" ry="2.1" transform="rotate(60 74.9 52.2)" />
              <ellipse cx="73.6" cy="58.1" rx="5.2" ry="2.1" transform="rotate(74 73.6 58.1)" />
              <ellipse cx="71.0" cy="63.6" rx="5.2" ry="2.1" transform="rotate(88 71.0 63.6)" />
              <ellipse cx="67.0" cy="68.3" rx="5.2" ry="2.1" transform="rotate(102 67.0 68.3)" />
              <ellipse cx="62.1" cy="71.9" rx="5.2" ry="2.1" transform="rotate(116 62.1 71.9)" />
              <ellipse cx="56.5" cy="74.1" rx="5.2" ry="2.1" transform="rotate(130 56.5 74.1)" />
            </g>
            <defs>
              <radialGradient id="gold" cx="40%" cy="35%">
                <stop offset="0%" stop-color="#ffe08a" />
                <stop offset="60%" stop-color="#f0b429" />
                <stop offset="100%" stop-color="#b8860b" />
              </radialGradient>
            </defs>
          </svg>
        </div>

        <!-- Logos -->
        <div class="logos">
          <img :src="itcLogo" alt="ITC" class="logo" />
          <img :src="tops" alt="Techie OnPlatform" class="logo logo-round" />
          <img :src="aapolyLogo" alt="AAPOLY" class="logo" />
        </div>

        <h1 class="title">CERTIFICATE</h1>
        <p class="subtitle">OF COMPLETION</p>

        <p class="certify">This is to certify that:</p>

        <p class="name" :style="nameStyle">{{ displayName }}</p>
        <div class="name-line" />

        <p class="body">
          Has successfully completed the {{ programName }}, demonstrating
          commitment and satisfactory performance.
        </p>

        <p class="date" v-html="certificateDateHtml"></p>

        <!-- Red wax seal, centred above the signature row -->
        <div class="wax-seal" aria-hidden="true">
          <svg viewBox="0 0 120 120">
            <defs>
              <radialGradient id="wax" cx="38%" cy="32%" r="75%">
                <stop offset="0%" stop-color="#e2453a" />
                <stop offset="45%" stop-color="#b3141c" />
                <stop offset="100%" stop-color="#6e0a10" />
              </radialGradient>
              <radialGradient id="wax-core" cx="40%" cy="35%" r="70%">
                <stop offset="0%" stop-color="#d42a2a" />
                <stop offset="100%" stop-color="#8a0f15" />
              </radialGradient>
            </defs>
            <path
              d="M115.1 60.0 L114.8 62.4 L113.3 64.7 L111.6 66.8 L110.8 68.9 L111.1 71.3 L112.1 74.0 L112.9 76.7 L112.5 79.1 L110.6 80.9 L107.6 82.2 L104.7 83.3 L102.6 84.6 L101.7 86.6 L101.5 89.1 L101.3 91.7 L100.2 93.8 L98.1 94.9 L95.3 95.3 L92.5 95.5 L90.5 96.4 L89.4 98.3 L88.7 101.0 L87.9 103.7 L86.3 105.5 L83.9 106.0 L81.2 105.4 L78.5 104.6 L76.2 104.5 L74.4 105.6 L72.8 107.6 L71.0 109.6 L68.9 110.5 L66.6 110.0 L64.2 108.5 L62.1 107.0 L60.0 106.5 L57.9 107.5 L55.7 109.4 L53.2 111.3 L50.8 112.2 L48.6 111.6 L46.6 109.9 L44.8 108.2 L42.8 107.3 L40.3 107.5 L37.5 108.3 L34.5 109.0 L32.0 108.5 L30.4 106.5 L29.4 103.7 L28.7 100.8 L27.6 98.6 L25.7 97.5 L23.1 96.9 L20.4 96.3 L18.5 94.8 L17.7 92.5 L17.8 89.6 L18.0 86.8 L17.4 84.6 L15.7 83.1 L13.1 81.8 L10.6 80.4 L9.1 78.5 L9.1 76.0 L10.2 73.3 L11.6 70.7 L12.1 68.4 L11.5 66.4 L10.0 64.4 L8.6 62.2 L8.3 60.0 L9.5 57.8 L11.7 55.8 L13.9 53.9 L15.0 52.1 L14.8 50.0 L13.6 47.6 L12.3 45.0 L12.1 42.6 L13.2 40.6 L15.2 39.1 L17.2 37.7 L18.4 36.0 L18.5 33.6 L18.0 30.6 L17.7 27.5 L18.4 25.1 L20.4 23.7 L23.1 23.1 L25.9 22.8 L28.1 21.9 L29.4 20.1 L30.2 17.5 L31.2 14.8 L32.9 13.0 L35.3 12.5 L38.1 13.0 L40.7 13.5 L43.0 13.2 L44.7 11.6 L46.4 9.1 L48.2 6.7 L50.4 5.3 L52.8 5.5 L55.4 6.9 L57.8 8.5 L60.0 9.3 L62.2 8.9 L64.6 7.8 L67.0 6.8 L69.3 7.0 L71.4 8.7 L73.0 11.4 L74.5 14.1 L76.0 15.9 L78.1 16.4 L80.6 15.9 L83.2 15.5 L85.4 16.0 L87.0 17.7 L87.9 20.1 L88.7 22.6 L90.1 24.2 L92.3 24.8 L95.2 24.8 L98.1 25.1 L100.3 26.2 L101.3 28.3 L101.3 31.1 L101.1 33.8 L101.6 36.0 L103.2 37.5 L105.6 38.7 L108.0 40.1 L109.5 42.0 L109.6 44.4 L108.7 46.9 L107.8 49.4 L107.8 51.6 L109.2 53.5 L111.6 55.5 L113.9 57.6 Z"
              fill="url(#wax)"
            />
            <circle cx="60" cy="60" r="36" fill="url(#wax-core)" />
            <circle cx="60" cy="60" r="36" fill="none" stroke="#5e080d" stroke-width="2" opacity="0.55" />
            <circle cx="60" cy="60" r="31" fill="none" stroke="#f07a6a" stroke-width="1" opacity="0.35" />
            <ellipse cx="46" cy="42" rx="14" ry="7" fill="#ffffff" opacity="0.16" transform="rotate(-30 46 42)" />
          </svg>
        </div>

        <!-- Three signatures -->
        <div class="signatures">
          <div v-for="sig in signatories" :key="sig.key" class="sig">
            <img v-if="sig.img" :src="sig.img" class="sig-img" :alt="`${sig.title || 'Signatory'} signature`" />
            <div class="sig-line" />
            <span class="sig-label">{{ sig.title }}</span>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.cert-page {
  min-height: 100vh;
  background: #e9ecef;
  padding: 24px;
  box-sizing: border-box;
}

.state {
  max-width: 460px;
  margin: 80px auto;
  text-align: center;
  color: var(--muted);
  font-size: 15px;
}
.back-link {
  display: inline-block;
  margin-top: 14px;
  color: var(--brand);
  text-decoration: none;
  font-weight: 600;
}

.toolbar {
  max-width: 1100px;
  margin: 0 auto 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.print-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 10px 18px;
  border: none;
  border-radius: var(--radius);
  background: var(--brand);
  color: #fff;
  font-weight: 600;
  font-size: 14px;
  cursor: pointer;
}

.sheet {
  position: relative;
  width: 1100px;
  height: 760px;
  margin: 0 auto;
  background: #ffffff;
  overflow: hidden;
  box-shadow: 0 10px 40px rgba(0, 0, 0, 0.18);
  font-family: 'Georgia', 'Times New Roman', serif;
}

/* Layered angular panels based on the certificate's left-side design. */
.left-art {
  position: absolute;
  top: 0;
  left: 0;
  width: 360px;
  height: 100%;
  pointer-events: none;
}
.facet {
  position: absolute;
  inset: 0;
}
.facet.top {
  width: 255px;
  background: #0b5414;
  clip-path: polygon(0 0, 100% 0, 0 57%);
}
.facet.pale {
  width: 465px;
  background: #f6f4f0;
  clip-path: polygon(55% 0, 100% 0, 55% 43%, 34% 57%, 28% 57%);
}
.facet.lower {
  width: 340px;
  background: #176b2d;
  clip-path: polygon(0 57%, 84% 100%, 0 100%);
}
.facet.center {
  width: 335px;
  background: #0e542c;
  clip-path: polygon(0 57%, 100% 70%, 61% 91%, 85% 100%, 57% 100%);
}
.facet.bottom {
  width: 360px;
  background: #1d7432;
  clip-path: polygon(0 66%, 78% 100%, 0 100%);
}

.gold-seal {
  position: absolute;
  top: 150px;
  left: 52px;
  width: 148px;
  height: 148px;
}

.logos {
  position: absolute;
  top: 56px;
  left: 65%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 30px;
}
.logo {
  height: 98px;
  width: auto;
  object-fit: contain;
}
/* tops.jpeg is a lime disc on a black square with a dark glow; crop to the disc
   so no dark corners show on the white certificate. */
.logo-round {
  width: 92px;
  height: 92px;
  object-fit: cover;
  clip-path: circle(45.5% at 50% 50%);
}

.title {
  position: absolute;
  top: 190px;
  left: 380px;
  right: 50px;
  text-align: center;
  font-size: 47px;
  letter-spacing: 10px;
  color: #12503a;
  margin: 0;
  font-weight: 700;
  font-family: Georgia, 'Times New Roman', serif;
}
.subtitle {
  position: absolute;
  top: 249px;
  left: 380px;
  right: 50px;
  text-align: center;
  font-size: 25px;
  letter-spacing: 6px;
  color: #12503a;
  font-weight: 600;
  margin: 0;
  font-family: 'DM Sans', Arial, sans-serif;
}

.certify {
  position: absolute;
  top: 294px;
  left: 380px;
  right: 50px;
  text-align: center;
  font-size: 16px;
  letter-spacing: 1.5px;
  color: #2f5f55;
  margin: 0;
  font-family: 'DM Sans', Arial, sans-serif;
}

.name {
  position: absolute;
  bottom: calc(100% - 408px);
  left: 384px;
  right: 108px;
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
  line-height: 1.2;
  font-size: 38px;
  color: #0b4d2e;
  font-weight: 700;
  margin: 0;
  font-family: 'Brush Script MT', cursive;
}
.name-line {
  position: absolute;
  top: 413px;
  left: 384px;
  right: 108px;
  height: 1px;
  background: #9aa5a0;
}

/* Wide, justified paragraph that starts flush with the date below it. */
.body {
  position: absolute;
  top: 446px;
  left: 374px;
  right: 30px;
  text-align: justify;
  text-align-last: left;
  font-size: 17px;
  line-height: 1.65;
  color: #2f5f55;
  letter-spacing: 1px;
  margin: 0;
  font-family: 'DM Sans', Arial, sans-serif;
}

.date {
  position: absolute;
  top: 560px;
  left: 374px;
  text-align: left;
  font-size: 17px;
  color: #12503a;
  font-weight: 700;
  letter-spacing: 1px;
  margin: 0;
  font-family: 'DM Sans', Arial, sans-serif;
}
.date :deep(sup) {
  font-size: 0.6em;
  vertical-align: super;
  line-height: 0;
}

.wax-seal {
  position: absolute;
  top: 548px;
  left: 657px;
  width: 92px;
  height: 92px;
  filter: drop-shadow(0 3px 4px rgba(0, 0, 0, 0.3));
}

.signatures {
  position: absolute;
  bottom: 50px;
  left: 337px;
  right: 30px;
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 40px;
}
.sig {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
}
.sig-img {
  height: 44px;
  width: auto;
  max-width: 190px;
  object-fit: contain;
  margin-bottom: 4px;
}
.sig-line {
  width: 100%;
  height: 1px;
  background: #b9a37a;
  margin-bottom: 8px;
}
.sig-label {
  min-height: 18px;
  font-size: 14px;
  font-weight: 700;
  color: #12503a;
  letter-spacing: 1px;
  text-align: center;
  font-family: 'DM Sans', Arial, sans-serif;
}

@media print {
  @page {
    size: A4 landscape;
    margin: 0;
  }
  body {
    background: #fff;
  }
  .cert-page {
    padding: 0;
    background: #fff;
  }
  .no-print {
    display: none !important;
  }
  .sheet {
    box-shadow: none;
    width: 297mm;
    height: 210mm;
  }
}
</style>
