import { fileURLToPath, URL } from 'node:url'
import { existsSync } from 'node:fs'
import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'

/**
 * Runs the Vercel functions in api/ inside the dev server, so /api/quiz and
 * /api/verify-payment work on localhost the same way they do in production.
 */
function vercelApiInDev() {
  return {
    name: 'vercel-api-in-dev',
    apply: 'serve',
    configureServer(server) {
      // The functions read their settings from process.env, as on Vercel.
      Object.assign(process.env, loadEnv(server.config.mode, process.cwd(), ''))

      server.middlewares.use(async (req, res, next) => {
        const match = /^\/api\/([a-z0-9-]+)\/?(?:\?.*)?$/i.exec(req.url || '')
        if (!match) return next()
        const file = fileURLToPath(new URL(`./api/${match[1]}.js`, import.meta.url))
        if (!existsSync(file)) return next()
        try {
          const mod = await server.ssrLoadModule(file)
          await mod.default(req, res)
        } catch (error) {
          res.statusCode = 500
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ error: error.message }))
        }
      })
    }
  }
}

export default defineConfig({
  plugins: [vue(), vercelApiInDev()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url))
    }
  },
  server: {
    port: 5173
  }
})
