/* To Do links im Dashboard. Anbieter (Einstellungen → To Do): Microsoft To Do, Google Tasks, lokale Liste
   (eigene Oberfläche über /api/todo/*) oder eine App/Website (wird angedockt, dann bleibt diese Oberfläche aus).
   ☰ öffnet die Listen. Welche Liste beim Start erscheint: die zuletzt geöffnete oder immer eine feste.
   Nutzt $, el, ddRefresh, openSettings, switchLeft und draft aus app.js. window.TODO ist der Zugang für die Befehlspalette. */
'use strict';
(() => {
  const P = Object.assign({provider: 'local', clientId: '', gClientId: '', gSecretSet: false, appId: '', url: '',
                           startMode: 'last', startList: '', lastList: ''}, BOOT.todo || {});
  const ACTIVE = P.provider, NATIVE = !!BOOT.todoNative;
  const NAME = {ms: tx('todo.microsoft'), google: tx('todo.google')};
  const TRASH = BOOT.timer !== undefined && ACTIVE === 'local';   // Programm mit Papierkorb: sofort löschen, Rückgängig holt zurück
  const S = {lists: [], cur: '', tasks: [], all: {}, state: 'load', showDone: false, configured: false, connected: false, flow: null,
             caps: {important: true, newList: true, delList: false},
             rev: 0, pend: 0, again: false, edit: null, later: false, want: '', dead: new Set(), tries: 0, retry: 0,
             byDue: false, raw: false};
  try { S.byDue = localStorage.getItem('aio-todo-sort') === 'due'; } catch (e) {}
  const AUTH = {ms: {}, google: {}};                      // Anmeldestand je Konto (für die Einstellungen)
  const root = $('td'), box = $('td-list'), msg = $('td-msg'), drawer = $('td-drawer'), sync = $('td-sync');
  const enc = encodeURIComponent;

  async function api(method, url, body, o) {
    let r;
    try { r = await fetch(url, {method, keepalive: !!(o && o.keepalive), headers: body ? {'Content-Type': 'application/json'} : {}, body: body ? JSON.stringify(body) : undefined}); }
    catch (e) { const err = new Error(tx('todo.dashboardAntwortetNicht')); err.code = tx('todo.offline'); throw err; }
    let j = {}; try { j = await r.json(); } catch (e) {}
    if (!r.ok) { const err = new Error(j.message || tx('todo.fehler', {status: r.status})); err.code = j.status || String(r.status); err.http = r.status; throw err; }
    return j;
  }
  const setSync = (t, cls, tip) => { sync.textContent = t || ''; sync.className = 'td-sync' + (cls ? ' ' + cls : ''); sync.title = tip || ''; };
  /* what: gescheiterte Änderung (als Meldung zeigen); ohne what = Laden gescheitert */
  function fail(e, what) {
    if (e.code === 'auth') { S.connected = false; needConnect(); return; }
    setSync(e.code === 'offline' ? tx('todo.offline') : tx('todo.fehler2'), 'err', e.message);
    if (what) UI.note(what + ' ' + e.message, {err: true, ms: 12000});       // Zeile und „offline“ zeigen es schon
  }
  /* nach einem Fehler von selbst erneut versuchen: nach 5, 10, 20, dann alle 30 s */
  function retrySoon() {
    clearTimeout(S.retry);
    S.retry = setTimeout(() => refresh(true), Math.min(30, 5 * 2 ** S.tries++) * 1000);
  }
  const retryNow = () => { S.tries = 0; S.state = 'load'; render(); refresh(true); };

  /* ---------- Hinweise statt Liste (nicht eingerichtet / nicht verbunden / Anmeldung läuft) ---------- */
  function showMsg(parts) {
    box.hidden = true; $('td-add').hidden = true; msg.hidden = false; msg.textContent = '';
    parts.forEach(p => msg.append(p));
  }
  function hideMsg() { msg.hidden = true; box.hidden = false; $('td-add').hidden = !S.cur; }
  const setBtn = () => { const b = el('button', 'btn', tx('todo.einstellungenOeffnen')); b.type = 'button'; b.onclick = () => openSettings(true, 'todo'); return b; };
  function needSetup() {
    $('td-title').textContent = tx('todo.toDo');
    const txt = ACTIVE === 'google' ? tx('todo.tragUnterEinstellungenToDo')
      : ACTIVE === 'ms' ? tx('todo.tragUnterEinstellungenToDo2')
      : tx('todo.toDoGewaehlteAppWebsiteGibt');
    showMsg([el('p', '', tx('todo.toDoNochNichtEingerichtet')), el('p', 'td-small', txt), setBtn()]);
  }
  function needConnect(err) {
    $('td-title').textContent = tx('todo.toDo');
    const b = el('button', 'btn', tx('todo.verbinden', {active: NAME[ACTIVE]})); b.type = 'button'; b.onclick = () => connect(ACTIVE);
    showMsg([el('p', '', tx('todo.einmalDeinemKontoVerbinden', {active: NAME[ACTIVE]})),
             ...(err ? [el('p', 'td-small td-errtxt', err)] : []), b]);
  }
  function showFlow(f) {
    const again = el('button', 'btn ghost small', ACTIVE === 'ms' ? tx('todo.neuenCodeHolen') : tx('todo.anmeldeseiteErneutOeffnen')); again.type = 'button';
    again.onclick = () => connect(ACTIVE);
    if (ACTIVE === 'ms') {
      showMsg([el('p', '', tx('todo.browserHatSichMicrosoftSeite')), el('div', 'td-code', f.code),
               el('p', 'td-small', tx('todo.codeSchonZwischenablage')), again]);
    } else {
      showMsg([el('p', '', tx('todo.browserHatSichGoogle')),
               el('p', 'td-small', tx('todo.meldeDichErlaubeZugriff')), again]);
    }
  }

  /* ---------- Anmeldung (Microsoft: Gerätecode, Google: Browser mit Rücksprung) ---------- */
  const pollTimer = {};
  async function connect(prov) {
    try {
      const j = await api('POST', '/api/todo/connect?p=' + prov);
      AUTH[prov].flow = {code: j.code, uri: j.uri}; AUTH[prov].error = null;
      if (prov === 'ms') { try { await navigator.clipboard.writeText(j.code); } catch (e) {} }
      if (prov === ACTIVE && NATIVE) showFlow(AUTH[prov].flow);
      poll(prov);
    } catch (e) {
      AUTH[prov].error = e.code === 'auth' ? tx('todo.bitteZuerstZugangsdaten') : (e.message || tx('todo.verbindenFehlgeschlagen'));
      if (prov === ACTIVE && NATIVE) { if (e.code === 'auth') needSetup(); else needConnect(AUTH[prov].error); }
    }
    drawStatus(prov);
  }
  function poll(prov) {
    clearTimeout(pollTimer[prov]);
    pollTimer[prov] = setTimeout(async () => {
      try {
        const st = await api('GET', '/api/todo/state?p=' + prov);
        Object.assign(AUTH[prov], st); drawStatus(prov);
        if (st.connected) { if (prov === ACTIVE && NATIVE) start(); return; }
        if (st.flow) { poll(prov); return; }
        if (prov === ACTIVE && NATIVE) needConnect(st.error);
      } catch (e) { poll(prov); }
    }, 2000);
  }

  /* ---------- Listen ---------- */
  const defaultList = () => (S.lists.find(l => l.kind === 'defaultList') || S.lists[0] || {}).id || '';
  function startList() {
    const want = P.startMode === 'fixed' ? P.startList : P.lastList;
    return S.lists.some(l => l.id === want) ? want : defaultList();
  }
  function setLists(ls) {
    S.lists = ls.filter(shown);
    if (!S.lists.some(l => l.id === S.cur)) openList(startList());
    drawLists();
  }
  function drawLists() {
    const lb = $('td-lists'), old = lb.querySelector('.td-newlist input'), typed = old && !old.disabled ? old.value : '';
    UI.keepFocus(lb, () => {
      lb.textContent = '';
      S.lists.forEach(l => {
        const rowEl = el('div', 'td-lirow'); rowEl.dataset.k = l.id;
        const b = el('button', 'td-li' + (l.id === S.cur ? ' on' : '')); b.type = 'button'; if (l.id === S.cur) b.setAttribute('aria-current', 'true');
        const ic = el('span', 'td-lic'); ic.append(UI.icon(l.kind === 'defaultList' ? 'task' : l.kind === 'flaggedEmails' ? 'pin' : 'menu'));
        b.append(ic, el('span', 'td-lin', l.name));
        const go = () => { openList(l.id); toggleDrawer(false); $('td-menu').focus(); };
        b.onclick = go;
        rowEl.append(b);
        const can = S.caps.delList && l.kind !== 'defaultList';
        if (can) {
          const d = el('button', 'td-lidel'); d.type = 'button'; d.append(UI.icon('trash')); d.title = tx('todo.listeLoeschen'); d.setAttribute('aria-label', tx('todo.listeLoeschen2', {name: l.name}));
          d.onclick = e => { e.stopPropagation(); deleteList(l); };
          rowEl.append(d);
          rowEl.onkeydown = e => { if (e.key === 'Delete') { e.preventDefault(); if (!e.repeat) deleteList(l); } };
        }
        UI.ctx(rowEl, () => [{text: tx('todo.oeffnen'), icon: 'task', act: go}, can && '-', can && {text: TRASH ? tx('todo.listeLoeschen') : tx('todo.listeLoeschen3'), icon: 'trash', key: tx('todo.entf'), danger: true, act: () => deleteList(l)}]);
        lb.append(rowEl);
      });
      if (S.caps.newList && S.connected) {
        const f = el('form', 'td-newlist'); f.autocomplete = 'off'; f.dataset.k = '+';
        const inp = el('input'); inp.placeholder = tx('todo.neueListe'); inp.maxLength = 80; inp.value = typed; inp.setAttribute('aria-label', tx('todo.nameNeuenListe'));
        const add = el('button', 'btn small'); add.type = 'submit'; add.append(UI.icon('plus')); add.title = tx('todo.listeAnlegen'); add.setAttribute('aria-label', tx('todo.listeAnlegen'));
        f.append(inp, add);
        f.onsubmit = UI.once(async () => {
          const name = inp.value.trim(); if (!name) return;
          inp.disabled = true;
          try { const j = await api('POST', '/api/todo/lists', {name}); S.lists.push(j.list); openList(j.list.id); toggleDrawer(false); $('td-new').focus(); }
          catch (err) { inp.disabled = false; fail(err, tx('todo.listeNichtAngelegt')); }
        });
        lb.append(f);
      }
    });
    const cur = S.lists.find(l => l.id === S.cur);
    $('td-title').textContent = cur ? cur.name : tx('todo.toDo');
  }
  const deleting = new Set();                              // je Liste nur ein Löschen zugleich
  async function deleteList(l) {
    if (deleting.has(l.id) || !S.lists.some(x => x.id === l.id)) return;
    deleting.add(l.id); try { await askDelete(l); } finally { deleting.delete(l.id); }
  }
  async function askDelete(l) {
    let ts = l.id === S.cur && S.state === 'ok' ? S.tasks : null;
    if (!ts) try { ts = (await api('GET', `/api/todo/lists/${enc(l.id)}/tasks`)).tasks; } catch (e) {}
    const n = ts ? ts.filter(shown).length : -1, open = ts ? ts.filter(t => shown(t) && !t.done).length : 0;
    const what = n < 0 ? tx('todo.listeAlleIhreAufgabenWerden') : !n ? tx('todo.listeLeerWird')
      : tx('todo.listeWerden', {zusatz: tx('todo.ihreAufgaben', {n}), zusatz2: open && open < n ? ' ' + tx('todo.offen', {open}) : ''});
    if (TRASH) return trashList(l, n);
    if (!await UI.confirm(tx('todo.endgueltigGeloescht', {what}), {title: tx('todo.listeLoeschen4', {name: l.name}), ok: tx('todo.loeschen'), danger: true})) return;
    try {
      await api('DELETE', '/api/todo/lists/' + enc(l.id));
      S.lists = S.lists.filter(x => x.id !== l.id); delete S.all[l.id];
      if (S.cur === l.id) openList(defaultList()); else drawLists();
    } catch (e) { fail(e, tx('todo.listeNichtGeloescht')); }
  }
  function trashList(l, n) {
    const i = S.lists.indexOf(l), was = S.cur === l.id;
    UI.undo(tx('todo.listeGeloescht', {name: l.name, zusatz: n > 0 ? ' ' + tx('todo.mitAufgaben', {n}) : ''}), {id: l.id,
      run: o => change(async () => { const t = await trash('/api/todo/lists/' + enc(l.id), o); S.dead.add(l.id); delete S.all[l.id]; return t; }),
      back: () => { if (!S.lists.some(x => x.id === l.id)) S.lists.splice(i, 0, l); if (was) openList(l.id); else drawLists(); },
      restore: async t => {
        const j = await change(() => api('POST', `/api/trash/${enc(t)}/restore`)); S.dead.delete(j.item.id);
        S.lists.splice(i, 0, j.item); if (was) openList(j.item.id); else drawLists();
        loadOthers();
      }});
    S.lists = S.lists.filter(x => x !== l);
    if (was) openList(defaultList()); else drawLists();
  }
  function toggleDrawer(on) {
    on = on === undefined ? drawer.hidden : on;
    drawer.hidden = !on; $('td-menu').setAttribute('aria-expanded', String(on));
    if (on) { const a = drawer.querySelector('.td-li.on') || drawer.querySelector('.td-li'); if (a) a.focus(); }
  }

  async function openList(id) {
    if (!id) return;
    if (S.edit) S.edit(true);                              // laufendes Umbenennen gehört noch zur alten Liste
    S.cur = id; S.showDone = false; S.again = false; S.tasks = S.all[id] || []; S.state = S.all[id] ? 'ok' : 'load';
    drawLists(); hideMsg(); render();
    if (P.lastList !== id) { P.lastList = id; api('POST', '/api/todo/prefs', {lastList: id}).catch(() => {}); }
    if (!S.all[id]) try {
      const c = await api('GET', `/api/todo/lists/${enc(id)}/tasks?cached=1`);
      if (S.cur === id && S.state === 'load' && !S.pend && c.tasks.length) { S.tasks = S.all[id] = c.tasks; render(); }
    } catch (e) {}
    loadTasks(id);
  }
  async function loadTasks(id) {
    const rev = S.rev;
    setSync('…', 'busy');
    try {
      const j = await api('GET', `/api/todo/lists/${enc(id)}/tasks`);
      if (S.cur !== id) return;
      // zwischendurch etwas geändert: diese Antwort ist schon veraltet
      if (rev !== S.rev) { if (S.pend) S.again = true; else loadTasks(id); return; }
      S.tasks = S.all[id] = j.tasks; S.state = 'ok'; S.tries = 0; clearTimeout(S.retry);
      setSync(''); render();
    } catch (e) {
      if (S.cur !== id) return;
      S.state = 'err'; render(); fail(e); if (e.code !== 'auth') retrySoon();
    }
  }
  /* Aufgaben der übrigen Listen für die Suche: lokal frisch, sonst nur der Zwischenspeicher (kein Netz) */
  function loadOthers() {
    S.lists.filter(l => l.id !== S.cur).forEach(async l => {
      try { const j = await api('GET', `/api/todo/lists/${enc(l.id)}/tasks` + (ACTIVE === 'local' ? '' : '?cached=1')); if (S.cur !== l.id) S.all[l.id] = j.tasks; } catch (e) {}
    });
  }
  async function refresh(withLists) {
    clearTimeout(S.retry);
    if (!S.connected) return start();
    const had = S.cur;
    if (withLists) {
      try { setLists((await api('GET', '/api/todo/lists')).lists); loadOthers(); }
      catch (e) { if (S.state !== 'ok') { S.state = 'err'; render(); } fail(e); if (e.code !== 'auth') retrySoon(); return; }
    }
    if (S.cur && (S.cur === had || !withLists)) loadTasks(S.cur);   // neue Liste lädt openList selbst
  }

  /* ---------- Aufgaben ---------- */
  const fmtDue = new Intl.DateTimeFormat(LOCALE, {weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'});
  const fmtWday = new Intl.DateTimeFormat(LOCALE, {weekday: 'short'}), fmtDm = new Intl.DateTimeFormat(LOCALE, {day: 'numeric', month: 'numeric'}), fmtDmy = new Intl.DateTimeFormat(LOCALE, {day: 'numeric', month: 'numeric', year: '2-digit'});
  const wday = d => fmtWday.format(d).replace('.', '') + '.';
  const dueKey = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const dueDate = s => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || ''); return m ? new Date(+m[1], m[2] - 1, +m[3]) : null; };
  function dueInfo(d) {
    const due = dueDate(d); if (!due) return null;
    const t = new Date(); t.setHours(0, 0, 0, 0);
    const diff = Math.round((due - t) / 864e5);
    return {txt: diff === 0 ? tx('todo.heute') : diff === 1 ? tx('todo.morgen') : diff === -1 ? tx('todo.gestern') : diff > 1 && diff < 7 ? wday(due)
      : (due.getFullYear() === t.getFullYear() ? fmtDm : fmtDmy).format(due), diff, late: diff < 0, now: diff === 0, full: fmtDue.format(due)};
  }
  const inDays = n => { const t = new Date(); return new Date(t.getFullYear(), t.getMonth(), t.getDate() + n); };
  const nextMonday = () => inDays((8 - new Date().getDay()) % 7 || 7);
  const isTmp = t => t.id.startsWith('tmp');
  const shown = t => !UI.gone(t.id) && !S.dead.has(t.id);   // gelöscht (wartet noch auf „Rückgängig“ oder ist schon weg)
  function sortLocal() {
    const open = S.tasks.filter(t => !t.done), done = S.tasks.filter(t => t.done);
    S.tasks = S.all[S.cur] = open.concat(done);
  }
  function render() {
    if (S.edit) { S.later = true; return; }                // gerade wird umbenannt: danach zeichnen
    const a = document.activeElement, had = box.contains(a), at = had ? [...box.querySelectorAll('.td-row')].indexOf(a.closest('.td-row')) : -1;
    UI.keepFocus(box, paint);
    const sort = $('td-sort'); sort.hidden = !S.byDue && !S.tasks.some(t => t.due && shown(t)); sort.classList.toggle('on', S.byDue); sort.setAttribute('aria-pressed', String(S.byDue));
    if (!render.ev) { render.ev = 1; setTimeout(() => { render.ev = 0; window.dispatchEvent(new Event('aio-todo')); }, 50); }   // Kalender: fällige Aufgaben
    const rows = [...box.querySelectorAll('.td-row')];
    if (had && !box.contains(document.activeElement)) {    // Zeile ist weg: Fokus auf die nächste, sonst ins Eingabefeld
      const n = rows[Math.min(at, rows.length - 1)];
      (n && at >= 0 ? n.querySelector('.td-chk') : $('td-new')).focus({preventScroll: true});
    }
    // eine Tab-Station für die ganze Liste, darin Pfeiltasten
    const act = rows.find(r => r.contains(document.activeElement)) || rows[0];
    if (act) act.querySelector('.td-chk').tabIndex = 0;
    if (S.want) {
      const r = rows.find(x => x.dataset.k === S.want);
      if (r) { S.want = ''; r.scrollIntoView({block: 'nearest'}); r.querySelector('.td-t').focus({preventScroll: true}); r.classList.add('hit'); setTimeout(() => r.classList.remove('hit'), 1600); }
    }
  }
  function paint() {
    box.textContent = '';
    const all = S.tasks.filter(shown), open = all.filter(t => !t.done), done = all.filter(t => t.done);
    if (S.want && done.some(t => t.id === S.want)) S.showDone = true;
    if (S.byDue) open.sort((a, b) => (a.due || '9').localeCompare(b.due || '9'));
    open.forEach(t => box.append(row(t)));
    if (!all.length && S.state === 'load') box.append(el('div', 'td-empty wait', tx('todo.aufgabenWerdenGeladen')));
    else if (!all.length && S.state === 'err') box.append(UI.fail(tx('todo.aufgabenKonntenNichtGeladen'), retryNow));
    else if (!open.length) box.append(el('div', 'td-empty', done.length ? tx('todo.allesErledigt') : tx('todo.keineAufgaben')));
    if (done.length) {
      const h = el('button', 'td-donehead' + (S.showDone ? ' open' : ''), tx('todo.erledigt', {done: done.length})); h.type = 'button'; h.dataset.k = '#done';
      h.setAttribute('aria-expanded', String(S.showDone));
      h.onclick = () => { S.showDone = !S.showDone; render(); };
      box.append(h);
      if (S.showDone) done.forEach(t => box.append(row(t)));
    }
  }
  const metaIcon = (name, txt, cls) => { const s = el('span', cls || ''); s.append(UI.icon(name)); if (txt) s.append(' ' + txt); return s; };
  function row(t) {
    const r = el('div', 'td-row' + (t.done ? ' done' : '') + (isTmp(t) ? ' tmp' : '')); r.setAttribute('role', 'listitem'); r.dataset.k = t.id;
    const chk = el('button', 'td-chk'); chk.type = 'button'; chk.tabIndex = -1;
    chk.setAttribute('role', 'checkbox'); chk.setAttribute('aria-checked', String(!!t.done)); chk.setAttribute('aria-label', t.title);
    chk.title = t.done ? tx('todo.nichtErledigtMarkieren') : tx('todo.erledigtMarkieren');
    const toggle = () => patch(t, {done: !t.done}, r);
    chk.onclick = toggle;
    const body = el('div', 'td-body'), ti = el('button', 'td-t', t.title); ti.type = 'button'; ti.tabIndex = -1;
    ti.title = tx('todo.klickenUmbenennen');
    ti.onclick = () => rename(t, ti);
    body.append(ti);
    const meta = [], due = dueInfo(t.due);
    if (t.steps && t.steps[1]) meta.push(el('span', '', tx('todo.von', {steps: t.steps[0], steps2: t.steps[1]})));
    if (due) {
      const m = el(S.caps.due ? 'button' : 'span', 'td-due' + (t.done ? '' : due.late ? ' late' : due.now ? ' now' : '')); m.append(UI.icon('calendar'), ' ' + due.txt);
      m.title = tx('todo.faellig', {full: due.full, zusatz: due.late && !t.done ? ' ' + tx('todo.ueberfaellig') : ''});
      if (S.caps.due) { m.type = 'button'; m.tabIndex = -1; m.setAttribute('aria-label', tx('todo.aendern', {title: m.title})); m.onclick = () => UI.menu(m, dueMenu(t)); }
      meta.push(m);
    }
    if (t.reminder) { const b = metaIcon('bell'); b.title = tx('todo.erinnerung'); meta.push(b); }
    if (t.note) meta.push(metaIcon('note', tx('todo.notiz')));
    if (meta.length) { const m = el('div', 'td-meta'); meta.forEach((x, i) => { if (i) m.append(el('i', '', '·')); m.append(x); }); body.append(m); }
    r.append(chk, body);
    const mark = () => patch(t, {important: !t.important});
    if (S.caps.important) {
      const star = el('button', 'td-star' + (t.important ? ' on' : '')); star.type = 'button'; star.tabIndex = -1; star.append(UI.icon('star'));
      star.setAttribute('aria-pressed', String(!!t.important)); star.setAttribute('aria-label', tx('todo.wichtig')); star.title = t.important ? tx('todo.nichtMehrWichtig') : tx('todo.wichtigMarkieren');
      star.onclick = mark;
      r.append(star);
    }
    const del = el('button', 'td-del'); del.type = 'button'; del.tabIndex = -1; del.append(UI.icon('trash')); del.setAttribute('aria-label', tx('todo.aufgabeLoeschen')); del.title = tx('todo.loeschen');
    del.onclick = () => remove(t);
    r.append(del);
    UI.ctx(r, () => isTmp(t) ? null : [
      {text: t.done ? tx('todo.wiederOeffnen') : tx('todo.erledigt2'), icon: t.done ? 'undo' : 'check', act: toggle},
      {text: tx('todo.umbenennen'), icon: 'edit', key: 'F2', act: () => editById(t.id)},
      S.caps.important && {text: t.important ? tx('todo.nichtMehrWichtig') : tx('todo.wichtig'), icon: 'star', act: mark},
      S.caps.due && {text: tx('todo.faellig2'), icon: 'calendar', key: 'F', act: () => dueOpen(t.id)},
      {text: tx('todo.textKopieren'), icon: 'copy', act: () => navigator.clipboard.writeText(t.title).then(() => UI.note(tx('todo.textKopiert'), {ms: 2000}), () => UI.note(tx('todo.kopierenWarNichtMoeglich'), {err: true}))},
      '-', {text: tx('todo.loeschen'), icon: 'trash', key: tx('todo.entf'), danger: true, act: () => remove(t)}]);
    return r;
  }
  const rowOf = id => [...box.querySelectorAll('.td-row')].find(r => r.dataset.k === id);
  function editById(id) { const r = rowOf(id), t = S.tasks.find(x => x.id === id), ti = r && r.querySelector('.td-t'); if (t && ti) rename(t, ti); }
  /* ---------- Fälligkeit ---------- */
  function dueMenu(t) {
    const set = d => patch(t, {due: d ? dueKey(d) : ''}), it = (text, d) => ({text, icon: t.due === dueKey(d) ? 'check' : '', on: t.due === dueKey(d), act: () => set(d)});
    return [it(tx('todo.heute'), inDays(0)), it(tx('todo.morgen'), inDays(1)), it(tx('todo.naechsteWocheMo', {fmtDm: fmtDm.format(nextMonday())}), nextMonday()),
      {text: tx('todo.datumWaehlen'), icon: 'calendar', act: () => duePick(t.id)}, t.due && '-', t.due && {text: tx('todo.entfernen'), icon: 'x', act: () => set(null)}];
  }
  function dueOpen(id) { const r = rowOf(id), t = S.tasks.find(x => x.id === id); if (r && t && !isTmp(t)) UI.menu(r, dueMenu(t)); }
  function duePick(id) {
    const r = rowOf(id), t = S.tasks.find(x => x.id === id); if (!r || !t || S.edit) return;
    const inp = el('input', 'td-edit td-date'); inp.type = 'date'; inp.value = t.due || dueKey(inDays(0)); inp.setAttribute('aria-label', tx('todo.faellig3'));
    r.querySelector('.td-body').append(inp); inp.focus();
    let typed = false;                                     // getippt: erst mit Enter übernehmen, im Kalender geklickt: sofort
    editing(inp, t, save => { if (save && inp.value && inp.value !== t.due) { patch(t, {due: inp.value}); return true; } });
    const kd = inp.onkeydown; inp.onkeydown = e => { typed = true; kd(e); };
    inp.onchange = () => { if (!typed) S.edit(true, true); };
    try { inp.showPicker(); } catch (e) {}
  }
  /* „Müll rausbringen morgen“ -> {title, due}; Wiederholungen kennen Aufgaben nicht, die Uhrzeit bleibt im Text */
  function readDue(text) {
    if (!S.caps.due) return null;
    const q = QUICK.parse(text, new Date()); if (!q.date || !q.title || q.repeat !== 'none') return null;
    const hm = a => a[0] + (a[1] ? ':' + String(a[1]).padStart(2, '0') : '');
    return {title: q.title + (q.time ? ' ' + tx('todo.uhr', {time: hm(q.time), zusatz: q.end ? '–' + hm(q.end) : ''}) : ''), due: dueKey(q.date)};
  }
  function newPrev() {
    const v = $('td-new').value; if (!v.trim()) S.raw = false;
    const q = S.raw ? null : readDue(v), p = $('td-prev'); p.hidden = !q; if (!q) return;
    const t = tx('todo.faellig4', {due: fmtPrev(q.due), title: q.title}); if ($('td-prevt').textContent !== t) $('td-prevt').textContent = $('td-prevt').title = t;
  }
  const fmtPrev = d => { const i = dueInfo(d); return i.diff === 0 ? tx('todo.heuteKlein') : i.diff === 1 ? tx('todo.morgenKlein') : tx('todo.am', {d: wday(dueDate(d)), fmtDm: fmtDm.format(dueDate(d))}); };
  /* hoch/runter: Zeile, links/rechts: Knöpfe der Zeile, F2 umbenennen, F Fälligkeit, Entf löschen */
  box.addEventListener('keydown', e => {
    const r = e.target.closest('.td-row'); if (!r || UI.editable(e.target) || e.ctrlKey || e.altKey || e.metaKey) return;
    const rows = [...box.querySelectorAll('.td-row')], i = rows.indexOf(r), bs = [...r.querySelectorAll('button')], k = bs.indexOf(e.target.closest('button'));
    let to = null;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { const n = rows[i + (e.key === 'ArrowDown' ? 1 : -1)]; to = n ? n.querySelector('.' + bs[k].classList[0]) || n.querySelector('button') : bs[k]; }
    else if (e.key === 'Home') to = rows[0].querySelector('button');
    else if (e.key === 'End') to = rows[rows.length - 1].querySelector('button');
    else if (e.key === 'ArrowRight') to = bs[Math.min(bs.length - 1, k + 1)];
    else if (e.key === 'ArrowLeft') to = bs[Math.max(0, k - 1)];
    else if (e.key === 'F2') { e.preventDefault(); editById(r.dataset.k); return; }
    else if (e.key.toLowerCase() === 'f' && S.caps.due) { e.preventDefault(); dueOpen(r.dataset.k); return; }
    else if (e.key === 'Delete') { e.preventDefault(); const t = !e.repeat && S.tasks.find(x => x.id === r.dataset.k); if (t) remove(t); return; }
    if (to) { e.preventDefault(); to.focus(); }
  });
  box.addEventListener('focusin', e => {                   // Tab kommt dorthin zurück, wo man war
    const r = e.target.closest('.td-row'); if (!r) return;
    box.querySelectorAll('.td-row button').forEach(b => { b.tabIndex = -1; });
    const b = e.target.closest('button'); if (b) b.tabIndex = 0;
  });
  /* Änderung am Server: solange eine läuft, gilt kein Nachladen (loadTasks) */
  async function change(fn) {
    S.rev++; S.pend++;
    try { return await fn(); }
    finally { S.rev++; if (!--S.pend && S.again) { S.again = false; loadTasks(S.cur); } }
  }
  async function patch(t, ch, rowEl, lid) {
    lid = lid || S.cur; t = S.tasks.find(x => x.id === t.id) || t;
    if (isTmp(t)) return;
    const before = {}, order = S.tasks.slice(); Object.keys(ch).forEach(k => { before[k] = t[k]; });
    Object.assign(t, ch); t._n = (t._n || 0) + 1; const n = t._n;
    const req = change(() => api('PATCH', `/api/todo/lists/${enc(lid)}/tasks/${enc(t.id)}`, ch, {keepalive: true}));
    const show = () => { if (S.cur === lid) { sortLocal(); render(); } };
    req.catch(() => {});
    if (ch.done && rowEl) { rowEl.classList.add('done', 'pop'); await new Promise(r => setTimeout(r, M.off ? 0 : 260)); }
    show();
    try { const j = await req; if (t._n === n) Object.assign(t, j.task); show(); setSync(''); }   // nur die Antwort auf die letzte Änderung zählt
    catch (e) {
      Object.keys(ch).forEach(k => { if (t[k] === ch[k]) t[k] = before[k]; });
      if (S.cur === lid) S.tasks.sort((a, b) => order.indexOf(a) - order.indexOf(b));      // wieder an die alte Stelle
      show(); fail(e, tx('todo.aufgabeNichtGeaendert'));
    }
  }
  function rename(t, ti) {
    if (isTmp(t) || S.edit) return;
    const lid = S.cur, inp = el('input', 'td-edit'); inp.value = t.title; inp.maxLength = 255; inp.setAttribute('aria-label', tx('todo.aufgabeUmbenennen'));
    ti.replaceWith(inp); inp.focus(); inp.select();
    editing(inp, t, save => { const v = inp.value.trim(); if (save && v && v !== t.title) { patch(t, {title: v}, null, lid); return true; } });
  }
  /* Eingabefeld in einer Zeile: Enter/Verlassen übernimmt, Esc nicht; so lange zeichnet render nichts neu. done(save) -> true = geändert */
  function editing(inp, t, done) {
    const finish = (save, stay) => {
      if (S.edit !== finish) return; S.edit = null;
      if (!done(save)) render();
      if (stay) { const r = rowOf(t.id); if (r) r.querySelector('.td-t').focus({preventScroll: true}); }
    };
    S.edit = finish;
    inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); finish(true, true); } else if (e.key === 'Escape') { e.stopPropagation(); finish(false, true); } };
    inp.onblur = () => { if (document.hasFocus()) finish(true); };   // Fensterwechsel beendet das Tippen nicht
  }
  /* löscht und liefert die Kennung im Papierkorb (ältere Programme: keine) */
  async function trash(url, o) {
    try { return (await api('DELETE', url, null, o)).trash || null; } catch (e) { if (e.http === 404) return null; if (e.code === 'auth') fail(e); throw e; }
  }
  function remove(t) {
    if (isTmp(t)) return;
    const lid = S.cur;
    UI.undo(tx('todo.aufgabeGeloescht'), {id: t.id,
      run: o => change(async () => {
        const bin = await trash(`/api/todo/lists/${enc(lid)}/tasks/${enc(t.id)}`, o);
        S.dead.add(t.id);
        if (S.all[lid]) S.all[lid] = S.all[lid].filter(x => x.id !== t.id);
        if (S.cur === lid) S.tasks = S.all[lid] || [];
        return bin;
      }),
      restore: TRASH && (async bin => {
        const j = await change(() => api('POST', `/api/trash/${enc(bin)}/restore`)), to = j.list || lid;
        S.dead.delete(j.item.id); S.all[to] = [...(S.all[to] || []).filter(x => x.id !== j.item.id), j.item];
        if (S.cur === to) { S.tasks = S.all[to]; S.want = document.activeElement === document.body ? j.item.id : ''; }
        render(); drawLists();
      }),
      back: () => { if (S.cur === lid) { S.want = document.activeElement === document.body ? t.id : ''; render(); } }});
    render();
  }
  /* wirft bei Fehlern; die neue Zeile steht sofort da */
  async function addTask(title, lid, due) {
    const tmp = {id: 'tmp' + Date.now() + Math.random(), title, done: false, important: false, due: due || '', reminder: false, note: false, steps: [0, 0]};
    const list = S.all[lid] = S.all[lid] || (S.cur === lid ? S.tasks : []);
    list.unshift(tmp); if (S.cur === lid) { S.tasks = list; render(); }
    try { const j = await change(() => api('POST', `/api/todo/lists/${enc(lid)}/tasks`, due ? {title, due} : {title}, {keepalive: true})); Object.assign(tmp, j.task); setSync(''); return tmp; }
    catch (e) { S.all[lid] = (S.all[lid] || []).filter(x => x !== tmp); if (S.cur === lid) S.tasks = S.all[lid]; throw e; }
    finally { if (S.cur === lid) render(); }
  }

  /* ---------- Start ---------- */
  async function start() {
    clearTimeout(S.retry);
    let st;
    try { st = await api('GET', '/api/todo/state'); }
    catch (e) { S.state = 'err'; hideMsg(); render(); fail(e); retrySoon(); return; }
    S.configured = st.configured; S.connected = st.connected; S.caps = st.caps || S.caps; Object.assign(P, st.prefs || {});
    if (AUTH[ACTIVE]) Object.assign(AUTH[ACTIVE], st);
    if (st.flow) { showFlow(st.flow); poll(ACTIVE); return; }
    if (!S.configured) { needSetup(); return; }
    if (!S.connected) { needConnect(st.error); return; }
    hideMsg(); setSync('');
    try { const c = await api('GET', '/api/todo/lists?cached=1'); if (c.lists.length) setLists(c.lists); } catch (e) {}
    refresh(true);
  }
  /* Zugang für die Befehlspalette (palette.js) */
  const used = USED_PANES.has('todo') || PANES.includes('todo');
  window.TODO = {
    ok: () => NATIVE && used && S.connected && !!S.cur,
    tasks: () => !NATIVE ? [] : S.lists.flatMap(l => (S.all[l.id] || []).filter(t => shown(t) && !isTmp(t)).map(t => ({id: t.id, title: t.title, done: !!t.done, due: t.due || '', list: l.name}))),
    /* o.due: Date oder „JJJJ-MM-TT“; kann der Anbieter keine Fälligkeit, bleibt sie weg */
    async add(title, o) {
      title = String(title || '').trim(); const lid = S.cur || defaultList();
      if (!NATIVE || !S.connected || !lid) throw new Error(tx('todo.toDoGeradeNichtVerbunden'));
      if (!title) throw new Error(tx('todo.aufgabeHatKeinenText'));
      const due = o && o.due; return addTask(title, lid, !due || !S.caps.due ? '' : due instanceof Date ? dueKey(due) : String(due).slice(0, 10));
    },
    open(id) {
      if (PANES.includes('todo')) switchLeft('todo');
      const lid = Object.keys(S.all).find(k => S.all[k].some(t => t.id === id)); if (!lid) return;
      S.want = id; toggleDrawer(false);
      if (lid !== S.cur) openList(lid); else render();
    },
  };
  if (NATIVE) {
    $('todo-hole').hidden = true;                 // eigene Oberfläche statt angedocktem Fenster
    root.hidden = false;
    PANE_RELOAD.todo = () => { S.tries = 0; refresh(true); };   // Neu-laden-Knopf über den Bereichen (app.js)
    $('td-menu').onclick = e => { e.stopPropagation(); if (S.lists.length) toggleDrawer(); };
    document.addEventListener('mousedown', e => { if (!drawer.hidden && !e.target.closest('#td-drawer, #td-menu, #ask, .ctx, #note')) toggleDrawer(false); });
    addEventListener('keydown', e => { if (e.key === 'Escape' && !drawer.hidden) { toggleDrawer(false); $('td-menu').focus(); } });
    UI.arrows($('td-lists'), '.td-li', {vert: true, focusOnly: true});
    $('td-add').onsubmit = async e => {
      e.preventDefault();
      const inp = $('td-new'), title = inp.value.trim(), lid = S.cur;
      if (!title || !lid) return;
      const q = S.raw ? null : readDue(title);
      inp.value = ''; newPrev();                           // verhindert auch doppeltes Anlegen
      try { await addTask(q ? q.title : title, lid, q && q.due); }
      catch (err) { if (!inp.value) { inp.value = title; newPrev(); } fail(err, tx('todo.aufgabeNichtAngelegt', {title: title.slice(0, 40)})); }
    };
    $('td-new').oninput = newPrev;
    $('td-raw').onclick = () => { S.raw = true; newPrev(); $('td-new').focus(); };
    $('td-sort').onclick = () => { S.byDue = !S.byDue; try { localStorage.setItem('aio-todo-sort', S.byDue ? 'due' : ''); } catch (e) {} render(); };
    render(); start();
    setInterval(() => {                                     // alle 60 s nachladen (Änderungen vom Handy), nur wenn sichtbar
      if (S.connected && ACTIVE !== 'local' && !document.hidden && $('pane-todo').classList.contains('on')) refresh(false);
    }, 60000);
    setInterval(() => { if (S.connected && ACTIVE !== 'local' && !document.hidden) refresh(true); }, 300000);
  }

  /* ---------- Einstellungsfenster: Seite „To Do“ ---------- */
  const provRadios = [...document.querySelectorAll('input[name="td-prov"]')];
  const chosen = () => (provRadios.find(r => r.checked) || {}).value || ACTIVE;
  function drawStatus(prov) {
    const s = document.querySelector(`.tdstatus[data-status="${prov}"]`);
    if (!s) return;
    const a = AUTH[prov] || {};
    let txt, cls = '';
    if (a.flow) txt = prov === 'ms' ? tx('todo.codeGeoeffnetenBrowser', {code: a.flow.code})
                                    : tx('todo.geoeffnetenBrowserFensterBei');
    else if (a.error) { txt = a.error; cls = 'err'; }
    else if (a.connected) { txt = tx('todo.verbunden', {zusatz: prov === ACTIVE ? ' – ' + tx('todo.listenErscheinenLinksUnterTo') : ''}); cls = 'ok'; }
    else txt = a.configured ? tx('todo.nichtVerbunden') : tx('todo.nochNichtEingerichtet');
    s.textContent = txt; s.className = 'sethint tdstatus' + (cls ? ' ' + cls : '');
    document.querySelector(`[data-off="${prov}"]`).hidden = !a.connected;
    document.querySelector(`[data-conn="${prov}"]`).textContent = a.connected ? tx('todo.neuVerbinden') : tx('todo.verbinden2');
  }
  function showProv() {
    const p = chosen();
    document.querySelectorAll('#set .tdcfg[data-prov]').forEach(d => { d.hidden = !d.dataset.prov.split(' ').includes(p); });
    const sel = $('set-td-list'); sel.textContent = '';
    if (p === ACTIVE && NATIVE && S.lists.length) S.lists.forEach(l => { const o = el('option', '', l.name); o.value = l.id; sel.append(o); });
    else { const o = el('option', '', p === ACTIVE ? tx('todo.nachVerbindenVerfuegbar') : tx('todo.nachSpeichernVerfuegbar')); o.value = ''; sel.append(o); }
    sel.value = S.lists.some(l => l.id === P.startList) && p === ACTIVE ? P.startList : (p === ACTIVE ? defaultList() : '');
    ddRefresh(sel);
  }
  provRadios.forEach(r => { r.onchange = showProv; });
  /* Apps aus dem Entwurf; keep: Seitenwechsel, Auswahl bleibt */
  window.tdApps = keep => {
    const as = $('set-td-app'), id = keep ? as.value : P.appId, items = appChoices(id, chosen() === 'app', draft.apps.filter(a => !a.hidden));
    as.textContent = ''; items.forEach(([v, t]) => { const o = el('option', '', t); o.value = v; as.append(o); });
    as.value = items.some(x => x[0] === id) ? id : items[0][0]; ddRefresh(as);
  };
  window.tdCheck = () => { if (chosen() === 'app') appCheck('todo', tx('todo.toDo2'), $('set-td-app').value); };
  window.tdFillSettings = () => {
    provRadios.forEach(r => { r.checked = r.value === P.provider; });
    $('set-td-cid').value = P.clientId || '';
    $('set-td-gid').value = P.gClientId || '';
    $('set-td-gsec').value = ''; $('set-td-gsec').placeholder = P.gSecretSet ? SECRET : 'GOCSPX-…';
    $('set-td-url').value = P.url || '';
    tdApps();
    $('set-td-last').checked = P.startMode !== 'fixed'; $('set-td-fixed').checked = P.startMode === 'fixed';
    $('set-td-list').onchange = () => { $('set-td-fixed').checked = true; listSet = true; };
    showProv(); listSet = false;
    td0 = JSON.stringify(tdBody());
    ['ms', 'google'].forEach(prov => {
      drawStatus(prov);
      api('GET', '/api/todo/state?p=' + prov).then(st => { Object.assign(AUTH[prov], st); drawStatus(prov); if (st.flow) poll(prov); }).catch(() => {});
    });
  };
  async function saveCreds(prov) {
    const body = prov === 'ms' ? {clientId: $('set-td-cid').value.trim()}
      : {gClientId: $('set-td-gid').value.trim(), gSecret: $('set-td-gsec').value.trim()};
    const j = await api('POST', '/api/todo/prefs', body);
    Object.assign(P, j.prefs);
    if (prov === 'google') { const g = $('set-td-gsec'); if (g.value.trim() === body.gSecret) g.value = ''; if (P.gSecretSet) g.placeholder = SECRET; }
    td0 = JSON.stringify(Object.assign(JSON.parse(td0), body, {gSecret: ''})); setMark();      // gilt als gespeichert
  }
  function tdBody() {
    const prov = chosen();
    const body = {provider: prov, clientId: $('set-td-cid').value.trim(), gClientId: $('set-td-gid').value.trim(),
                  gSecret: $('set-td-gsec').value.trim(), startMode: $('set-td-fixed').checked ? 'fixed' : 'last'};
    if (prov === 'app') body.appId = $('set-td-app').value;
    if (prov === 'web') body.url = $('set-td-url').value.trim();
    return body;
  }
  const SECRET = tx('todo.gespeichertLeerLassen');
  let td0 = '', listSet = false;      // gespeicherter Stand; die Startliste füllt sich von selbst, dort zählt nur eine eigene Auswahl
  window.tdDirty = () => JSON.stringify(tdBody()) !== td0 || (listSet && $('set-td-fixed').checked && $('set-td-list').value !== P.startList);
  /* -> true, wenn sich Anbieter/Zugang geändert hat */
  window.tdSavePrefs = async () => {
    const body = tdBody(), changed = JSON.stringify(body) !== td0;
    if (body.provider === ACTIVE && $('set-td-list').value) body.startList = $('set-td-list').value;
    try { Object.assign(P, (await api('POST', '/api/todo/prefs', body)).prefs); }
    catch (e) { throw new Error(e.message || tx('todo.toDoEinstellungenSind')); }
    if (changed) td0 = JSON.stringify(tdBody());
    listSet = false;
    return changed;
  };
  document.querySelectorAll('[data-conn]').forEach(b => {
    b.onclick = async () => {
      const prov = b.dataset.conn;
      try { await saveCreds(prov); } catch (e) { AUTH[prov].error = e.message || tx('todo.zugangsdatenSindUngueltig'); drawStatus(prov); return; }
      connect(prov);
    };
  });
  document.querySelectorAll('[data-off]').forEach(b => {
    b.onclick = async () => {
      const prov = b.dataset.off;
      await api('POST', '/api/todo/disconnect?p=' + prov).catch(() => {});
      Object.assign(AUTH[prov], {connected: false, flow: null, error: null}); drawStatus(prov);
      if (prov === ACTIVE && NATIVE) { S.connected = false; S.lists = []; S.cur = ''; S.tasks = []; S.all = {}; render(); needConnect(); }
    };
  });
})();
