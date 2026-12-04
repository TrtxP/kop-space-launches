import fs from 'node:fs'
import path from 'node:path'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import babel from '@rolldown/plugin-babel'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, type Plugin } from 'vite'

function vercelApiDevPlugin(): Plugin {
  const apiDir = path.resolve(process.cwd(), 'api')

  return {
    name: 'vercel-api-dev',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const rawUrl = req.url ?? '/'
        const requestUrl = new URL(rawUrl, `http://${req.headers.host || 'localhost'}`)
        const match = /^\/api\/([a-z0-9-]+)$/i.exec(requestUrl.pathname)
        if (!match) {
          next()
          return
        }

        const routeName = match[1]
        if (routeName.startsWith('_')) {
          next()
          return
        }

        const filePath = path.join(apiDir, `${routeName}.ts`)
        if (!fs.existsSync(filePath)) {
          res.statusCode = 404
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ message: 'API route not found.' }))
          return
        }

        const controller = new AbortController()
        const onClose = () => {
          if (!res.writableFinished) {
            controller.abort()
          }
        }
        res.on('close', onClose)

        try {
          const mod = await server.ssrLoadModule(`/api/${routeName}.ts`)
          const method = (req.method ?? 'GET').toUpperCase()
          const handler = mod[method]

          if (typeof handler !== 'function') {
            res.statusCode = 405
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify({ message: 'Method Not Allowed' }))
            return
          }

          const headers = new Headers()
          for (const [key, value] of Object.entries(req.headers)) {
            if (typeof value === 'string') {
              headers.set(key, value)
            } else if (Array.isArray(value)) {
              for (const entry of value) headers.append(key, entry)
            }
          }

          const webRequest = new Request(requestUrl.toString(), {
            method,
            headers,
            signal: controller.signal,
          })

          const webResponse = (await handler(webRequest)) as Response

          res.statusCode = webResponse.status
          webResponse.headers.forEach((value, key) => {
            res.setHeader(key, value)
          })

          const body = Buffer.from(await webResponse.arrayBuffer())
          res.end(body)
        } catch (error) {
          server.ssrFixStacktrace(error as Error)
          res.statusCode = 500
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ message: 'Internal Server Error' }))
        } finally {
          res.off('close', onClose)
        }
      })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    vercelApiDevPlugin(),
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    tailwindcss(),
  ],
})
