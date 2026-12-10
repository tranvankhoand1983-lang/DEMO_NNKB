import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    allowedHosts: ['tranminhnguyet005.id.vn', 'www.tranminhnguyet005.id.vn', 'localhost', '127.0.0.1']
  },
  preview: {
    allowedHosts: ['tranminhnguyet005.id.vn', 'www.tranminhnguyet005.id.vn', 'localhost', '127.0.0.1']
  }
})
