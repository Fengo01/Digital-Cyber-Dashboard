// Lädt web/lang.js mit dem deutschen Sprachpaket. Danach gibt es tx, LANG und LOCALE wie auf der Seite.
'use strict';
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const DE = path.join(__dirname, '../web/lang/de');
const texts = {};
let info;
for (const f of fs.readdirSync(DE)) {
  const j = JSON.parse(fs.readFileSync(path.join(DE, f), 'utf8'));
  if (f === '_sprache.json') info = j; else for (const [k, v] of Object.entries(j)) texts[f.slice(0, -5) + '.' + k] = v;
}
globalThis.BOOT = {lang: {code: 'de', locale: info.locale, list: [], texts}};
vm.runInThisContext(fs.readFileSync(path.join(__dirname, '../web/lang.js'), 'utf8'));
