import { expect, test } from '@playwright/test';
import { bild, fehlerVon, nichtBreiterAlsFenster } from './hilfe.mjs';
import { vorschau } from '../../website/vorschau.mjs';

let v;
test.beforeAll(async () => { v = await vorschau(); });
test.afterAll(() => v.ende());

for (const [geraet, breite, hoehe] of [['Desktop', 1440, 900], ['Handy', 390, 844]]) {
  for (const farbe of ['light', 'dark']) {
    test.describe(`${geraet} ${farbe === 'dark' ? 'dunkel' : 'hell'}`, () => {
      test.use({ viewport: { width: breite, height: hoehe }, colorScheme: farbe, reducedMotion: 'reduce' });
      for (const seite of ['index', 'impressum', 'datenschutz']) {
        test(seite, async ({ page }, info) => {
          const fehler = fehlerVon(page);
          await page.goto(`${v.adresse}/${seite}.html`);
          await expect(page.locator('h1')).toBeVisible();
          await nichtBreiterAlsFenster(page);
          // Sprungmarken und eigene Seiten müssen existieren
          const ziele = await page.locator('a[href]').evaluateAll(a => a.map(x => x.href).filter(h => new URL(h).origin === location.origin));
          for (const ziel of new Set(ziele)) {
            const antwort = await page.request.get(ziel), marke = decodeURIComponent(new URL(ziel).hash.slice(1));
            expect(antwort.ok(), ziel).toBeTruthy();
            if (marke) expect(await antwort.text(), ziel).toContain(`id="${marke}"`);
          }
          await bild(page, info, seite, true);
          expect(fehler, 'Fehler der Seite').toEqual([]);
        });
      }
    });
  }
}
