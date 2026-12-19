import { dirname, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';

// A política de conteúdo só no build: em desenvolvimento o Vite precisa de scripts inline (HMR).
// Imagens de fora só as dos logótipos das ações (Financial Modeling Prep, como o OpenBar).
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://financialmodelingprep.com; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'";
const csp = (): Plugin => ({
  name: 'candledesk-csp',
  apply: 'build',
  transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' }],
});

// Os logótipos das moedas (cryptocurrency-icons, CC0): vão no build como ficheiros da app.
const coinIcons = resolve(dirname(createRequire(import.meta.url).resolve('cryptocurrency-icons/package.json')), 'svg/color');

// O código partilhado vai dentro do bundle do processo principal: a app instalada não precisa
// de node_modules (o electron-builder não tem de lidar com os workspaces do npm).
const bundled = { externalizeDeps: { exclude: ['@candledesk/shared'] } };

export default defineConfig({
  // O electron-updater também vai no bundle: a app instalada não leva node_modules.
  main: { build: { externalizeDeps: { exclude: ['@candledesk/shared', 'electron-updater'] } } },
  preload: { build: { ...bundled } },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    resolve: { alias: { '@coin-icons': coinIcons } },
    build: { rollupOptions: { input: resolve(__dirname, 'src/renderer/index.html') } },
    server: { port: 5410, strictPort: true },
    plugins: [react(), csp()],
  },
});
