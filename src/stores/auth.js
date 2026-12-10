import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { findSchoolUser, logActivity } from '@/lib/api'

// Two ways in:
//   • Admin  — the shared passcode from VITE_ADMIN_PASSCODE (no username).
//   • School — a named account kept in the class_users table, so every action can
//              be attributed to a real person in the activity log.
const PASSCODE = import.meta.env.VITE_ADMIN_PASSCODE || ''
const STORAGE_KEY = 'aapoly.admin.session'

/** SHA-256 of a value as lowercase hex — used for school account passwords. */
export async function hashSecret(value) {
  const data = new TextEncoder().encode(String(value))
  const digest = await crypto.subtle.digest('SHA-256', data)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export const useAuthStore = defineStore('auth', () => {
  const user = ref(null)
  const loading = ref(false)
  const initialized = ref(false)

  const isAuthenticated = computed(() => Boolean(user.value))
  const isAdmin = computed(() => user.value?.role === 'admin')
  const isSchool = computed(() => user.value?.role === 'school')

  function ready() {
    if (!initialized.value) {
      try {
        const raw = localStorage.getItem(STORAGE_KEY)
        if (raw) user.value = JSON.parse(raw)
      } catch {
        user.value = null
      }
      initialized.value = true
    }
    return Promise.resolve()
  }

  async function signIn({ username, passcode } = {}) {
    loading.value = true
    try {
      const name = String(username || '').trim().toLowerCase()

      if (!name) {
        // No username → admin passcode sign-in.
        if (!PASSCODE) {
          throw new Error(
            'No admin passcode is configured. Set VITE_ADMIN_PASSCODE in your .env file.'
          )
        }
        if (passcode !== PASSCODE) throw new Error('Incorrect passcode.')
        user.value = { role: 'admin', name: 'Administrator', since: Date.now() }
      } else {
        // Named account (school staff).
        const account = await findSchoolUser(name)
        if (!account) throw new Error('No account with that username.')
        const hash = await hashSecret(passcode)
        if (hash !== account.password) throw new Error('Incorrect password.')
        user.value = {
          id: account.id,
          role: account.role || 'school',
          name: account.full_name,
          username: account.username,
          since: Date.now()
        }
        if (user.value.role === 'school') {
          logActivity({
            user_id: account.id,
            user_name: account.full_name,
            role: 'school',
            action: 'Signed in'
          })
        }
      }

      localStorage.setItem(STORAGE_KEY, JSON.stringify(user.value))
      return user.value
    } finally {
      loading.value = false
    }
  }

  function signOut() {
    if (user.value?.role === 'school') {
      logActivity({
        user_id: user.value.id,
        user_name: user.value.name,
        role: 'school',
        action: 'Signed out'
      })
    }
    user.value = null
    try {
      localStorage.removeItem(STORAGE_KEY)
    } catch {
      /* ignore */
    }
  }

  return { user, loading, isAuthenticated, isAdmin, isSchool, ready, signIn, signOut }
})
