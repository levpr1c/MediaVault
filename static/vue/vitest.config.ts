import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath, URL } from 'node:url'

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'happy-dom',
    globals: true,
    include: ['src/**/*.{test,spec}.{js,ts}'],
    // happy-dom 21 eagerly rejects `Animation#finished` on cancel with no
    // observer; the shim attaches the missing handler. See its docstring.
    setupFiles: ['src/__tests__/setupHappyDom.ts'],
  },
})
