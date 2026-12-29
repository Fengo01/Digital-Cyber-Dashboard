/* Digital Cyber Dashboard – Kalender-Abos (iCal/ICS): Termine lesen und Wiederholungen ausrechnen.
   Reine Rechenlogik ohne Oberfläche, damit sie sich testen lässt: node --test tests/ical.test.js */
'use strict';
const ICAL = (() => {
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const day0 = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const tzOk = tz => { if (!tz) return false; try { new Intl.DateTimeFormat(LOCALE, {timeZone: tz}); return true; } catch (e) { return false; } };

  /* ---------- iCal lesen ---------- */
  const WIN_TZ = {'W. Europe Standard Time': 'Europe/Berlin', 'Romance Standard Time': 'Europe/Paris', 'Central Europe Standard Time': 'Europe/Budapest',
    'Central European Standard Time': 'Europe/Warsaw', 'GMT Standard Time': 'Europe/London', 'UTC': 'UTC', 'Greenwich Standard Time': 'Atlantic/Reykjavik',
    'E. Europe Standard Time': 'Europe/Chisinau', 'FLE Standard Time': 'Europe/Kiev', 'Eastern Standard Time': 'America/New_York',
    'Central Standard Time': 'America/Chicago', 'Mountain Standard Time': 'America/Denver', 'Pacific Standard Time': 'America/Los_Angeles',
    'Tokyo Standard Time': 'Asia/Tokyo', 'China Standard Time': 'Asia/Shanghai', 'India Standard Time': 'Asia/Kolkata', 'AUS Eastern Standard Time': 'Australia/Sydney'};
  const tzFmts = {};
  function tzOffset(ms, tz) {
    const f = tzFmts[tz] || (tzFmts[tz] = new Intl.DateTimeFormat('en-US', {timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric'}));
    const p = {}; f.formatToParts(new Date(ms)).forEach(x => { p[x.type] = +x.value; });
    return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
  }
  function zoned(y, mo, d, h, mi, s, tz) {
    const iana = WIN_TZ[tz] || tz;
    if (!tzOk(iana)) return new Date(y, mo - 1, d, h, mi, s);
    const g = Date.UTC(y, mo - 1, d, h, mi, s), o1 = tzOffset(g, iana);
    let t = g - o1; const o2 = tzOffset(t, iana); if (o2 !== o1) t = g - o2;
    return new Date(t);
  }
  function icsDate(v, params) {
    let m = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
    if (m || params.VALUE === 'DATE') { m = m || /^(\d{4})(\d{2})(\d{2})/.exec(v); return m ? {d: new Date(+m[1], m[2] - 1, +m[3]), all: true} : null; }
    m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(v);
    if (!m) return null;
    const a = m.slice(1, 7).map(Number);
    if (m[7]) return {d: new Date(Date.UTC(a[0], a[1] - 1, a[2], a[3], a[4], a[5])), all: false};
    if (params.TZID) return {d: zoned(a[0], a[1], a[2], a[3], a[4], a[5], params.TZID.replace(/^"|"$/g, '')), all: false};
    return {d: new Date(a[0], a[1] - 1, a[2], a[3], a[4], a[5]), all: false};
  }
  const unesc = s => s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
  function durMs(v) {
    const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v || '');
    if (!m) return 0;
    const ms = (((+m[2] || 0) * 7 + (+m[3] || 0)) * 86400 + (+m[4] || 0) * 3600 + (+m[5] || 0) * 60 + (+m[6] || 0)) * 1000;
    return m[1] === '-' ? -ms : ms;
  }
  const DAYS = {SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6};
  function parseRule(v) {
    const r = {}; v.split(';').forEach(kv => { const [k, x] = kv.split('='); if (k && x) r[k.toUpperCase()] = x; });
    if (!r.FREQ) return null;
    return {freq: r.FREQ, interval: Math.max(1, +r.INTERVAL || 1), count: +r.COUNT || 0, until: r.UNTIL ? (icsDate(r.UNTIL, {}) || {}).d : null,
            byday: r.BYDAY ? r.BYDAY.split(',').map(x => { const m = /^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(x); return m ? {n: +m[1] || 0, wd: DAYS[m[2]]} : null; }).filter(Boolean) : null,
            bymonthday: r.BYMONTHDAY ? r.BYMONTHDAY.split(',').map(Number).filter(Boolean) : null,
            bysetpos: r.BYSETPOS ? r.BYSETPOS.split(',').map(Number).filter(Boolean) : null,
            bymonth: r.BYMONTH ? r.BYMONTH.split(',').map(Number).filter(Boolean) : null};
  }
  function parseICS(txt) {
    const lines = txt.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
    const all = []; let cur = null, depth = 0;
    for (const ln of lines) {
      if (ln === 'BEGIN:VEVENT') { cur = {ex: []}; depth = 0; continue; }
      if (!cur) continue;
      if (ln.startsWith('BEGIN:')) { depth++; continue; }               // VALARM usw. überspringen
      if (ln.startsWith('END:') && depth) { depth--; continue; }
      if (ln === 'END:VEVENT') { all.push(cur); cur = null; continue; }
      if (depth) continue;
      let i = 0, q = false; for (; i < ln.length; i++) { const ch = ln[i]; if (ch === '"') q = !q; else if (ch === ':' && !q) break; }
      const head = ln.slice(0, i), val = ln.slice(i + 1), [name, ...ps] = head.split(';');
      const params = {}; ps.forEach(p => { const k = p.indexOf('='); if (k > 0) params[p.slice(0, k).toUpperCase()] = p.slice(k + 1); });
      switch (name.toUpperCase()) {
        case 'SUMMARY': cur.title = unesc(val); break;
        case 'LOCATION': cur.loc = unesc(val); break;
        case 'UID': cur.uid = val; break;
        case 'STATUS': cur.status = val.toUpperCase(); break;
        case 'DTSTART': { const d = icsDate(val, params); if (d) { cur.start = d.d; cur.all = d.all; } break; }
        case 'DTEND': { const d = icsDate(val, params); if (d) cur.end = d.d; break; }
        case 'DURATION': cur.dur = durMs(val); break;
        case 'RRULE': cur.rule = parseRule(val); break;
        case 'EXDATE': val.split(',').forEach(x => { const d = icsDate(x, params); if (d) cur.ex.push(d.d.getTime()); }); break;
        case 'RECURRENCE-ID': { const d = icsDate(val, params); if (d) cur.rid = d.d.getTime(); break; }
      }
    }
    const evs = all.filter(e => e.start && e.status !== 'CANCELLED');
    const byUid = {};
    evs.forEach(e => { if (e.rule && e.uid) byUid[e.uid] = e; });
    all.forEach(e => { if (e.rid != null && byUid[e.uid]) byUid[e.uid].ex.push(e.rid); });   // geänderte und abgesagte Einzeltermine ersetzen den Serientermin
    evs.forEach(e => { e.len = e.end ? e.end - e.start : e.dur || (e.all ? 864e5 : 0); if (!e.title) e.title = tx('ical.ohneTitel'); });
    return evs;
  }

  /* ---------- Wiederholungen ausrechnen ---------- */
  function nthWeekday(y, m, wd, n) {                                    // n = 1..5 oder -1..-5
    if (n > 0) { const f = new Date(y, m, 1), off = (wd - f.getDay() + 7) % 7, d = 1 + off + (n - 1) * 7; return d <= new Date(y, m + 1, 0).getDate() ? d : 0; }
    const last = new Date(y, m + 1, 0), off = (last.getDay() - wd + 7) % 7, d = last.getDate() - off + (n + 1) * 7; return d >= 1 ? d : 0;
  }
  function expand(start, rule, from, to, len, ex, cb) {
    const emit = d => { if (!ex.includes(d.getTime()) && d.getTime() + Math.max(len, 1) > from.getTime() && d < to) cb(d); };
    if (!rule) { emit(start); return; }
    const iv = rule.interval, h = start.getHours(), mi = start.getMinutes(), s = start.getSeconds();
    const at = (y, m, d) => new Date(y, m, d, h, mi, s);
    let n = 0;
    const take = d => {                                                  // false = Serie zu Ende
      if (d < start) return true;
      if (rule.until && d > rule.until) return false;
      if (rule.count && n >= rule.count) return false;
      n++; emit(d); return true;
    };
    // ohne COUNT gleich zum ersten Zeitabschnitt, der den Zeitraum berühren kann (eine Einheit Reserve für Zeitumstellung)
    const lead = new Date(from.getTime() - Math.max(len, 0)), dayGap = (lead - start) / 864e5;
    const gap = {DAILY: dayGap, WEEKLY: dayGap / 7, MONTHLY: (lead.getFullYear() - start.getFullYear()) * 12 + lead.getMonth() - start.getMonth(),
                 YEARLY: lead.getFullYear() - start.getFullYear()}[rule.freq];
    if (gap === undefined) { emit(start); return; }
    const first = rule.count ? 0 : Math.max(0, Math.floor(gap / iv) - 1);
    for (let k = first; k < first + 40000; k++) {                        // Grenze nur gegen unsinnige Daten (täglich: über 100 Jahre)
      let cands = [], begin;                                             // begin = Anfang des Zeitabschnitts
      if (rule.freq === 'DAILY') cands = [begin = at(start.getFullYear(), start.getMonth(), start.getDate() + k * iv)];
      else if (rule.freq === 'WEEKLY') {
        const base = begin = addDays(day0(start), -((start.getDay() - 1 + 7) % 7) + k * 7 * iv);   // Montag der Woche
        const wds = rule.byday && rule.byday.length ? rule.byday.map(b => b.wd) : [start.getDay()];
        cands = wds.map(wd => at(base.getFullYear(), base.getMonth(), base.getDate() + (wd - 1 + 7) % 7));
      } else {
        const ys = rule.freq === 'YEARLY';
        const months = ys ? (rule.bymonth || [start.getMonth() + 1]).map(m => [start.getFullYear() + k * iv, m - 1])
                          : [[start.getFullYear(), start.getMonth() + k * iv]];
        begin = ys ? new Date(start.getFullYear() + k * iv, 0, 1) : new Date(...months[0], 1);
        months.forEach(([y, m]) => {
          const yy = new Date(y, m, 1).getFullYear(), mm = new Date(y, m, 1).getMonth(), dim = new Date(yy, mm + 1, 0).getDate();
          let days = [];
          if (rule.byday && rule.byday.some(b => b.n)) days = rule.byday.map(b => nthWeekday(yy, mm, b.wd, b.n || 1));
          else if (rule.byday && (!ys || rule.bymonth)) for (let d = 1; d <= dim; d++) { if (rule.byday.some(b => b.wd === new Date(yy, mm, d).getDay())) days.push(d); }
          else if (rule.bymonthday) days = rule.bymonthday.map(d => d < 0 ? dim + d + 1 : d);
          else days = [start.getDate()];
          days.filter(d => d >= 1 && d <= dim).forEach(d => cands.push(at(yy, mm, d)));
        });
      }
      if (begin >= to) return;
      cands.sort((a, b) => a - b);
      if (rule.bysetpos) cands = cands.filter((d, i) => rule.bysetpos.includes(i + 1) || rule.bysetpos.includes(i - cands.length));   // z. B. 2 = zweiter, -1 = letzter
      for (const d of cands) if (!take(d)) return;
    }
  }

  return {parseICS, expand};
})();
if (typeof module !== 'undefined') module.exports = ICAL;
