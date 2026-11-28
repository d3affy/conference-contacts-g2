import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  server: {proxy: {'/api':'http://127.0.0.1:8787'}},
  build: { rollupOptions: { input: { glasses: resolve('index.html'), telegram: resolve('mini.html') } } },
});
