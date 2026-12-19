<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import BaseButton from '@/components/BaseButton.vue'
import ConfigNotice from '@/components/ConfigNotice.vue'
import ConfirmModal from '@/components/ConfirmModal.vue'
import {
  createSchoolUser,
  deleteSchoolUser,
  listActivity,
  listSchoolUsers,
  logActivity
} from '@/lib/api'
import { hashSecret, useAuthStore } from '@/stores/auth'
import { toast } from '@/lib/toast'

// Admin-only: hand out the named accounts the school role signs in with, and
// review everything those accounts have done.
const auth = useAuthStore()

const users = ref([])
const activity = ref([])
const loading = ref(true)
const refreshing = ref(false)

const form = ref({ full_name: '', username: '', password: '' })
const creating = ref(false)

const pendingDelete = ref(null)
const deleting = ref(false)

const now = ref(Date.now())
let ticker = null
let poll = null

/** Relative "time since" for audit context. */
function timeAgo(iso) {
  if (!iso) return ''
  const seconds = Math.max(0, Math.floor((now.value - new Date(iso).getTime()) / 1000))
  if (seconds < 5) return 'just now'
  if (seconds < 60) return `${seconds}s ago`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d ago`
  return new Date(iso).toLocaleDateString()
}
const fullTime = (iso) => (iso ? new Date(iso).toLocaleString() : '')

async function load() {
  try {
    const [u, a] = await Promise.all([
      listSchoolUsers().catch(() => []),
      listActivity().catch(() => [])
    ])
    users.value = u || []
    activity.value = a || []
  } catch (err) {
    toast.error(err.message || 'Could not load school data.')
  } finally {
    loading.value = false
  }
}

async function refreshActivity() {
  refreshing.value = true
  try {
    activity.value = (await listActivity().catch(() => [])) || []
  } finally {
    refreshing.value = false
  }
}

async function addAccount() {
  const full_name = form.value.full_name.trim()
  const username = form.value.username.trim().toLowerCase()
  const password = form.value.password.trim()
  if (!full_name) return toast.error('Enter the staff name.')
  if (!/^[a-z0-9._-]{3,}$/.test(username)) {
    return toast.error('Username: 3+ characters, letters/numbers/._- only.')
  }
  if (password.length < 4) return toast.error('Password must be at least 4 characters.')
  if (users.value.some((u) => u.username === username)) {
    return toast.error('That username is already taken.')
  }

  creating.value = true
  try {
    const password_hash = await hashSecret(password)
    const created = await createSchoolUser({ username, full_name, password: password_hash, role: 'school' })
    const row = Array.isArray(created) ? created[0] : created
    users.value.push(row || { id: `tmp-${Date.now()}`, username, full_name, role: 'school' })
    form.value = { full_name: '', username: '', password: '' }
    logActivity({
      user_id: auth.user?.id || null,
      user_name: auth.user?.name || 'Administrator',
      role: 'admin',
      action: 'Created school account',
      detail: `${full_name} (${username})`
    })
    toast.success(`Account created for ${full_name}.`)
  } catch (err) {
    toast.error(err.message || 'Could not create the account.')
  } finally {
    creating.value = false
  }
}

async function confirmDelete() {
  const target = pendingDelete.value
  deleting.value = true
  try {
    await deleteSchoolUser(target.id)
    users.value = users.value.filter((u) => u.id !== target.id)
    logActivity({
      user_id: auth.user?.id || null,
      user_name: auth.user?.name || 'Administrator',
      role: 'admin',
      action: 'Removed school account',
      detail: `${target.full_name} (${target.username})`
    })
    toast.success(`Removed ${target.full_name}.`)
    pendingDelete.value = null
  } catch (err) {
    toast.error(err.message || 'Could not remove the account.')
  } finally {
    deleting.value = false
  }
}

const roleLabel = (role) => ({ admin: 'Admin', school: 'School' }[role] || role)

onMounted(() => {
  load()
  ticker = setInterval(() => (now.value = Date.now()), 30000)
  poll = setInterval(refreshActivity, 20000)
})
onBeforeUnmount(() => {
  clearInterval(ticker)
  clearInterval(poll)
})
</script>

<template>
  <div class="stack page">
    <ConfigNotice />

    <section class="card intro">
      <div>
        <h3>School access</h3>
        <p class="muted">
          Give the school office their own named sign-ins. Each account can view student performance,
          fees and certificates, download the sheet, and release results for the admin to approve —
          it can't edit anything. Everything they do is recorded below.
        </p>
      </div>
    </section>

    <section class="card panel">
      <h4>Accounts</h4>
      <form class="add-form" @submit.prevent="addAccount">
        <label class="edit-field">
          <span>Staff name</span>
          <input v-model="form.full_name" class="input" placeholder="e.g. Mrs Adeyemi" />
        </label>
        <label class="edit-field">
          <span>Username</span>
          <input v-model="form.username" class="input" placeholder="e.g. school" autocomplete="off" />
        </label>
        <label class="edit-field">
          <span>Password</span>
          <input v-model="form.password" class="input" type="text" placeholder="min 4 characters" autocomplete="off" />
        </label>
        <BaseButton type="submit" :loading="creating">Add account</BaseButton>
      </form>

      <p v-if="loading" class="muted small">Loading…</p>
      <p v-else-if="!users.length" class="muted small">No school accounts yet.</p>
      <ul v-else class="accounts">
        <li v-for="u in users" :key="u.id">
          <span class="acc-main">
            <strong>{{ u.full_name }}</strong>
            <span class="faint">@{{ u.username }}</span>
          </span>
          <span class="badge faint-badge">{{ roleLabel(u.role) }}</span>
          <button type="button" class="del" title="Remove account" @click="pendingDelete = u">✕</button>
        </li>
      </ul>
    </section>

    <section class="card panel">
      <div class="panel-head">
        <h4>Activity log</h4>
        <BaseButton size="sm" variant="secondary" :loading="refreshing" @click="refreshActivity">Refresh</BaseButton>
      </div>
      <p v-if="!activity.length" class="muted small">Nothing recorded yet.</p>
      <div v-else class="log-wrap">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Who</th>
              <th>Action</th>
              <th>Detail</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="a in activity" :key="a.id">
              <td class="when" :title="fullTime(a.created_at)">{{ timeAgo(a.created_at) }}</td>
              <td>
                <span class="who">{{ a.user_name || '—' }}</span>
                <span class="badge faint-badge">{{ roleLabel(a.role) }}</span>
              </td>
              <td>{{ a.action }}</td>
              <td class="detail-text">{{ a.detail || '—' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <ConfirmModal
      :open="Boolean(pendingDelete)"
      title="Remove account?"
      :message="pendingDelete ? `${pendingDelete.full_name} will lose access to the school area. Their past activity stays in the log.` : ''"
      confirm-label="Remove"
      :loading="deleting"
      @confirm="confirmDelete"
      @cancel="pendingDelete = null"
    />
  </div>
</template>

<style scoped>
.page {
  gap: 20px;
}
.intro {
  padding: 20px 22px;
}
.intro h3 {
  font-size: 18px;
}
.intro p {
  margin: 6px 0 0;
  font-size: 14px;
  line-height: 1.5;
}
.panel {
  padding: 18px 20px;
}
.panel h4 {
  font-size: 15px;
  margin: 0 0 14px;
}
.panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}
.panel-head h4 {
  margin: 0;
}
.small {
  font-size: 13px;
}
.add-form {
  display: grid;
  grid-template-columns: 1.4fr 1fr 1fr auto;
  gap: 12px;
  align-items: end;
  margin-bottom: 16px;
}
.edit-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 13px;
  font-weight: 600;
}
.accounts {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}
.accounts li {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 0;
  border-top: 1px solid var(--border);
}
.acc-main {
  display: flex;
  flex-direction: column;
  margin-right: auto;
}
.acc-main .faint {
  font-size: 12.5px;
}
.del {
  border: 0;
  background: none;
  color: var(--faint);
  font-size: 15px;
  cursor: pointer;
  padding: 4px 8px;
  border-radius: var(--radius-sm);
}
.del:hover {
  background: var(--danger-soft);
  color: var(--danger);
}
.badge.faint-badge {
  background: var(--surface-2);
  color: var(--faint);
}
.log-wrap {
  overflow: auto;
  max-height: 60vh;
}
table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  font-size: 14px;
}
th {
  text-align: left;
  padding: 10px;
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--muted);
  font-weight: 600;
  border-bottom: 1px solid var(--border);
  position: sticky;
  top: 0;
  background: var(--surface);
}
td {
  padding: 10px;
  border-bottom: 1px solid var(--border);
  vertical-align: top;
}
.when {
  white-space: nowrap;
  color: var(--muted);
}
.who {
  margin-right: 6px;
}
.detail-text {
  color: var(--muted);
}
.accounts .badge,
td .badge {
  font-size: 11px;
  padding: 1px 7px;
}

@media (max-width: 720px) {
  .add-form {
    grid-template-columns: 1fr;
  }
}
</style>
