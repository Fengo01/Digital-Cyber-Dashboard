import { expect, test } from '@playwright/test';
import { bild, fehlerVon, ganzImFenster, nichtBreiterAlsFenster } from './hilfe.mjs';
import { SPRACHEN, starteServer } from './server.mjs';

let server;
test.beforeAll(async () => { server = await starteServer(); });
test.afterAll(() => server.ende());

for (const [breite, hoehe] of [[1920, 1080], [1366, 768]]) {
  test.describe(`${breite}x${hoehe}`, () => {
    test.use({ viewport: { width: breite, height: hoehe } });
    let fehler;
    test.beforeEach(({ page }) => { fehler = fehlerVon(page); });
    test.afterEach(() => { expect(fehler, 'Fehler der Seite').toEqual([]); });

    test('Übersicht', async ({ page }, info) => {
      await page.goto(server.adresse);
      await expect(page.locator('#clock')).toBeVisible();
      await expect(page.locator('#song-title')).toHaveText('Leise Regler');
      await expect(page.getByText('Paket abholen').first()).toBeVisible();
      await nichtBreiterAlsFenster(page);
      await bild(page, info, 'uebersicht');
    });

    test('Einstellungen: jede Seite', async ({ page }, info) => {
      await page.goto(server.adresse);
      await page.locator('#btn-set').click();
      await ganzImFenster(page, page.locator('#set .setwin'));
      const seiten = await page.locator('#set-nav [data-page]:visible').evaluateAll(b => b.map(x => x.dataset.page));
      expect(seiten.length).toBeGreaterThan(8);
      test.setTimeout(30_000 + seiten.length * 5_000);   // ein Bild je Seite; ohne Grafikkarte (GitHub) dauert jede rund 2 s
      for (const s of seiten) {
        await page.locator(`#set-nav [data-page="${s}"]`).click();
        const seite = page.locator(`.setpage[data-page="${s}"]`);
        await expect(seite).toBeVisible();
        expect.soft(await seite.evaluate(e => e.scrollWidth - e.clientWidth), `${s}: Inhalt breiter als die Seite (px)`).toBeLessThanOrEqual(0);
        await bild(page, info, s);
      }
      await page.keyboard.press('Escape');
      await expect(page.locator('#set')).toBeHidden();
    });

    test('Lizenztexte aufklappen', async ({ page }, info) => {
      await page.goto(server.adresse);
      await page.locator('#btn-set').click();
      await page.locator('#set-nav [data-page="about"]').click();
      await page.locator('.ab-lic[data-text="lizenz.txt"] summary').click();
      await expect(page.locator('.ab-lic[data-text="lizenz.txt"] pre')).toContainText('GNU AFFERO GENERAL PUBLIC LICENSE');
      await page.locator('.ab-lic[data-text="dritte.txt"] summary').click();
      await expect(page.locator('.ab-lic[data-text="dritte.txt"] pre')).toContainText('WebView2');
      await bild(page, info, 'lizenztexte');
    });

    test('Update-Fenster', async ({ page }, info) => {
      await page.goto(server.adresse + '?update');
      await ganzImFenster(page, page.locator('#upm-box'));
      await expect(page.locator('#upm-title')).toHaveText('Update auf 9.9.9 verfügbar');
      await expect(page.locator('#upm-go')).toHaveText('Jetzt aktualisieren');
      await bild(page, info, 'update');
      await page.locator('#upm-later').click();
      await expect(page.locator('#upm')).toBeHidden();
    });

    test('Was ist neu nach einem Update', async ({ page }, info) => {
      await page.goto(server.adresse + '?news');
      await ganzImFenster(page, page.locator('#upm-box'));
      await expect(page.locator('#upm-title')).toHaveText('Aktualisiert auf 9.9.9');
      await bild(page, info, 'neu');
      await page.locator('#upm-go').click();
      await expect(page.locator('#upm')).toBeHidden();
    });

    test('Einrichtung', async ({ page }, info) => {
      // Von selbst erscheint sie nur im Programmfenster, hier über den Knopf in den Einstellungen.
      await page.goto(server.adresse);
      await page.locator('#btn-set').click();
      await page.locator('#set-nav [data-page="general"]').click();
      await page.locator('#sys-setup').click();
      await ganzImFenster(page, page.locator('#setup > *'));
      await bild(page, info, 'einrichtung');
    });

    test('Suche mit Strg+K', async ({ page }, info) => {
      await page.goto(server.adresse);
      await expect(page.locator('#clock')).toBeVisible();
      await page.keyboard.press('Control+k');
      await expect(page.locator('#pal')).toBeVisible();
      await page.keyboard.type('Darstellung');
      await expect(page.locator('#pal-list [role=option]').first()).toContainText('Darstellung');
      await bild(page, info, 'suche');
      await page.keyboard.press('Enter');
      await expect(page.locator('.setpage[data-page="look"]')).toBeVisible();
    });

    test('Sprache in den Einstellungen wechseln', async ({ page }) => {
      server.sprache('de');
      await page.goto(server.adresse);
      await page.locator('#btn-set').click();
      await page.locator('#set-nav [data-page="general"]').click();
      await expect(page.locator('#sys-lang option')).toHaveCount(SPRACHEN.length);
      await page.locator('#sys-lang').selectOption('en', { force: true });
      await page.locator('#set-save').click();
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      await expect(page.locator('#btn-set')).toHaveAttribute('title', /^Settings/);
      await page.locator('#btn-set').click();
      await expect(page.locator('#sys-lang')).toHaveValue('en');
      server.sprache('de');
    });

    for (const code of SPRACHEN.filter(c => c !== 'de')) {
      test('Alle Ansichten auf ' + code, async ({ page }, info) => {
        test.setTimeout(120_000);
        const fehlt = [];
        page.on('console', m => { if (m.text().startsWith('Text fehlt')) fehlt.push(m.text()); });
        server.sprache(code);
        await page.goto(server.adresse);
        await expect(page.getByText('Paket abholen').first()).toBeVisible();
        await nichtBreiterAlsFenster(page);
        await bild(page, info, 'uebersicht');
        await page.locator('#btn-set').click();
        for (const s of await page.locator('#set-nav [data-page]:visible').evaluateAll(b => b.map(x => x.dataset.page))) {
          await page.locator(`#set-nav [data-page="${s}"]`).click();
          const seite = page.locator(`.setpage[data-page="${s}"]`);
          await expect(seite).toBeVisible();
          expect.soft(await seite.evaluate(e => e.scrollWidth - e.clientWidth), `${s}: Inhalt breiter als die Seite (px)`).toBeLessThanOrEqual(0);
          await bild(page, info, s);
        }
        await page.locator('#set-nav [data-page="general"]').click();
        await page.locator('#sys-setup').click();
        await ganzImFenster(page, page.locator('#setup > *'));
        await bild(page, info, 'einrichtung');
        await page.goto(server.adresse + '?update');
        await ganzImFenster(page, page.locator('#upm-box'));
        await bild(page, info, 'update');
        server.sprache('de');
        expect(fehlt).toEqual([]);
      });
    }
  });
}

