import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { apiDevPlugin } from './dev/vite-api-plugin';

// EdgeOne Makers publishes the local preview under a path prefix. An undefined
// base is treated as "/" by Vite, so a real deployment needs no special case.
export default defineConfig({
  base: process.env.EDGEONE_PREVIEW_ASSET_PREFIX,
  plugins: [react(), apiDevPlugin()],
});
