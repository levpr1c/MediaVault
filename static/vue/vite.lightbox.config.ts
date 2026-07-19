import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath, URL } from 'node:url'

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
  build: {
    outDir: fileURLToPath(new URL('../dist', import.meta.url)),
    emptyOutDir: false,
    lib: {
      entry: fileURLToPath(new URL('./src/bridge/lightbox-bridge.ts', import.meta.url)),
      formats: ['iife'],
      name: 'LightboxBridge',
      fileName: () => 'lightbox-bridge.js',
    },
    cssCodeSplit: false,
    rollupOptions: {
      external: [],
    },
  },
})
