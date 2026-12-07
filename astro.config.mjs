// @ts-check
import { defineConfig } from 'astro/config';

const privateJourneyPreview = process.env.VNM_PRIVATE_JOURNEY_PREVIEW === '1';
const privatePreviewViteConfig = privateJourneyPreview ? {
  server: {
    host: '127.0.0.1',
    port: 4323,
    strictPort: true,
    proxy: {
      '/review-media/': {
        target: 'http://127.0.0.1:4331',
        changeOrigin: false,
        rewrite: (requestPath) => requestPath.replace(/^\/review-media(?:\/images)?\//, '/images/'),
      },
    },
  },
} : {};

// https://astro.build/config
export default defineConfig({
  vite: {
    ...privatePreviewViteConfig,
    build: {
      rolldownOptions: {
        output: {
          // Preserve Three.js module initialization order after splitting the engine.
          strictExecutionOrder: true,
          codeSplitting: {
            groups: [
              {
                name: "three-engine",
                test: /node_modules[\\/]three[\\/]/,
                minSize: 400_000,
                maxSize: 500_000,
                entriesAware: true,
              },
            ],
          },
        },
      },
    },
  },
});
