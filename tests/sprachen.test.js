'use strict';
// Sprachpakete in web/lang/ (Regeln: docs/SPRACHPAKETE.md): node --test tests/sprachen.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), path = require('node:path');
const WEB = path.join(__dirname, '../web'), LANG = path.join(WEB, 'lang'), SRC = path.join(__dirname, '../apps/dashboard/src');
const HTML_AREAS = ['index', 'settings'];             // stehen direkt in index.html, dort gelten Tags und &amp;
const read = f => fs.readFileSync(f, 'utf8');
const files = code => fs.readdirSync(path.join(LANG, code)).sort();
const codes = fs.readdirSync(LANG);
const pack = code => Object.fromEntries(files(code).filter(f => f[0] !== '_').flatMap(f =>
  Object.entries(JSON.parse(read(path.join(LANG, code, f)))).map(([k, v]) => [f.slice(0, -5) + '.' + k, v])));
const forms = v => typeof v === 'object' ? Object.values(v) : [v];
/* Platzhalter und Tags samt Attributen, ohne Reihenfolge */
const parts = s => (s.match(/\{\w+\}|<[^>]+>/g) || []).sort().join(' ');
const DE = pack('de');
const none = (list, msg) => assert.deepEqual(list, [], msg);

const js = fs.readdirSync(WEB).filter(f => f.endsWith('.js') && f !== 'lang.js').map(f => [f, read(path.join(WEB, f))]);
const rs = fs.readdirSync(SRC).filter(f => f.endsWith('.rs') && f !== 'lang.rs').map(f => [f, read(path.join(SRC, f))]);
const html = read(path.join(WEB, 'index.html'));
const keys = (list, re) => list.flatMap(([, s]) => [...s.matchAll(re)].map(m => m[1]));
const usedJs = keys(js, /\btx\('([\w.]+)'/g), usedRs = keys(rs, /\btxf?!?\(\s*"([\w.]+)"/g), usedHtml = keys([['', html]], /\{\{([\w.]+)\}\}/g);

test('jeder verwendete Schlüssel steht im deutschen Paket', () =>
  none([...new Set([...usedJs, ...usedRs, ...usedHtml])].filter(k => !(k in DE))));
test('kein Text ist unbenutzt', () => {
  const used = new Set([...usedJs, ...usedRs, ...usedHtml]);
  none(Object.keys(DE).filter(k => !used.has(k)));
});
test('Bereiche: index.html nutzt index und settings, das Programm nur programm', () => {
  none(usedHtml.filter(k => !HTML_AREAS.includes(k.split('.')[0])));
  none(usedRs.filter(k => !k.startsWith('programm.')));
  none(usedJs.filter(k => HTML_AREAS.includes(k.split('.')[0])), 'HTML-Texte gehören nicht in textContent');
});
test('tx() bekommt den Schlüssel immer ausgeschrieben', () =>
  none(js.flatMap(([f, s]) => [...s.matchAll(/\btx\((?!')[^)]*\)/g)].map(m => f + ': ' + m[0]))));
test('Datum und Zahlen folgen LOCALE', () =>
  none(js.flatMap(([f, s]) => [...s.matchAll(/'de(-DE)?'|toLocale\w*String\(\)|Format\(\)(?!\.resolvedOptions)/g)].map(m => f + ': ' + m[0]))));

for (const code of codes) test('Sprachpaket ' + code, () => {
  const info = JSON.parse(read(path.join(LANG, code, '_sprache.json'))), P = pack(code);
  assert.deepEqual(Object.keys(info), ['name', 'locale']);
  assert.ok(info.name && Intl.DateTimeFormat.supportedLocalesOf(info.locale).length, 'locale ' + info.locale);
  assert.deepEqual(files(code), files('de'), 'gleiche Dateien wie Deutsch');
  none(Object.keys(DE).filter(k => !(k in P)), 'fehlt');
  none(Object.keys(P).filter(k => !(k in DE)), 'gibt es im Deutschen nicht');
  const plural = new Intl.PluralRules(info.locale).resolvedOptions().pluralCategories.slice().sort();
  for (const [k, v] of Object.entries(P)) {
    const area = k.split('.')[0];
    assert.equal(typeof v, typeof DE[k], k + ': Einzahl/Mehrzahl wie im Deutschen');
    if (typeof v === 'object') {
      assert.notEqual(area, 'programm', k + ': das Programm kennt keine Mehrzahl-Texte');
      assert.deepEqual(Object.keys(v).sort(), plural, k + ': Mehrzahlformen dieser Sprache');
    }
    const soll = parts(DE[k].other || DE[k]);            // die Einzahl darf Platzhalter weglassen ("App entfernen?")
    for (const s of forms(v)) {
      assert.ok(typeof s === 'string' && s.trim(), k + ' ist leer');
      if (s === v || s === v.other) assert.equal(parts(s), soll, k + ': Platzhalter und Tags wie im Deutschen');
      else none((s.match(/\{\w+\}/g) || []).filter(x => !soll.includes(x)), k + ': unbekannter Platzhalter');
      if (!HTML_AREAS.includes(area)) assert.doesNotMatch(s, /<\w|&\w+;/, k + ': nur reiner Text');
    }
  }
});
