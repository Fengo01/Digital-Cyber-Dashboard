/* Linker Bereich: eigene Notizen und eigener Kalender (mit iCal-Abos), dazu die Einstellungsseiten
   „Bereiche“, „Notizen“, „Kalender“, „Uhr & Wetter“ und „Darstellung“.
   Nutzt aus app.js: $, el, post, ddRefresh, sortable, handleBtn, hexRgb, applyLook, LOOK, SIDE, PANES, PANE_NAMES,
   PANE_RELOAD, USED_PANES, switchLeft, draft, tzOk, fontStack, clampN. Zugänge für die Befehlspalette: NOTES_UI, CAL_UI. */
'use strict';
(() => {
  const enc = encodeURIComponent;
  async function api(method, url, body, o) {
    const data = body ? JSON.stringify(body) : undefined;
    let r;
    // keepalive (beim Schließen der Seite) erlaubt höchstens 64 KB
    try { r = await fetch(url, {method, keepalive: !!(o && o.keepalive) && (!data || new Blob([data]).size < 6e4), headers: body ? {'Content-Type': 'application/json'} : {}, body: data}); }
    catch (e) { throw new Error(tx('side.dashboardAntwortetNicht')); }
    let j = {}; try { j = await r.clone().json(); } catch (e) {}
    if (!r.ok) { const err = new Error(j.message || tx('side.fehler', {status: r.status})); err.http = r.status; throw err; }
    return j;
  }
  const NEW = BOOT.timer !== undefined;                    // Programm mit Papierkorb, Termin-Erinnerungen und Windows-Meldungen
  const dead = new Set();                                  // endgültig gelöscht: verspätete Antworten zeigen sie nicht wieder
  const shown = x => !UI.gone(x.id) && !dead.has(x.id);
  /* liefert die Kennung im Papierkorb (ältere Programme: keine) */
  const del = async (url, id, o) => { let j = {}; try { j = await api('DELETE', url + enc(id), null, o); } catch (e) { if (e.http !== 404) throw e; } dead.add(id); return j.trash || null; };
  const unTrash = async t => { const it = (await api('POST', '/api/trash/' + enc(t) + '/restore')).item; dead.delete(it.id); return it; };
  const copyText = t => navigator.clipboard.writeText(t).then(() => UI.note(tx('side.textKopiert'), {ms: 2000}), () => UI.note(tx('side.kopierenWarNichtMoeglich'), {err: true}));
  const later = n => Math.min(30, 5 * 2 ** n) * 1000;      // Wartezeit bis zum nächsten Versuch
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
  const COL_NAMES = [tx('side.cyan'), tx('side.blau'), tx('side.violett'), tx('side.pink'), tx('side.rot'), tx('side.orange'), tx('side.gelb'), tx('side.gruen')];

  /* =====================================================================================
     NOTIZEN (lokal)
     ===================================================================================== */
  /* rev zählt Anlegen und Wiederherstellen: eine ältere Antwort der Liste gilt dann nicht mehr.
     ungespeichert: n._d (Zähler der Änderungen), n._busy, n._err, n._try, n._t (Zeitgeber) */
  const N = {items: [], cur: null, q: '', state: 'load', tries: 0, timer: 0, rev: 0};
  const NCOL = [['', tx('side.keineFarbe')], ['#facc15', tx('side.gelb')], ['#fb923c', tx('side.orange')], ['#f87171', tx('side.rot')], ['#e879f9', tx('side.pink')], ['#a78bfa', tx('side.violett')], ['#38bdf8', tx('side.blau')], ['#34d399', tx('side.gruen')]];
  const fmtN = new Intl.DateTimeFormat(LOCALE, {day: 'numeric', month: 'short'});
  const fmtT = new Intl.DateTimeFormat(LOCALE, {hour: '2-digit', minute: '2-digit'});
  const noteWhen = ms => { const d = new Date(ms); return sameDay(d, new Date()) ? tx('side.heute', {fmtT: fmtT.format(d)}) : fmtN.format(d); };
  const noteName = n => n.title || (n.text.split('\n')[0] || tx('side.neueNotiz'));
  const ntInsert = it => { N.rev++; N.items = [it, ...N.items.filter(x => x.id !== it.id)]; };
  async function ntLoad() {
    clearTimeout(N.timer);
    const rev = N.rev;
    try {
      const got = (await api('GET', '/api/notes')).notes || [];
      if (rev !== N.rev) return ntLoad();
      const old = new Map(N.items.map(n => [n.id, n]));
      const items = got.map(g => {
        const n = old.get(g.id); if (!n) return g;
        old.delete(g.id);
        if (!n._d && !n._busy && g.updated >= n.updated) Object.assign(n, g);      // Ungespeichertes und Neueres bleibt
        return n;
      });
      N.items = [...[...old.values()].filter(n => n._d || n._busy), ...items];
      N.state = 'ok'; N.tries = 0;
    } catch (e) { N.state = 'err'; N.timer = setTimeout(ntLoad, later(N.tries++)); }
    const n = ntCur();
    if (N.cur && !n) ntLeave();
    else if (n) { if ($('nt-title').value !== n.title) $('nt-title').value = n.title; if ($('nt-text').value !== n.text) $('nt-text').value = n.text; ntDecor(n); }
    else ntList();
  }
  const ntRetry = () => { N.tries = 0; N.state = 'load'; ntList(); ntLoad(); };
  function ntList() {
    const box = $('nt-cards'), a = document.activeElement, at = box.contains(a) ? [...box.children].indexOf(a.closest('.nt-card')) : -1;
    UI.keepFocus(box, ntPaint);
    if (at >= 0 && !box.contains(document.activeElement)) { const c = box.querySelectorAll('.nt-card'); (c[Math.min(at, c.length - 1)] || $('nt-new')).focus({preventScroll: true}); }
  }
  function ntPaint() {
    const box = $('nt-cards'); box.textContent = '';
    const q = N.q.toLowerCase();
    const list = N.items.filter(n => shown(n) && (!q || (n.title + ' ' + n.text).toLowerCase().includes(q)))
      .sort((a, b) => (b.pinned - a.pinned) || (b.updated - a.updated));
    if (N.state === 'err') box.append(UI.fail(tx('side.notizenKonntenNichtGeladen'), ntRetry));
    list.forEach(n => {
      const c = el('button', 'nt-card' + (n.pinned ? ' pin' : '')); c.type = 'button'; c.dataset.k = n.id;
      if (n.color) c.style.setProperty('--nc', hexRgb(n.color));
      const body = n.title ? n.text : n.text.split('\n').slice(1).join('\n');
      const foot = el('small', n._err ? 'err' : '');
      if (n.pinned && !n._err) { const p = UI.icon('star', 'full'); p.setAttribute('aria-label', tx('side.angeheftet')); foot.append(p, ' '); }
      foot.append(n._err ? tx('side.nichtGespeichert') : noteWhen(n.updated));
      c.append(el('b', '', noteName(n)), el('span', 'nt-snip', body.slice(0, 220)), foot);
      c.onclick = () => ntOpen(n.id);
      c.onkeydown = e => { if (e.key === 'Delete') { e.preventDefault(); if (!e.repeat) ntDelete(n); } };
      UI.ctx(c, () => ntMenu(n));
      box.append(c);
    });
    if (list.length || N.state === 'err') return;
    box.append(N.state === 'load' ? el('div', 'td-empty wait', tx('side.notizenWerdenGeladen')) : el('div', 'td-empty', q ? tx('side.nichtsGefunden') : tx('side.nochKeineNotizenLegst')));
  }
  const ntMenu = n => [
    {text: tx('side.oeffnen'), icon: 'note', act: () => ntOpen(n.id)},
    {text: n.pinned ? tx('side.nichtMehrAnheften') : tx('side.anheften'), icon: 'star', act: () => ntPin(n)},
    {text: tx('side.duplizieren'), icon: 'copy', act: () => ntCopy(n)},
    {text: tx('side.textKopieren'), icon: 'copy', off: !n.title && !n.text, act: () => copyText([n.title, n.text].filter(Boolean).join('\n'))},
    '-', {text: tx('side.loeschen'), icon: 'trash', key: tx('side.entf'), danger: true, act: () => ntDelete(n)}];
  function ntCur() { return N.items.find(n => n.id === N.cur && shown(n)); }
  function ntOpen(id) {
    if (N.cur && N.cur !== id) ntLeave();
    N.cur = id; const n = ntCur(); if (!n) { N.cur = null; return; }
    $('nt-listview').hidden = true; $('nt-editview').hidden = false;
    $('nt-title').value = n.title; $('nt-text').value = n.text;
    ntDecor(n);
    $('nt-text').focus();
  }
  function ntDecor(n) {
    const pin = $('nt-pin'); pin.classList.toggle('on', !!n.pinned); pin.setAttribute('aria-pressed', String(!!n.pinned)); pin.title = n.pinned ? tx('side.nichtMehrAnheften') : tx('side.anheften');
    $('nt-editview').style.setProperty('--nc', n.color ? hexRgb(n.color) : '255 255 255');
    $('nt-editview').classList.toggle('tinted', !!n.color);
    UI.keepFocus($('nt-cols'), () => {
      $('nt-cols').textContent = '';
      NCOL.forEach(([c, name]) => { const on = (n.color || '') === c, b = el('button', 'nt-col' + (on ? ' on' : '')); b.type = 'button';
        b.title = b.ariaLabel = name; b.setAttribute('aria-pressed', String(on)); b.style.background = c || 'transparent'; b.onclick = () => { n.color = c; ntDecor(n); ntTouch(n, true); }; $('nt-cols').append(b); });
    });
    ntFoot(n);
  }
  function ntFoot(n) {
    if (N.cur !== n.id) return;
    const f = $('nt-foot'), st = n._err ? tx('side.nichtGespeichertNeuerVersuch', {_err: n._err}) : n._d || n._busy ? tx('side.speichert') : tx('side.gespeichert', {updated: noteWhen(n.updated)});
    const t = tx('side.zeichen', {st, text: n.text.length});
    if (f.textContent !== t) f.textContent = t;
    f.classList.toggle('err', !!n._err); f.setAttribute('aria-live', n._err ? 'polite' : 'off');
  }
  /* geändert: Merker setzen und speichern; er fällt erst, wenn genau dieser Stand am Server liegt */
  function ntTouch(n, now) {
    n._d = (n._d || 0) + 1; clearTimeout(n._t); n._t = setTimeout(() => ntPush(n), now ? 0 : 600); ntFoot(n);
  }
  const ntBody = n => ({title: n.title, text: n.text, color: n.color, pinned: n.pinned});
  async function ntPush(n) {
    clearTimeout(n._t);
    if (!n._d || n._busy || !shown(n)) return;
    const v = n._d, id = n.id; n._busy = true; ntFoot(n);
    try {
      let j;
      try { j = await api('PATCH', '/api/notes/' + enc(id), ntBody(n)); }
      catch (e) {
        if (e.http !== 404 || !shown(n)) throw e;
        j = await api('POST', '/api/notes', ntBody(n));                 // anderswo gelöscht, hier weitergeschrieben: neu anlegen
        n.id = j.item.id; N.rev++; N.items = N.items.filter(x => x === n || x.id !== n.id); if (N.cur === id) N.cur = n.id;
      }
      n.updated = j.item.updated;                                       // nur das: der Text kann schon weiter sein
      n._err = ''; n._try = 0;
      if (n._d === v) n._d = 0; else n._t = setTimeout(() => ntPush(n), 200);
    } catch (e) { n._err = e.message; n._t = setTimeout(() => ntPush(n), Math.min(15, 5 * (n._try = (n._try || 0) + 1)) * 1000); }
    n._busy = false; ntFoot(n); if (!N.cur) ntList();
  }
  /* Editor schließen; Leeres nicht aufheben */
  function ntLeave() {
    const n = ntCur(); N.cur = null;
    if (n && !n.title.trim() && !n.text.trim()) { dead.add(n.id); clearTimeout(n._t); N.items = N.items.filter(x => x !== n); del('/api/notes/', n.id).catch(() => {}); }
    else if (n) ntPush(n);
    $('nt-editview').hidden = true; $('nt-listview').hidden = false; ntList();
  }
  function ntShowList() {
    const id = N.cur; ntLeave();
    const c = [...$('nt-cards').querySelectorAll('.nt-card')].find(x => x.dataset.k === id); (c || $('nt-new')).focus({preventScroll: true});
  }
  async function ntAdd(v) {
    const j = await api('POST', '/api/notes', Object.assign({title: '', text: ''}, v));
    ntInsert(j.item); if (!N.cur) ntList(); return j.item;
  }
  function ntPin(n) { n.pinned = !n.pinned; ntTouch(n, true); if (N.cur === n.id) ntDecor(n); else ntList(); }
  const ntCopy = UI.once(async n => {
    try { const x = await ntAdd({title: (tx('side.kopie', {n: noteName(n).slice(0, 190)})), text: n.text, color: n.color}); UI.note(tx('side.notizDupliziert'), {ms: 2500}); return x; }
    catch (e) { UI.note(tx('side.nichtDupliziert', {message: e.message}), {err: true}); }
  });
  function ntDelete(n) {
    clearTimeout(n._t);
    const was = N.cur === n.id;
    if (was) { N.cur = null; $('nt-editview').hidden = true; $('nt-listview').hidden = false; }
    UI.undo(tx('side.notizGeloescht'), {id: n.id,
      run: async o => {
        if (NEW && n._d) await api('PATCH', '/api/notes/' + enc(n.id), ntBody(n), o);          // der Papierkorb soll den letzten Stand haben
        const t = await del('/api/notes/', n.id, o); N.items = N.items.filter(x => x !== n); return t;
      },
      restore: NEW && (async t => {
        const it = await unTrash(t); clearTimeout(n._t); ntInsert(it);
        if (was && !N.cur) ntOpen(it.id); else ntList();
      }),
      back: () => { if (was && !N.cur) ntOpen(n.id); else ntList(); ntPush(n); }});
    ntList();
  }
  window.NOTES_UI = {
    ok: () => !WEB.notes && USED_PANES.has('notes'),
    list: () => WEB.notes ? [] : N.items.filter(shown).map(n => ({id: n.id, title: noteName(n), text: n.text})),
    open(id) { if (PANES.includes('notes')) switchLeft('notes'); if (!WEB.notes && id) ntOpen(id); },
    async add(text) {
      if (WEB.notes) throw new Error(tx('side.bereichNotizenZeigtGeradeApp'));
      text = String(text || '').trim(); if (!text) throw new Error(tx('side.notizHatKeinenText'));
      return ntAdd({text});
    },
  };
  if (!WEB.notes) {
    $('nt-search').oninput = e => { N.q = e.target.value.trim(); ntList(); };
    $('nt-search').onkeydown = e => { if (e.key === 'Escape' && e.target.value) { e.stopPropagation(); e.target.value = N.q = ''; ntList(); } };
    $('nt-new').onclick = UI.once(async () => {
      try { ntOpen((await ntAdd()).id); } catch (e) { UI.note(tx('side.notizNichtAngelegt', {message: e.message}), {err: true}); }
    });
    $('nt-back').onclick = ntShowList;
    $('nt-title').oninput = e => { const n = ntCur(); if (n) { n.title = e.target.value; ntTouch(n); } };
    $('nt-text').oninput = e => { const n = ntCur(); if (n) { n.text = e.target.value; ntTouch(n); } };
    $('nt-title').onblur = $('nt-text').onblur = () => { const n = ntCur(); if (n) ntPush(n); };       // Feld verlassen: sofort speichern
    $('nt-pin').onclick = () => { const n = ntCur(); if (n) ntPin(n); };
    $('nt-del').onclick = () => { const n = ntCur(); if (n) ntDelete(n); };
    $('nt-editview').addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); ntShowList(); } });
    UI.arrows($('nt-cards'), '.nt-card', {vert: true, focusOnly: true});
    addEventListener('pagehide', () => { N.items.forEach(n => { if (n._d && shown(n)) api('PATCH', '/api/notes/' + enc(n.id), ntBody(n), {keepalive: true}).catch(() => {}); }); });
    PANE_RELOAD.notes = ntRetry;
    if (USED_PANES.has('notes')) { ntList(); ntLoad(); }
  }

  /* =====================================================================================
     KALENDER (eigener): Monatsansicht oder Liste, eigene Termine + iCal-Abos (nur lesen)
     ===================================================================================== */
  const WS = CAL.weekStart === 0 ? 0 : 1;
  const C = {view: CAL.view === 'agenda' ? 'agenda' : 'month', month: null, sel: day0(new Date()), local: [], feeds: [], col: COLS[0],
             state: 'load', tries: 0, timer: 0, rev: 0, run: 0, F: null};
  C.month = new Date(C.sel.getFullYear(), C.sel.getMonth(), 1);

  const {parseICS, expand} = ICAL;                                       // ical.js: iCal lesen, Wiederholungen ausrechnen
  const LREP = {daily: 'DAILY', weekly: 'WEEKLY', monthly: 'MONTHLY', yearly: 'YEARLY'};
  function localDate(s) { const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(s || ''); return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4] || 0, +m[5] || 0) : null; }
  /* alle Termine im Zeitraum [from, to); ganztägige enden nach Kalendertagen, denn ein Tag der Zeitumstellung hat 23 oder 25 Stunden */
  function occurrences(from, to) {
    const out = [];
    const add = (d, len, o) => { const end = o.all ? addDays(d, Math.max(1, Math.round(len / 864e5))) : new Date(d.getTime() + len); if (!o.all || end > from) out.push({...o, start: d, end}); };
    C.local.forEach(e => {
      const st = localDate(e.start); if (!st || !shown(e)) return;
      const en = localDate(e.end), all = !!e.allDay;
      const len = en && en > st ? en - st + (all ? 864e5 : 0) : (all ? 864e5 : 0);
      const rule = LREP[e.repeat] ? {freq: LREP[e.repeat], interval: 1, count: 0, until: null, byday: null, bymonthday: null, bymonth: null} : null;
      expand(st, rule, from, to, len, [], d => add(d, len, {title: e.title, all, color: e.color, src: 'local', ev: e}));
    });
    C.feeds.forEach(f => f && f.events.forEach(e => {
      expand(e.start, e.rule, from, to, e.len, e.ex, d => add(d, e.len, {title: e.title, all: e.all, color: f.color, src: f.name, loc: e.loc}));
    }));
    return out.sort((a, b) => (b.all - a.all) || (a.start - b.start));
  }

  /* fällige offene Aufgaben (todo.js) je Tag; aio-cal-tasks = '0' blendet sie aus */
  let showTasks = true; try { showTasks = localStorage.getItem('aio-cal-tasks') !== '0'; } catch (e) {}
  const hasDue = () => !!window.TODO && TODO.tasks().some(t => t.due);
  function tasksByDay() {
    const m = {}; if (showTasks && window.TODO) TODO.tasks().forEach(t => { if (t.due && !t.done) (m[t.due] = m[t.due] || []).push(t); });
    return m;
  }
  function taskRow(t) {
    const r = el('button', 'cal-ev task'), b = el('div', 'cal-evt'); r.type = 'button'; r.dataset.k = 'task' + t.id; r.title = tx('side.aufgabenlisteZeigen'); r.onclick = () => TODO.open(t.id);
    b.append(el('b', '', t.title), el('small', '', tx('side.faellig', {list: t.list}))); r.append(UI.icon('task'), b); return r;
  }

  /* ---------- Laden: eigene Termine stehen sofort da, Abos kommen einzeln dazu ---------- */
  async function calLocal() {
    clearTimeout(C.timer);
    const rev = C.rev;
    try {
      const got = (await api('GET', '/api/cal/events')).events || [];
      if (rev !== C.rev) return calLocal();                             // inzwischen geändert: Antwort ist veraltet
      C.local = got; C.state = 'ok'; C.tries = 0;
    } catch (e) { C.state = 'err'; C.timer = setTimeout(calLocal, later(C.tries++)); }
    calDraw();
  }
  async function calLoad(fresh) {
    const feeds = CAL.ics || [], errs = [], run = ++C.run;
    if (feeds.length) $('cal-sync').textContent = '…';
    const jobs = feeds.map(async (f, i) => {
      try {
        const r = await fetch('/api/cal/ics/' + i + (fresh ? '?fresh=1' : ''));
        if (!r.ok) throw new Error();
        const events = parseICS(await r.text()); if (run !== C.run) return;
        C.feeds[i] = {name: f.name, color: f.color, events};
      } catch (e) { errs.push(f.name); C.feeds[i] = C.feeds[i] || {name: f.name, color: f.color, events: []}; }
      if (C.state !== 'load') calDraw();
    });
    await calLocal();
    await Promise.all(jobs);
    if (run !== C.run) return;
    const s = $('cal-sync'); s.textContent = '';
    if (errs.length) s.append(UI.icon('warn'), ' ' + errs.join(', '));
    s.title = errs.length ? tx('side.nichtErreichbar', {errs: errs.join(', ')}) : '';
    remind();
  }
  const calRetry = () => { C.tries = 0; C.state = 'load'; calDraw(); calLocal(); };

  /* ---------- Zeichnen ---------- */
  const fmtMon = new Intl.DateTimeFormat(LOCALE, {month: 'long', year: 'numeric'});
  const fmtWd = new Intl.DateTimeFormat(LOCALE, {weekday: 'short'});
  const fmtDay = new Intl.DateTimeFormat(LOCALE, {weekday: 'long', day: 'numeric', month: 'long'});
  const fmtDate = new Intl.DateTimeFormat(LOCALE, {day: 'numeric', month: 'long'});
  const fmtShort = new Intl.DateTimeFormat(LOCALE, {weekday: 'short', day: 'numeric', month: 'short'});
  const fmtHm = new Intl.DateTimeFormat(LOCALE, {hour: '2-digit', minute: '2-digit'});
  const timeTxt = (o, d) => {
    if (o.all) return tx('side.ganztaegig');
    const s = sameDay(o.start, d) ? fmtHm.format(o.start) : '…', e = o.end > o.start ? (sameDay(o.end, d) ? fmtHm.format(o.end) : '…') : '';
    return e ? s + '–' + e : s;
  };
  function evRow(o, d) {
    const own = o.src === 'local', r = el(own ? 'button' : 'div', 'cal-ev');
    if (own) {
      r.type = 'button'; r.dataset.k = o.ev.id + dkey(d); r.title = tx('side.bearbeiten'); r.onclick = () => formOpen({ev: o.ev, at: o.start});
      r.onkeydown = e => { if (e.key === 'Delete') { e.preventDefault(); if (!e.repeat) calDelete(o.ev); } };
    }
    UI.ctx(r, () => own ? [
      {text: tx('side.bearbeiten'), icon: 'edit', act: () => formOpen({ev: o.ev, at: o.start})},
      {text: tx('side.duplizieren'), icon: 'copy', act: () => formOpen({copy: o})},
      '-', {text: LREP[o.ev.repeat] ? tx('side.serieLoeschen') : tx('side.loeschen'), icon: 'trash', key: tx('side.entf'), danger: true, act: () => calDelete(o.ev)}]
      : [{text: tx('side.eigenenKalenderUebernehmen'), icon: 'copy', act: () => formOpen({copy: o})}]);
    r.style.setProperty('--ec', hexRgb(o.color || '#00d2ff'));
    const t = el('div', 'cal-evt'); t.append(el('b', '', o.title));
    const meta = [timeTxt(o, d)]; if (o.loc) meta.push(o.loc); if (!own) meta.push(o.src);
    t.append(el('small', '', meta.join(' · ')));
    r.append(el('i'), t);
    return r;
  }
  /* Für das Widget „Nächste Termine“: Termine ab jetzt (eigene + Abos), lädt bei Bedarf einmal nach; Abos melden sich per aio-cal */
  let calFirst = null;
  window.calUpcoming = async (days, max) => {
    if (C.state === 'load') await (calFirst = calFirst || calLoad());
    if (C.state === 'err' && !C.local.length && !C.feeds.some(f => f && f.events.length)) throw new Error(tx('side.termineNichtLesbar'));   // sonst sähe es nach „keine Termine“ aus
    return upcoming(days || 14, max || 6);
  };
  function upcoming(days, max) {
    const now = new Date(), t0 = day0(now);
    return occurrences(t0, addDays(t0, days)).filter(e => e.end > now || e.start >= now || (e.all && sameDay(e.start, now)))
      .sort((a, b) => (day0(a.start) - day0(b.start)) || (b.all - a.all) || (a.start - b.start)).slice(0, max);
  }
  const isWeek = () => C.view !== 'agenda' && getComputedStyle($('cal-grid')).getPropertyValue('--week').trim() === '1';   // app.css: niedriger Bereich
  function select(d) { C.sel = day0(d); C.month = new Date(d.getFullYear(), d.getMonth(), 1); calDraw(); }
  function step(n) { if (isWeek()) select(addDays(C.sel, n * 7)); else { C.month = new Date(C.month.getFullYear(), C.month.getMonth() + n, 1); calDraw(); } }
  function calDraw() {
    if (!calDraw.ev) { calDraw.ev = 1; setTimeout(() => { calDraw.ev = 0; window.dispatchEvent(new Event('aio-cal')); }, 50); }   // Widget aktualisieren
    if (WEB.cal) return;
    const list = $('cal-list'), a = document.activeElement, had = list.contains(a);
    UI.keepFocus($('cal'), calPaint);
    if (had && !$('cal').contains(document.activeElement)) (list.querySelector('button') || $('cal-add')).focus({preventScroll: true});
  }
  function calPaint() {
    const today = day0(new Date()), agenda = C.view === 'agenda';
    $('cal-title').textContent = agenda ? tx('side.termine') : fmtMon.format(C.month);
    $('cal-prev').hidden = $('cal-next').hidden = $('cal-today').hidden = agenda;
    $('cal-grid').hidden = agenda;
    $('cal-mode').replaceChildren(UI.icon(agenda ? 'calendar' : 'menu'));
    $('cal-mode').title = $('cal-mode').ariaLabel = agenda ? tx('side.monatsansicht') : tx('side.listeNaechstenTermine');
    const list = $('cal-list'); list.textContent = '';
    const empty = t => list.append(C.state === 'load' ? el('div', 'td-empty wait', tx('side.termineWerdenGeladen')) : el('div', 'td-empty', t));
    if (C.state === 'err') list.append(UI.fail(tx('side.eigeneTermineKonntenNicht'), calRetry));
    const tasks = tasksByDay();
    if (agenda) {
      $('cal-dtitle').textContent = tx('side.naechste30Tage');
      const occ = occurrences(today, addDays(today, 30)).sort((x, y) => (day0(x.start < today ? today : x.start) - day0(y.start < today ? today : y.start)) || (y.all - x.all) || (x.start - y.start));
      let any = false;
      for (let i = 0; i < 30; i++) {
        const d = addDays(today, i), k = dkey(d), evs = occ.filter(o => sameDay(o.start < today ? today : o.start, d)), ts = tasks[k] || [];
        if (!evs.length && !ts.length) continue;
        any = true; list.append(el('div', 'cal-lh' + (i ? '' : ' today'), i ? fmtDay.format(d) : tx('side.heute2')), ...evs.map(o => evRow(o, d)), ...ts.map(taskRow));
      }
      if (!any && C.state !== 'err') empty(tx('side.keineTermineNaechsten30Tagen'));
      return;
    }
    const first = new Date(C.month), lead = (first.getDay() - WS + 7) % 7, gs = addDays(first, -lead), ge = addDays(gs, 42);
    const occ = occurrences(gs, ge), map = {};
    occ.forEach(o => {                                                  // mehrtägige Termine an jedem Tag zeigen (max. 6 Wochen)
      let d = day0(o.start < gs ? gs : o.start); const end = o.end > o.start ? o.end : new Date(o.start.getTime() + 1);
      for (let i = 0; i < 42 && d < end && d < ge; i++, d = addDays(d, 1)) (map[dkey(d)] = map[dkey(d)] || []).push(o);
    });
    const g = $('cal-grid'), kw = CAL.kw !== false; g.textContent = ''; g.classList.toggle('kw', kw);
    const rowEl = cls => { const r = el('div', 'cal-wk' + (cls || '')); r.setAttribute('role', 'row'); g.append(r); return r; };
    const head = (r, t, full) => { const h = el('span', 'cal-wh', t); h.setAttribute('role', 'columnheader'); h.setAttribute('aria-label', full); r.append(h); };
    const hr = rowEl(' hd'); if (kw) head(hr, tx('side.kw'), tx('side.kalenderwoche'));
    for (let i = 0; i < 7; i++) head(hr, fmtWd.format(addDays(gs, i)).replace('.', ''), fmtDay.format(addDays(gs, i)).split(',')[0]);
    // Tab-Station: gewählter Tag, sonst der Monatserste; seine Woche bleibt im niedrigen Bereich stehen
    const tabDay = C.sel >= gs && C.sel < ge ? C.sel : first, cur = Math.floor(Math.round((tabDay - gs) / 864e5) / 7);
    for (let w = 0; w < 6; w++) {
      const r = rowEl(w === cur ? ' cur' : '');
      if (kw) { const k = el('span', 'cal-kw', String(isoWeek(addDays(gs, w * 7 + (WS === 0 ? 1 : 0))))); k.setAttribute('role', 'rowheader'); r.append(k); }
      for (let i = 0; i < 7; i++) {
        const d = addDays(gs, w * 7 + i), evs = map[dkey(d)] || [], ts = tasks[dkey(d)] || [], sel = sameDay(d, C.sel);
        const b = el('button', 'cal-d' + (d.getMonth() !== C.month.getMonth() ? ' out' : '') + (sameDay(d, today) ? ' today' : '') + (sel ? ' sel' : '') + (d.getDay() === 0 || d.getDay() === 6 ? ' we' : ''));
        b.type = 'button'; b.dataset.k = dkey(d); b.tabIndex = sameDay(d, tabDay) ? 0 : -1;
        b.setAttribute('role', 'gridcell'); b.setAttribute('aria-selected', String(sel)); if (sameDay(d, today)) b.setAttribute('aria-current', 'date');
        b.setAttribute('aria-label', fmtDay.format(d) + (evs.length ? ', ' + tx('side.termineAnzahl', {n: evs.length}) : '') + (ts.length ? ', ' + tx('side.aufgabenFaellig', {n: ts.length}) : ''));
        b.append(el('span', '', String(d.getDate())));
        if (evs.length || ts.length) { const dots = el('span', 'cal-dots'); evs.slice(0, 3).forEach(o => { const i2 = el('i'); i2.style.background = o.color || '#00d2ff'; dots.append(i2); }); if (ts.length) dots.append(el('i', 'task')); b.append(dots); }
        b.onclick = () => select(d);
        b.ondblclick = () => formOpen({day: d});
        UI.ctx(b, () => [{text: tx('side.neuerTermin', {fmtShort: fmtShort.format(d)}), icon: 'plus', key: tx('side.enter'), act: () => { select(d); formOpen({day: d}); }},
          !sameDay(d, today) && {text: tx('side.heuteSpringen'), icon: 'calendar', act: () => select(new Date())},
          hasDue() && '-', hasDue() && {text: tx('side.faelligeAufgabenZeigen'), icon: showTasks ? 'check' : '', on: showTasks, act: () => { showTasks = !showTasks; try { localStorage.setItem('aio-cal-tasks', showTasks ? '1' : '0'); } catch (e) {} calDraw(); }}]);
        r.append(b);
      }
    }
    $('cal-dtitle').textContent = sameDay(C.sel, today) ? tx('side.heute3', {fmtDay: fmtDate.format(C.sel)}) : fmtDay.format(C.sel);
    const dayEv = occurrences(C.sel, addDays(C.sel, 1));
    dayEv.forEach(o => list.append(evRow(o, C.sel)));
    const dayTs = tasks[dkey(C.sel)] || []; list.append(...dayTs.map(taskRow));
    if (!dayEv.length && !dayTs.length && C.state !== 'err') empty(tx('side.keineTermineDiesemTag'));
  }

  /* ---------- Termin anlegen / bearbeiten (nur eigene) ----------
     C.F: {ev, at, title, start, end, ...} – Ausgangswerte; F.touched = vom Nutzer selbst gesetzte Felder */
  const hm = d => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  const dayDiff = (a, b) => Math.round((day0(b) - day0(a)) / 864e5);
  const at = (d, t) => { const x = day0(d); x.setHours(t[0], t[1]); return x; };
  const F$ = {title: $('cal-ftitle'), date: $('cal-fdate'), date2: $('cal-fdate2'), from: $('cal-ffrom'), to: $('cal-fto'), all: $('cal-fall'), rep: $('cal-frep')}, fRemind = $('cal-fremind');
  /* o: {day} neu, {ev, at} bearbeiten (at = angeklickter Termin der Serie), {copy} Kopie als neuer Termin */
  function formOpen(o) {
    const src = o.ev || (o.copy && o.copy.ev), F = C.F = {ev: o.ev || null, copy: !!o.copy, touched: new Set(), raw: false, back: document.activeElement};
    let st, en, all = false, noEnd = false;
    if (o.ev) {
      const s = localDate(o.ev.start), e = localDate(o.ev.end); all = !!o.ev.allDay; noEnd = !all && !e;
      st = at(o.at || s, [s.getHours(), s.getMinutes()]);
      en = e ? at(addDays(st, dayDiff(s, e)), [e.getHours(), e.getMinutes()]) : st;
    } else if (o.copy) { const c = o.copy; all = c.all; st = c.start; en = c.all ? addDays(c.end, -1) : c.end; noEnd = !all && c.end <= c.start; }
    else { st = at(o.day || C.sel, [Math.min(22, new Date().getHours() + 1), 0]); en = new Date(st.getTime() + 36e5); }
    F.at = st;
    F$.title.value = src ? src.title : o.copy ? o.copy.title : '';
    F.def = {date: st, end: en, all, repeat: o.ev ? o.ev.repeat || 'none' : 'none', noEnd};
    fill(F.def);
    F.note = o.copy && src ? src.note : undefined;
    remindFill(src && src.remind);
    C.col = (src && src.color) || (o.copy && COLS.includes(o.copy.color) ? o.copy.color : COLS[0]);
    drawFormCols();
    $('cal-fhead').textContent = o.ev ? tx('side.terminBearbeiten') : o.copy ? tx('side.terminDuplizieren') : tx('side.neuerTermin2');
    $('cal-fdel').hidden = !o.ev; $('cal-fserie').hidden = !(o.ev && LREP[o.ev.repeat]);
    formErr(''); formPrev();
    $('cal-form').hidden = false; $('cal').classList.add('forming'); formPlace();
    $('cal-form').scrollTop = 0;
    F$.title.focus(); if (o.copy) F$.title.select();
  }
  /* Werte in die Felder, außer in die selbst gesetzten */
  function fill(v) {
    const T = C.F.touched;
    if (!T.has('all')) F$.all.checked = v.all;
    if (!T.has('date')) F$.date.value = dkey(v.date);
    if (!T.has('from')) F$.from.value = v.all ? '09:00' : hm(v.date);
    // Ende = tatsächlicher Beginn (auch ein selbst gesetzter) + Dauer
    const d = localDate(F$.date.value) || v.date, t = (F$.from.value || '09:00').split(':').map(Number);
    const e = v.all ? at(addDays(d, dayDiff(v.date, v.end)), [Math.min(23, t[0] + 1), t[1]]) : new Date(at(d, t).getTime() + (v.end - v.date));
    if (!T.has('date2')) F$.date2.value = dkey(e);
    if (!T.has('to')) F$.to.value = v.noEnd ? '' : hm(e);
    if (!T.has('rep')) { F$.rep.value = v.repeat; ddRefresh(F$.rep); }
    allDayView(); formMark();
  }
  function allDayView() { F$.from.hidden = F$.to.hidden = F$.all.checked; fRemind.hidden = !NEW || F$.all.checked; ddRefresh(fRemind); }
  /* Erinnerung je Termin (nur neue Programme): '' = wie über die Glocke eingestellt */
  const leadName = m => !m ? tx('side.beginn') : m % 1440 === 0 ? tx('side.tageVorher', {n: m / 1440}) : m % 60 === 0 ? tx('side.stdVorher', {m: m / 60}) : tx('side.minVorher', {m});
  function remindFill(cur) {
    if (!NEW) return;
    const v = lead(), std = tx('side.standard', {zusatz: v === 'aus' ? tx('side.aus') : +v ? tx('side.min', {v}) : tx('side.beginn2')});
    const all = [0, 5, 10, 15, 30, 60, 120, 1440]; if (cur != null && !all.includes(cur)) all.push(cur);
    fRemind.textContent = '';
    [['', std], ...all.sort((a, b) => a - b).map(m => [String(m), leadName(m)])].forEach(([k, t]) => { const o = el('option', '', t); o.value = k; fRemind.append(o); });
    fRemind.value = cur == null ? '' : String(cur); ddRefresh(fRemind);
  }
  function drawFormCols() {
    const b = $('cal-fcols');
    UI.keepFocus(b, () => {
      b.textContent = '';
      COLS.forEach((c, i) => { const on = c === C.col, x = el('button', 'nt-col' + (on ? ' on' : '')); x.type = 'button'; x.title = x.ariaLabel = COL_NAMES[i]; x.setAttribute('aria-pressed', String(on)); x.style.background = c; x.onclick = () => { C.col = c; drawFormCols(); }; b.append(x); });
    });
  }
  const formErr = t => { $('cal-ferr').textContent = t; $('cal-ferr').hidden = !t; if (t) $('cal-ferr').scrollIntoView({block: 'nearest'}); };
  /* „Zahnarzt morgen 14 Uhr“ im Titel: QUICK liest mit und setzt die Felder; Vorschau darunter */
  function quickRead() {
    const F = C.F; if (!F || F.ev || F.copy || F.raw) return null;
    const q = QUICK.parse(F$.title.value, new Date());
    return q.date || q.repeat !== 'none' ? q : null;
  }
  function quickApply() {
    const F = C.F; if (!F || F.ev || F.copy) return;
    const q = F.q = quickRead();
    if (!q) fill(F.def);
    else {
      const d = q.date || day0(F.def.date), st = q.time ? at(d, q.time) : d;
      let en = q.time ? q.end ? at(d, q.end) : new Date(st.getTime() + 36e5) : st;
      if (q.time && en <= st) en = addDays(en, 1);
      fill({date: st, end: en, all: !q.time, repeat: q.repeat});
    }
    formPrev();
  }
  function formPrev() {
    const F = C.F, p = $('cal-fprev'), v = F.q; p.hidden = !v; if (!v) return;
    const d = localDate(F$.date.value), d2 = localDate(F$.date2.value) || d;
    const when = !d ? '' : fmtShort.format(d) + (d2 > d && (F$.all.checked || dayDiff(d, d2) > 1) ? ' – ' + fmtShort.format(d2) : '')
      + (F$.all.checked ? ', ' + tx('side.ganztaegig') : ', ' + F$.from.value + (F$.to.value ? '–' + F$.to.value : ''));
    const rep = F$.rep.value !== 'none' ? F$.rep.selectedOptions[0].textContent : '';
    const t = [when, rep, v.title || tx('side.titelFehltNoch')].filter(Boolean).join(' · ');
    if ($('cal-fprevt').textContent !== t) $('cal-fprevt').textContent = $('cal-fprevt').title = t;
  }
  /* Feld von Hand geändert: Ende wandert mit dem Beginn mit, solange es niemand selbst gesetzt hat */
  function formTouch(k) {
    const F = C.F; if (!F) return;
    const d0 = localDate(F.d || dkey(F.at)), d = localDate(F$.date.value);
    F.touched.add(k); formErr('');
    if (k === 'date' && d && !F.touched.has('date2')) { const e = localDate(F$.date2.value) || d0; F$.date2.value = dkey(addDays(d, Math.max(0, dayDiff(d0, e)))); }
    if (k === 'from' && d && F.f && F$.from.value && F$.to.value && !F.touched.has('to')) shiftEnd(d, F.f);
    else if ((k === 'to' || k === 'from') && d && F$.to.value && !F.touched.has('date2')) {        // Ende vor Beginn heißt: am nächsten Tag
      const over = F$.to.value <= F$.from.value, n = dayDiff(d, localDate(F$.date2.value) || d);
      if (over && n === 0) F$.date2.value = dkey(addDays(d, 1)); else if (!over && n === 1 && F.wrap) F$.date2.value = F$.date.value;
    }
    allDayView(); formMark(); formPrev();
  }
  /* gleiche Dauer ab dem neuen Beginn */
  function shiftEnd(d, old) {
    const t = v => v.split(':').map(Number), e = at(localDate(F$.date2.value) || d, t(F$.to.value));
    e.setTime(e.getTime() + (at(d, t(F$.from.value)) - at(d, t(old))));
    F$.to.value = hm(e); if (!C.F.touched.has('date2')) F$.date2.value = dkey(e);
  }
  /* letzter gültiger Stand, Vergleichswert für die nächste Änderung; wrap = endet nicht später als die Beginnzeit, also am Folgetag */
  const formMark = () => { const F = C.F; F.d = F$.date.value || F.d; F.f = F$.from.value || F.f; F.wrap = !!F$.to.value && F$.to.value <= F$.from.value; };
  /* Passt das Formular nicht in den Bereich, liegt es als Karte über der Spalte (unten bündig) */
  function formPlace() {
    const f = $('cal-form'); if (f.hidden) return;
    const r = $('cal').getBoundingClientRect(), low = r.height < 310, home = $('cal-day'), a = document.activeElement, had = f.contains(a);
    if (!r.width) { if (f.parentElement === document.body) f.classList.add('away'); return; }           // anderer Bereich offen: Entwurf bleibt
    f.classList.remove('away');
    if (low !== (f.parentElement === document.body)) {
      if (low) document.body.append(f); else home.insertBefore(f, $('cal-list'));
      f.classList.toggle('cal-pop', low); if (!low) f.style.cssText = '';
      if (had) a.focus({preventScroll: true});
    }
    if (low) { f.style.left = r.left + 'px'; f.style.width = r.width + 'px'; f.style.bottom = innerHeight - r.bottom + 'px'; f.style.maxHeight = Math.max(160, r.bottom - 12) + 'px'; }
  }
  function formClose(keep) {
    const F = C.F, f = $('cal-form'); C.F = null; f.hidden = true; $('cal').classList.remove('forming');
    if (f.parentElement === document.body) { f.classList.remove('cal-pop', 'away'); f.style.cssText = ''; $('cal-day').insertBefore(f, $('cal-list')); }
    if (keep) return;
    const b = F && F.back; (b && b.isConnected && b.getClientRects().length ? b : $('cal-grid').querySelector('.cal-d.sel') || $('cal-add')).focus({preventScroll: true});
  }
  /* Felder -> Termin; wirft mit Klartext */
  function formBody() {
    const F = C.F, all = F$.all.checked, title = (F.q ? F.q.title : F$.title.value).trim(), d = localDate(F$.date.value), d2 = localDate(F$.date2.value) || d, rep = F$.rep.value;
    const bad = (t, e) => { const x = new Error(t); x.at = e; return x; };
    if (!title) throw bad(tx('side.terminBrauchtTitel'), F$.title);
    if (!d) throw bad(tx('side.bitteGueltigesDatumWaehlen'), F$.date);
    if (d2 < d) throw bad(tx('side.endeLiegtVorBeginn'), F$.date2);
    if (!all && !F$.from.value) throw bad(tx('side.bitteUhrzeitBeginnWaehlen'), F$.from);
    // Serie: verschoben wird der erste Termin um so viele Tage, wie der angeklickte verschoben wurde
    let s = d, e = d2;
    if (F.ev && LREP[F.ev.repeat] && rep !== 'none') { const n = dayDiff(F.at, d); s = addDays(day0(localDate(F.ev.start)), n); e = addDays(s, dayDiff(d, d2)); }
    let start = dkey(s), end = dkey(e);
    if (all) end = e > s ? end : '';
    else {
      start += 'T' + F$.from.value; end = F$.to.value ? end + 'T' + F$.to.value : e > s ? end + 'T' + F$.from.value : '';
      if (end && end < start) throw bad(tx('side.endeLiegtVorBeginn'), F$.to);
      if (end === start) end = '';
    }
    const body = {title, start, end, color: C.col, repeat: rep, ...(F.note ? {note: F.note} : {})};
    if (NEW && !all) body.remind = fRemind.value === '' ? null : +fRemind.value;
    else if (NEW && !(F.ev && F.ev.allDay)) body.remind = null;             // ganztägig: Vorhandenes bleibt, Neues bekommt keine
    return body;
  }
  async function evAdd(body) {
    C.rev++; const j = await api('POST', '/api/cal/events', body); C.rev++; C.local = [j.item, ...C.local.filter(x => x.id !== j.item.id)]; return j.item;
  }
  async function calDelete(ev) {
    if (LREP[ev.repeat] && !await UI.confirm(tx('side.wiederholtSichAlleTermine', {title: ev.title, wert: $('cal-frep').querySelector(`[value=${ev.repeat}]`).textContent}), {title: tx('side.ganzeSerieLoeschen'), ok: tx('side.serieLoeschen2'), danger: true})) return;
    if (C.F) formClose(true);
    UI.undo(LREP[ev.repeat] ? tx('side.serieGeloescht') : tx('side.terminGeloescht'), {id: ev.id, back: calDraw,
      run: async o => { C.rev++; const t = await del('/api/cal/events/', ev.id, o); C.rev++; C.local = C.local.filter(x => x.id !== ev.id); return t; },
      restore: NEW && (async t => { C.rev++; const it = await unTrash(t); C.rev++; C.local = [it, ...C.local.filter(x => x.id !== it.id)]; calDraw(); })});
    calDraw();
    if (document.activeElement === document.body) ($('cal-list').querySelector('button') || $('cal-add')).focus({preventScroll: true});
  }

  /* ---------- Erinnerungen: ein Vorlauf für alle Termine (localStorage aio-remind), jeder Termin nur einmal ----------
     Eigene Termine mit `remind` meldet das Programm selbst (notify.rs); hier alle übrigen und die der Abos. */
  const LEADS = [['aus', tx('side.aus2')], ['0', tx('side.beginn')], ['5', tx('side.n5MinutenVorher')], ['10', tx('side.n10MinutenVorher')], ['15', tx('side.n15MinutenVorher')], ['30', tx('side.n30MinutenVorher')]];
  const lead = () => { let v = null; try { v = localStorage.getItem('aio-remind'); } catch (e) {} return LEADS.some(l => l[0] === v) ? v : '10'; };
  function bellDraw() {
    const v = lead(), b = $('cal-bell'), t = tx('side.erinnerung', {leads: LEADS.find(l => l[0] === v)[1]});
    b.classList.toggle('off', v === 'aus'); b.title = b.ariaLabel = t;
  }
  const leadMenu = () => LEADS.map(([v, t]) => ({text: t, icon: v === lead() ? 'check' : '', on: v === lead(), act: () => { try { localStorage.setItem('aio-remind', v); } catch (e) {} bellDraw(); remind(); }}));
  /* gemerkt wird nur eine Prüfzahl, kein Titel */
  const seenKey = o => { const s = (o.ev ? o.ev.id : o.src + '|' + o.title) + '|' + o.start.getTime(); let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33 ^ s.charCodeAt(i)) >>> 0; return h.toString(36) + (o.start.getTime() / 6e4).toString(36); };
  function remind() {
    const v = lead(); if (v === 'aus') return;
    const now = Date.now(), ahead = +v * 6e4 + 3e4;          // halbe Minute Luft: die Schleife läuft einmal je Minute
    let seen = {}; try { seen = JSON.parse(localStorage.getItem('aio-remind-seen')) || {}; } catch (e) {}
    // seit mehr als 2 Minuten begonnen (Ruhezustand, später Start): nicht mehr melden
    const due = occurrences(new Date(now - 12e4), new Date(now + ahead + 1)).filter(o => !o.all && !(NEW && o.ev && o.ev.remind != null) && o.start - now <= ahead && now - o.start < 12e4 && !seen[seenKey(o)]);
    if (!due.length) return;
    Object.keys(seen).forEach(k => { if (now - seen[k] > 2 * 864e5) delete seen[k]; });
    due.forEach(o => { seen[seenKey(o)] = +o.start; });
    try { localStorage.setItem('aio-remind-seen', JSON.stringify(seen)); } catch (e) {}
    const when = o => { const m = Math.round((o.start - now) / 6e4); return (m > 0 ? tx('side.inMinuten', {n: m}) : m < 0 ? tx('side.hatBegonnen') : tx('side.beginntJetzt')) + ' (' + fmtHm.format(o.start) + ')'; };
    const say = o => o.title + ' ' + when(o);
    if (NEW && document.hidden) due.slice(0, 3).forEach(o => UI.save('/api/ui/notify', {title: o.title, text: when(o)[0].toUpperCase() + when(o).slice(1), tag: 'cal-' + seenKey(o)}).catch(() => {}));   // Fenster nicht zu sehen
    UI.note(due.slice(0, 2).map(say).join(' · ') + (due.length > 2 ? ' · ' + tx('side.weitere', {due: due.length - 2}) : ''), {icon: 'bell', act: tx('side.anzeigen'), ms: 9e4, fn: () => CAL_UI.open(due[0].start)});
    post('/api/ui/attention');
  }

  /* Zugang für die Befehlspalette (palette.js) */
  window.CAL_UI = {
    ok: () => !WEB.cal && USED_PANES.has('cal'),
    upcoming: n => WEB.cal ? [] : upcoming(60, n || 10).map(o => ({title: o.title, start: o.start, allDay: o.all, id: o.ev ? o.ev.id : ''})),
    open(d) {
      if (PANES.includes('cal')) switchLeft('cal'); if (WEB.cal) return;
      if (C.F && !F$.title.value.trim()) formClose(true);                 // ein angefangener Termin bleibt offen
      C.view = 'month'; select(d ? new Date(d) : new Date());
      const b = $('cal-grid').querySelector('.cal-d.sel'); if (b && !C.F) b.focus({preventScroll: true});
    },
    /* Form wie QUICK.parse; ohne Uhrzeit ganztägig, ohne Ende eine Stunde */
    async add(q) {
      if (WEB.cal) throw new Error(tx('side.bereichKalenderZeigtGerade'));
      const title = String(q.title || '').trim(); if (!title) throw new Error(tx('side.terminBrauchtTitel'));
      if (!q.date) throw new Error(tx('side.terminFehltDatum'));
      const st = q.time ? at(q.date, q.time) : q.date; let en = q.time ? q.end ? at(q.date, q.end) : new Date(st.getTime() + 36e5) : null;
      if (en && en <= st) en = addDays(en, 1);
      const f = d => dkey(d) + 'T' + hm(d), it = await evAdd({title, start: q.time ? f(st) : dkey(st), end: en ? f(en) : '', color: COLS[0], repeat: LREP[q.repeat] ? q.repeat : 'none'});
      calDraw(); return it;
    },
  };
  if (!WEB.cal) {
    $('cal-prev').onclick = () => step(-1);
    $('cal-next').onclick = () => step(1);
    $('cal-today').onclick = () => select(new Date());
    $('cal-mode').onclick = () => { C.view = C.view === 'agenda' ? 'month' : 'agenda'; calDraw(); };
    $('cal-bell').onclick = () => UI.menu($('cal-bell'), leadMenu()); UI.ctx($('cal-bell'), leadMenu); bellDraw();
    $('cal-grid').addEventListener('wheel', e => { e.preventDefault(); step(e.deltaY > 0 ? 1 : -1); }, {passive: false});
    $('cal-grid').addEventListener('keydown', e => {
      const b = e.target.closest('.cal-d'); if (!b || e.ctrlKey || e.altKey || e.metaKey) return;
      const d = localDate(b.dataset.k), wd = (d.getDay() - WS + 7) % 7, mon = n => new Date(d.getFullYear(), d.getMonth() + n, Math.min(d.getDate(), new Date(d.getFullYear(), d.getMonth() + n + 1, 0).getDate()));
      const to = {ArrowLeft: () => addDays(d, -1), ArrowRight: () => addDays(d, 1), ArrowUp: () => addDays(d, -7), ArrowDown: () => addDays(d, 7),
                  Home: () => addDays(d, -wd), End: () => addDays(d, 6 - wd), PageUp: () => mon(-1), PageDown: () => mon(1)}[e.key];
      if (to) { e.preventDefault(); select(to()); $('cal-grid').querySelector('.cal-d.sel').focus({preventScroll: true}); }
      else if (e.key === 'Enter') { e.preventDefault(); select(d); formOpen({day: d}); }
    });
    UI.arrows($('cal-list'), 'button.cal-ev', {vert: true, focusOnly: true});
    $('cal-add').onclick = () => formOpen({});
    F$.title.oninput = () => { formErr(''); quickApply(); };
    Object.entries(F$).forEach(([k, e]) => { if (k !== 'title') e.onchange = () => formTouch(k); });
    $('cal-fraw').onclick = () => { C.F.raw = true; C.F.q = null; fill(C.F.def); formPrev(); F$.title.focus(); };
    $('cal-fcancel').onclick = () => formClose();
    $('cal-fdel').onclick = () => { if (C.F && C.F.ev) calDelete(C.F.ev); };
    $('cal-form').onsubmit = UI.once(async () => {
      const F = C.F; if (!F) return;
      let body; formErr('');
      try { body = formBody(); } catch (e) { formErr(e.message); if (e.at) e.at.focus(); return; }
      const b = $('cal-fsave'), d = localDate(F$.date.value); b.disabled = true;
      try {
        if (F.ev) {
          C.rev++; const j = await api('PATCH', '/api/cal/events/' + enc(F.ev.id), body); C.rev++;
          C.local = C.local.map(x => x.id === j.item.id ? j.item : x);
        } else await evAdd(body);
        if (C.F !== F) { calDraw(); return; }
        formClose(true); select(d); (C.view === 'agenda' ? $('cal-add') : $('cal-grid').querySelector('.cal-d.sel')).focus({preventScroll: true});
      } catch (e) { if (C.F === F) formErr(tx('side.nichtGespeichert2', {message: e.message})); else UI.note(tx('side.terminNichtGespeichert', {message: e.message}), {err: true}); }
      finally { b.disabled = false; }
    });
    $('cal-form').addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); formClose(); } });
    new ResizeObserver(formPlace).observe($('cal')); addEventListener('resize', formPlace);
    addEventListener('aio-todo', () => { if (USED_PANES.has('cal') && (showTasks && hasDue() || $('cal').querySelector('.task'))) calDraw(); });
    PANE_RELOAD.cal = () => { C.tries = 0; calLoad(true); };
    if (USED_PANES.has('cal')) {
      calDraw(); calFirst = calLoad();
      setInterval(() => { if (!document.hidden) calLoad(); }, 15 * 60000);  // Abos alle 15 min
      let lastDay = dkey(new Date());
      const minute = () => {                                                // kurz nach jeder vollen Minute: Tageswechsel, Erinnerungen
        const k = dkey(new Date());
        if (k !== lastDay) { lastDay = k; if (sameDay(addDays(new Date(), -1), C.sel)) C.sel = day0(new Date()); calDraw(); }
        remind(); setTimeout(minute, 60000 - Date.now() % 60000 + 100);
      };
      setTimeout(minute, 60000 - Date.now() % 60000 + 100);
    }
  }

  /* =====================================================================================
     EINSTELLUNGEN
     ===================================================================================== */
  let SAVED_LOOK = JSON.parse(JSON.stringify(LOOK));
  let D = null, fonts = null;
  const PANE_INFO = {todo: tx('side.aufgabenMicrosoftToDoGoogle'), notes: tx('side.notizenLokalGoogleNotizen'),
                     cal: tx('side.kalenderEigenerKalender'), lyrics: tx('side.songtexteLaufendenSong')};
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
    return [['', tx('side.standard2')], ...names.map(n => [n, n])];
  }
  const PICKS = [['nt', 'nt-prov'], ['cal', 'cal-prov']];
  const fillProf = (k, v) => fillSelect($('set-' + k + '-prof'), profileItems(), v);
  const fillApp = (k, prov, v) => fillSelect($('set-' + k + '-app'), appChoices(v, chosen(prov) === 'app', draft.apps), v);
  /* beim Seitenwechsel: neue Apps und Profile aus dem Entwurf anbieten, Auswahl behalten */
  window.sideLists = () => { if (D) PICKS.forEach(([k, prov]) => { fillApp(k, prov, $('set-' + k + '-app').value); fillProf(k, $('set-' + k + '-prof').value); }); };
  /* Profil umbenannt oder gelöscht (nv = ''): Auswahl zieht mit */
  const profIs = (k, name) => $('set-' + k + '-prof').value.toLowerCase() === name.toLowerCase();
  window.sideProf = (old, nv) => { if (D) PICKS.forEach(([k]) => { fillProf(k, profIs(k, old) ? nv : $('set-' + k + '-prof').value); }); };
  window.sideProfUse = name => D ? PICKS.filter(([k, prov]) => profIs(k, name) && !['local', 'app'].includes(chosen(prov))).map(([k]) => k === 'nt' ? tx('side.notizen') : tx('side.kalender')) : [];

  /* ---------- Seite „Bereiche“ ---------- */
  function drawPanes() {
    const box = $('set-panes'); box.textContent = '';
    D.order.forEach((p, i) => {
      const row = el('div', 'set-row pane-row' + (D.on.has(p) ? '' : ' off')), h = handleBtn();
      const cb = el('input'); cb.type = 'checkbox'; cb.checked = D.on.has(p); cb.id = 'pane-cb-' + p;
      cb.onchange = () => {
        if (!cb.checked && D.on.size === 1) { cb.checked = true; $('set-panes-msg').textContent = tx('side.mindestensBereichMuss'); return; }
        $('set-panes-msg').textContent = '';
        cb.checked ? D.on.add(p) : D.on.delete(p); drawPanes();
      };
      const c = D.clocks.find(x => x.id === p);
      if (c) {                                   // Uhr-Reiter: Name + Teile frei wählbar
        const nm = el('input', 'optin ck-name'); nm.maxLength = 24; nm.value = c.name; nm.placeholder = clockName(c); nm.ariaLabel = tx('side.nameReiters');
        nm.oninput = () => { c.name = nm.value.trim(); };
        const parts = el('div', 'ck-parts');
        Object.entries(PART_NAMES).forEach(([k, n]) => {
          const b = el('button', 'mchip' + (c.parts.includes(k) ? ' on' : ''), n); b.type = 'button';
          b.onclick = () => {
            const next = Object.keys(PART_NAMES).filter(x => x === k ? !c.parts.includes(k) : c.parts.includes(x));
            const msg = !next.length ? tx('side.reiterBrauchtMindestensTeil') : D.clocks.some(o => o !== c && o.parts.join() === next.join()) ? tx('side.reiterGenauDiesenTeilenGibt') : '';
            $('set-panes-msg').textContent = msg; if (msg) return;
            c.parts = next; drawPanes();
          };
          parts.append(b);
        });
        const rm = rmBtn(tx('side.reiterEntfernen'));
        rm.onclick = () => {
          if (D.on.size === 1 && D.on.has(p)) { $('set-panes-msg').textContent = tx('side.mindestensBereichMuss'); return; }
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
    if (D.clocks.length >= 8) { $('set-panes-msg').textContent = tx('side.maximal8UhrReiterEntferne'); return; }
    const keys = Object.keys(PART_NAMES), used = new Set(D.clocks.map(c => c.parts.join()));
    const pref = [['clock'], ['timer'], ['watch'], ['alarm'], ['clock', 'timer', 'watch', 'alarm'], ['timer', 'watch'], ['clock', 'alarm']];
    let parts = pref.find(x => !used.has(x.join()));
    for (let m = 1; !parts && m < 16; m++) { const x = keys.filter((k, i) => m & (1 << i)); if (!used.has(x.join())) parts = x; }
    if (!parts) { $('set-panes-msg').textContent = tx('side.alleKombinationenGibtSchon'); return; }
    const id = 'k' + Date.now().toString(36);
    D.clocks.push({id, name: '', parts}); D.order.push(id); D.on.add(id); $('set-panes-msg').textContent = ''; drawPanes();
  };

  /* ---------- Seiten „Notizen“ und „Kalender“ ---------- */
  function showProv(attr, prov) { document.querySelectorAll(`#set [data-${attr}]`).forEach(d => { d.hidden = !d.dataset[attr].split(' ').includes(prov); }); }
  function drawIcs() {
    const box = $('set-ics'); box.textContent = '';
    D.cal.ics.forEach((f, i) => {
      const row = el('div', 'set-row ext ics'), col = el('input'); col.type = 'color'; col.value = f.color; col.title = tx('side.farbe');
      col.oninput = () => { f.color = col.value; };
      const nm = el('input'); nm.value = f.name; nm.maxLength = 40; nm.oninput = () => { f.name = nm.value; };
      const u = el('small', 'icsurl', f.url.replace(/^https?:\/\//, '').slice(0, 60) + (f.url.length > 68 ? '…' : '')); u.title = f.url;
      const rm = rmBtn(tx('side.aboEntfernen'), () => { D.cal.ics.splice(i, 1); drawIcs(); });
      row.append(col, nm, u, rm); box.append(row);
    });
    if (!D.cal.ics.length) box.append(el('p', 'sethint', tx('side.nochKeineAbos')));
  }
  $('set-ics-add').onsubmit = e => {
    e.preventDefault();
    let u = $('set-ics-url').value.trim(); if (!u) return;
    if (u.startsWith('webcal://')) u = 'https://' + u.slice(9);
    if (!/^https?:\/\/[^/]+\.[^/]+/i.test(u)) { setMsg(tx('side.keineGueltigeKalenderAdresse'), true); $('set-ics-url').focus(); return; }
    if (D.cal.ics.length >= 8) { setMsg(tx('side.maximal8KalenderAbos'), true); return; }
    D.cal.ics.push({name: $('set-ics-name').value.trim() || tx('side.kalender'), url: u, color: COLS[(D.cal.ics.length * 3 + 1) % COLS.length]});
    $('set-ics-name').value = ''; $('set-ics-url').value = ''; drawIcs();
  };

  /* ---------- Seiten „Uhr & Wetter“ und „Darstellung“: Änderungen wirken sofort als Vorschau ---------- */
  const tzList = (() => { try { return Intl.supportedValuesOf('timeZone'); } catch (e) { return ['Europe/Berlin', 'Europe/London', 'America/New_York', 'Asia/Tokyo', 'UTC']; } })();
  /* Nur Schriften, die für Uhr und Oberfläche taugen (gut lesbare Ziffern) – und nur, wenn sie installiert sind.
     Windows-Schriften stehen immer bereit; bekannte freie Schriften erscheinen, sobald man sie installiert. */
  const FONT_GROUPS = [
    [tx('side.modern'), ['Segoe UI Variable', 'Segoe UI', 'Aptos', 'Bahnschrift', 'Calibri', 'Candara', 'Corbel', 'Verdana', 'Tahoma', 'Trebuchet MS', 'Arial',
                'Inter', 'Roboto', 'Open Sans', 'Montserrat', 'Poppins', 'Lato', 'Nunito', 'Space Grotesk', 'IBM Plex Sans', 'Ubuntu']],
    [tx('side.technisch'), ['Cascadia Code', 'Cascadia Mono', 'Consolas', 'Lucida Console', 'JetBrains Mono', 'Fira Code', 'Space Mono', 'IBM Plex Mono',
                   'Source Code Pro', 'Share Tech Mono', 'Orbitron', 'Rajdhani', 'Oxanium', 'Exo 2', 'Audiowide']],
    [tx('side.kraeftig'), ['Arial Black', 'Impact', 'Franklin Gothic Medium', 'Bebas Neue', 'Oswald', 'Teko', 'Anton']],
    [tx('side.klassisch'), ['Georgia', 'Cambria', 'Constantia', 'Palatino Linotype', 'Book Antiqua', 'Courier New']],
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
    if (D) { fillSelect($('ck-font'), fontItems(tx('side.standardSchrift')), D.look.clock.font); fillSelect($('ui-font'), fontItems(tx('side.standardSchrift')), D.look.ui.font); }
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
    ['gr-net', 'graphs', 'net', 'str'], ['gr-unit', 'graphs', 'netUnit', 'sel'], ['gr-fps', 'graphs', 'fps', 'num'], ['gr-smooth', 'graphs', 'smooth', 'chk'],
    ['gr-fill', 'graphs', 'fill', 'chk'], ['gr-gpusel', 'graphs', 'gpuSel', 'sel'], ['gr-nicsel', 'graphs', 'nicSel', 'sel'],
  ];
  const OUT = {'ck-weight': v => v, 'ck-size': v => UI.num(v * 100) + '\u00a0%', 'ck-spacing': v => UI.num(v, 2) + ' em',
               'ui-radius': v => v + ' px', 'ui-glass': v => UI.num(v * 100) + '\u00a0%', 'ui-lead': v => UI.num(v, 2) + ' s',
               'ui-speed': v => { v = +v || 1; const t = v < .6 ? tx('side.sehrLangsam') : v < .95 ? tx('side.langsam') : v <= 1.05 ? tx('side.normal') : v <= 1.6 ? tx('side.schnell') : tx('side.sehrSchnell');
                                  return (Math.round(v * 100) / 100).toLocaleString(LOCALE) + '× · ' + t; }};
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
    const w = D.look.weather; $('wx-cur').textContent = tx('side.ort', {city: w.city, lat: UI.num(w.lat, 2), lon: UI.num(w.lon, 2)});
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
  BIND.forEach(([id, , , kind]) => { const e = $(id); e.addEventListener(kind === 'chk' || e.tagName === 'SELECT' ? 'change' : 'input', () => { if (D) formToLook(id); }); });
  function preview() {
    const L = JSON.parse(JSON.stringify(D.look));
    applyLook(L);
    clonePrev(); drawPresets(); drawThemes(); showWidgetOpts();
  }
  /* ---------- Farbthemen: setzen nur vorhandene Felder (Akzent, Deckkraft, Ecken, Uhrfarbe), alles bleibt einzeln änderbar ---------- */
  const theme = (name, hint, col, glass, radius, clock) => ({name, hint, col, ui: Object.assign({accent: col ? 'fixed' : 'cover', glass, radius}, col && {accentColor: col}), clock: Object.assign({style: 'accent', glow: true}, clock)});
  const THEMES = [
    theme(tx('side.cover'), tx('side.farbeFolgtAlbum'), '', .8, 16),
    theme(tx('side.eis'), tx('side.klarKuehl'), '#38bdf8', .8, 16),
    theme(tx('side.smaragd'), tx('side.ruhigesGruen'), '#34d399', .85, 12),
    theme(tx('side.violett'), tx('side.rundUhrVerlauf'), '#a78bfa', .75, 20, {style: 'gradient', color: '#a78bfa', color2: '#22d3ee'}),
    theme(tx('side.bernstein'), tx('side.warmAbend'), '#ffb020', .85, 10),
    theme(tx('side.graphit'), tx('side.schlichtOhneLeuchten'), '#94a3b8', .9, 8, {style: 'white', glow: false}),
  ];
  const themeOn = t => [['ui', t.ui], ['clock', t.clock]].every(([s, f]) => Object.keys(f).every(k => {
    const v = D.look[s][k]; return k === 'glow' ? (v !== false) === f[k] : typeof f[k] === 'number' ? Math.abs((v == null ? f[k] : v) - f[k]) < .001 : String(v || '').toLowerCase() === f[k];
  }));
  function drawThemes() {
    const box = $('ui-themes'), sw = $('ui-swatch'); if (!D) return;
    if (!box.firstChild) {
      THEMES.forEach(t => {
        const b = el('button', 'theme'), p = el('span', 'th-prev'); b.type = 'button';
        b.style.setProperty('--t', t.col ? hexRgb(t.col) : 'var(--cover)'); b.style.setProperty('--tr', t.ui.radius * .55 + 'px'); b.style.setProperty('--tg', t.ui.glass);
        const ck = el('b', 'th-ck ' + t.clock.style, '12:45'); if (!t.clock.glow) ck.classList.add('flat');
        if (t.clock.color2) { ck.style.setProperty('--a', t.clock.color); ck.style.setProperty('--z', t.clock.color2); }
        p.append(ck, el('i'), el('i'), el('i')); p.setAttribute('aria-hidden', 'true');
        b.append(p, el('b', '', t.name), el('small', '', t.hint));
        b.onclick = () => { Object.assign(D.look.ui, t.ui); Object.assign(D.look.clock, t.clock); lookToForm(); preview(); };
        box.append(b);
      });
      PALETTE.forEach(c => {
        const b = el('button', 'sw'); b.type = 'button'; b.dataset.c = c; b.title = b.ariaLabel = tx('side.akzentfarbe', {c}); b.style.background = c;
        b.onclick = () => { Object.assign(D.look.ui, {accent: 'fixed', accentColor: c}); lookToForm(); preview(); }; sw.append(b);
      });
    }
    box.firstChild.style.setProperty('--t', (window.lastCoverRgb || [0, 210, 255]).join(' '));      // „Cover“ zeigt immer die Farbe des Albums
    THEMES.forEach((t, i) => box.children[i].classList.toggle('on', themeOn(t)));
    const u = D.look.ui; [...sw.children].forEach(b => b.classList.toggle('on', u.accent === 'fixed' && b.dataset.c === String(u.accentColor).toLowerCase()));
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
    [tx('side.klassisch'), 'left', 'bottom'], [tx('side.widgetsOben'), 'left', 'top'], [tx('side.gespiegelt'), 'right', 'bottom'],
    [tx('side.widgetSpalteRechts'), 'left', 'right'], [tx('side.widgetSpalteLinks'), 'right', 'left'], [tx('side.fokusOhneWidgets'), 'left', 'off'],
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
      const row = el('div', 'optrow'), lb = el('label', '', tx('side.platz', {i: i + 1})), sel = el('select');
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
      const use = el('button', 'btn ghost small', on ? tx('side.aktiv') : tx('side.einsetzen')), rm = rmBtn(tx('side.setLoeschen'));
      col.type = 'color'; col.value = s.color; col.title = tx('side.farbe'); col.oninput = () => { s.color = col.value; preview(); };
      nm.value = s.name; nm.maxLength = 24; nm.placeholder = tx('side.name'); nm.oninput = () => { s.name = nm.value.trim() || tx('side.set'); preview(); };
      use.type = rm.type = 'button'; use.disabled = on;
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
    W.sets.push({id, name: tx('side.set2', {sets: W.sets.length + 1}), color: PALETTE[(W.sets.length * 3 + 2) % PALETTE.length], slots: W.slots.slice()});
    W.set = id; drawWSets(); preview();
    const ins = $('wd-sets').querySelectorAll('input:not([type=color])'); if (ins.length) { ins[ins.length - 1].focus(); ins[ins.length - 1].select(); }
  };
  function drawClocks() {
    const box = $('wd-clocks'); box.textContent = '';
    const cl = D.look.widgets.clocks;
    for (let i = 0; i < 3; i++) {
      const c = cl[i] || {tz: '', label: ''}, row = el('div', 'optrow'), sel = el('select'), inp = el('input', 'optin');
      sel.id = 'wd-c' + i; inp.placeholder = tx('side.bezeichnung'); inp.maxLength = 24; inp.value = c.label || '';
      row.append(el('label', '', tx('side.uhr', {i: i + 1})), sel, inp); box.append(row);
      fillSelect(sel, [['', '– ' + tx('side.keine')], ...tzList.map(z => [z, z.replace(/_/g, ' ')])], c.tz || '');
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
  const G_STD = {detail: tx('side.detailsDiesesGraphen'), all: tx('side.alleGraphenGross'), none: tx('side.nichts')};
  function drawClicks() {
    const box = $('wd-click'); if (!box) return;
    box.textContent = '';
    const C = D.look.widgets.click = Object.assign({graphs: 'detail'}, D.look.widgets.click || {});
    const gStd = tx('side.standard3', {g_std: G_STD[C.graphs || 'detail']});
    const gOpts = [['std', gStd], ['detail', tx('side.detailsDiesesGraphen')], ['all', tx('side.alleGraphenGross')], ['none', tx('side.nichts')]];
    const rows = [
      ['graphs', tx('side.graphenStandard'), [['detail', tx('side.detailsAngeklicktenGraphen')], ['all', tx('side.alleGraphenGrossUebersicht')], ['none', tx('side.nichts')]]],
      ['cpu', tx('side.cpuGraph'), gOpts], ['gpu', tx('side.gpuGraph'), gOpts], ['ram', tx('side.ramGraph'), gOpts], ['net', tx('side.netzwerkGraph'), gOpts],
      ['clock', tx('side.uhrOben'), [['std', tx('side.standardGrosseUhr')], ['cal', tx('side.kalenderSeitenleiste')], ['none', tx('side.nichts')]]],
      ['weather', tx('side.wetterObenWidget'), [['std', tx('side.standardGrossesWetterStunden')], ['none', tx('side.nichts')]]],
      ['clocks', tx('side.weltuhr'), [['std', tx('side.standardGrosseUhr')], ['none', tx('side.nichts')]]],
      ['disks', tx('side.speicherplatz'), [['std', tx('side.standardGrosse')], ['all', tx('side.alleGraphenGross')], ['none', tx('side.nichts')]]],
      ['agenda', tx('side.naechsteTermine'), [['std', tx('side.standardKalenderSeitenleiste')], ['big', tx('side.grosseTerminliste')], ['none', tx('side.nichts')]]],
      ['timer', tx('side.timerStoppuhrWecker'), [['std', tx('side.standardGrosserTimer')], ['none', tx('side.nichts')]]],
      ['aclock', tx('side.uhrTimer'), [['std', tx('side.standardGrosseUhr')], ['none', tx('side.nichts')]]],
      ['uclock', tx('side.uhrOhneTimer'), [['std', tx('side.standardGrosseUhr')], ['none', tx('side.nichts')]]],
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
  /* wirkt als Vorschau; gespeichert mit „Speichern“, sonst wieder zurück (sideRevert) */
  let lay0 = null;
  $('lay-reset').onclick = () => {
    if (!lay0) lay0 = JSON.parse(JSON.stringify(LAY));
    Object.assign(LAY, JSON.parse(JSON.stringify(LAY_DEF))); applyLayout();
  };
  /* Ortssuche (Open-Meteo, über den eigenen Server) */
  async function geoSearch() {
    const q = $('wx-q').value.trim(), box = $('wx-res'); box.textContent = '';
    if (q.length < 2) return;
    box.append(el('span', 'sethint', tx('side.suche')));
    try {
      const r = (await api('GET', '/api/geo?q=' + enc(q))).results || [];
      box.textContent = '';
      r.forEach(x => {
        const b = el('button', 'btn ghost small', [x.name, x.admin, x.country].filter(Boolean).join(', ')); b.type = 'button';
        b.onclick = () => { Object.assign(D.look.weather, {city: x.name, lat: x.lat, lon: x.lon}); box.textContent = ''; $('wx-q').value = ''; lookToForm(); preview(); };
        box.append(b);
      });
      if (!r.length) box.append(el('span', 'sethint', tx('side.keinOrtGefunden')));
    } catch (e) { box.textContent = ''; box.append(el('span', 'sethint err', tx('side.sucheNichtMoeglichOffline'))); }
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
    fillApp('nt', 'nt-prov', D.notes.appId); fillProf('nt', D.notes.profile || '');
    $('set-nt-url').value = D.notes.url || '';
    radios('cal-prov').forEach(r => { r.checked = r.value === (D.cal.provider || 'local'); r.onchange = () => showProv('cprov', chosen('cal-prov')); });
    showProv('cprov', D.cal.provider || 'local');
    fillSelect($('set-cal-ws'), [['1', tx('side.montag')], ['0', tx('side.sonntag')]], String(D.cal.weekStart === 0 ? 0 : 1));
    $('set-cal-kw').checked = D.cal.kw !== false;
    fillSelect($('set-cal-view'), [['day', tx('side.tag')], ['week', tx('side.woche')], ['month', tx('side.monat')], ['agenda', tx('side.terminuebersicht')]], D.cal.view || 'week');
    fillSelect($('set-cal-acc'), [['personal', tx('side.privatOutlookComHotmailLive')], ['work', tx('side.arbeitSchuleMicrosoft365')]], D.cal.account || 'personal');
    fillApp('cal', 'cal-prov', D.cal.appId); fillProf('cal', D.cal.profile || '');
    $('set-cal-url').value = D.cal.url || '';
    drawIcs();
    const tzs = [['', tx('side.wieWindows', {timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone})], ...tzList.map(z => [z, z.replace(/_/g, ' ')])];
    fillSelect($('ck-tz'), tzs, D.look.clock.tz);
    fillSelect($('ck-tz2'), [['', tx('side.keine2')], ...tzList.map(z => [z, z.replace(/_/g, ' ')])], D.look.clock.tz2);
    fillSelect($('ck-font'), fontItems(tx('side.standardSchrift')), D.look.clock.font);
    fillSelect($('ui-font'), fontItems(tx('side.standardSchrift')), D.look.ui.font);
    fillSelect($('gr-fps'), [['15', tx('side.n15BilderSSparsam')], ['30', tx('side.n30BilderS')], ['60', tx('side.n60BilderSFluessig')]], String(D.look.graphs.fps || 30));
    hwFill();
    D.look.layout = Object.assign({side: 'left', widgets: 'bottom'}, D.look.layout || {});
    D.look.widgets = Object.assign({slots: ['cpu', 'gpu', 'ram', 'net'], clocks: []}, D.look.widgets || {});
    lookToForm();
    drawSlots(); drawWSets(); drawClocks(); drawClicks(); drawPresets(); drawThemes(); showWidgetOpts();
    window.sideSnap();
    loadFonts();
    clonePrev(); clearInterval(prevTimer); prevTimer = setInterval(() => { if (!$('set').hidden) clonePrev(); else clearInterval(prevTimer); }, 1000);
  };
  /* Erkannte Hardware: Hinweiszeile, Auswahl bei mehreren Grafikkarten / Netzwerkadaptern, automatische Namen als Platzhalter */
  function hwFill() {
    const H = BOOT.hw || {}, gp = H.gpus || [], G = D.look.graphs;
    const gb = b => b > 0 ? ' · ' + Math.round(b / 1024 ** 3) + ' GB' : ' · ' + tx('side.onboard');
    $('gr-hw').textContent = tx('side.erkannt', {wert: [H.cpu, ...gp.map(g => g.name), H.ram ? 'RAM ' + H.ram : ''].filter(Boolean).join(' · ')});
    const auto = gp.find(g => g.id === H.gpuAuto);
    fillSelect($('gr-gpusel'), [['', tx('side.automatisch', {zusatz: auto ? ' (' + auto.short + ')' : ''})], ...gp.map(g => [g.id, g.name + gb(g.vram)])], G.gpuSel || '');
    $('gr-gpusel-row').hidden = gp.length < 2;
    const ph = () => ['cpu', 'gpu', 'ram', 'net'].forEach(k => { $('gr-' + k).placeholder = window.autoGraphTitle ? window.autoGraphTitle(k, G) : ''; });
    ph(); $('gr-gpusel').onchange = () => setTimeout(ph);   // nach formToLook (eigener Listener)
    $('gr-nicsel-row').hidden = true;
    fetch('/api/stats/hw').then(r => r.json()).then(j => {
      const n = j.nics || [], cur = G.nicSel || '';
      if (cur && !n.includes(cur)) n.push(cur);
      fillSelect($('gr-nicsel'), [['', tx('side.automatischMeistenVerkehr')], ...n.map(x => [x, x])], cur);
      $('gr-nicsel-row').hidden = n.length < 2;
    }).catch(() => {});
  }
  /* außerhalb der Einstellungen gespeichert (z. B. ✎ in einer großen Ansicht): gilt als gespeicherter Stand */
  window.lookStored = L => { SAVED_LOOK = JSON.parse(JSON.stringify(L)); };
  window.sideRevert = () => { clearInterval(prevTimer); if (lay0) { Object.assign(LAY, lay0); lay0 = null; } applyLook(JSON.parse(JSON.stringify(SAVED_LOOK))); };
  /* vor dem Einspielen einer Sicherung: Getipptes in Notizen jetzt speichern (höchstens 3 s) */
  window.notesFlush = async () => {
    const end = Date.now() + 3000, open = N.items.filter(n => (n._d || n._busy) && shown(n));
    open.forEach(ntPush);
    while (open.some(n => n._busy || (n._d && !n._err)) && Date.now() < end) await new Promise(r => setTimeout(r, 60));
  };
  function sideBody() {
    const np = chosen('nt-prov') || 'local', cp = chosen('cal-prov') || 'local';
    return {
      panes: D.order.filter(p => D.on.has(p)), clocks: D.clocks,
      notes: {provider: np, appId: $('set-nt-app').value, url: normUrl($('set-nt-url').value), profile: $('set-nt-prof').value},
      cal: {provider: cp, view: $('set-cal-view').value, account: $('set-cal-acc').value, weekStart: +$('set-cal-ws').value, kw: $('set-cal-kw').checked,
            appId: $('set-cal-app').value, url: normUrl($('set-cal-url').value), profile: $('set-cal-prof').value, ics: D.cal.ics},
    };
  }
  let side0 = '', look0 = '';     // Stand beim Öffnen: nur bei Änderungen speichern (Seitenleiste: nur dann muss die Seite neu laden)
  window.sideSnap = () => { if (D) { side0 = JSON.stringify(sideBody()); look0 = JSON.stringify(D.look); } };
  window.sideDirty = () => !!D && (JSON.stringify(sideBody()) !== side0 || JSON.stringify(D.look) !== look0 || !!lay0);
  /* Prüfung vor dem Speichern (app.js setCheck): wirft mit der betroffenen Seite */
  window.sideCheck = () => {
    if (!D) return;
    const s = sideBody(), bad = (page, t) => { throw Object.assign(new Error(t), {page}); };
    if (!s.panes.length) bad('side', tx('side.mindestensBereich'));
    if (s.notes.provider === 'web' && !s.notes.url) bad('notes', tx('side.bitteAdresseNotizenEintragen'));
    if (s.cal.provider === 'web' && !s.cal.url) bad('cal', tx('side.bitteAdresseKalender'));
    if (s.notes.provider === 'web' && !urlOk(s.notes.url)) bad('notes', tx('side.keineGueltigeAdresseBeispiel', {wert: $('set-nt-url').value.trim()}));
    if (s.cal.provider === 'web' && !urlOk(s.cal.url)) bad('cal', tx('side.keineGueltigeAdresseBeispiel2', {wert: $('set-cal-url').value.trim()}));
    if (s.notes.provider === 'app') appCheck('notes', tx('side.notizen2'), s.notes.appId);
    if (s.cal.provider === 'app') appCheck('cal', tx('side.kalender2'), s.cal.appId);
  };
  /* -> true, wenn sich die Seitenleiste geändert hat (Seite muss neu laden); Darstellung wirkt sofort */
  window.sideSave = async () => {
    if (!D) return false;
    const look = JSON.stringify(D.look), side = sideBody(), now = JSON.stringify(side), changed = now !== side0;
    if (look !== look0) { try { await UI.save('/api/look', D.look); } catch (e) { e.page = 'look'; throw e; } }
    const wx = JSON.stringify(SAVED_LOOK.weather) !== JSON.stringify(D.look.weather);
    SAVED_LOOK = JSON.parse(look); look0 = look;                       // „Schließen“ nimmt die gespeicherte Darstellung nicht mehr zurück
    if (wx) dispatchEvent(new Event('aio-weather'));                   // Ort oder Einheit neu: Wetter-Widgets laden neu
    if (lay0) { await UI.save('/api/settings', {layout: LAY}); lay0 = null; }
    if (changed) { await UI.save('/api/side', side); side0 = now; }
    return changed;
  };
})();
