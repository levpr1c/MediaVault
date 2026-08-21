import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath, URL } from 'node:url'

export default defineConfig({
  base: '/static/dist/content-mgmt/',
  define: {
    'process.env': {},
  },
  plugins: [
    vue(),
    tailwindcss(),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  build: {
    outDir: fileURLToPath(new URL('../dist/content-mgmt', import.meta.url)),
    emptyOutDir: true,
    cssCodeSplit: false,
    rollupOptions: {
      input: fileURLToPath(new URL('./content-mgmt.html', import.meta.url)),
      output: {
        format: 'es',
        entryFileNames: 'assets/content-mgmt.js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: (info) => {
          if (info.name === 'style.css') return 'assets/content-mgmt.css'
          return 'assets/[name]-[hash].[ext]'
        },
      },
    },
  },
})
