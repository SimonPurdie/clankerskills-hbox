import { defineConfig } from 'tsup';

// Keep Fastify's dependency tree in the bundle to avoid hundreds of HDD reads.
export default defineConfig({
  noExternal: [/.*/],
  shims: true,
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
});
