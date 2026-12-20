<script setup>
import { computed, onMounted, ref } from 'vue'
import BaseButton from '@/components/BaseButton.vue'
import ConfigNotice from '@/components/ConfigNotice.vue'
import {
  assignStudentsToGroup,
  clearGroups,
  createGroups,
  listGroups,
  listProjects,
  listStudents,
  seedProjects,
  setGroupProjectApproved,
  updateStudent,
  updateStudents
} from '@/lib/api'
import { buildGroups } from '@/lib/grouping'
import { isLastYear } from '@/lib/departments'
import { PROJECT_MAX, PROJECT_PARTS, projectMark } from '@/lib/grading'
import { PROJECTS } from '@/data/projects'
import { toast } from '@/lib/toast'

const students = ref([])
const projects = ref([])
const savedGroups = ref([])

const loading = ref(true)
const publishing = ref(false)
const shufflingUnassigned = ref(false)
const preview = ref([])

// One group per project: the catalogue size decides how many groups exist.
const groupTotal = computed(() => projects.value.length)

// Last-year (HND) students graduate on certificates and never join a group, so
// they're kept out of grouping and the "unassigned" count.
const groupable = computed(() => students.value.filter((s) => !isLastYear(s.matric_number)))
const lastYearCount = computed(() => students.value.length - groupable.value.length)
const unassigned = computed(() => groupable.value.filter((s) => !s.group_id))

const savedMembers = (id) => students.value.filter((s) => s.group_id === id)
const savedProjectName = (id) => projects.value.find((p) => p.id === id)?.name || 'No project'

async function load() {
  try {
    let [s, p, g] = await Promise.all([listStudents(), listProjects(), listGroups()])
    // Make sure the catalogue exists before we try to assign from it.
    if (!p || !p.length) {
      await seedProjects(PROJECTS)
      p = await listProjects()
    }
    students.value = s || []
    projects.value = p || []
    savedGroups.value = g || []
  } catch (err) {
    toast.error(err.message || 'Could not load grouping data.')
  } finally {
    loading.value = false
  }
}

function generate() {
  if (groupable.value.length < 2) {
    toast.error('Add at least two students before generating groups.')
    return
  }
  if (!groupTotal.value) {
    toast.error('No projects available to form groups from.')
    return
  }
  preview.value = buildGroups(groupable.value, projects.value, { groupCount: groupTotal.value })
  toast.info(`Shuffled ${groupable.value.length} students into ${preview.value.length} groups.`)
}

async function publish() {
  if (!preview.value.length) return
  publishing.value = true
  try {
    // Deleting groups nulls each student's group_id (FK on delete set null).
    await clearGroups()

    // Two batched writes instead of one request per group/student:
    // all groups in a single insert, then one update per group for its members.
    const created = await createGroups(
      preview.value.map((group) => ({ name: group.name, project_id: group.project?.id || null }))
    )
    const createdRows = Array.isArray(created) ? created : created ? [created] : []
    const idFor = (group, index) =>
      createdRows.find((row) => row.name === group.name)?.id ?? createdRows[index]?.id

    await Promise.all(
      preview.value.map((group, index) =>
        assignStudentsToGroup(
          group.students.map((s) => s.id),
          idFor(group, index)
        )
      )
    )

    preview.value = []
    await load()
    toast.success('Assignments published. Students can now check their groups.')
  } catch (err) {
    toast.error(err.message || 'Could not publish assignments.')
  } finally {
    publishing.value = false
  }
}

/**
 * Distributes students without a group into the already-published groups,
 * balancing sizes as evenly as possible. Useful when extra matrics were added
 * after the initial publish.
 */
async function shuffleUnassigned() {
  if (!unassigned.value.length) {
    toast.info('No unassigned students.')
    return
  }
  if (!savedGroups.value.length) {
    toast.error('Publish groups first, then shuffle unassigned students into them.')
    return
  }
  shufflingUnassigned.value = true
  try {
    const pool = [...unassigned.value].sort(() => Math.random() - 0.5)
    const groups = [...savedGroups.value].sort(
      (a, b) => savedMembers(a.id).length - savedMembers(b.id).length
    )
    // Round-robin into groups ordered by current size (smallest first).
    const assignments = groups.map(() => [])
    pool.forEach((student, i) => assignments[i % groups.length].push(student.id))

    await Promise.all(
      groups.map((group, i) =>
        assignments[i].length ? assignStudentsToGroup(assignments[i], group.id) : null
      )
    )
    await load()
    toast.success(`Placed ${pool.length} unassigned student${pool.length === 1 ? '' : 's'} into groups.`)
  } catch (err) {
    toast.error(err.message || 'Could not shuffle unassigned students.')
  } finally {
    shufflingUnassigned.value = false
  }
}

