import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  base: './',
  plugins: [vue()],
  build: {
    outDir: 'dist-renderer',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/tabulator-tables/')) return 'grid'
          if (/\/(?:@codemirror|@lezer|codemirror)\//.test(id)) return 'editor'
        },
      },
    },
  },
})
