import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: '/thunderstorm-scene/',
  plugins: [react()],
  build: {
    target: 'es2020',
  },
});