async function toggleProjectApproved(group) {
  const next = !group.project_approved
  try {
    await setGroupProjectApproved(group.id, next)
    group.project_approved = next
    toast.info(
      next
        ? `${group.name} project marked complete — members can download certificates.`
        : `${group.name} project completion revoked.`
    )
  } catch (err) {
    toast.error(err.message || 'Could not update project status.')
  }
}

// Project mark (out of 40) is entered per student in four parts of 10 —
// dressing, participation, contribution and team work. Drafts hold unsaved
// input keyed by "studentId:part".
const scoreDrafts = ref({})
const savingScore = ref('')

const draftKey = (student, part) => `${student.id}:${part.key}`
const partValue = (student, part) => {
  const key = draftKey(student, part)
  return key in scoreDrafts.value ? scoreDrafts.value[key] : student[part.key] ?? ''
}
const hasDraft = (student) =>
  PROJECT_PARTS.some((part) => draftKey(student, part) in scoreDrafts.value)

/** Live total while typing, so the lecturer sees the /40 before saving. */
function draftTotal(student) {
  const values = PROJECT_PARTS.map((part) => partValue(student, part))
  if (values.every((v) => v === '' || v === null)) return null
  return values.reduce((sum, v) => sum + (Number(v) || 0), 0)
}

async function saveStudentScore(student) {
  const fields = {}
  for (const part of PROJECT_PARTS) {
    const raw = partValue(student, part)
    const value = raw === '' || raw === null || raw === undefined ? null : Math.round(Number(raw))
    if (value !== null && (!Number.isFinite(value) || value < 0 || value > part.max)) {
      toast.error(`${part.label} must be between 0 and ${part.max}.`)
      return
    }
    fields[part.key] = value
  }
  // project_score keeps the /40 total for anything that still reads it.
  fields.project_score = projectMark(fields)

  savingScore.value = student.id
  try {
    await updateStudent(student.id, fields)
    Object.assign(student, fields)
    for (const part of PROJECT_PARTS) delete scoreDrafts.value[draftKey(student, part)]
    toast.success(
      fields.project_score === null
        ? `${student.full_name}'s project score cleared.`
        : `${student.full_name} scored ${fields.project_score}/${PROJECT_MAX}.`
    )
  } catch (err) {
    toast.error(err.message || 'Could not save the project score.')
  } finally {
    savingScore.value = ''
  }
}

// Bulk "give every student the same participation & contribution" helper.
// Targets are the students already placed in published groups.
const groupedStudents = computed(() => students.value.filter((s) => s.group_id))
const participationPart = PROJECT_PARTS.find((p) => p.key === 'project_participation')
const contributionPart = PROJECT_PARTS.find((p) => p.key === 'project_contribution')

const bulkParticipation = ref('')
const bulkContribution = ref('')
const applyingBulk = ref(false)

/** Blank → null (leave unchanged), out of range → undefined (reject), else the rounded mark. */
function parseBulkMark(raw, max) {
  if (raw === '' || raw === null || raw === undefined) return null
  const n = Math.round(Number(raw))
  if (!Number.isFinite(n) || n < 0 || n > max) return undefined
  return n
}

