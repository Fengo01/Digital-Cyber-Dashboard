'use strict';
/* =====================================================================
   BAUSTEINE DER OBERFLÄCHE (window.UI) – von allen Bereichen benutzt
   ---------------------------------------------------------------------
     UI.save(url, body, o)      speichern; wirft bei jedem Fehler (Meldung vom Dashboard)
     UI.keep(url, body, o)      im Hintergrund speichern: neuer Versuch, danach sichtbare Meldung; o.ok() nach bestätigtem Speichern
     UI.settle()                Wartendes sofort speichern (vor Import/Wiederherstellen)
     UI.note(text, o)           kurze Meldung {act, fn, ms, err}
     UI.undo(text, o)           Löschen mit „Rückgängig“ {id, run, back[, restore]}; UI.gone(id) = gilt gerade als gelöscht
     UI.confirm(text, o)        Rückfrage als Fenster, liefert true/false {ok, no, danger, title}
     UI.ctx(el, fn) / UI.menu   Rechtsklick-Menü; fn(e) liefert die Einträge
     UI.once(fn)                Doppelklick-Schutz für Speichern/Anlegen
     UI.keepFocus(box, draw)    Neuzeichnen, ohne den Tastaturfokus zu verlieren
     UI.arrows(box, sel, o)     Pfeiltasten in Reitern und Leisten
     UI.fail(text, retry)       Fehlertext mit „Erneut versuchen“
     UI.icon(name)              Linien-Symbol, UI.num(v, stellen) deutsche Zahl
   Fenster (MODALS) werden von selbst erkannt: Hintergrund gesperrt, Fokus kommt zurück.
   ===================================================================== */
