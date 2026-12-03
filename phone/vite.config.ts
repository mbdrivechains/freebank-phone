import { defineConfig } from 'vitest/config';
import { svelte } from '@sveltejs/vite-plugin-svelte';

// The page's build, shown in its footer and sent with a report: the commit it was built from, which the deploy passes
// as PAGE_BUILD (it builds from a git archive, which has no git); "dev" otherwise. The version in package.json stopped
// meaning anything (ux, 12-02: every build said v0.5.0).
const build = /^[0-9a-f]{7,40}$/.test(process.env.PAGE_BUILD ?? '') ? process.env.PAGE_BUILD! : 'dev';

export default defineConfig({
  plugins: [svelte({ hot: false })],
  define: { __PAGE_BUILD__: JSON.stringify(build) },
  base: './',
  build: {
    outDir: 'dist',
    target: ['safari16', 'chrome109', 'firefox115'],
    modulePreload: { polyfill: false },
    assetsInlineLimit: 0, // everything as files: the relay's CSP allows only 'self'
    sourcemap: false,
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    setupFiles: ['src/test-setup.ts'],
  },
});
