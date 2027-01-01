import http from 'node:http'
import { defineConfig } from 'vite'

const apiTarget = process.env.VITE_API_TARGET || 'http://127.0.0.1:8765'

export default defineConfig({
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: apiTarget,
        agent: new http.Agent({ keepAlive: false }),
        timeout: 35_000,
        proxyTimeout: 35_000,
      },
    },
  },
})