async function applyBulkMarks() {
  const p = parseBulkMark(bulkParticipation.value, participationPart.max)
  const c = parseBulkMark(bulkContribution.value, contributionPart.max)
  if (p === undefined) {
    toast.error(`Participation must be between 0 and ${participationPart.max}.`)
    return
  }
  if (c === undefined) {
    toast.error(`Contribution must be between 0 and ${contributionPart.max}.`)
    return
  }
  if (p === null && c === null) {
    toast.error('Enter a participation and/or contribution mark to apply.')
    return
  }
  const targets = groupedStudents.value
  if (!targets.length) {
    toast.error('No students in published groups yet.')
    return
  }

  // Work out each student's next values and /40 total, then batch by identical
  // fields so we send as few requests as possible.
  const updates = targets.map((student) => {
    const nextP = p === null ? student.project_participation ?? null : p
    const nextC = c === null ? student.project_contribution ?? null : c
    return {
      student,
      fields: {
        project_participation: nextP,
        project_contribution: nextC,
        project_score: projectMark({ ...student, project_participation: nextP, project_contribution: nextC })
      }
    }
  })

  const batches = new Map()
  for (const update of updates) {
    const key = JSON.stringify(update.fields)
    if (!batches.has(key)) batches.set(key, { fields: update.fields, ids: [] })
    batches.get(key).ids.push(update.student.id)
  }

  applyingBulk.value = true
  try {
    await Promise.all([...batches.values()].map((b) => updateStudents(b.ids, b.fields)))
    for (const update of updates) {
      Object.assign(update.student, update.fields)
      delete scoreDrafts.value[draftKey(update.student, participationPart)]
      delete scoreDrafts.value[draftKey(update.student, contributionPart)]
    }
    bulkParticipation.value = ''
    bulkContribution.value = ''
    toast.success(
      `Participation & contribution applied to ${updates.length} student${updates.length === 1 ? '' : 's'}.`
    )
  } catch (err) {
    toast.error(err.message || 'Could not apply the marks.')
  } finally {
    applyingBulk.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="stack page">
    <ConfigNotice />

    <section class="card controls">
      <div class="controls-head">
        <h3>Generate random groups</h3>
        <p class="muted">
          {{ groupable.length }} student{{ groupable.length === 1 ? '' : 's' }} to group · {{ projects.length }}
          project{{ projects.length === 1 ? '' : 's' }} available<template v-if="lastYearCount"> · {{ lastYearCount }} last-year (HND) excluded</template>
        </p>
      </div>

      <p class="muted hint">
        Every project gets its own group, so {{ groupTotal }} project{{
          groupTotal === 1 ? '' : 's'
        }}
        create{{ groupTotal === 1 ? 's' : '' }} {{ groupTotal }} group{{ groupTotal === 1 ? '' : 's' }}.
        Students are shuffled and split as evenly as possible, one project per group.
      </p>

      <div class="controls-actions">
        <BaseButton :disabled="loading || !groupable.length" @click="generate">
          {{ preview.length ? 'Re-shuffle' : 'Generate groups' }}
        </BaseButton>
        <BaseButton
          variant="secondary"
          :loading="shufflingUnassigned"
          :disabled="!unassigned.length || !savedGroups.length"
          @click="shuffleUnassigned"
        >
          Shuffle unassigned ({{ unassigned.length }})
        </BaseButton>
      </div>
    </section>

    <Transition name="fade">
      <section v-if="preview.length" class="card preview">
        <div class="preview-head">
          <div>
            <h3>Preview</h3>
            <p class="muted">Nothing is saved until you publish.</p>
          </div>
          <div class="preview-actions">
            <BaseButton variant="secondary" @click="generate">Shuffle again</BaseButton>
            <BaseButton :loading="publishing" @click="publish">Publish assignments</BaseButton>
          </div>
        </div>

        <div class="group-grid">
          <article v-for="group in preview" :key="group.name" class="group">
            <div class="group-head">
              <h4>{{ group.name }}</h4>
              <span class="badge brand">{{ group.project?.name || 'No project' }}</span>
            </div>
            <ul>
              <li v-for="member in group.students" :key="member.id">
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
    </Transition>

    <section v-if="savedGroups.length" class="card saved">
      <div class="saved-head">
        <div>
          <h3>Published groups</h3>
          <p class="muted">Live for students right now.</p>
        </div>
      </div>

      <div class="bulk-bar">
        <div class="bulk-copy">
          <strong>Bulk participation &amp; contribution</strong>
          <span class="muted">
            Apply one mark to every student in the published groups. Leave a field blank to keep existing marks.
          </span>
        </div>
        <div class="bulk-fields">
          <label class="part">
            <span class="part-label">Participation</span>
            <input
              v-model="bulkParticipation"
              type="number"
              min="0"
              :max="participationPart.max"
              class="input score-field"
              placeholder="—"
            />
          </label>
          <label class="part">
            <span class="part-label">Contribution</span>
            <input
              v-model="bulkContribution"
              type="number"
              min="0"
              :max="contributionPart.max"
              class="input score-field"
              placeholder="—"
            />
          </label>
          <BaseButton :loading="applyingBulk" @click="applyBulkMarks">
            Apply to all ({{ groupedStudents.length }})
          </BaseButton>
        </div>
      </div>
      <div class="group-grid">
        <article v-for="group in savedGroups" :key="group.id" class="group">
          <div class="group-head">
            <h4>{{ group.name }}</h4>
            <div class="group-badges">
              <span class="badge brand">{{ savedProjectName(group.project_id) }}</span>
              <button
                type="button"
                class="badge toggle"
                :class="group.project_approved ? 'success' : 'faint-badge'"
                :title="group.project_approved ? 'Project complete — click to revoke' : 'Mark project complete (needed before the quiz)'"
                @click="toggleProjectApproved(group)"
              >
                {{ group.project_approved ? 'Project complete ✓' : 'Mark complete' }}
              </button>
            </div>
          </div>
          <ul>
            <li v-for="member in savedMembers(group.id)" :key="member.id" class="member-row">
              <span class="avatar">{{ member.full_name.charAt(0).toUpperCase() }}</span>
              <span class="who">
                <span class="name">{{ member.full_name }}</span>
                <span class="faint matric">{{ member.matric_number }}</span>
              </span>
              <div class="member-score">
                <label v-for="part in PROJECT_PARTS" :key="part.key" class="part">
                  <span class="part-label">{{ part.label }}</span>
                  <input
                    type="number"
                    min="0"
                    :max="part.max"
                    class="input score-field"
                    placeholder="—"
                    :title="`${part.label} for ${member.full_name}, out of ${part.max}`"
                    :value="partValue(member, part)"
                    @input="scoreDrafts[draftKey(member, part)] = $event.target.value"
                    @keydown.enter="saveStudentScore(member)"
                  />
                </label>
                <span class="part-total">
                  <strong>{{ draftTotal(member) ?? '—' }}</strong><span class="faint">/{{ PROJECT_MAX }}</span>
                </span>
                <BaseButton
                  size="sm"
                  :variant="hasDraft(member) ? 'primary' : 'secondary'"
                  :loading="savingScore === member.id"
                  @click="saveStudentScore(member)"
                >
                  Save
                </BaseButton>
              </div>
            </li>
          </ul>
        </article>
      </div>
    </section>
  </div>
</template>

<style scoped>
.page {
  gap: 20px;
}

.controls {
  padding: 22px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.controls-head h3 {
  font-size: 18px;
}
.controls-head p {
  margin: 2px 0 0;
  font-size: 13.5px;
}

.controls-actions {
  margin-left: auto;
}

.hint {
  margin: 0;
  font-size: 13.5px;
}

.preview,
.saved {
  padding: 22px;
}
.preview-head,
.saved-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}
.preview-head h3,
.saved-head h3 {
  font-size: 18px;
}
.preview-head p,
.saved-head p {
  margin: 2px 0 0;
  font-size: 13.5px;
}
.preview-actions {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}

.bulk-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 14px;
  padding: 14px 16px;
  margin-bottom: 16px;
  border: 1px dashed var(--border);
  border-radius: var(--radius);
  background: var(--surface-2);
}
.bulk-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 220px;
  flex: 1;
}
.bulk-copy strong {
  font-size: 14.5px;
  font-family: var(--font-heading);
}
.bulk-copy span {
  font-size: 13px;
}
.bulk-fields {
  display: flex;
  align-items: flex-end;
  flex-wrap: wrap;
  gap: 10px;
}

