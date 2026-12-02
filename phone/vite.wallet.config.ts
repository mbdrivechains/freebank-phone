import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { fileURLToPath } from 'node:url';

// The phone wallet's own build (phase 1, easynet only): `npx vite build -c vite.wallet.config.ts` -> dist-wallet/.
// WALLET_SERVERS: JSON [{base, who}] listed on the server screen, unranked, each saying whose it is (easynet only;
// a mainnet build presets nothing). WALLET_FAUCET: easynet's faucet, asked from the phone's own browser.
const servers = JSON.parse(process.env.WALLET_SERVERS ?? '[]');
const faucet = process.env.WALLET_FAUCET ?? 'https://faucet.ecxfreebank.com';
// WALLET_COMMIT: the commit it's built from, shown in Settings (deploy-wallet.sh sets it).
const commit = process.env.WALLET_COMMIT ?? 'dev';

export default defineConfig({
  root: 'wallet',
  publicDir: '../public',
  // The root is wallet/, so name the Svelte config (its TypeScript preprocessing) explicitly.
  plugins: [svelte({ hot: false, configFile: fileURLToPath(new URL('./svelte.config.js', import.meta.url)) })],
  define: { __WALLET_SERVERS__: JSON.stringify(servers), __WALLET_FAUCET__: JSON.stringify(faucet), __WALLET_COMMIT__: JSON.stringify(commit) },
  base: './',
  build: {
    outDir: '../dist-wallet',
    emptyOutDir: true,
    target: ['safari16', 'chrome109', 'firefox115'],
    modulePreload: { polyfill: false },
    assetsInlineLimit: 0,
    sourcemap: false,
  },
});
