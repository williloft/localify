import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    // The libraries' licence texts, linked from the footer. Those only used in
    // workers (lamejs, fflate) are not included here and lie in public/licenses.
    license: { fileName: 'licenses.txt' },
  },
})
