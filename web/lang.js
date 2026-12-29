/* Sprachpakete: tx('datei.name', {werte}) liefert den Text der gewählten Sprache aus web/lang/<code>/<datei>.json.
   Wird vor allen anderen Skripten geladen; die Texte kommen mit BOOT.lang (lang.rs).
   {name} im Text wird durch werte.name ersetzt. Ist der Text ein Objekt {one, other, …}, wählt werte.n die Form.
   LOCALE gehört in jedes Intl.…Format und toLocale…String. */
'use strict';
const LANG = BOOT.lang, LOCALE = LANG.locale;
const langPlural = new Intl.PluralRules(LOCALE);
function tx(key, vals) {
  let s = LANG.texts[key];
  if (s === undefined) { console.warn('Text fehlt: ' + key); return key; }
  if (typeof s === 'object') s = s[langPlural.select(vals.n)] || s.other;
  return vals ? s.replace(/\{(\w+)\}/g, (m, k) => k in vals ? vals[k] : m) : s;
}
