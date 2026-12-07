import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [vue()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.CAD_STUDIO_API_ORIGIN || 'http://127.0.0.1:8080',
        changeOrigin: true,
      },
    },
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 6500,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('@mlightcad')) return 'engine-cad';
          if (id.includes('online-3d-viewer') || id.includes('web-ifc')) return 'engine-model';
          if (id.includes('node_modules/vue') || id.includes('node_modules/pinia')) return 'vendor-vue';
          return undefined;
        },
      },
    },
  },
});
