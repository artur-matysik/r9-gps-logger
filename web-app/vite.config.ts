import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, loadEnv } from 'vite'

function normalizeBase(path?: string): string {
  if (!path || path === '/' || path === '.') return '/'
  return `/${path.replace(/^\/+|\/+$/g, '')}/`
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const base = normalizeBase(env.VITE_BASE_PATH || process.env.VITE_BASE_PATH)
  const apiPrefix = `${base.replace(/\/$/, '')}/api`

  return {
    base,
    plugins: [
      react(),
      tailwindcss(),
    ],
    server: {
      proxy: {
        ...(base !== '/' ? {
          [apiPrefix]: {
            target: 'http://localhost:3000',
            changeOrigin: true,
            rewrite: (path: string) => path.replace(new RegExp(`^${base.replace(/\/$/, '')}`), ''),
          },
        } : {}),
        '/api': {
          target: 'http://localhost:3000',
          changeOrigin: true,
        },
      },
    },
  }
})
