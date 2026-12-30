// Prüft die Designregeln aus docs/DESIGNREGELN.md: gemessen in jeder Ansicht, dazu der Quelltext.
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { bild } from './hilfe.mjs';
import { pruefeRegeln } from './regeln.mjs';
import { starteServer } from './server.mjs';

let server;
test.beforeAll(async () => { server = await starteServer(); });
test.afterAll(() => server.ende());

for (const [breite, hoehe] of [[1920, 1080], [1366, 768]]) {
  test(`Designregeln ${breite}x${hoehe}`, async ({ page }, info) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: breite, height: hoehe });
    const funde = new Map();
    const messen = async ansicht => {
      await page.waitForTimeout(350);
      // halb eingeblendet stimmt der Kontrast nicht: laufende Übergänge abwarten
      await page.evaluate(() => Promise.allSettled(document.getAnimations().filter(a => a.effect.getComputedTiming().endTime < 2000).map(a => a.finished)));
      for (const f of await page.evaluate(pruefeRegeln)) if (!funde.has(f)) funde.set(f, ansicht);
      await bild(page, info, ansicht);
    };
    const start = async (zusatz = '') => { await page.goto(server.adresse + zusatz); await expect(page.locator('#song-title')).toHaveText('Leise Regler'); };

    await start();
    await messen('start');
    for (const t of ['notes', 'cal', 'lyrics']) {
      await page.locator(`.seg button.tab[data-tab="${t}"], .seg button.tab[data-pane="${t}"]`).first().click();
      await messen(`reiter-${t}`);
    }
    for (const g of ['clock', 'weather', 'media', 'graphs', 'timer', 'agenda', 'disks']) {
      await page.evaluate(k => window.openBig(k), g);
      await messen(`gross-${g}`);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(400);
    }
    await page.locator('#vol-btn').click();
    await messen('lautstaerke');
    await page.keyboard.press('Escape');

    await page.locator('#btn-set').click();
    const seiten = await page.locator('#set-nav [data-page]:visible').evaluateAll(b => b.map(x => x.dataset.page));
    for (const s of seiten) { await page.locator(`#set-nav [data-page="${s}"]`).click(); await messen(`einstellungen-${s}`); }
    await page.locator('#set-nav [data-page="general"]').click();
    await page.locator('#sys-setup').click();
    await messen('einrichtung');

    await start('?update');
    await page.locator('#upm-box').waitFor();
    await messen('update');
    await start();
    await page.keyboard.press('Control+k');
    await messen('suche');

    expect([...funde].map(([f, a]) => `${a}: ${f}`)).toEqual([]);
  });
}

test('Designregeln im Quelltext', () => {
  const funde = [];
  for (const datei of ['theme.css', 'app.css', 'setup.js']) {
    readFileSync(new URL(`../../web/${datei}`, import.meta.url), 'utf8').split('\n').forEach((zeile, i) => {
      const melde = regel => funde.push(`${datei}:${i + 1} ${regel}: ${zeile.trim().slice(0, 100)}`);
      if (/rgba?\(\s*255\s*,\s*255\s*,\s*255/.test(zeile)) melde('4 Weiß mit Deckkraft statt rgb(var(--grey)/x)');
      if (/transition:\s*(all\b|[\d.])/.test(zeile)) melde('3 transition ohne benannte Eigenschaft');
      if (/box-shadow:[^;}]*(rgba\(\s*0\s*,\s*0\s*,\s*0|#000)/.test(zeile)) melde('16 schwarzer Schatten');
      if (/font-size:\s*(0?\.[0-6]\d*rem|0?\.7[0-4]\d*rem|\d(\.\d+)?px|1[01](\.\d+)?px)/.test(zeile)) melde('13 Schrift unter 12 px');
    });
  }
  expect(funde).toEqual([]);
});
