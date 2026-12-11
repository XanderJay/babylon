import { defineConfig } from 'vite';

export default defineConfig({
  root: 'client',
  server: {
    host: '0.0.0.0', // или например '192.168.1.50'
    port: 5000,
    proxy: {
      '/socket.io': {
        target: 'http://127.0.0.1:3000',
        ws: true,
        changeOrigin: true,
      },
    },
  },
  assetsInclude: ['**/*.glb'],
  build: {
    outDir: '../dist',
    emptyOutDir: true,
  },
});