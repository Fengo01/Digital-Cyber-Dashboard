import { expect } from '@playwright/test';

/** Sammelt Fehler der Seite: Ausnahmen, Konsole, gesperrte oder fehlende Dateien. */
export function fehlerVon(page) {
  const fehler = [];
  page.on('pageerror', e => fehler.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') fehler.push(m.text()); });
  page.on('response', r => { if (r.status() >= 400) fehler.push(`${r.status()} ${r.url()}`); });
  return fehler;
}

/** Bild zum Ansehen: ergebnis/<Test>/<name>.png. Meldet auch Werte, die als „undefined“ oder „NaN“ in der Ansicht stehen. */
export async function bild(page, info, name, ganz = false) {
  // laufende Übergänge abwarten, sonst ist die neue Seite auf dem Bild noch unsichtbar
  await page.evaluate(() => Promise.allSettled(document.getAnimations().filter(a => a.effect.getComputedTiming().endTime < 2000).map(a => a.finished)));
  expect.soft((await page.evaluate(() => document.body.innerText)).match(/.*(undefined|\bNaN\b|\[object).*/g), `${name}: fehlender Wert in der Ansicht`).toBeNull();
  await page.screenshot({ path: info.outputPath(name + '.png'), fullPage: ganz });
}

export const nichtBreiterAlsFenster = async page =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 'Seite ragt seitlich heraus (px)').toBeLessThanOrEqual(0);

export async function ganzImFenster(page, element) {
  await expect(element).toBeVisible();
  const r = await element.boundingBox(), f = page.viewportSize();
  expect(r.x, 'links').toBeGreaterThanOrEqual(0);
  expect(r.y, 'oben').toBeGreaterThanOrEqual(0);
  expect(r.x + r.width, 'rechts').toBeLessThanOrEqual(f.width);
  expect(r.y + r.height, 'unten').toBeLessThanOrEqual(f.height);
}
