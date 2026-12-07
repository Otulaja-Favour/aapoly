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
  updateStudent
} from '@/lib/api'
import { buildGroups } from '@/lib/grouping'
import { isLastYear } from '@/lib/departments'
import { PROJECT_MAX } from '@/lib/grading'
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

// Project mark (out of 50) is entered per student, so each group member is scored
// on their own (e.g. their presentation). Drafts hold unsaved input by student id.
const scoreDrafts = ref({})
const savingScore = ref('')

const scoreValue = (student) =>
  student.id in scoreDrafts.value ? scoreDrafts.value[student.id] : student.project_score ?? ''

async function saveStudentScore(student) {
  const raw = scoreDrafts.value[student.id]
  const score =
    raw === '' || raw === undefined || raw === null ? null : Math.round(Number(raw))
  if (score !== null && (!Number.isFinite(score) || score < 0 || score > PROJECT_MAX)) {
    toast.error(`Enter a score between 0 and ${PROJECT_MAX}.`)
    return
  }
  savingScore.value = student.id
  try {
    await updateStudent(student.id, { project_score: score })
    student.project_score = score
    delete scoreDrafts.value[student.id]
    toast.success(
      score === null
        ? `${student.full_name}'s score cleared.`
        : `${student.full_name} scored ${score}/${PROJECT_MAX}.`
    )
  } catch (err) {
    toast.error(err.message || 'Could not save the project score.')
  } finally {
    savingScore.value = ''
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
                :title="group.project_approved ? 'Project complete — click to revoke' : 'Mark project complete (unlocks certificates)'"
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
              <span class="member-score">
                <input
                  type="number"
                  min="0"
                  :max="PROJECT_MAX"
                  class="input score-field"
                  placeholder="—"
                  :title="`Score ${member.full_name} out of ${PROJECT_MAX}`"
                  :value="scoreValue(member)"
                  @input="scoreDrafts[member.id] = $event.target.value"
                  @keydown.enter="saveStudentScore(member)"
                />
                <span class="faint score-max">/{{ PROJECT_MAX }}</span>
                <BaseButton
                  size="sm"
                  variant="secondary"
                  :loading="savingScore === member.id"
                  @click="saveStudentScore(member)"
                >
                  Save
                </BaseButton>
              </span>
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
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}
.score-field {
  width: 66px;
  padding: 7px 10px;
  font-size: 14px;
}
.score-max {
  font-size: 13px;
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
