'use strict';
// Suche der Befehlspalette: node --test tests/palette.test.js
const test = require('node:test');
const assert = require('node:assert');
require('./deutsch.js');
const PAL = require('../web/palette.js');
const I = (t, kw, text) => ({t, kw, text});
const names = (q, items) => PAL.rank(q, items).map(r => r.it.t);
const marked = (q, t) => PAL.rank(q, [I(t)]).map(r => r.hit.map(([a, b]) => t.slice(a, b)).join('|'))[0];

test('Namensanfang vor Wortanfang vor mittendrin vor Buchstabenfolge', () =>
  assert.deepEqual(names('net', [I('Neuer Termin'), I('Internet'), I('Mein Netz'), I('Netzwerk')]), ['Netzwerk', 'Mein Netz', 'Internet', 'Neuer Termin']));
test('genauer Name zuerst', () => assert.deepEqual(names('notizen', [I('Notizen durchsuchen'), I('Notizen')]), ['Notizen', 'Notizen durchsuchen']));
['Übersicht', 'übersicht', 'uebersicht', 'ubersicht', 'ÜBER', 'ueb'].forEach(q => test('Umlaut: ' + q, () => assert.deepEqual(names(q, [I('Übersicht')]), ['Übersicht'])));
test('Umlaut auch andersherum', () => assert.deepEqual(names('müller', [I('Mueller'), I('Muller'), I('Möller')]), ['Muller', 'Mueller']));
test('ß und Akzente', () => { assert.equal(names('strasse', [I('Straße')]).length, 1); assert.equal(names('cafe', [I('Café')]).length, 1); });
test('jedes Wort muss vorkommen, Reihenfolge egal', () => {
  assert.deepEqual(names('speicher daten', [I('Daten & Speicher'), I('Leistung & Speicher')]), ['Daten & Speicher']);
  assert.deepEqual(names('app xyz', [I('App neu laden')]), []);
});
test('Anfangsbuchstaben', () => assert.equal(marked('sv', 'Start & Verhalten'), 'S|V'));
test('Buchstabenfolge nur eng und ab Wortanfang', () => {
  assert.equal(marked('ntz', 'Netzwerk'), 'N|tz');
  assert.deepEqual(names('ntz', [I('Nach dem Treffen mit allen zusammen')]), []);
  assert.deepEqual(names('etz', [I('Ein Text ohne Zusammenhang und mehr Zeug')]), []);
});
test('ein Buchstabe trifft nur Wortanfänge', () => assert.deepEqual(names('w', [I('Netzwerk'), I('Wetter')]), ['Wetter']));
test('Suchwort zählt weniger als der Name', () => {
  const r = PAL.rank('farbe', [I('Darstellung', ['Schriftart', 'Farbe']), I('Farbe wählen')]);
  assert.deepEqual(r.map(x => x.it.t), ['Farbe wählen', 'Darstellung']); assert.equal(r[1].kw, 1); assert.deepEqual(r[1].hit, []);
});
test('genaues Suchwort vor längerem', () => assert.deepEqual(names('farbe', [I('Apps', ['Farbe der App']), I('Darstellung', ['Farbe'])]), ['Darstellung', 'Apps']));
test('Text einer Notiz zählt am wenigsten', () => {
  const r = PAL.rank('mehl', [I('Rezept', [], '500 g Mehl'), I('Mehl kaufen')]);
  assert.deepEqual(r.map(x => x.it.t), ['Mehl kaufen', 'Rezept']); assert.deepEqual(r[1].text, [6, 10]);
});
test('Hervorhebung sitzt trotz Umlaut', () => { assert.equal(marked('grosse', 'Für Größe'), 'Größe'); assert.equal(marked('groesse', 'Für Größe'), 'Größe'); assert.equal(marked('uhr', 'Für die Uhr'), 'Uhr'); });
test('leer und Sonderzeichen', () => { assert.deepEqual(names('  ', [I('A')]), []); assert.deepEqual(names('(.*', [I('Alles')]), []); assert.equal(marked('c++', 'C++ lernen'), 'C++'); });
test('Präfixe', () => {
  assert.deepEqual(PAL.prefix('t Milch kaufen'), {kind: 't', text: 'Milch kaufen'}); assert.deepEqual(PAL.prefix('N Idee'), {kind: 'n', text: 'Idee'});
  assert.deepEqual(PAL.prefix('termin'), {kind: '', text: 'termin'}); assert.deepEqual(PAL.prefix('t '), {kind: '', text: 't'});
});
test('Timer', () => { assert.equal(PAL.timer('timer 7'), 420000); assert.equal(PAL.timer('Timer 90 s'), 90000); assert.equal(PAL.timer('timer 1 h'), 3600000); assert.equal(PAL.timer('timer 2 std'), 7200000); assert.equal(PAL.timer('timer 0'), 0); assert.equal(PAL.timer('timer'), 0); });
test('Tag und Uhrzeit', () => {
  const now = new Date(2026, 11, 24);
  assert.equal(PAL.when(new Date(2026, 11, 25), [14, 0], null, now), 'Fr. 25.12., 14:00'); assert.equal(PAL.when(new Date(2027, 0, 3), [9, 5], [10, 30], now), 'So. 3.1.2027, 09:05–10:30');
  assert.equal(PAL.when(new Date(2026, 11, 25), null, null, now), 'Fr. 25.12.');
});
