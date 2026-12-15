import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import path from 'node:path';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'camera-preview-root-html',
      generateBundle(_options, bundle) {
        const preview = bundle['camera-preview.html'];
        if (preview) {
          preview.fileName = 'index.html';
          bundle['index.html'] = preview;
          delete bundle['camera-preview.html'];
        }
      },
    },
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
  build: {
    outDir: 'dist-camera-preview',
    emptyOutDir: true,
    rollupOptions: {
      input: path.resolve(__dirname, 'camera-preview.html'),
    },
  },
});
