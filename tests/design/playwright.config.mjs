// Design-Tests. Aufruf in diesem Ordner: npm ci, dann npm test
// Unter Windows läuft das installierte Edge (dieselbe Engine wie WebView2), sonst Chromium von Playwright.
import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

// Die Website liegt noch nicht in jedem Zweig.
const website = existsSync(new URL('../../website/vorschau.mjs', import.meta.url));

export default defineConfig({
  testDir: '.',
  testMatch: website ? '*.spec.mjs' : ['dashboard.spec.mjs', 'regeln.spec.mjs'],
  outputDir: 'ergebnis',
  timeout: 30_000,
  forbidOnly: !!process.env.CI,
  reporter: 'list',
  use: {
    browserName: 'chromium',
    channel: process.platform === 'win32' ? 'msedge' : undefined,
    locale: 'de-DE',
    timezoneId: 'Europe/Berlin',
    actionTimeout: 10_000,   // Hängt ein Klick, fällt das trotz langer Tests schnell auf
    trace: 'retain-on-failure',
  },
});
