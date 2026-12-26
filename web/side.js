/* Linker Bereich: eigene Notizen und eigener Kalender (mit iCal-Abos), dazu die Einstellungsseiten
   „Bereiche“, „Notizen“, „Kalender“, „Uhr & Wetter“ und „Darstellung“.
   Nutzt aus app.js: $, el, post, ddRefresh, sortable, handleBtn, hexRgb, applyLook, LOOK, SIDE, PANES, PANE_NAMES,
   PANE_RELOAD, draft, tzOk, fontStack, clampN. */
'use strict';
(() => {
  const enc = encodeURIComponent;
  async function api(method, url, body) {
    const r = await fetch(url, {method, headers: body ? {'Content-Type': 'application/json'} : {}, body: body ? JSON.stringify(body) : undefined});
    let j = {}; try { j = await r.clone().json(); } catch (e) {}
    if (!r.ok) throw new Error(j.message || 'Fehler ' + r.status);
    return j;
  }
  const NOTES = SIDE.notes || {}, CAL = SIDE.cal || {};
  // vom Server: nur was wirklich angedockt wird (fehlt z. B. die gewählte App, gibt es die eigene Ansicht statt endlosem Warten)
  const SW = BOOT.sideWeb || [];
  const WEB = {notes: SW.includes('notes'), cal: SW.includes('cal')};
  window.SIDE_WEB = {notes: USED_PANES.has('notes') && WEB.notes, cal: USED_PANES.has('cal') && WEB.cal};
  $('notes-hole').hidden = !WEB.notes; $('nt').hidden = WEB.notes;
  $('cal-hole').hidden = !WEB.cal; $('cal').hidden = WEB.cal;
  $('notes-wait').hidden = !SIDE_WEB.notes; $('cal-wait').hidden = !SIDE_WEB.cal;
  const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const dkey = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const day0 = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const COLS = ['#00d2ff', '#38bdf8', '#a78bfa', '#e879f9', '#f43f5e', '#ff7a45', '#facc15', '#19c37d'];

  /* =====================================================================================
     NOTIZEN (lokal)
     ===================================================================================== */
  const N = {items: [], cur: null, q: '', timer: 0, dirty: false};
  const NCOL = ['', '#facc15', '#fb923c', '#f87171', '#e879f9', '#a78bfa', '#38bdf8', '#34d399'];
  const fmtN = new Intl.DateTimeFormat('de-DE', {day: 'numeric', month: 'short'});
  const fmtT = new Intl.DateTimeFormat('de-DE', {hour: '2-digit', minute: '2-digit'});
  const noteWhen = ms => { const d = new Date(ms); return sameDay(d, new Date()) ? 'Heute ' + fmtT.format(d) : fmtN.format(d); };
  async function ntLoad() {
    try { N.items = (await api('GET', '/api/notes')).notes || []; } catch (e) { N.items = N.items || []; }
    if (N.cur && !N.items.some(n => n.id === N.cur)) ntShowList(); else if (!N.cur) ntList();
  }
  function ntList() {
    const box = $('nt-cards'); box.textContent = '';
    const q = N.q.toLowerCase();
    const list = N.items.filter(n => !q || (n.title + ' ' + n.text).toLowerCase().includes(q))
      .sort((a, b) => (b.pinned - a.pinned) || (b.updated - a.updated));
    list.forEach(n => {
      const c = el('button', 'nt-card' + (n.pinned ? ' pin' : '')); c.type = 'button'; c.setAttribute('role', 'listitem');
      if (n.color) c.style.setProperty('--nc', hexRgb(n.color));
      const title = n.title || (n.text.split('\n')[0] || 'Neue Notiz');
      const body = n.title ? n.text : n.text.split('\n').slice(1).join('\n');
      c.append(el('b', '', title), el('span', 'nt-snip', body.slice(0, 220)), el('small', '', (n.pinned ? '★ ' : '') + noteWhen(n.updated)));
      c.onclick = () => ntOpen(n.id);
      box.append(c);
    });
    if (!list.length) box.append(el('div', 'td-empty', q ? 'Nichts gefunden.' : 'Noch keine Notizen – oben mit ＋ anlegen.'));
  }
  function ntCur() { return N.items.find(n => n.id === N.cur); }
  function ntOpen(id) {
    N.cur = id; const n = ntCur(); if (!n) return;
    $('nt-listview').hidden = true; $('nt-editview').hidden = false;
    $('nt-title').value = n.title; $('nt-text').value = n.text;
    ntDecor(n);
    $('nt-text').focus();
  }
  function ntDecor(n) {
    $('nt-pin').textContent = n.pinned ? '★' : '☆'; $('nt-pin').classList.toggle('on', !!n.pinned);
    $('nt-editview').style.setProperty('--nc', n.color ? hexRgb(n.color) : '255 255 255');
    $('nt-editview').classList.toggle('tinted', !!n.color);
    const cb = $('nt-cols'); cb.textContent = '';
    NCOL.forEach(c => { const b = el('button', 'nt-col' + ((n.color || '') === c ? ' on' : '')); b.type = 'button';
      b.title = c ? 'Farbe' : 'Keine Farbe'; b.style.background = c || 'transparent'; b.onclick = () => { n.color = c; ntDecor(n); ntSave(true); }; cb.append(b); });
    $('nt-foot').textContent = 'Geändert ' + noteWhen(n.updated) + ' · ' + n.text.length + ' Zeichen';
  }
  function ntSave(now) {
    const n = ntCur(); if (!n) return;
    N.dirty = true; clearTimeout(N.timer);
    N.timer = setTimeout(async () => {
      N.dirty = false;
      try { const j = await api('PATCH', '/api/notes/' + enc(n.id), {title: n.title, text: n.text, color: n.color, pinned: n.pinned});
            Object.assign(n, j.item); if (N.cur === n.id) $('nt-foot').textContent = 'Gespeichert ' + noteWhen(n.updated) + ' · ' + n.text.length + ' Zeichen'; }
      catch (e) { $('nt-foot').textContent = 'Nicht gespeichert – ' + e.message; }
    }, now ? 0 : 600);
  }
  function ntShowList() {
    const n = ntCur();
    if (N.dirty) { clearTimeout(N.timer); ntSave(true); }
    if (n && !n.title.trim() && !n.text.trim()) {                     // leere Notiz nicht aufheben
      N.items = N.items.filter(x => x !== n); api('DELETE', '/api/notes/' + enc(n.id)).catch(() => {});
    }
    N.cur = null; $('nt-editview').hidden = true; $('nt-listview').hidden = false; ntList();
  }
  if (!WEB.notes) {
    $('nt-search').oninput = e => { N.q = e.target.value.trim(); ntList(); };
    $('nt-new').onclick = async () => {
      try { const j = await api('POST', '/api/notes', {title: '', text: ''}); N.items.unshift(j.item); ntOpen(j.item.id); }
      catch (e) { $('nt-cards').prepend(el('div', 'td-empty', 'Konnte nicht angelegt werden: ' + e.message)); }
    };
    $('nt-back').onclick = ntShowList;
    $('nt-title').oninput = e => { const n = ntCur(); if (n) { n.title = e.target.value; ntSave(); } };
    $('nt-text').oninput = e => { const n = ntCur(); if (n) { n.text = e.target.value; ntSave(); } };
    $('nt-pin').onclick = () => { const n = ntCur(); if (n) { n.pinned = !n.pinned; ntDecor(n); ntSave(true); } };
    $('nt-del').onclick = () => {
      const b = $('nt-del'), n = ntCur(); if (!n) return;
      if (!b.classList.contains('ask')) { b.classList.add('ask'); b.textContent = 'Löschen?'; setTimeout(() => { b.classList.remove('ask'); b.textContent = '✕'; }, 2500); return; }
      b.classList.remove('ask'); b.textContent = '✕';
      N.items = N.items.filter(x => x !== n); N.cur = null; N.dirty = false; clearTimeout(N.timer);
      api('DELETE', '/api/notes/' + enc(n.id)).catch(() => {});
      $('nt-editview').hidden = true; $('nt-listview').hidden = false; ntList();
    };
    $('nt-editview').addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); ntShowList(); } });
    PANE_RELOAD.notes = ntLoad;
    if (USED_PANES.has('notes')) ntLoad();
  }

  /* =====================================================================================
     KALENDER (eigener): Monatsansicht oder Liste, eigene Termine + iCal-Abos (nur lesen)
     ===================================================================================== */
  const WS = CAL.weekStart === 0 ? 0 : 1;
  const C = {view: CAL.view === 'agenda' ? 'agenda' : 'month', month: null, sel: day0(new Date()), local: [], feeds: [], edit: null, col: COLS[0]};
  C.month = new Date(C.sel.getFullYear(), C.sel.getMonth(), 1);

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
            bymonth: r.BYMONTH ? r.BYMONTH.split(',').map(Number).filter(Boolean) : null};
  }
  function parseICS(txt) {
    const lines = txt.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
    const evs = []; let cur = null, depth = 0;
    for (const ln of lines) {
      if (ln === 'BEGIN:VEVENT') { cur = {ex: []}; depth = 0; continue; }
      if (!cur) continue;
      if (ln.startsWith('BEGIN:')) { depth++; continue; }               // VALARM usw. überspringen
      if (ln.startsWith('END:') && depth) { depth--; continue; }
      if (ln === 'END:VEVENT') { if (cur.start && cur.status !== 'CANCELLED') evs.push(cur); cur = null; continue; }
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
    const byUid = {};
    evs.forEach(e => { if (e.rule && e.uid) byUid[e.uid] = e; });
    evs.forEach(e => { if (e.rid != null && byUid[e.uid]) byUid[e.uid].ex.push(e.rid); });   // geänderte Einzeltermine ersetzen den Serientermin
    evs.forEach(e => { e.len = e.end ? e.end - e.start : e.dur || (e.all ? 864e5 : 0); if (!e.title) e.title = '(ohne Titel)'; });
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
    for (let k = 0; k < 4000; k++) {
      let cands = [];
      if (rule.freq === 'DAILY') cands = [at(start.getFullYear(), start.getMonth(), start.getDate() + k * iv)];
      else if (rule.freq === 'WEEKLY') {
        const base = addDays(day0(start), -((start.getDay() - 1 + 7) % 7) + k * 7 * iv);   // Montag der Woche
        const wds = rule.byday && rule.byday.length ? rule.byday.map(b => b.wd) : [start.getDay()];
        cands = wds.map(wd => at(base.getFullYear(), base.getMonth(), base.getDate() + (wd - 1 + 7) % 7)).sort((a, b) => a - b);
      } else if (rule.freq === 'MONTHLY' || rule.freq === 'YEARLY') {
        const ys = rule.freq === 'YEARLY';
        const months = ys ? (rule.bymonth || [start.getMonth() + 1]).map(m => [start.getFullYear() + k * iv, m - 1])
                          : [[start.getFullYear(), start.getMonth() + k * iv]];
        months.forEach(([y, m]) => {
          const yy = new Date(y, m, 1).getFullYear(), mm = new Date(y, m, 1).getMonth(), dim = new Date(yy, mm + 1, 0).getDate();
          let days = [];
          if (rule.byday && rule.byday.some(b => b.n)) days = rule.byday.map(b => nthWeekday(yy, mm, b.wd, b.n || 1));
          else if (rule.byday && rule.freq === 'MONTHLY') for (let d = 1; d <= dim; d++) { if (rule.byday.some(b => b.wd === new Date(yy, mm, d).getDay())) days.push(d); }
          else if (rule.bymonthday) days = rule.bymonthday.map(d => d < 0 ? dim + d + 1 : d);
          else days = [start.getDate()];
          days.filter(d => d >= 1 && d <= dim).sort((a, b) => a - b).forEach(d => cands.push(at(yy, mm, d)));
        });
      } else { emit(start); return; }
      if (!cands.length) continue;
      for (const d of cands) if (!take(d)) return;
      if (cands[0] >= to) return;
    }
  }
  const LREP = {daily: 'DAILY', weekly: 'WEEKLY', monthly: 'MONTHLY', yearly: 'YEARLY'};
  function localDate(s) { const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(s || ''); return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4] || 0, +m[5] || 0) : null; }
  /* alle Termine im Zeitraum [from, to) */
  function occurrences(from, to) {
    const out = [];
    C.local.forEach(e => {
      const st = localDate(e.start); if (!st) return;
      const en = localDate(e.end), all = !!e.allDay;
      const len = en && en > st ? en - st + (all ? 864e5 : 0) : (all ? 864e5 : 0);
      const rule = LREP[e.repeat] ? {freq: LREP[e.repeat], interval: 1, count: 0, until: null, byday: null, bymonthday: null, bymonth: null} : null;
      expand(st, rule, from, to, len, [], d => out.push({title: e.title, start: d, end: new Date(d.getTime() + len), all, color: e.color, src: 'local', ev: e}));
    });
    C.feeds.forEach(f => (f.events || []).forEach(e => {
      expand(e.start, e.rule, from, to, e.len, e.ex, d => out.push({title: e.title, start: d, end: new Date(d.getTime() + e.len), all: e.all, color: f.color, src: f.name, loc: e.loc}));
    }));
    return out.sort((a, b) => (b.all - a.all) || (a.start - b.start));
  }

  /* ---------- Laden ---------- */
  async function calLoad(fresh) {
    $('cal-sync').textContent = '…';
    try { C.local = (await api('GET', '/api/cal/events')).events || []; } catch (e) {}
    const feeds = CAL.ics || [], errs = [];
    C.feeds = await Promise.all(feeds.map(async (f, i) => {
      try {
        const r = await fetch('/api/cal/ics/' + i + (fresh ? '?fresh=1' : ''));
        if (!r.ok) throw new Error();
        return {name: f.name, color: f.color, events: parseICS(await r.text())};
      } catch (e) { errs.push(f.name); return {name: f.name, color: f.color, events: (C.feeds[i] || {}).events || []}; }
    }));
    $('cal-sync').textContent = errs.length ? '⚠ ' + errs.join(', ') : '';
    $('cal-sync').title = errs.length ? 'Nicht erreichbar: ' + errs.join(', ') : '';
    calDraw();
  }

  /* ---------- Zeichnen ---------- */
  const fmtMon = new Intl.DateTimeFormat('de-DE', {month: 'long', year: 'numeric'});
  const fmtWd = new Intl.DateTimeFormat('de-DE', {weekday: 'short'});
  const fmtDay = new Intl.DateTimeFormat('de-DE', {weekday: 'long', day: 'numeric', month: 'long'});
  const fmtHm = new Intl.DateTimeFormat('de-DE', {hour: '2-digit', minute: '2-digit'});
  const timeTxt = (o, d) => {
    if (o.all) return 'ganztägig';
    const s = sameDay(o.start, d) ? fmtHm.format(o.start) : '…', e = o.end > o.start ? (sameDay(o.end, d) ? fmtHm.format(o.end) : '…') : '';
    return e ? s + '–' + e : s;
  };
  function evRow(o, d) {
    const r = el(o.src === 'local' ? 'button' : 'div', 'cal-ev'); r.setAttribute('role', 'listitem');
    if (o.src === 'local') { r.type = 'button'; r.title = 'Bearbeiten'; r.onclick = () => formOpen(o.ev); }
    r.style.setProperty('--ec', hexRgb(o.color || '#00d2ff'));
    const t = el('div', 'cal-evt'); t.append(el('b', '', o.title));
    const meta = [timeTxt(o, d)]; if (o.loc) meta.push(o.loc); if (o.src !== 'local') meta.push(o.src);
    t.append(el('small', '', meta.join(' · ')));
    r.append(el('i'), t);
    return r;
  }
  /* Für das Widget „Nächste Termine“: Termine ab jetzt (eigene + Abos), lädt bei Bedarf einmal nach */
  let calLoaded = false;
  window.calUpcoming = async (days, max) => {
    if (!calLoaded) { calLoaded = true; await calLoad(); }
    const now = new Date(), t0 = day0(now);
    return occurrences(t0, addDays(t0, days || 14)).filter(e => e.end > now || (e.all && sameDay(e.start, now)))
      .sort((a, b) => (day0(a.start) - day0(b.start)) || (b.all - a.all) || (a.start - b.start)).slice(0, max || 6);
  };
  function calDraw() {
    calLoaded = true;
    if (!calDraw.ev) { calDraw.ev = 1; setTimeout(() => { calDraw.ev = 0; window.dispatchEvent(new Event('aio-cal')); }, 50); }   // Widget aktualisieren
    const today = day0(new Date());
    $('cal-title').textContent = C.view === 'agenda' ? 'Termine' : fmtMon.format(C.month);
    $('cal-prev').hidden = $('cal-next').hidden = C.view === 'agenda';
    $('cal-grid').hidden = C.view === 'agenda';
    $('cal-mode').textContent = C.view === 'agenda' ? '▦' : '☰';
    $('cal-mode').title = C.view === 'agenda' ? 'Monatsansicht' : 'Liste der nächsten Termine';
    const list = $('cal-list'); list.textContent = '';
    if (C.view === 'agenda') {
      $('cal-dtitle').textContent = 'Nächste 30 Tage';
      const occ = occurrences(today, addDays(today, 30)); let last = '';
      occ.forEach(o => {
        const d = o.start < today ? today : day0(o.start), k = dkey(d);
        if (k !== last) { last = k; list.append(el('div', 'cal-lh' + (sameDay(d, today) ? ' today' : ''), sameDay(d, today) ? 'Heute' : fmtDay.format(d))); }
        list.append(evRow(o, d));
      });
      if (!occ.length) list.append(el('div', 'td-empty', 'Keine Termine in den nächsten 30 Tagen.'));
      return;
    }
    const first = new Date(C.month), lead = (first.getDay() - WS + 7) % 7, gs = addDays(first, -lead), ge = addDays(gs, 42);
    const occ = occurrences(gs, ge), map = {};
    occ.forEach(o => {                                                  // mehrtägige Termine an jedem Tag zeigen (max. 6 Wochen)
      let d = day0(o.start < gs ? gs : o.start); const end = o.end > o.start ? o.end : new Date(o.start.getTime() + 1);
      for (let i = 0; i < 42 && d < end && d < ge; i++, d = addDays(d, 1)) (map[dkey(d)] = map[dkey(d)] || []).push(o);
    });
    const g = $('cal-grid'); g.textContent = ''; g.classList.toggle('kw', CAL.kw !== false);
    if (CAL.kw !== false) g.append(el('span', 'cal-wh', 'KW'));
    for (let i = 0; i < 7; i++) g.append(el('span', 'cal-wh', fmtWd.format(addDays(gs, i)).replace('.', '')));
    for (let w = 0; w < 6; w++) {
      if (CAL.kw !== false) g.append(el('span', 'cal-kw', String(isoWeek(addDays(gs, w * 7 + (WS === 0 ? 1 : 0))))));
      for (let i = 0; i < 7; i++) {
        const d = addDays(gs, w * 7 + i), evs = map[dkey(d)] || [];
        const b = el('button', 'cal-d' + (d.getMonth() !== C.month.getMonth() ? ' out' : '') + (sameDay(d, today) ? ' today' : '') + (sameDay(d, C.sel) ? ' sel' : '') + (d.getDay() === 0 || d.getDay() === 6 ? ' we' : ''));
        b.type = 'button'; b.setAttribute('role', 'gridcell'); b.setAttribute('aria-label', fmtDay.format(d) + (evs.length ? ', ' + evs.length + ' Termine' : ''));
        b.append(el('span', '', String(d.getDate())));
        if (evs.length) { const dots = el('span', 'cal-dots'); evs.slice(0, 3).forEach(o => { const i2 = el('i'); i2.style.background = o.color || '#00d2ff'; dots.append(i2); }); b.append(dots); }
        b.onclick = () => { C.sel = d; if (d.getMonth() !== C.month.getMonth()) C.month = new Date(d.getFullYear(), d.getMonth(), 1); calDraw(); };
        b.ondblclick = () => formOpen(null, d);
        g.append(b);
      }
    }
    $('cal-dtitle').textContent = sameDay(C.sel, today) ? 'Heute, ' + fmtDay.format(C.sel).split(', ')[1] : fmtDay.format(C.sel);
    const dayEv = occurrences(C.sel, addDays(C.sel, 1));
    dayEv.forEach(o => list.append(evRow(o, C.sel)));
    if (!dayEv.length) list.append(el('div', 'td-empty', 'Keine Termine – Doppelklick auf einen Tag legt einen an.'));
  }

  /* ---------- Termin anlegen / bearbeiten (nur eigene) ---------- */
  function formOpen(ev, day) {
    C.edit = ev || null;
    const f = $('cal-form'); f.hidden = false;
    const st = ev ? localDate(ev.start) : (day || C.sel), en = ev ? localDate(ev.end) : null;
    $('cal-ftitle').value = ev ? ev.title : '';
    $('cal-fdate').value = dkey(st);
    $('cal-fall').checked = ev ? !!ev.allDay : false;
    const hm = d => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    const now = new Date(), defFrom = new Date(st); if (!ev) defFrom.setHours(Math.min(22, now.getHours() + 1), 0);
    $('cal-ffrom').value = ev && !ev.allDay ? hm(st) : hm(defFrom);
    $('cal-fto').value = en && !ev.allDay ? hm(en) : hm(new Date(defFrom.getTime() + 36e5));
    $('cal-frep').value = ev ? ev.repeat || 'none' : 'none'; ddRefresh($('cal-frep'));
    C.col = ev ? ev.color : COLS[0];
    drawFormCols();
    $('cal-ftimes').hidden = $('cal-fall').checked;
    $('cal-fdel').hidden = !ev;
    $('cal-ftitle').focus();
  }
  function drawFormCols() {
    const b = $('cal-fcols'); b.textContent = '';
    COLS.forEach(c => { const x = el('button', 'nt-col' + (c === C.col ? ' on' : '')); x.type = 'button'; x.style.background = c; x.onclick = () => { C.col = c; drawFormCols(); }; b.append(x); });
  }
  function formClose() { $('cal-form').hidden = true; C.edit = null; }
  if (!WEB.cal) {
    $('cal-prev').onclick = () => { C.month = new Date(C.month.getFullYear(), C.month.getMonth() - 1, 1); calDraw(); };
    $('cal-next').onclick = () => { C.month = new Date(C.month.getFullYear(), C.month.getMonth() + 1, 1); calDraw(); };
    $('cal-today').onclick = () => { C.sel = day0(new Date()); C.month = new Date(C.sel.getFullYear(), C.sel.getMonth(), 1); calDraw(); };
    $('cal-mode').onclick = () => { C.view = C.view === 'agenda' ? 'month' : 'agenda'; calDraw(); };
    $('cal-grid').addEventListener('wheel', e => { e.preventDefault(); (e.deltaY > 0 ? $('cal-next') : $('cal-prev')).click(); }, {passive: false});
    $('cal-add').onclick = () => formOpen(null);
    $('cal-fall').onchange = () => { $('cal-ftimes').hidden = $('cal-fall').checked; };
    $('cal-fcancel').onclick = formClose;
    $('cal-fdel').onclick = async () => {
      const b = $('cal-fdel'); if (!C.edit) return;
      if (!b.classList.contains('ask')) { b.classList.add('ask'); b.textContent = 'Wirklich löschen?'; setTimeout(() => { b.classList.remove('ask'); b.textContent = 'Löschen'; }, 2500); return; }
      b.classList.remove('ask'); b.textContent = 'Löschen';
      const id = C.edit.id; C.local = C.local.filter(x => x.id !== id); formClose(); calDraw();
      api('DELETE', '/api/cal/events/' + enc(id)).catch(() => calLoad());
    };
    $('cal-form').onsubmit = async e => {
      e.preventDefault();
      const all = $('cal-fall').checked, date = $('cal-fdate').value, title = $('cal-ftitle').value.trim();
      if (!title || !date) return;
      let start = date, end = '';
      if (!all) {
        start = date + 'T' + ($('cal-ffrom').value || '00:00');
        if ($('cal-fto').value) { end = date + 'T' + $('cal-fto').value; if (end <= start) end = dkey(addDays(localDate(date), 1)) + 'T' + $('cal-fto').value; }
      }
      const body = {title, start, end, color: C.col, repeat: $('cal-frep').value};
      try {
        if (C.edit) { const j = await api('PATCH', '/api/cal/events/' + enc(C.edit.id), body); Object.assign(C.edit, j.item); }
        else { const j = await api('POST', '/api/cal/events', body); C.local.unshift(j.item); }
        C.sel = localDate(date); C.month = new Date(C.sel.getFullYear(), C.sel.getMonth(), 1);
        formClose(); calDraw();
      } catch (err) { $('cal-sync').textContent = 'Nicht gespeichert'; }
    };
    $('cal-form').addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); formClose(); } });
    PANE_RELOAD.cal = () => calLoad(true);
    if (USED_PANES.has('cal')) {
      calLoad();
      setInterval(() => { if (!document.hidden) calLoad(); }, 15 * 60000);  // Abos alle 15 min
      let lastDay = dkey(new Date());
      setInterval(() => { const k = dkey(new Date()); if (k !== lastDay) { lastDay = k; if (sameDay(addDays(new Date(), -1), C.sel)) C.sel = day0(new Date()); calDraw(); } }, 60000);
    }
  }

  /* =====================================================================================
     EINSTELLUNGEN
     ===================================================================================== */
  let SAVED_LOOK = JSON.parse(JSON.stringify(LOOK));
  let D = null, fonts = null;
  const PANE_INFO = {todo: 'Aufgaben – Microsoft To Do, Google Tasks, lokal …', notes: 'Notizen – lokal, Google Notizen, OneNote …',
                     cal: 'Kalender – eigener Kalender, Google, Outlook …', lyrics: 'Songtexte zum laufenden Song'};
  const radios = name => [...document.querySelectorAll(`input[name="${name}"]`)];
  const chosen = name => (radios(name).find(r => r.checked) || {}).value;
  function fillSelect(sel, items, value) {
    sel.textContent = '';
    items.forEach(([v, t, f]) => { const o = el('option', '', t); o.value = v; if (f) o.dataset.font = f; sel.append(o); });
    sel.value = items.some(i => i[0] === value) ? value : (items[0] || [''])[0];
    ddRefresh(sel);
  }
  function profileItems() {
    const own = draft && draft.profiles ? draft.profiles.map(p => p.name) : (BOOT.profiles || []);   // Profile-Seite (Apps → Profile)
    const names = [...new Set([...own, ...((draft && draft.apps) || []).map(a => a.profile || '')].filter(Boolean))];
    return [['', 'Standard'], ...names.map(n => [n, n])];
  }
  function appItems() {
    const apps = ((draft && draft.apps) || (BOOT.cfg || {}).apps || []);
    return apps.length ? apps.map(a => [a.id, a.name]) : [['', '(keine Apps vorhanden)']];
  }

  /* ---------- Seite „Bereiche“ ---------- */
  function drawPanes() {
    const box = $('set-panes'); box.textContent = '';
    D.order.forEach((p, i) => {
      const row = el('div', 'set-row pane-row' + (D.on.has(p) ? '' : ' off')), h = handleBtn();
      const cb = el('input'); cb.type = 'checkbox'; cb.checked = D.on.has(p); cb.id = 'pane-cb-' + p;
      cb.onchange = () => {
        if (!cb.checked && D.on.size === 1) { cb.checked = true; $('set-panes-msg').textContent = 'Mindestens ein Bereich muss eingeschaltet sein.'; return; }
        $('set-panes-msg').textContent = '';
        cb.checked ? D.on.add(p) : D.on.delete(p); drawPanes();
      };
      const c = D.clocks.find(x => x.id === p);
      if (c) {                                   // Uhr-Reiter: Name + Teile frei wählbar
        const nm = el('input', 'optin ck-name'); nm.maxLength = 24; nm.value = c.name; nm.placeholder = clockName(c); nm.ariaLabel = 'Name des Reiters';
        nm.oninput = () => { c.name = nm.value.trim(); };
        const parts = el('div', 'ck-parts');
        Object.entries(PART_NAMES).forEach(([k, n]) => {
          const b = el('button', 'mchip' + (c.parts.includes(k) ? ' on' : ''), n); b.type = 'button';
          b.onclick = () => {
            const next = Object.keys(PART_NAMES).filter(x => x === k ? !c.parts.includes(k) : c.parts.includes(x));
            const msg = !next.length ? 'Ein Reiter braucht mindestens einen Teil.' : D.clocks.some(o => o !== c && o.parts.join() === next.join()) ? 'Einen Reiter mit genau diesen Teilen gibt es schon.' : '';
            $('set-panes-msg').textContent = msg; if (msg) return;
            c.parts = next; drawPanes();
          };
          parts.append(b);
        });
        const rm = el('button', 'ibtn', '✕'); rm.type = 'button'; rm.title = 'Reiter entfernen';
        rm.onclick = () => {
          if (D.on.size === 1 && D.on.has(p)) { $('set-panes-msg').textContent = 'Mindestens ein Bereich muss eingeschaltet sein.'; return; }
          D.clocks = D.clocks.filter(x => x !== c); D.order = D.order.filter(x => x !== p); D.on.delete(p); drawPanes();
        };
        const lb = el('div', 'pane-name'); lb.append(nm, parts);
        row.classList.add('ck-row'); row.append(h, cb, lb, rm); box.append(row);
      } else {
        const lb = el('label', 'pane-name'); lb.htmlFor = cb.id; lb.append(el('b', '', PANE_NAMES[p]), el('small', '', PANE_INFO[p]));
        row.append(h, cb, lb); box.append(row);
      }
      sortable(row, h, D.order, i, 'p', drawPanes, 'set-panes');
    });
  }

  /* neuer Uhr-Reiter: erste Kombination, die es noch nicht gibt */
  $('set-clock-add').onclick = () => {
    const keys = Object.keys(PART_NAMES), used = new Set(D.clocks.map(c => c.parts.join()));
    const pref = [['clock'], ['timer'], ['watch'], ['alarm'], ['clock', 'timer', 'watch', 'alarm'], ['timer', 'watch'], ['clock', 'alarm']];
    let parts = pref.find(x => !used.has(x.join()));
    for (let m = 1; !parts && m < 16; m++) { const x = keys.filter((k, i) => m & (1 << i)); if (!used.has(x.join())) parts = x; }
    if (!parts) { $('set-panes-msg').textContent = 'Alle Kombinationen gibt es schon.'; return; }
    const id = 'k' + Date.now().toString(36);
    D.clocks.push({id, name: '', parts}); D.order.push(id); D.on.add(id); $('set-panes-msg').textContent = ''; drawPanes();
  };

  /* ---------- Seiten „Notizen“ und „Kalender“ ---------- */
  function showProv(attr, prov) { document.querySelectorAll(`#set [data-${attr}]`).forEach(d => { d.hidden = !d.dataset[attr].split(' ').includes(prov); }); }
  function drawIcs() {
    const box = $('set-ics'); box.textContent = '';
    D.cal.ics.forEach((f, i) => {
      const row = el('div', 'set-row ext ics'), col = el('input'); col.type = 'color'; col.value = f.color; col.title = 'Farbe';
      col.oninput = () => { f.color = col.value; };
      const nm = el('input'); nm.value = f.name; nm.maxLength = 40; nm.oninput = () => { f.name = nm.value; };
      const u = el('small', 'icsurl', f.url.replace(/^https?:\/\//, '').slice(0, 60) + (f.url.length > 68 ? '…' : '')); u.title = f.url;
      const rm = el('button', 'ibtn', '✕'); rm.type = 'button'; rm.title = 'Abo entfernen'; rm.onclick = () => { D.cal.ics.splice(i, 1); drawIcs(); };
      row.append(col, nm, u, rm); box.append(row);
    });
    if (!D.cal.ics.length) box.append(el('p', 'sethint', 'Noch keine Abos.'));
  }
  $('set-ics-add').onsubmit = e => {
    e.preventDefault();
    let u = $('set-ics-url').value.trim(); if (!u) return;
    if (u.startsWith('webcal://')) u = 'https://' + u.slice(9);
    if (!/^https?:\/\/[^/]+\.[^/]+/i.test(u)) { $('set-ics-url').focus(); return; }
    if (D.cal.ics.length >= 8) return;
    D.cal.ics.push({name: $('set-ics-name').value.trim() || 'Kalender', url: u, color: COLS[(D.cal.ics.length * 3 + 1) % COLS.length]});
    $('set-ics-name').value = ''; $('set-ics-url').value = ''; drawIcs();
  };

  /* ---------- Seiten „Uhr & Wetter“ und „Darstellung“: Änderungen wirken sofort als Vorschau ---------- */
  const tzList = (() => { try { return Intl.supportedValuesOf('timeZone'); } catch (e) { return ['Europe/Berlin', 'Europe/London', 'America/New_York', 'Asia/Tokyo', 'UTC']; } })();
  /* Nur Schriften, die für Uhr und Oberfläche taugen (gut lesbare Ziffern) – und nur, wenn sie installiert sind.
     Windows-Schriften stehen immer bereit; bekannte freie Schriften erscheinen, sobald man sie installiert. */
  const FONT_GROUPS = [
    ['Modern', ['Segoe UI Variable', 'Segoe UI', 'Aptos', 'Bahnschrift', 'Calibri', 'Candara', 'Corbel', 'Verdana', 'Tahoma', 'Trebuchet MS', 'Arial',
                'Inter', 'Roboto', 'Open Sans', 'Montserrat', 'Poppins', 'Lato', 'Nunito', 'Space Grotesk', 'IBM Plex Sans', 'Ubuntu']],
    ['Technisch', ['Cascadia Code', 'Cascadia Mono', 'Consolas', 'Lucida Console', 'JetBrains Mono', 'Fira Code', 'Space Mono', 'IBM Plex Mono',
                   'Source Code Pro', 'Share Tech Mono', 'Orbitron', 'Rajdhani', 'Oxanium', 'Exo 2', 'Audiowide']],
    ['Kräftig', ['Arial Black', 'Impact', 'Franklin Gothic Medium', 'Bebas Neue', 'Oswald', 'Teko', 'Anton']],
    ['Klassisch', ['Georgia', 'Cambria', 'Constantia', 'Palatino Linotype', 'Book Antiqua', 'Courier New']],
  ];
  const ALWAYS = ['Segoe UI Variable', 'Segoe UI', 'Bahnschrift', 'Consolas', 'Arial', 'Georgia'];   // auf jedem Windows 10/11
  function fontItems(def) {
    const have = new Set([...(fonts || []), ...ALWAYS].map(f => f.toLowerCase()));
    const out = [['', def]];
    FONT_GROUPS.forEach(([g, list]) => list.filter(f => have.has(f.toLowerCase())).forEach(f => out.push([f, f + '  ·  ' + g, f])));
    return out;
  }
  async function loadFonts() {
    if (fonts) return;
    try { fonts = (await api('GET', '/api/fonts')).fonts || []; } catch (e) { fonts = []; }
    if (D) { fillSelect($('ck-font'), fontItems('Standard (Segoe UI)'), D.look.clock.font); fillSelect($('ui-font'), fontItems('Standard (Segoe UI)'), D.look.ui.font); }
  }
  const BIND = [   // [Element-ID, Bereich, Schlüssel, Art]
    ['ck-secs', 'clock', 'secs', 'chk'], ['ck-blink', 'clock', 'blink', 'chk'], ['ck-date', 'clock', 'date', 'chk'], ['ck-weekday', 'clock', 'weekday', 'chk'],
    ['ck-kw', 'clock', 'kw', 'chk'], ['ck-glow', 'clock', 'glow', 'chk'], ['ck-italic', 'clock', 'italic', 'chk'],
    ['ck-weight', 'clock', 'weight', 'num'], ['ck-size', 'clock', 'size', 'num'], ['ck-spacing', 'clock', 'spacing', 'num'],
    ['ck-color', 'clock', 'color', 'str'], ['ck-color2', 'clock', 'color2', 'str'], ['ck-tz2l', 'clock', 'tz2Label', 'str'],
    ['ck-style', 'clock', 'style', 'sel'], ['ck-dfmt', 'clock', 'dateFmt', 'sel'], ['ck-tz', 'clock', 'tz', 'sel'], ['ck-tz2', 'clock', 'tz2', 'sel'],
    ['ck-font', 'clock', 'font', 'sel'], ['ck-h12', 'clock', 'h12', 'bool'],
    ['wx-show', 'weather', 'show', 'chk'], ['wx-unit', 'weather', 'unit', 'sel'],
    ['ui-accent', 'ui', 'accent', 'sel'], ['ui-acol', 'ui', 'accentColor', 'str'], ['ui-font', 'ui', 'font', 'sel'], ['ui-radius', 'ui', 'radius', 'num'],
    ['ui-glass', 'ui', 'glass', 'num'], ['ui-bganim', 'ui', 'bgAnim', 'chk'], ['ui-motion', 'ui', 'motion', 'chk'], ['ui-player', 'ui', 'player', 'chk'],
    ['ui-lead', 'ui', 'lyricsLead', 'num'], ['ui-speed', 'ui', 'speed', 'num'],
    ['lay-side', 'layout', 'side', 'sel'], ['lay-w', 'layout', 'widgets', 'sel'], ['gr-cpu', 'graphs', 'cpu', 'str'], ['gr-gpu', 'graphs', 'gpu', 'str'], ['gr-ram', 'graphs', 'ram', 'str'],
    ['gr-net', 'graphs', 'net', 'str'], ['gr-unit', 'graphs', 'netUnit', 'sel'], ['gr-fps', 'graphs', 'fps', 'sel'], ['gr-smooth', 'graphs', 'smooth', 'chk'],
    ['gr-fill', 'graphs', 'fill', 'chk'], ['gr-gpusel', 'graphs', 'gpuSel', 'sel'], ['gr-nicsel', 'graphs', 'nicSel', 'sel'],
  ];
  const OUT = {'ck-weight': v => v, 'ck-size': v => Math.round(v * 100) + ' %', 'ck-spacing': v => (+v).toFixed(2) + ' em',
               'ui-radius': v => v + ' px', 'ui-glass': v => Math.round(v * 100) + ' %', 'ui-lead': v => (+v).toFixed(2) + ' s',
               'ui-speed': v => { v = +v || 1; const t = v < .6 ? 'sehr langsam' : v < .95 ? 'langsam' : v <= 1.05 ? 'normal' : v <= 1.6 ? 'schnell' : 'sehr schnell';
                                  return (Math.round(v * 100) / 100).toString().replace('.', ',') + '× · ' + t; }};
  function lookToForm() {
    BIND.forEach(([id, sec, key, kind]) => {
      const e = $(id), v = D.look[sec][key];
      if (kind === 'chk') e.checked = v !== false;
      else if (kind === 'bool') { e.value = v ? '1' : '0'; ddRefresh(e); }
      else if (kind === 'sel') { if (e.tagName === 'SELECT') { e.value = v == null ? '' : String(v); if (e.selectedIndex < 0) e.selectedIndex = 0; ddRefresh(e); } }
      else e.value = v == null ? '' : v;
      if (OUT[id]) $(id + '-o').textContent = OUT[id](e.value);
    });
    $('ck-color').hidden = !['custom', 'gradient'].includes(D.look.clock.style);
    $('ck-color2').hidden = D.look.clock.style !== 'gradient';
    $('ui-acol').hidden = D.look.ui.accent !== 'fixed';
    $('ui-speed-row').classList.toggle('off', D.look.ui.motion === false);
    const w = D.look.weather; $('wx-cur').textContent = 'Ort: ' + w.city + '  (' + (+w.lat).toFixed(2) + ', ' + (+w.lon).toFixed(2) + ')';
  }
  function formToLook(id) {
    const b = BIND.find(x => x[0] === id); if (!b) return;
    const [, sec, key, kind] = b, e = $(id);
    D.look[sec][key] = kind === 'chk' ? e.checked : kind === 'bool' ? e.value === '1' : kind === 'num' ? +e.value : e.value;
    if (OUT[id]) $(id + '-o').textContent = OUT[id](e.value);
    $('ck-color').hidden = !['custom', 'gradient'].includes(D.look.clock.style);
    $('ck-color2').hidden = D.look.clock.style !== 'gradient';
    $('ui-acol').hidden = D.look.ui.accent !== 'fixed';
    $('ui-speed-row').classList.toggle('off', D.look.ui.motion === false);
    preview();
  }
  BIND.forEach(([id, , , kind]) => { const e = $(id); e.addEventListener(kind === 'chk' || kind === 'sel' || kind === 'bool' ? 'change' : 'input', () => { if (D) formToLook(id); }); });
  function preview() {
    const L = JSON.parse(JSON.stringify(D.look));
    applyLook(L);
    clonePrev(); drawPresets(); showWidgetOpts();
  }
  let prevTimer = 0;
  function clonePrev() {
    const box = $('ck-prev'); if (!box) return;
    box.textContent = '';
    const top = $('clock').closest('.hero-top').cloneNode(true); top.querySelectorAll('[id]').forEach(x => x.removeAttribute('id'));
    box.append(top);
  }
  /* ---------- Seite „Layout & Widgets“ ---------- */
  const PRESETS = [
    ['Klassisch', 'left', 'bottom'], ['Widgets oben', 'left', 'top'], ['Gespiegelt', 'right', 'bottom'],
    ['Widget-Spalte rechts', 'left', 'right'], ['Widget-Spalte links', 'right', 'left'], ['Fokus (ohne Widgets)', 'left', 'off'],
  ];
  /* kleines Schaubild: Seitenleiste (S), App-Bereich (A), Widgets (W) */
  function layThumb(side, w) {
    const t = el('div', 'lay-th w-' + w + ' s-' + side);
    const main = el('div', 'lt-main'), s = el('i', 'lt-side'), a = el('i', 'lt-app');
    side === 'right' ? main.append(a, s) : main.append(s, a);
    if (w === 'off') t.append(main);
    else { const ww = el('i', 'lt-w'); (w === 'top' || w === 'left') ? t.append(ww, main) : t.append(main, ww); }
    return t;
  }
  function drawPresets() {
    const box = $('lay-presets'); if (!box || !D) return;
    box.textContent = '';
    const L = D.look.layout || {};
    PRESETS.forEach(([name, side, w]) => {
      const b = el('button', 'lay-pre' + (L.side === side && L.widgets === w ? ' on' : '')); b.type = 'button';
      b.append(layThumb(side, w), el('span', '', name));
      b.onclick = () => { D.look.layout = {side, widgets: w}; lookToForm(); preview(); };
      box.append(b);
    });
  }
  function drawSlots() {
    const box = $('wd-slots'); box.textContent = '';
    const items = Object.entries(window.WIDGET_NAMES || {}).map(([k, v]) => [k, v]);
    D.look.widgets.slots.forEach((s, i) => {
      const row = el('div', 'optrow'), lb = el('label', '', 'Platz ' + (i + 1)), sel = el('select');
      sel.id = 'wd-s' + i; row.append(lb, sel); box.append(row);
      fillSelect(sel, items, s);
      sel.onchange = () => {
        D.look.widgets.slots[i] = sel.value;
        if (D.look.widgets.slots.every(x => x === 'none')) { D.look.widgets.slots[i] = s; sel.value = s; ddRefresh(sel); return; }   // einer bleibt
        const a = (D.look.widgets.sets || []).find(x => x.id === D.look.widgets.set);
        if (a) { a.slots = D.look.widgets.slots.slice(); drawWSets(); }   // aktives Set merkt sich die Plätze
        preview();
      };
    });
  }
  /* Widget-Sets (LOOK.widgets.sets/set, side.rs clean_look): Name, Farbe, Einsetzen, Löschen */
  function drawWSets() {
    const W = D.look.widgets, box = $('wd-sets'), names = window.WIDGET_NAMES || {};
    box.textContent = ''; W.sets = W.sets || [];
    W.sets.forEach(s => {
      const on = s.id === W.set, row = el('div', 'set-row ext ics wsrow' + (on ? ' on' : '')), col = el('input'), nm = el('input');
      const use = el('button', 'btn ghost small', on ? 'Aktiv' : 'Einsetzen'), rm = el('button', 'ibtn', '✕');
      col.type = 'color'; col.value = s.color; col.title = 'Farbe'; col.oninput = () => { s.color = col.value; preview(); };
      nm.value = s.name; nm.maxLength = 24; nm.placeholder = 'Name'; nm.oninput = () => { s.name = nm.value.trim() || 'Set'; preview(); };
      use.type = rm.type = 'button'; use.disabled = on; rm.title = 'Set löschen';
      use.onclick = () => { W.set = s.id; W.slots = s.slots.slice(); drawSlots(); drawWSets(); showWidgetOpts(); preview(); };
      rm.onclick = () => { W.sets = W.sets.filter(x => x !== s); if (on) W.set = ''; drawWSets(); preview(); };
      row.append(col, nm, el('small', '', s.slots.filter(x => x !== 'none').map(x => names[x] || x).join(' · ')), use, rm);
      box.append(row);
    });
    $('wd-set-add').disabled = W.sets.length >= 8;
  }
  $('wd-set-add').onclick = () => {
    const W = D.look.widgets; W.sets = W.sets || [];
    if (W.sets.length >= 8) return;
    const id = 's' + Date.now().toString(36);
    W.sets.push({id, name: 'Set ' + (W.sets.length + 1), color: PALETTE[(W.sets.length * 3 + 2) % PALETTE.length], slots: W.slots.slice()});
    W.set = id; drawWSets(); preview();
    const ins = $('wd-sets').querySelectorAll('input:not([type=color])'); if (ins.length) { ins[ins.length - 1].focus(); ins[ins.length - 1].select(); }
  };
  function drawClocks() {
    const box = $('wd-clocks'); box.textContent = '';
    const cl = D.look.widgets.clocks;
    for (let i = 0; i < 3; i++) {
      const c = cl[i] || {tz: '', label: ''}, row = el('div', 'optrow'), sel = el('select'), inp = el('input', 'optin');
      sel.id = 'wd-c' + i; inp.placeholder = 'Bezeichnung'; inp.maxLength = 24; inp.value = c.label || '';
      row.append(el('label', '', 'Uhr ' + (i + 1)), sel, inp); box.append(row);
      fillSelect(sel, [['', '– keine –'], ...tzList.map(z => [z, z.replace(/_/g, ' ')])], c.tz || '');
      const upd = () => {
        const list = [];
        box.querySelectorAll('.optrow').forEach(r => { const [s, t] = [r.querySelector('select'), r.querySelector('input')];
          if (s.value) list.push({tz: s.value, label: t.value.trim() || s.value.split('/').pop().replace(/_/g, ' ')}); });
        D.look.widgets.clocks = list; preview();
      };
      sel.onchange = () => { if (sel.value && !inp.value) inp.value = sel.value.split('/').pop().replace(/_/g, ' '); upd(); };
      inp.oninput = upd;
    }
  }
  /* „Beim Klicken“: pro Widget Standard, eine verwandte Ansicht oder nichts (LOOK.widgets.click, siehe side.rs) */
  const G_STD = {detail: 'Details dieses Graphen', all: 'Alle Graphen groß', none: 'Nichts'};
  function drawClicks() {
    const box = $('wd-click'); if (!box) return;
    box.textContent = '';
    const C = D.look.widgets.click = Object.assign({graphs: 'detail'}, D.look.widgets.click || {});
    const gStd = 'Standard (' + G_STD[C.graphs || 'detail'] + ')';
    const gOpts = [['std', gStd], ['detail', 'Details dieses Graphen'], ['all', 'Alle Graphen groß'], ['none', 'Nichts']];
    const rows = [
      ['graphs', 'Graphen: Standard', [['detail', 'Details des angeklickten Graphen'], ['all', 'Alle Graphen groß (Übersicht)'], ['none', 'Nichts']]],
      ['cpu', 'CPU-Graph', gOpts], ['gpu', 'GPU-Graph', gOpts], ['ram', 'RAM-Graph', gOpts], ['net', 'Netzwerk-Graph', gOpts],
      ['clock', 'Uhr (oben)', [['std', 'Standard (große Uhr)'], ['cal', 'Kalender in der Seitenleiste'], ['none', 'Nichts']]],
      ['weather', 'Wetter (oben & Widget)', [['std', 'Standard (großes Wetter mit Stunden)'], ['none', 'Nichts']]],
      ['clocks', 'Weltuhr', [['std', 'Standard (große Uhr)'], ['none', 'Nichts']]],
      ['disks', 'Speicherplatz', [['std', 'Standard (große Laufwerksansicht)'], ['all', 'Alle Graphen groß'], ['none', 'Nichts']]],
      ['agenda', 'Nächste Termine', [['std', 'Standard (Kalender in der Seitenleiste)'], ['big', 'Große Terminliste'], ['none', 'Nichts']]],
      ['timer', 'Timer, Stoppuhr & Wecker', [['std', 'Standard (großer Timer)'], ['none', 'Nichts']]],
      ['aclock', 'Uhr + Timer', [['std', 'Standard (große Uhr)'], ['none', 'Nichts']]],
      ['uclock', 'Uhr (ohne Timer)', [['std', 'Standard (große Uhr)'], ['none', 'Nichts']]],
    ];
    rows.forEach(([k, label, items]) => {
      const row = el('div', 'optrow'), sel = el('select'); sel.id = 'wd-ck-' + k;
      row.append(el('label', '', label), sel); box.append(row);
      fillSelect(sel, items, C[k] || items[0][0]);
      sel.onchange = () => { C[k] = sel.value; if (k === 'graphs') drawClicks(); preview(); };
    });
  }
  function showWidgetOpts() {
    if (!D) return;
    const s = D.look.widgets.slots, off = D.look.layout.widgets === 'off';
    $('wd-slots').classList.toggle('dim', off);
    $('wd-opt-graphs').hidden = off || !s.some(x => ['cpu', 'gpu', 'ram', 'net'].includes(x));
    $('wd-opt-clocks').hidden = off || !s.includes('clocks');
  }
  $('lay-reset').onclick = () => {
    Object.assign(LAY, JSON.parse(JSON.stringify(LAY_DEF)));
    applyLayout(); saveSetting('layout', LAY);
  };
  /* Ortssuche (Open-Meteo, über den eigenen Server) */
  async function geoSearch() {
    const q = $('wx-q').value.trim(), box = $('wx-res'); box.textContent = '';
    if (q.length < 2) return;
    box.append(el('span', 'sethint', 'Suche …'));
    try {
      const r = (await api('GET', '/api/geo?q=' + enc(q))).results || [];
      box.textContent = '';
      r.forEach(x => {
        const b = el('button', 'btn ghost small', [x.name, x.admin, x.country].filter(Boolean).join(', ')); b.type = 'button';
        b.onclick = () => { Object.assign(D.look.weather, {city: x.name, lat: x.lat, lon: x.lon}); box.textContent = ''; $('wx-q').value = ''; lookToForm(); preview(); };
        box.append(b);
      });
      if (!r.length) box.append(el('span', 'sethint', 'Kein Ort gefunden.'));
    } catch (e) { box.textContent = ''; box.append(el('span', 'sethint err', 'Suche nicht möglich (offline?).')); }
  }
  $('wx-go').onclick = geoSearch;
  $('wx-q').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); geoSearch(); } });

  /* ---------- Füllen / Speichern / Verwerfen (von openSettings und „Speichern“ in app.js aufgerufen) ---------- */
  window.sideFill = () => {
    const clocks = JSON.parse(JSON.stringify(CLOCKS));
    D = {order: [...PANES, ...['todo', 'notes', 'cal', ...clocks.map(c => c.id), 'lyrics'].filter(p => !PANES.includes(p))], on: new Set(PANES), clocks,
         notes: JSON.parse(JSON.stringify(NOTES)), cal: JSON.parse(JSON.stringify(CAL)), look: JSON.parse(JSON.stringify(SAVED_LOOK))};
    D.cal.ics = D.cal.ics || [];
    $('set-panes-msg').textContent = '';
    drawPanes();
    radios('nt-prov').forEach(r => { r.checked = r.value === (D.notes.provider || 'local'); r.onchange = () => showProv('nprov', chosen('nt-prov')); });
    showProv('nprov', D.notes.provider || 'local');
    fillSelect($('set-nt-app'), appItems(), D.notes.appId);
    fillSelect($('set-nt-prof'), profileItems(), D.notes.profile || '');
    $('set-nt-url').value = D.notes.url || '';
    radios('cal-prov').forEach(r => { r.checked = r.value === (D.cal.provider || 'local'); r.onchange = () => showProv('cprov', chosen('cal-prov')); });
    showProv('cprov', D.cal.provider || 'local');
    fillSelect($('set-cal-ws'), [['1', 'Montag'], ['0', 'Sonntag']], String(D.cal.weekStart === 0 ? 0 : 1));
    $('set-cal-kw').checked = D.cal.kw !== false;
    fillSelect($('set-cal-view'), [['day', 'Tag'], ['week', 'Woche'], ['month', 'Monat'], ['agenda', 'Terminübersicht']], D.cal.view || 'week');
    fillSelect($('set-cal-acc'), [['personal', 'Privat (outlook.com, hotmail, live)'], ['work', 'Arbeit oder Schule (Microsoft 365)']], D.cal.account || 'personal');
    fillSelect($('set-cal-app'), appItems(), D.cal.appId);
    fillSelect($('set-cal-prof'), profileItems(), D.cal.profile || '');
    $('set-cal-url').value = D.cal.url || '';
    drawIcs();
    const tzs = [['', 'Wie Windows (' + Intl.DateTimeFormat().resolvedOptions().timeZone + ')'], ...tzList.map(z => [z, z.replace(/_/g, ' ')])];
    fillSelect($('ck-tz'), tzs, D.look.clock.tz);
    fillSelect($('ck-tz2'), [['', 'Keine'], ...tzList.map(z => [z, z.replace(/_/g, ' ')])], D.look.clock.tz2);
    fillSelect($('ck-font'), fontItems('Standard (Segoe UI)'), D.look.clock.font);
    fillSelect($('ui-font'), fontItems('Standard (Segoe UI)'), D.look.ui.font);
    fillSelect($('gr-fps'), [['15', '15 Bilder/s (sparsam)'], ['30', '30 Bilder/s'], ['60', '60 Bilder/s (flüssig)']], String(D.look.graphs.fps || 30));
    hwFill();
    D.look.layout = Object.assign({side: 'left', widgets: 'bottom'}, D.look.layout || {});
    D.look.widgets = Object.assign({slots: ['cpu', 'gpu', 'ram', 'net'], clocks: []}, D.look.widgets || {});
    lookToForm();
    drawSlots(); drawWSets(); drawClocks(); drawClicks(); drawPresets(); showWidgetOpts();
    window.sideSnap();
    loadFonts();
    clonePrev(); clearInterval(prevTimer); prevTimer = setInterval(() => { if (!$('set').hidden) clonePrev(); else clearInterval(prevTimer); }, 1000);
  };
  /* Erkannte Hardware: Hinweiszeile, Auswahl bei mehreren Grafikkarten / Netzwerkadaptern, automatische Namen als Platzhalter */
  function hwFill() {
    const H = BOOT.hw || {}, gp = H.gpus || [], G = D.look.graphs;
    const gb = b => b > 0 ? ' · ' + Math.round(b / 1024 ** 3) + ' GB' : ' · Onboard';
    $('gr-hw').textContent = 'Erkannt: ' + [H.cpu, ...gp.map(g => g.name), H.ram ? 'RAM ' + H.ram : ''].filter(Boolean).join(' · ');
    const auto = gp.find(g => g.id === H.gpuAuto);
    fillSelect($('gr-gpusel'), [['', 'Automatisch' + (auto ? ' (' + auto.short + ')' : '')], ...gp.map(g => [g.id, g.name + gb(g.vram)])], G.gpuSel || '');
    $('gr-gpusel-row').hidden = gp.length < 2;
    const ph = () => ['cpu', 'gpu', 'ram', 'net'].forEach(k => { $('gr-' + k).placeholder = window.autoGraphTitle ? window.autoGraphTitle(k, G) : ''; });
    ph(); $('gr-gpusel').onchange = () => setTimeout(ph);   // nach formToLook (eigener Listener)
    $('gr-nicsel-row').hidden = true;
    fetch('/api/stats/hw').then(r => r.json()).then(j => {
      const n = j.nics || [], cur = G.nicSel || '';
      if (cur && !n.includes(cur)) n.push(cur);
      fillSelect($('gr-nicsel'), [['', 'Automatisch (der mit dem meisten Verkehr)'], ...n.map(x => [x, x])], cur);
      $('gr-nicsel-row').hidden = n.length < 2;
    }).catch(() => {});
  }
  /* außerhalb der Einstellungen gespeichert (z. B. ✎ in einer großen Ansicht): gilt als gespeicherter Stand */
  window.lookStored = L => { SAVED_LOOK = JSON.parse(JSON.stringify(L)); };
  window.sideRevert = () => { clearInterval(prevTimer); applyLook(JSON.parse(JSON.stringify(SAVED_LOOK))); };
  function sideBody() {
    const np = chosen('nt-prov') || 'local', cp = chosen('cal-prov') || 'local';
    return {
      panes: D.order.filter(p => D.on.has(p)), clocks: D.clocks,
      notes: {provider: np, appId: $('set-nt-app').value, url: $('set-nt-url').value.trim(), profile: $('set-nt-prof').value},
      cal: {provider: cp, view: $('set-cal-view').value, account: $('set-cal-acc').value, weekStart: +$('set-cal-ws').value, kw: $('set-cal-kw').checked,
            appId: $('set-cal-app').value, url: $('set-cal-url').value.trim(), profile: $('set-cal-prof').value, ics: D.cal.ics},
    };
  }
  let side0 = '';     // Stand beim Öffnen: nur bei Änderungen speichern (und nur dann muss die Seite neu laden)
  window.sideSnap = () => { if (D) side0 = JSON.stringify(sideBody()); };
  /* -> true, wenn sich die Seitenleiste geändert hat (Seite muss neu laden); Darstellung wirkt sofort */
  window.sideSave = async () => {
    if (!D) return false;
    const side = sideBody();
    if (!side.panes.length) { const e = new Error('Mindestens ein Bereich der Seitenleiste muss eingeschaltet sein.'); e.page = 'side'; throw e; }
    if (side.notes.provider === 'web' && !side.notes.url) { const e = new Error('Bitte eine Adresse für die Notizen eintragen.'); e.page = 'notes'; throw e; }
    if (side.cal.provider === 'web' && !side.cal.url) { const e = new Error('Bitte eine Adresse für den Kalender eintragen.'); e.page = 'cal'; throw e; }
    const changed = JSON.stringify(side) !== side0;
    const look = JSON.parse(JSON.stringify(D.look));
    await Promise.all([
      changed ? api('POST', '/api/side', side).catch(e => { e.page = 'side'; throw e; }) : null,
      api('POST', '/api/look', look),
    ]);
    SAVED_LOOK = look;                       // „Schließen“ nimmt die gespeicherte Darstellung nicht mehr zurück
    if (changed) side0 = JSON.stringify(side);
    return changed;
  };
})();
