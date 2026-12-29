/* Schnelleingabe: „Zahnarzt morgen 14 Uhr“ -> Titel, Tag, Uhrzeit (getestet in tests/quick.test.js).
   QUICK.parse(text, now) -> {title, date: Date|null, time: [h,m]|null, end: [h,m]|null, repeat} */
'use strict';
const QUICK = (() => {
  const WD = ['sonntag', 'montag', 'dienstag', 'mittwoch', 'donnerstag', 'freitag', 'samstag'];
  const MON = ['januar', 'februar', 'märz', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'dezember'];
  const B = '(?<![\\p{L}\\p{N}.:,-])', E = '(?![\\p{L}\\p{N}:-])';          // \b kennt keine Umlaute
  const re = s => new RegExp(B + '(?:' + s + ')' + E, 'iu');
  const T = '(\\d{1,2})(?:[:.](\\d{2}))?', okT = (h, m) => h < 24 && m < 60;
  const wdI = w => { const k = w.toLowerCase(); return k === 'sonnabend' ? 6 : WD.findIndex(x => x === k || x.slice(0, 2) === k); };
  const WDS = 'montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonnabend|sonntag';
  /* Tageszeit hinter dem Tag („Montag morgen“, „heute Abend“): gehört nicht in den Titel und ist kein „morgen“ = nächster Tag */
  const DP = '(früh|morgens?|vormittags?|mittags?|nachmittags?|abends?)', DPO = '(?: ' + DP + ')?';
  function parse(text, now) {
    let part = '';
    const o = {title: '', date: null, time: null, end: null, repeat: 'none'}, day = n => new Date(now.getFullYear(), now.getMonth(), now.getDate() + n);
    let s = ' ' + String(text).trim() + ' ';
    const take = (r, f) => { const m = r.exec(s); if (!m || f(m) === false) return false; s = s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length); return true; };
    const nextWd = i => day((i - now.getDay() + 7) % 7 || 7);
    const dmy = (d, m, y) => { let Y = y ? (+y < 100 ? 2000 + +y : +y) : now.getFullYear(), x = new Date(Y, m - 1, d);
      if (x.getMonth() !== m - 1 || x.getDate() !== +d) return false; if (!y && x < day(0)) x = new Date(Y + 1, m - 1, d); if (x.getMonth() !== m - 1) return false; o.date = x; };
    const AM = '(?:am |bis (?:zum )?|nächste[nr]? |kommende[nr]? )?', wday = m => { o.date = nextWd(wdI(m[1])); part = m[2]; };
    // Wiederholung
    take(re('jede[nrs]? (' + WDS + ')' + DPO), m => { o.repeat = 'weekly'; o.date = nextWd(wdI(m[1])); part = m[2]; })
      || take(re('jeden ' + DP), m => { o.repeat = 'daily'; part = m[1]; }) || [['täglich|jeden tag', 'daily'], ['wöchentlich|jede woche', 'weekly'], ['monatlich|jeden monat', 'monthly'], ['jährlich|jedes jahr', 'yearly']].some(([w, r]) => take(re(w), () => { o.repeat = r; }));
    // Datum
    o.date || take(re('(?:am )?(\\d{1,2})\\.(\\d{1,2})\\.(\\d{4}|\\d{2})?'), m => dmy(+m[1], +m[2], m[3]))
      || take(re('(?:am )?(\\d{1,2})\\. ?(' + MON.join('|') + ')(?: (\\d{4}))?'), m => dmy(+m[1], MON.indexOf(m[2].toLowerCase()) + 1, m[3]))
      || take(re('in (\\d{1,3}|einem|einer|zwei|drei) (tag|tagen|woche|wochen)'), m => { const n = {einem: 1, einer: 1, zwei: 2, drei: 3}[m[1].toLowerCase()] ?? +m[1]; o.date = day(n * (/^w/i.test(m[2]) ? 7 : 1)); })
      || take(re('übermorgen' + DPO), m => { o.date = day(2); part = m[1]; }) || take(re('heute ' + DP), m => { o.date = day(0); part = m[1]; }) || take(re(AM + '(' + WDS + ') ?' + DP), wday)
      || take(re('(?<!guten )morgen' + DPO), m => { o.date = day(1); part = m[1]; }) || take(re('heute'), () => { o.date = day(0); }) || take(re(AM + '(' + WDS + ')'), wday);
    if (o.repeat !== 'none' && !o.date) o.date = day(0);                    // „täglich“ ohne Tag beginnt heute
    // Uhrzeit: Spanne zuerst, dann mit „Uhr“, HH:MM, „um 14“
    const span = m => { const a = [+m[1], +(m[2] || 0)], b = [+m[3], +(m[4] || 0)]; if (!okT(...a) || !okT(...b)) return false; o.time = a; o.end = b; };
    const one = m => { const a = [+m[1], +(m[2] || 0)]; if (!okT(...a)) return false; o.time = a; };
    take(re('(?:von |um |ab )?' + T + ' ?(?:-|–|bis) ?' + T + ' ?(?:uhr|h)'), span) || take(re('(?:von |um )?(\\d{1,2}):(\\d{2}) ?(?:-|–|bis) ?(\\d{1,2}):(\\d{2})'), span)
      || take(re('(?:um |ab |gegen )?' + T + ' ?uhr'), one) || take(re('(?:um |ab |gegen )?(\\d{1,2}):(\\d{2})'), one) || take(re('(?:um|ab|gegen) (\\d{1,2})'), one);
    // „Montag Abend 8 Uhr“ = 20 Uhr
    const pm = /^(nach)?mittag/i.test(part || '') ? [1, 6] : /^abend/i.test(part || '') ? [5, 11] : null;
    if (pm && o.time && o.time[0] >= pm[0] && o.time[0] <= pm[1]) { o.time[0] += 12; if (o.end && o.end[0] < 12 && o.end[0] + 12 > o.time[0]) o.end[0] += 12; }
    if (o.time && !o.date) { const t = new Date(now); t.setHours(o.time[0], o.time[1], 0, 0); o.date = day(t > now ? 0 : 1); }
    o.title = s.replace(/\s+/g, ' ').trim().replace(/^[,·-]\s*|\s*[,·-]$/g, '');
    return o;
  }
  return {parse};
})();
if (typeof module !== 'undefined') module.exports = QUICK;
