import { createRouter, createWebHistory } from 'vue-router'
import { useAuthStore } from '@/stores/auth'

/** Where each role lands after sign-in (also used to bounce them off other areas). */
const HOME_BY_ROLE = { admin: 'admin-dashboard', school: 'school' }
const homeFor = (role) => ({ name: HOME_BY_ROLE[role] || 'admin-dashboard' })

const routes = [
  { path: '/', name: 'home', component: () => import('@/views/Home.vue') },
  { path: '/student', name: 'student', component: () => import('@/views/StudentPortal.vue') },
  {
    path: '/certificate/:matric',
    name: 'certificate',
    component: () => import('@/views/Certificate.vue')
  },
  { path: '/quiz/:matric', name: 'quiz', component: () => import('@/views/Quiz.vue') },
  {
    path: '/panel/login',
    name: 'admin-login',
    component: () => import('@/views/admin/AdminLogin.vue')
  },
  {
    path: '/panel',
    component: () => import('@/views/admin/AdminLayout.vue'),
    // Admin by default; the school pages below opt back in to the school role.
    meta: { requiresAuth: true, roles: ['admin'] },
    children: [
      { path: '', name: 'admin-dashboard', component: () => import('@/views/admin/Dashboard.vue') },
      { path: 'students', name: 'admin-students', component: () => import('@/views/admin/Students.vue') },
      { path: 'groups', name: 'admin-groups', component: () => import('@/views/admin/Groups.vue') },
      { path: 'attendance', name: 'admin-attendance', component: () => import('@/views/admin/Attendance.vue') },
      { path: 'projects', name: 'admin-projects', component: () => import('@/views/admin/Projects.vue') },
      { path: 'quiz', name: 'admin-quiz', component: () => import('@/views/admin/Quiz.vue') },
      { path: 'performance', name: 'admin-performance', component: () => import('@/views/admin/Performance.vue') },
      // Admin-only: manage school sign-in accounts + read the activity log.
      { path: 'school-access', name: 'admin-school-access', component: () => import('@/views/admin/SchoolAccess.vue') },
      // The school role's only view: performance, fees, certificates, download.
      {
        path: 'school',
        name: 'school',
        component: () => import('@/views/admin/SchoolPerformance.vue'),
        meta: { roles: ['admin', 'school'] }
      }
    ]
  },
  { path: '/:pathMatch(.*)*', redirect: '/' }
]

const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior: () => ({ top: 0 })
})

router.beforeEach(async (to) => {
  const auth = useAuthStore()
  await auth.ready()

  if (to.meta.requiresAuth && !auth.isAuthenticated) {
    return { name: 'admin-login', query: { redirect: to.fullPath } }
  }

  if (to.name === 'admin-login' && auth.isAuthenticated) {
    return homeFor(auth.user?.role)
  }

  // Role gate: keep the school role out of the admin area (and vice-versa).
  const roles = to.meta.roles
  if (roles && auth.isAuthenticated && !roles.includes(auth.user?.role)) {
    return homeFor(auth.user?.role)
  }
})

export default router
