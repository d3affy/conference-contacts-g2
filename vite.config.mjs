import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  build: { rollupOptions: { input: { glasses: resolve('index.html'), telegram: resolve('mini.html') } } },
});
