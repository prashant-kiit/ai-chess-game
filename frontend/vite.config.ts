import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  devtools: {
    // Remove this `apply` property to enable devtools for build as well
    apply: 'serve',
  },
  plugins: [react()],
  server: {
    // Accept connections from outside the container.
    host: true,
    port: 5173,
    // Bind mounts on macOS don't deliver filesystem events, so HMR needs polling.
    watch: { usePolling: true },
  },
})