.group-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
  gap: 14px;
}

.group {
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 16px;
  background: var(--surface);
}

.group-head {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 10px;
}
.group-head h4 {
  font-size: 16px;
}
.group-badges {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.badge.toggle {
  border: 1px solid transparent;
  cursor: pointer;
  font-weight: 600;
  font-size: 12px;
}
.badge.faint-badge {
  background: var(--surface-2);
  color: var(--faint);
}
.badge.success {
  background: var(--success-soft, #e3f7e8);
  color: var(--success, #1a7f37);
}

.member-row {
  flex-wrap: wrap;
}
.member-score {
  flex-basis: 100%;
  display: flex;
  align-items: flex-end;
  flex-wrap: wrap;
  gap: 8px;
  padding: 6px 0 4px 42px;
}
.part {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.part-label {
  font-size: 11.5px;
  color: var(--muted);
  font-weight: 600;
}
.score-field {
  width: 74px;
  padding: 6px 8px;
  font-size: 14px;
}
.part-total {
  align-self: center;
  margin-top: 16px;
  font-size: 14px;
  min-width: 52px;
}

.group ul {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}
.group li {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 0;
  border-bottom: 1px solid var(--border);
}
.group li:last-child {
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

.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.25s ease, transform 0.25s ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
  transform: translateY(6px);
}

@media (max-width: 640px) {
  .controls-actions {
    width: 100%;
  }
}
</style>
