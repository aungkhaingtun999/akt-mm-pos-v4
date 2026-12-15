import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import path from 'node:path';

const projectRoot = __dirname;

export default defineConfig({
  root: path.resolve(projectRoot, 'camera-preview-site'),
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': projectRoot,
    },
  },
  build: {
    outDir: path.resolve(projectRoot, 'dist-camera-preview'),
    emptyOutDir: true,
  },
});