(() => {
  const NS = 'http://www.w3.org/2000/svg', byId = id => document.getElementById(id);
  const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const ICONS = {
    x: 'M6 6l12 12M18 6L6 18', check: 'M5 12.5l4.5 4.5L19 7.5', plus: 'M12 5v14M5 12h14', minus: 'M5 12h14', menu: 'M4 7h16M4 12h16M4 17h16',
    left: 'M15 5l-7 7 7 7', right: 'M9 5l7 7-7 7', down: 'M5 9l7 7 7-7', up: 'M5 15l7-7 7 7',
    edit: 'M4 20l1-4.5L16.5 4a1.8 1.8 0 0 1 2.6 0l.9.9a1.8 1.8 0 0 1 0 2.6L8.5 19zM14.5 6l3.5 3.5',
    widgets: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z', more: 'M5 12h.01M12 12h.01M19 12h.01',
    search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l4.5 4.5', settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
    trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5', copy: 'M9 9h11v11H9zM5 15H4V4h11v1', undo: 'M8 5L4 9l4 4M4 9h10a6 6 0 0 1 0 12h-3',
    reload: 'M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5', external: 'M13 4h7v7M20 4l-9 9M18 14v6H4V6h6',
    star: 'M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1.1 5.9L12 16.8l-5.3 2.9 1.1-5.9L3.500 9.700l5.900-.8z', pin: 'M9 4h6l-1 6 4 4H6l4-4zM12 14v6',
    calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4', bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4', clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3.5 2',
    alarm: 'M12 6a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM12 9.500V13l2.500 1.500M4 6l3-3M20 6l-3-3', timer: 'M12 7a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM12 14V10M9.500 3h5M12 3v4',
    note: 'M5 4h14v11l-5 5H5zM14 20v-5h5M8.500 9h7M8.500 13h4', task: 'M4 5h16v14H4zM8 12l3 3 5-6', play: 'M7 5l12 7-12 7z', pause: 'M8 5v14M16 5v14', stop: 'M6 6h12v12H6z',
    app: 'M4 5h16v14H4zM4 9h16', folder: 'M3 6h6l2 2h10v11H3z', music: 'M9 18V6l10-2v12M9 18a2.500 2.500 0 1 1-5 0 2.500 2.500 0 0 1 5 0zM19 16a2.500 2.500 0 1 1-5 0 2.500 2.500 0 0 1 5 0z',
    drop: 'M12 3.500s6 6.500 6 10.500a6 6 0 0 1-12 0c0-4 6-10.500 6-10.500z', eyeoff: 'M4 4l16 16M9.500 5.500A9.500 9.500 0 0 1 21 12a13 13 0 0 1-2.500 3.200M6.500 7.500A13 13 0 0 0 3 12a9.700 9.700 0 0 0 12.500 6',
    power: 'M12 3v9M7 6.500a8 8 0 1 0 10 0', info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5M12 8h.01', warn: 'M12 4l9 16H3zM12 10v4M12 17h.01', user: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4.500 20c.8-4 3.800-6 7.500-6s6.700 2 7.500 6',
    sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2', repeat: 'M17 3l3 3-3 3M4 11V9a3 3 0 0 1 3-3h13M7 21l-3-3 3-3M20 13v2a3 3 0 0 1-3 3H4',
  };
  function icon(name, cls) {
    const s = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', 'ico' + (cls ? ' ' + cls : '')); s.setAttribute('aria-hidden', 'true');
    p.setAttribute('d', ICONS[name] || ICONS.info); s.append(p); return s;
  }
  const num = (v, n) => v == null || !isFinite(v) ? '–' : Number(v).toLocaleString(LOCALE, {minimumFractionDigits: n || 0, maximumFractionDigits: n || 0});

  /* ---------- Speichern ---------- */
  async function save(url, body, o) {
    o = o || {};
    let r;
    try {
      r = await fetch(url, {method: o.method || 'POST', keepalive: !!o.keepalive, headers: {'Content-Type': 'application/json'}, body: body === undefined ? undefined : JSON.stringify(body)});
    } catch (e) { const x = new Error(tx('ui.dashboardAntwortetNicht')); x.net = true; throw x; }
    const j = await r.json().catch(() => null);
    if (!r.ok) { const x = new Error((j && [j.message, j.error].find(x => x && typeof x === 'string')) || tx('ui.speichernFehlgeschlagen', {status: r.status})); x.status = r.status; throw x; }
    return j;
  }
  /* Je Adresse (bzw. o.key) zählt nur der neueste Stand; o.merge: Felder sammeln statt ersetzen */
  const waits = new Map();
  function keep(url, body, o) {
    o = o || {};
    const key = o.key || url, old = waits.get(key), w = old || {url, tries: 0, busy: false, timer: 0, oks: []};
    w.body = o.merge && old && old.body ? Object.assign({}, old.body, body) : body;
    w.merge = !!o.merge; w.what = o.what || w.what; w.tries = 0; waits.set(key, w); if (o.ok) w.oks.push(o.ok);
    clearTimeout(w.timer); w.timer = setTimeout(() => run(key), o.wait || 0);
  }
  async function run(key) {
    const w = waits.get(key); if (!w || w.busy) return;
    const body = w.body, oks = w.oks; w.busy = true; w.body = null; w.oks = [];
    try {
      await save(w.url, body); w.busy = false; oks.forEach(f => f());
      if (w.body) return void run(key);                       // inzwischen Neues dazugekommen
      waits.delete(key);
      if (failed && !waits.size) { failed = false; note(tx('ui.jetztGespeichert'), {ms: 2500}); }
    } catch (e) {
      w.busy = false; w.oks = oks.concat(w.oks); w.body = w.body ? (w.merge ? Object.assign({}, body, w.body) : w.body) : body;
      if (++w.tries < 3) { w.timer = setTimeout(() => run(key), w.tries * 1500); return; }
      failed = true;
      note(w.what ? tx('ui.wasNichtGespeichert', {what: w.what, message: e.message}) : tx('ui.nichtGespeichert', {message: e.message}), {err: true, act: tx('ui.erneutVersuchen'), fn: () => { for (const [k, x] of waits) { x.tries = 0; clearTimeout(x.timer); run(k); } }});
    }
  }
  let failed = false;
  /* Vor dem Einspielen einer Sicherung: Wartendes jetzt speichern (höchstens 3 s), Rest verwerfen – sonst überschriebe er beim Verlassen den eingespielten Stand */
  async function settle() {
    const end = Date.now() + 3000;
    for (const [k, w] of waits) { clearTimeout(w.timer); w.tries = 0; run(k); }
    while (waits.size && Date.now() < end) await new Promise(r => setTimeout(r, 60));
    for (const w of waits.values()) clearTimeout(w.timer);
    waits.clear();
  }
  addEventListener('pagehide', () => {
    for (const w of waits.values()) if (w.body) save(w.url, w.body, {keepalive: true}).catch(() => {});
    undoFlush(true);
  });

  /* ---------- Meldungen ---------- */
  let noteEl = null, noteTimer = 0, noteEnd = 0, noteLeft = 0, noteGone = null;
  const vis = e => !!e && !!e.getClientRects().length;
  /* Nie über einer angedockten App oder Seite: die liegen als echte Fenster darüber */
  function notePlace() {
    const b = noteEl.style, left = document.querySelector('.left');
    b.top = b.bottom = b.left = b.width = b.translate = '';
    if (stack.length || !vis(left)) { b.left = '50%'; b.translate = '-50% 0'; b.bottom = '22px'; return; }
    const r = left.getBoundingClientRect(), hole = ['todo-hole', 'notes-hole', 'cal-hole'].some(id => vis(byId(id)));
    b.left = r.left + 12 + 'px'; b.width = r.width - 24 + 'px';
    const top = left.querySelector('.card'), t = top && top.getBoundingClientRect();
    if (hole && t) b.top = Math.max(8, t.bottom - noteEl.offsetHeight - 10) + 'px'; else b.bottom = innerHeight - r.bottom + 12 + 'px';
  }
  function noteClose(now) {
    if (!noteEl || noteEl.hidden) return;
    clearTimeout(noteTimer); noteTimer = noteEnd = 0; const g = noteGone; noteGone = null;
    if (now) noteEl.hidden = true; else M.leave(noteEl, () => { noteEl.hidden = true; });
    if (g) g();
  }
  function note(text, o) {
    o = o || {};
    if (!noteEl) {
      noteEl = mk('div', 'note'); noteEl.id = 'note'; noteEl.hidden = true; document.body.append(noteEl);
      noteEl.onmouseenter = () => { if (!noteTimer) return; clearTimeout(noteTimer); noteLeft = Math.max(1500, noteEnd - Date.now()); noteEl.classList.add('hold'); };
      noteEl.onmouseleave = () => { if (noteEnd) arm(noteLeft); noteEl.classList.remove('hold'); };
      addEventListener('resize', () => { if (!noteEl.hidden) notePlace(); });
    }
    noteClose(true); M.stay(noteEl);
    noteEl.textContent = ''; noteEl.className = 'note' + (o.err ? ' err' : ''); noteEl.setAttribute('role', o.err ? 'alert' : 'status');
    noteEl.append(icon(o.icon || (o.err ? 'warn' : o.act ? 'info' : 'check')), mk('span', '', text));
    if (o.act) { const b = mk('button', 'note-act', o.act); b.type = 'button'; b.onclick = () => { noteGone = null; noteClose(); if (o.fn) o.fn(); }; noteEl.append(b); }
    const x = mk('button', 'note-x'); x.type = 'button'; x.title = x.ariaLabel = tx('ui.meldungSchliessen'); x.append(icon('x')); x.onclick = () => noteClose(); noteEl.append(x);
    noteGone = o.gone || null; noteEl.hidden = false; notePlace(); M.hang(noteEl.children[1]); M.enter(noteEl);
    if (o.err) M.alarm(noteEl); else if (!o.icon && !o.act) M.ok(noteEl.firstElementChild);
    const ms = o.ms || (o.err ? 0 : o.act ? 6000 : 3500);
    clearTimeout(noteTimer); noteEnd = noteTimer = 0; if (ms) arm(ms);
    return {close: () => noteClose()};
  }
  function arm(ms) { noteEnd = Date.now() + ms; clearTimeout(noteTimer); noteTimer = setTimeout(() => noteClose(), ms); }

  /* ---------- Rückgängig: gelöscht wird erst, wenn die Leiste weg ist; mit Papierkorb (restore) sofort ---------- */
  const gone = new Set(); let last = null;
  function undoFlush(leaving) { const u = last; last = null; if (!u) return Promise.resolve(); if (!leaving) { noteGone = null; noteClose(); } return u.job || finish(u, leaving); }
  async function finish(u, leaving) {
    try { await u.run({keepalive: !!leaving}); gone.delete(u.id); }
    catch (e) { gone.delete(u.id); if (!leaving) { if (u.back) u.back(); note(tx('ui.nichtGeloescht', {message: e.message}), {err: true, ms: 12000}); } }
  }
  /* run(o) löscht wirklich (o.keepalive weiterreichen, bei Fehler werfen), back() zeigt den Eintrag wieder.
     Mit restore(papierkorb) löscht run sofort und liefert die Kennung im Papierkorb (null = nicht umkehrbar) */
  function undo(text, o) {
    undoFlush(); const u = last = {id: o.id, run: o.run, back: o.back, restore: o.restore}; gone.add(o.id);
    if (u.restore) {
      u.job = (async () => u.run({keepalive: true}))();
      u.job.then(t => { gone.delete(u.id); if (!t && last === u) { last = null; noteGone = null; note(text, {icon: 'trash'}); } },
        e => { gone.delete(u.id); if (last === u) last = null; if (u.back) u.back(); note(tx('ui.nichtGeloescht', {message: e.message}), {err: true, ms: 12000}); });
    }
    note(text, {act: tx('ui.rueckgaengig'), icon: 'trash', fn: () => undoLast(u), gone: () => { if (last === u) undoFlush(); }});
  }
  function undoLast(u) { u = u || last; if (!u || u !== last) return false; last = null; noteGone = null; noteClose(); if (u.restore) unTrash(u); else { gone.delete(u.id); if (u.back) u.back(); } return true; }
  async function unTrash(u) {
    let t; try { t = await u.job; } catch (e) { return; }              // Löschen gescheitert: ist schon wieder da und gemeldet
    try { if (!t) throw new Error(tx('ui.eintragLiegtNichtPapierkorb')); await u.restore(t); }
    catch (e) { note(tx('ui.nichtWiederhergestellt', {message: e.message}), {err: true}); }
  }
  const editable = t => !!t && !!t.closest && !!t.closest('input:not([type=checkbox],[type=radio],[type=range],[type=color]),textarea,select,[contenteditable]:not([contenteditable=false])');
  addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z' && !editable(e.target) && undoLast()) e.preventDefault(); });

  /* ---------- Fenster: Hintergrund sperren, Fokus halten und zurückgeben ---------- */
  const MODALS = '#bx,#upm,#pm,#diag,#set,#wcenter,#pal,#setup,#ask';
  const FLOAT = '#note,.ddmenu,.tpop,.colpop,script,style';
  const stack = [], locked = new Set(); let lastFocus = null;
  document.addEventListener('focusin', e => {
    if (e.target === document.body || e.target.closest('.ctx,#note')) return;
    const m = e.target.closest(MODALS); if (m && !stack.some(x => x.box === m)) return;      // Fenster geht gerade erst auf: Auslöser behalten
    lastFocus = e.target;
  });
  const FOCUS = 'button:not(:disabled),input:not(:disabled),select,textarea,a[href],[tabindex]:not([tabindex="-1"])';
  function lock() {
    locked.forEach(e => { e.inert = false; }); locked.clear();
    let e = stack.length ? stack[stack.length - 1].box : null;
    for (; e && e !== document.body && e.parentElement; e = e.parentElement)
      for (const s of e.parentElement.children) if (s !== e && !s.inert && !s.matches(FLOAT)) { s.inert = true; locked.add(s); }
  }
  function modalSync(box) {
    const i = stack.findIndex(m => m.box === box), open = !box.hidden && box.isConnected;
    if (open === (i >= 0)) return;
    if (open) {
      stack.push({box, from: lastFocus && !box.contains(lastFocus) ? lastFocus : null}); lock();
      if (!box.contains(document.activeElement)) { const d = box.querySelector('[role=dialog]') || box; if (!d.hasAttribute('tabindex')) d.tabIndex = -1; d.focus({preventScroll: true}); }
    } else {
      const m = stack.splice(i, 1)[0]; lock();
      const a = document.activeElement;
      if (m.from && m.from.isConnected && vis(m.from) && (!a || a === document.body || !vis(a))) m.from.focus({preventScroll: true});
    }
    if (noteEl && !noteEl.hidden) notePlace();
  }
  const mo = new MutationObserver(rs => {
    const seen = new Set();
    for (const r of rs) {
      if (r.type === 'attributes') { if (r.target.matches(MODALS)) seen.add(r.target); continue; }
      for (const n of [...r.addedNodes, ...r.removedNodes]) if (n.nodeType === 1 && n.matches(MODALS)) seen.add(n);
    }
    seen.forEach(modalSync);
    if (stack.length && rs.some(r => r.type === 'childList' && r.target === document.body)) lock();
  });
  mo.observe(document.body, {subtree: true, attributes: true, attributeFilter: ['hidden']});
  const moTop = new MutationObserver(rs => { rs.forEach(r => [...r.addedNodes, ...r.removedNodes].forEach(n => { if (n.nodeType === 1 && n.matches(MODALS)) modalSync(n); })); if (stack.length) lock(); });
  moTop.observe(document.body, {childList: true});
  document.querySelectorAll(MODALS).forEach(modalSync);
  /* Tab bleibt im Fenster (inert allein ließe den Fokus aus der Seite laufen) */
  document.addEventListener('keydown', e => {
    if (e.key !== 'Tab' || !stack.length) return;
    const box = stack[stack.length - 1].box, all = [...box.querySelectorAll(FOCUS)].filter(x => vis(x) && !x.closest('[inert]') && x.tabIndex >= 0);
    if (!all.length) return;
    const a = document.activeElement, inside = box.contains(a), first = all[0], end = all[all.length - 1];
    if (e.shiftKey ? (!inside || a === first || a.tabIndex < 0) : (inside && a === end)) { e.preventDefault(); (e.shiftKey ? end : first).focus(); }
  });

  /* ---------- Rückfrage ---------- */
  function confirm(text, o) {
    o = o || {};
    return new Promise(res => {
      const w = mk('div', 'pmodal ask'), b = mk('div', 'askbox'), row = mk('div', 'ask-row');
      const no = mk('button', 'btn ghost', o.no || tx('ui.abbrechen')), ok = mk('button', 'btn' + (o.danger ? ' danger' : ''), o.ok || 'OK');
      no.type = ok.type = 'button'; w.id = 'ask'; b.setAttribute('role', 'alertdialog'); b.setAttribute('aria-modal', 'true'); b.setAttribute('aria-label', o.title || text);
      if (o.title) b.append(mk('b', '', o.title));
      b.append(mk('p', '', text)); row.append(no, ok); b.append(row); w.append(b);
      const end = v => { if (w._end) return; w._end = 1; M.leave(w, () => { w.remove(); window.ASK_OPEN = !!byId('ask'); if (window.reportHole) reportHole(); res(v); }); };
      w._esc = () => end(false); no.onclick = () => end(false); ok.onclick = () => end(true);
      w.onpointerdown = e => { if (e.target === w) end(false); };
      document.querySelectorAll('#ask').forEach(x => x._esc());          // eine ältere Rückfrage gilt als abgebrochen
      document.body.append(w); window.ASK_OPEN = true; M.fade(w); M.pop(b); M.hang(b.querySelector('p')); if (window.reportHole) reportHole();
      (o.danger ? no : ok).focus();
    });
  }

  /* ---------- Menü (Rechtsklick und „…“-Knöpfe) ---------- */
  let ctxEl = null, ctxFrom = null;
  function menuClose(focus) {
    if (!ctxEl || ctxEl.hidden) return;
    ctxEl.hidden = true; ctxEl.textContent = '';
    if (window.reportHole) reportHole();
    if (focus && ctxFrom && ctxFrom.isConnected) ctxFrom.focus({preventScroll: true});
  }
  /* Eintrag: {text, icon, key (Kürzel), act, danger, on, off} oder '-' (Trennlinie). at = Ereignis, Element oder {x, y} */
  function menu(at, items) {
    items = (items || []).filter(Boolean); if (!items.length) return;
    if (!ctxEl) {
      ctxEl = mk('div', 'ddmenu tpop ctx'); ctxEl.hidden = true; ctxEl.setAttribute('role', 'menu'); ctxEl.dataset.nomotion = ''; document.body.append(ctxEl);
      ctxEl.addEventListener('keydown', e => {
        const all = [...ctxEl.querySelectorAll('.ddi:not(:disabled)')], i = all.indexOf(document.activeElement);
        const j = {ArrowDown: i + 1, ArrowUp: i < 0 ? -1 : i - 1, Home: 0, End: -1}[e.key];
        if (e.key === 'Tab') { e.preventDefault(); menuClose(true); return; }
        if (j === undefined || !all.length) return;
        e.preventDefault(); e.stopPropagation(); all[(j + all.length) % all.length].focus();
      });
      addEventListener('blur', () => menuClose()); addEventListener('resize', () => menuClose());
      document.addEventListener('scroll', e => { if (!ctxEl.contains(e.target)) menuClose(); }, true);
    }
    menuClose(); if (window.ddClose) ddClose();
    ctxFrom = document.activeElement !== document.body ? document.activeElement : null;
    const pad = items.some(i => i.icon);
    items.forEach(i => {
      if (i === '-') { const l = mk('div', 'ctx-sep'); l.setAttribute('role', 'separator'); ctxEl.append(l); return; }
      const b = mk('button', 'ddi' + (i.on ? ' on' : '') + (i.danger ? ' bad' : '')); b.type = 'button'; b.setAttribute('role', 'menuitem'); b.disabled = !!i.off;
      if (pad) b.append(i.icon ? icon(i.icon) : mk('i'));
      b.append(mk('span', '', i.text)); if (i.key) b.append(mk('kbd', '', i.key));
      b.onclick = e => { e.stopPropagation(); menuClose(true); i.act(); };
      b.onmouseenter = () => b.focus({preventScroll: true});
      ctxEl.append(b);
    });
    ctxEl.hidden = false; ctxEl.style.maxHeight = innerHeight - 16 + 'px';
    const w = ctxEl.offsetWidth, h = ctxEl.offsetHeight; let x, y;
    if (at instanceof Element) { const r = at.getBoundingClientRect(); ctxFrom = at; x = r.right - w; y = r.bottom + 6; if (y + h > innerHeight - 8) y = r.top - 6 - h; }
    else { x = at.clientX != null ? at.clientX : at.x; y = at.clientY != null ? at.clientY : at.y; if (x + w > innerWidth - 8) x -= w; if (y + h > innerHeight - 8) y -= h; }
    ctxEl.style.left = Math.max(8, Math.min(innerWidth - w - 8, x)) + 'px'; ctxEl.style.top = Math.max(8, Math.min(innerHeight - h - 8, y)) + 'px';
    M.play(ctxEl, [{opacity: .3, clipPath: 'inset(-70px -70px 100%)'}, {clipPath: 'inset(-70px)'}], {duration: M.dur('med')});
    if (window.reportHole) reportHole();
    const f = ctxEl.querySelector('.ddi:not(:disabled)'); if (f && !(at.type === 'contextmenu' && at.button === 2)) f.focus({preventScroll: true}); else { ctxEl.tabIndex = -1; ctxEl.focus({preventScroll: true}); }
  }
  document.addEventListener('contextmenu', e => {
    if (e.defaultPrevented) return;
    if (ctxEl && ctxEl.contains(e.target)) { e.preventDefault(); return; }
    if (editable(e.target) || (String(getSelection()).trim() && getSelection().containsNode(e.target, true))) return;   // Kopieren/Einfügen von Windows
    e.preventDefault();
    let n = e.target;
    while (n && n !== document && !n._ctx) n = n.parentNode;
    let items = n && n._ctx ? n._ctx(e) : null;
    if (!items) return;
    if (!e.clientX && !e.clientY && n.getBoundingClientRect) { const r = n.getBoundingClientRect(); menu({x: r.left + 12, y: r.top + r.height / 2}, items); return; }
    menu(e, items);
  });
  const ctx = (el, fn) => { el._ctx = fn; return el; };

  /* ---------- Esc schließt immer nur das Oberste ---------- */
  addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
    if (ctxEl && !ctxEl.hidden) { stop(); menuClose(true); return; }
    if (document.querySelector('body>.ddmenu:not(.ctx)') && window.ddClose) { stop(); ddClose(true); return; }
    const p = [...document.querySelectorAll('.tpop:not([hidden])')].filter(x => x !== ctxEl);
    if (p.length && window.tpopClose) { stop(); p.forEach(x => { const b = x._btn, had = x.contains(document.activeElement); tpopClose(x); if (had && b && b.focus) b.focus({preventScroll: true}); }); return; }
    const m = stack[stack.length - 1]; if (m && m.box._esc) { stop(); m.box._esc(); }
  }, true);

  /* ---------- Kleine Helfer ---------- */
  function once(fn) {
    let busy = false;
    return async function (...a) {
      if (a[0] && a[0].preventDefault) a[0].preventDefault();
      if (busy) return; busy = true;
      try { return await fn.apply(this, a); } finally { busy = false; }
    };
  }
  /* Merkt sich das fokussierte Element über data-k (oder seine Nummer) und fokussiert es nach dem Neuzeichnen wieder */
  function keepFocus(box, draw) {
    const a = document.activeElement, inside = a && a !== box && box.contains(a);
    const row = inside && a.closest('[data-k]'), key = row && row.dataset.k, idx = inside ? [...(row || box).querySelectorAll(FOCUS)].indexOf(a) : -1;
    draw();
    if (!inside || box.contains(document.activeElement)) return;
    const r = key != null ? [...box.querySelectorAll('[data-k]')].find(x => x.dataset.k === key) : box; if (!r) return;
    const t = idx < 0 ? r : r.querySelectorAll(FOCUS)[idx] || r; if (t.focus) t.focus({preventScroll: true});
  }
  /* o.focusOnly: Pfeile bewegen nur den Fokus (Enter wählt), sonst wird gleich umgeschaltet; o.vert: auch hoch/runter */
  function arrows(box, sel, o) {
    o = o || {};
    box.addEventListener('keydown', e => {
      const all = [...box.querySelectorAll(sel)].filter(vis), i = all.indexOf(e.target.closest(sel)); if (i < 0 || editable(e.target)) return;
      const j = {ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: all.length - 1, ...(o.vert ? {ArrowDown: i + 1, ArrowUp: i - 1} : {})}[e.key];
      if (j === undefined || e.ctrlKey || e.altKey) return;
      e.preventDefault(); const n = (j + all.length) % all.length; if (!o.focusOnly) all[n].click();
      const t = all[n].isConnected ? all[n] : [...box.querySelectorAll(sel)].filter(vis)[n]; if (t) t.focus();
    });
  }
  function fail(text, retry) {
    const d = mk('div', 'ui-fail'); d.setAttribute('role', 'status'); d.append(icon('warn'), mk('span', '', text));
    if (retry) { const b = mk('button', 'btn ghost small', tx('ui.erneutVersuchen')); b.type = 'button'; b.onclick = e => { e.stopPropagation(); retry(); }; d.append(b); }
    return d;
  }
  /* Platzhalter in index.html: <i data-ico="x"></i> */
  document.querySelectorAll('[data-ico]').forEach(e => { e.replaceWith(icon(e.dataset.ico)); });
  window.UI = {save, keep, settle, note, undo, undoLast, undoFlush, gone: id => gone.has(id), confirm, menu, menuClose, ctx, once, keepFocus, arrows, fail, icon, num, editable, modals: () => stack.length, top: () => stack.length ? stack[stack.length - 1].box : null};
})();
