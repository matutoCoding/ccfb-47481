import { defineConfig } from 'vite';

// 纯前端项目: 无框架, 手写 TS UI / WebGPU。
// base './' 让 dist 产物可在任意静态路径下托管。
export default defineConfig({
  base: './',
  server: {
    host: '127.0.0.1',
    port: 5180,
    strictPort: false,
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
  },
});
