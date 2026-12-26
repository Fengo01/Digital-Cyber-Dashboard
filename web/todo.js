/* To Do links im Dashboard. Anbieter (Einstellungen → To Do): Microsoft To Do, Google Tasks, lokale Liste
   (eigene Oberfläche über /api/todo/*) oder eine App/Website (wird angedockt, dann bleibt diese Oberfläche aus).
   ☰ öffnet die Listen. Welche Liste beim Start erscheint: die zuletzt geöffnete oder immer eine feste.
   Nutzt $, el, ddRefresh, openSettings und draft aus app.js. */
'use strict';
(() => {
  const P = Object.assign({provider: 'local', clientId: '', gClientId: '', gSecretSet: false, appId: '', url: '',
                           startMode: 'last', startList: '', lastList: ''}, BOOT.todo || {});
  const ACTIVE = P.provider, NATIVE = !!BOOT.todoNative;
  const NAME = {ms: 'Microsoft', google: 'Google'};
  const S = {lists: [], cur: '', tasks: [], showDone: false, configured: false, connected: false, flow: null,
             caps: {important: true, newList: true, delList: false}};
  const AUTH = {ms: {}, google: {}};                      // Anmeldestand je Konto (für die Einstellungen)
  const root = $('td'), box = $('td-list'), msg = $('td-msg'), drawer = $('td-drawer'), sync = $('td-sync');
  const enc = encodeURIComponent;

  async function api(method, url, body) {
    const r = await fetch(url, {method, headers: body ? {'Content-Type': 'application/json'} : {}, body: body ? JSON.stringify(body) : undefined});
    let j = {}; try { j = await r.json(); } catch (e) {}
    if (!r.ok) { const err = new Error(j.message || ''); err.code = j.status || String(r.status); throw err; }
    return j;
  }
  const setSync = (t, cls) => { sync.textContent = t || ''; sync.className = 'td-sync' + (cls ? ' ' + cls : ''); };
  function fail(e) {
    if (e.code === 'auth') { S.connected = false; needConnect(); return; }
    setSync(e.code === 'offline' ? 'offline' : 'Fehler', 'err');
    sync.title = e.message || '';
  }

  /* ---------- Hinweise statt Liste (nicht eingerichtet / nicht verbunden / Anmeldung läuft) ---------- */
  function showMsg(parts) {
    box.hidden = true; $('td-add').hidden = true; msg.hidden = false; msg.textContent = '';
    parts.forEach(p => msg.append(p));
  }
  function hideMsg() { msg.hidden = true; box.hidden = false; $('td-add').hidden = !S.cur; }
  const setBtn = () => { const b = el('button', 'btn', 'Einstellungen öffnen'); b.type = 'button'; b.onclick = () => openSettings(true, 'todo'); return b; };
  function needSetup() {
    $('td-title').textContent = 'To Do';
    const txt = ACTIVE === 'google' ? 'Trag unter Einstellungen → To Do die Google-Client-ID und den Schlüssel ein und klicke auf „Verbinden“.'
      : ACTIVE === 'ms' ? 'Trag unter Einstellungen → To Do die Anwendungs-ID ein und klicke auf „Verbinden“.'
      : 'Die für To Do gewählte App oder Website gibt es nicht mehr. Wähle in den Einstellungen etwas anderes.';
    showMsg([el('p', '', 'To Do ist noch nicht eingerichtet.'), el('p', 'td-small', txt), setBtn()]);
  }
  function needConnect(err) {
    $('td-title').textContent = 'To Do';
    const b = el('button', 'btn', 'Mit ' + NAME[ACTIVE] + ' verbinden'); b.type = 'button'; b.onclick = () => connect(ACTIVE);
    showMsg([el('p', '', `Einmal mit deinem ${NAME[ACTIVE]}-Konto verbinden – danach bleibt das Dashboard angemeldet.`),
             ...(err ? [el('p', 'td-small td-errtxt', err)] : []), b]);
  }
  function showFlow(f) {
    const again = el('button', 'btn ghost small', ACTIVE === 'ms' ? 'Neuen Code holen' : 'Anmeldeseite erneut öffnen'); again.type = 'button';
    again.onclick = () => connect(ACTIVE);
    if (ACTIVE === 'ms') {
      showMsg([el('p', '', 'Im Browser hat sich die Microsoft-Seite geöffnet. Gib dort diesen Code ein:'), el('div', 'td-code', f.code),
               el('p', 'td-small', 'Der Code ist schon in der Zwischenablage. Danach mit deinem Konto bestätigen – hier geht es dann von selbst weiter.'), again]);
    } else {
      showMsg([el('p', '', 'Im Browser hat sich die Google-Anmeldung geöffnet.'),
               el('p', 'td-small', 'Melde dich an und erlaube den Zugriff auf Google Tasks – hier geht es dann von selbst weiter.'), again]);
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
      AUTH[prov].error = e.code === 'auth' ? 'Bitte zuerst die Zugangsdaten eintragen.' : (e.message || 'Verbinden fehlgeschlagen.');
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
    S.lists = ls;
    if (!S.lists.some(l => l.id === S.cur)) openList(startList());
    drawLists();
  }
  function drawLists() {
    const lb = $('td-lists'); lb.textContent = '';
    S.lists.forEach(l => {
      const rowEl = el('div', 'td-lirow');
      const b = el('button', 'td-li' + (l.id === S.cur ? ' on' : '')); b.type = 'button';
      b.append(el('span', 'td-lic', l.kind === 'defaultList' ? '⌂' : l.kind === 'flaggedEmails' ? '⚑' : '≡'), el('span', 'td-lin', l.name));
      b.onclick = () => { openList(l.id); toggleDrawer(false); };
      rowEl.append(b);
      if (S.caps.delList && l.kind !== 'defaultList') {
        const d = el('button', 'td-lidel', '✕'); d.type = 'button'; d.title = 'Liste löschen'; d.setAttribute('aria-label', 'Liste „' + l.name + '“ löschen');
        d.onclick = e => {
          e.stopPropagation();
          if (!d.classList.contains('ask')) { d.classList.add('ask'); d.textContent = 'Löschen?'; setTimeout(() => { d.classList.remove('ask'); d.textContent = '✕'; }, 2500); return; }
          deleteList(l);
        };
        rowEl.append(d);
      }
      lb.append(rowEl);
    });
    if (S.caps.newList && S.connected) {
      const f = el('form', 'td-newlist'); f.autocomplete = 'off';
      const inp = el('input'); inp.placeholder = 'Neue Liste'; inp.maxLength = 80; inp.setAttribute('aria-label', 'Name der neuen Liste');
      const add = el('button', 'btn small', '+'); add.type = 'submit'; add.setAttribute('aria-label', 'Liste anlegen');
      f.append(inp, add);
      f.onsubmit = async e => {
        e.preventDefault(); const name = inp.value.trim(); if (!name) return;
        inp.disabled = true;
        try { const j = await api('POST', '/api/todo/lists', {name}); S.lists.push(j.list); openList(j.list.id); toggleDrawer(false); }
        catch (err) { inp.disabled = false; fail(err); }
      };
      lb.append(f);
    }
    const cur = S.lists.find(l => l.id === S.cur);
    $('td-title').textContent = cur ? cur.name : 'To Do';
  }
  async function deleteList(l) {
    try {
      await api('DELETE', '/api/todo/lists/' + enc(l.id));
      S.lists = S.lists.filter(x => x !== l);
      if (S.cur === l.id) openList(defaultList()); else drawLists();
    } catch (e) { fail(e); }
  }
  function toggleDrawer(on) {
    on = on === undefined ? drawer.hidden : on;
    drawer.hidden = !on; $('td-menu').setAttribute('aria-expanded', String(on));
    if (on) { const a = drawer.querySelector('.td-li.on') || drawer.querySelector('.td-li'); if (a) a.focus(); }
  }

  async function openList(id) {
    if (!id) return;
    S.cur = id; S.showDone = false; drawLists(); hideMsg();
    if (P.lastList !== id) { P.lastList = id; api('POST', '/api/todo/prefs', {lastList: id}).catch(() => {}); }
    S.tasks = []; render();
    try { const c = await api('GET', `/api/todo/lists/${enc(id)}/tasks?cached=1`); if (S.cur === id && c.tasks.length) { S.tasks = c.tasks; render(); } } catch (e) {}
    loadTasks(id);
  }
  async function loadTasks(id) {
    setSync('…', 'busy');
    try {
      const j = await api('GET', `/api/todo/lists/${enc(id)}/tasks`);
      if (S.cur === id) { S.tasks = j.tasks; render(); }
      setSync('');
    } catch (e) { fail(e); }
  }
  async function refresh(withLists) {
    if (!S.connected) return start();
    if (withLists) { try { setLists((await api('GET', '/api/todo/lists')).lists); } catch (e) { fail(e); return; } }
    if (S.cur) loadTasks(S.cur);
  }

  /* ---------- Aufgaben ---------- */
  const fmtDue = new Intl.DateTimeFormat('de-DE', {weekday: 'short', day: 'numeric', month: 'short'});
  function dueInfo(d) {
    if (!d) return null;
    const [y, m, dd] = d.split('-').map(Number), due = new Date(y, m - 1, dd), t = new Date(); t.setHours(0, 0, 0, 0);
    const diff = Math.round((due - t) / 864e5);
    return {txt: diff === 0 ? 'Heute' : diff === 1 ? 'Morgen' : diff === -1 ? 'Gestern' : fmtDue.format(due), late: diff < 0};
  }
  function sortLocal() {
    const open = S.tasks.filter(t => !t.done), done = S.tasks.filter(t => t.done);
    S.tasks = open.concat(done);
  }
  function render() {
    box.textContent = '';
    const open = S.tasks.filter(t => !t.done), done = S.tasks.filter(t => t.done);
    open.forEach(t => box.append(row(t)));
    if (!open.length) box.append(el('div', 'td-empty', done.length ? 'Alles erledigt.' : 'Keine Aufgaben'));
    if (done.length) {
      const h = el('button', 'td-donehead' + (S.showDone ? ' open' : ''), 'Erledigt  ' + done.length); h.type = 'button';
      h.setAttribute('aria-expanded', String(S.showDone));
      h.onclick = () => { S.showDone = !S.showDone; render(); };
      box.append(h);
      if (S.showDone) done.forEach(t => box.append(row(t)));
    }
  }
  function row(t) {
    const r = el('div', 'td-row' + (t.done ? ' done' : '') + (t.id.startsWith('tmp') ? ' tmp' : '')); r.setAttribute('role', 'listitem');
    const chk = el('button', 'td-chk'); chk.type = 'button';
    chk.setAttribute('aria-label', t.done ? 'Als nicht erledigt markieren' : 'Als erledigt markieren');
    chk.onclick = () => patch(t, {done: !t.done}, r);
    const body = el('div', 'td-body'), ti = el('div', 'td-t', t.title);
    ti.title = 'Doppelklick zum Umbenennen';
    ti.ondblclick = () => rename(t, ti);
    body.append(ti);
    const meta = [], due = dueInfo(t.due);
    if (t.steps && t.steps[1]) meta.push(el('span', '', t.steps[0] + ' von ' + t.steps[1]));
    if (due) meta.push(el('span', due.late && !t.done ? 'late' : '', '📅 ' + due.txt));
    if (t.reminder) meta.push(el('span', '', '🔔'));
    if (t.note) meta.push(el('span', '', '📝 Notiz'));
    if (meta.length) { const m = el('div', 'td-meta'); meta.forEach((x, i) => { if (i) m.append(el('i', '', '·')); m.append(x); }); body.append(m); }
    r.append(chk, body);
    if (S.caps.important) {
      const star = el('button', 'td-star' + (t.important ? ' on' : ''), t.important ? '★' : '☆'); star.type = 'button';
      star.setAttribute('aria-label', t.important ? 'Nicht mehr wichtig' : 'Als wichtig markieren');
      star.onclick = () => patch(t, {important: !t.important});
      r.append(star);
    }
    const del = el('button', 'td-del', '✕'); del.type = 'button'; del.setAttribute('aria-label', 'Aufgabe löschen'); del.title = 'Löschen';
    del.onclick = () => {                                  // zweimal klicken: erst nachfragen, dann löschen
      if (!del.classList.contains('ask')) { del.classList.add('ask'); del.textContent = 'Löschen?'; setTimeout(() => { del.classList.remove('ask'); del.textContent = '✕'; }, 2500); return; }
      remove(t);
    };
    r.append(del);
    return r;
  }
  async function patch(t, change, rowEl) {
    if (t.id.startsWith('tmp')) return;
    const before = Object.assign({}, t), lid = S.cur;
    Object.assign(t, change);
    if ('done' in change && rowEl && change.done) { rowEl.classList.add('done', 'pop'); await new Promise(r => setTimeout(r, 260)); }
    sortLocal(); render();
    try {
      const j = await api('PATCH', `/api/todo/lists/${enc(lid)}/tasks/${enc(t.id)}`, change);
      Object.assign(t, j.task); if (S.cur === lid) render();
    } catch (e) { Object.assign(t, before); sortLocal(); if (S.cur === lid) render(); fail(e); }
  }
  function rename(t, ti) {
    if (t.id.startsWith('tmp')) return;
    const inp = el('input', 'td-edit'); inp.value = t.title; inp.maxLength = 255;
    ti.replaceWith(inp); inp.focus(); inp.select();
    let doneEdit = false;
    const finish = save => {
      if (doneEdit) return; doneEdit = true;
      const v = inp.value.trim();
      if (save && v && v !== t.title) patch(t, {title: v}); else render();
    };
    inp.onkeydown = e => { if (e.key === 'Enter') finish(true); else if (e.key === 'Escape') { e.stopPropagation(); finish(false); } };
    inp.onblur = () => finish(true);
  }
  async function remove(t) {
    const lid = S.cur, i = S.tasks.indexOf(t);
    S.tasks.splice(i, 1); render();
    try { await api('DELETE', `/api/todo/lists/${enc(lid)}/tasks/${enc(t.id)}`); }
    catch (e) { if (S.cur === lid) { S.tasks.splice(i, 0, t); render(); } fail(e); }
  }

  /* ---------- Start ---------- */
  async function start() {
    let st;
    try { st = await api('GET', '/api/todo/state'); } catch (e) { setSync('Fehler', 'err'); return; }
    S.configured = st.configured; S.connected = st.connected; S.caps = st.caps || S.caps; Object.assign(P, st.prefs || {});
    if (AUTH[ACTIVE]) Object.assign(AUTH[ACTIVE], st);
    if (st.flow) { showFlow(st.flow); poll(ACTIVE); return; }
    if (!S.configured) { needSetup(); return; }
    if (!S.connected) { needConnect(st.error); return; }
    hideMsg();
    try { const c = await api('GET', '/api/todo/lists?cached=1'); if (c.lists.length) setLists(c.lists); } catch (e) {}
    refresh(true);
  }
  if (NATIVE) {
    $('todo-hole').hidden = true;                 // eigene Oberfläche statt angedocktem Fenster
    root.hidden = false;
    PANE_RELOAD.todo = () => refresh(true);               // Neu-laden-Knopf über den Bereichen (app.js)
    $('td-menu').onclick = e => { e.stopPropagation(); if (S.lists.length) toggleDrawer(); };
    document.addEventListener('mousedown', e => { if (!drawer.hidden && !e.target.closest('#td-drawer, #td-menu')) toggleDrawer(false); });
    addEventListener('keydown', e => { if (e.key === 'Escape' && !drawer.hidden) { toggleDrawer(false); $('td-menu').focus(); } });
    $('td-add').onsubmit = async e => {
      e.preventDefault();
      const inp = $('td-new'), title = inp.value.trim(), lid = S.cur;
      if (!title || !lid) return;
      inp.value = '';
      const tmp = {id: 'tmp' + Date.now(), title, done: false, important: false, due: '', reminder: false, note: false, steps: [0, 0]};
      S.tasks.unshift(tmp); render();
      try {
        const j = await api('POST', `/api/todo/lists/${enc(lid)}/tasks`, {title});
        Object.assign(tmp, j.task); if (S.cur === lid) render();
      } catch (err) { S.tasks = S.tasks.filter(x => x !== tmp); if (S.cur === lid) render(); inp.value = title; fail(err); }
    };
    start();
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
    if (a.flow) txt = prov === 'ms' ? `Code ${a.flow.code} im geöffneten Browser-Fenster eingeben (ist in der Zwischenablage) …`
                                    : 'Im geöffneten Browser-Fenster bei Google anmelden und den Zugriff erlauben …';
    else if (a.error) { txt = a.error; cls = 'err'; }
    else if (a.connected) { txt = 'Verbunden ✓' + (prov === ACTIVE ? ' – deine Listen erscheinen links unter „To Do“.' : ''); cls = 'ok'; }
    else txt = a.configured ? 'Nicht verbunden.' : 'Noch nicht eingerichtet.';
    s.textContent = txt; s.className = 'sethint tdstatus' + (cls ? ' ' + cls : '');
    document.querySelector(`[data-off="${prov}"]`).hidden = !a.connected;
    document.querySelector(`[data-conn="${prov}"]`).textContent = a.connected ? 'Neu verbinden' : 'Verbinden';
  }
  function showProv() {
    const p = chosen();
    document.querySelectorAll('#set .tdcfg[data-prov]').forEach(d => { d.hidden = !d.dataset.prov.split(' ').includes(p); });
    const sel = $('set-td-list'); sel.textContent = '';
    if (p === ACTIVE && NATIVE && S.lists.length) S.lists.forEach(l => { const o = el('option', '', l.name); o.value = l.id; sel.append(o); });
    else { const o = el('option', '', p === ACTIVE ? '(nach dem Verbinden verfügbar)' : '(nach dem Speichern verfügbar)'); o.value = ''; sel.append(o); }
    sel.value = S.lists.some(l => l.id === P.startList) && p === ACTIVE ? P.startList : (p === ACTIVE ? defaultList() : '');
    ddRefresh(sel);
  }
  provRadios.forEach(r => { r.onchange = showProv; });
  window.tdFillSettings = () => {
    provRadios.forEach(r => { r.checked = r.value === P.provider; });
    $('set-td-cid').value = P.clientId || '';
    $('set-td-gid').value = P.gClientId || '';
    $('set-td-gsec').value = ''; $('set-td-gsec').placeholder = P.gSecretSet ? '•••••••• (gespeichert – leer lassen = behalten)' : 'GOCSPX-…';
    $('set-td-url').value = P.url || '';
    const apps = (typeof draft !== 'undefined' && draft ? draft.apps : (BOOT.cfg || {}).apps || []).filter(a => !a.hidden);
    const as = $('set-td-app'); as.textContent = '';
    apps.forEach(a => { const o = el('option', '', a.name); o.value = a.id; as.append(o); });
    if (!apps.length) { const o = el('option', '', '(keine Apps vorhanden)'); o.value = ''; as.append(o); }
    as.value = apps.some(a => a.id === P.appId) ? P.appId : (apps[0] || {}).id || '';
    ddRefresh(as);
    $('set-td-last').checked = P.startMode !== 'fixed'; $('set-td-fixed').checked = P.startMode === 'fixed';
    $('set-td-list').onchange = () => { $('set-td-fixed').checked = true; };
    showProv();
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
  }
  function tdBody() {
    const prov = chosen();
    const body = {provider: prov, clientId: $('set-td-cid').value.trim(), gClientId: $('set-td-gid').value.trim(),
                  gSecret: $('set-td-gsec').value.trim(), startMode: $('set-td-fixed').checked ? 'fixed' : 'last'};
    if (prov === 'app') body.appId = $('set-td-app').value;
    if (prov === 'web') body.url = $('set-td-url').value.trim();
    return body;
  }
  let td0 = '';      // Stand beim Öffnen (ohne Startliste): Seite muss nur bei Änderungen neu laden
  /* -> true, wenn sich Anbieter/Zugang geändert hat */
  window.tdSavePrefs = async () => {
    const body = tdBody(), changed = JSON.stringify(body) !== td0;
    if (body.provider === ACTIVE && $('set-td-list').value) body.startList = $('set-td-list').value;
    try { Object.assign(P, (await api('POST', '/api/todo/prefs', body)).prefs); }
    catch (e) { throw new Error(e.message || 'Die To-Do-Einstellungen sind ungültig.'); }
    if (changed) td0 = JSON.stringify(tdBody());
    return changed;
  };
  document.querySelectorAll('[data-conn]').forEach(b => {
    b.onclick = async () => {
      const prov = b.dataset.conn;
      try { await saveCreds(prov); } catch (e) { AUTH[prov].error = e.message || 'Die Zugangsdaten sind ungültig.'; drawStatus(prov); return; }
      connect(prov);
    };
  });
  document.querySelectorAll('[data-off]').forEach(b => {
    b.onclick = async () => {
      const prov = b.dataset.off;
      await api('POST', '/api/todo/disconnect?p=' + prov).catch(() => {});
      Object.assign(AUTH[prov], {connected: false, flow: null, error: null}); drawStatus(prov);
      if (prov === ACTIVE && NATIVE) { S.connected = false; S.lists = []; S.cur = ''; S.tasks = []; render(); needConnect(); }
    };
  });
})();