for (const bewegt of [false, true]) {
  test(`Musik: langer Titel und Künstler ${bewegt ? 'laufen durch' : 'werden gekürzt'}`, async ({ page }, info) => {
    const lang = { title: 'Ein ziemlich langer Songtitel (feat. Jemand Anderes) – Remastered', artist: 'Erste Band, Zweite Band, Dritte Band und viele andere mehr' };
    let media = lang;
    await page.route('**/api/media?*', async r => { const a = await r.fetch(); await r.fulfill({ response: a, json: { ...await a.json(), ...media } }); });
    await page.goto(server.adresse);
    if (bewegt) await page.evaluate(() => applyLook({ ...LOOK, ui: { ...LOOK.ui, motion: true } }));
    const titel = page.locator('#song-title'), wer = page.locator('#song-artist');
    await expect(titel).toHaveText(lang.title);
    await expect(wer).toBeVisible();
    await expect(wer).toHaveText(lang.artist);
    for (const e of [titel, wer]) {
      await expect(e).toHaveAttribute('title', /.{40}/);
      expect(await e.evaluate(x => x.classList.contains('lauf-an'))).toBe(bewegt);
    }
    if (bewegt) {
      // ganz am Ende muss der letzte Buchstabe zu sehen sein
      const rest = await titel.evaluate(e => { const a = e.firstElementChild.getAnimations()[0], g = a.effect.getComputedTiming().duration; a.pause(); a.currentTime = g / 2;
        return e.getBoundingClientRect().right - 8 - e.firstElementChild.getBoundingClientRect().right; });
      expect(Math.abs(rest)).toBeLessThan(2);
    }
    await bild(page, info, 'lang');
    await page.evaluate(() => window.openBig('media'));
    await bild(page, info, 'gross');
    await page.keyboard.press('Escape');
    media = { title: 'Kurz', artist: 'Wer' };
    await expect(titel).toHaveText('Kurz');
    await expect(titel).not.toHaveClass(/lauf-an/);
    expect(await page.evaluate(() => document.fonts.check('16px Inter') && [...document.fonts].some(f => f.family.includes('Inter') && f.status === 'loaded'))).toBe(true);
    await bild(page, info, 'kurz');
  });
}
