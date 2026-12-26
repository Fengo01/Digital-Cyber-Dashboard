/* Widget-Feld im großen Bereich: je Arbeitsbereich (Gruppe oder „Alle“) eigene Widgets, Web-Apps dort optional.
   Gespeichert in settings.json „boards“ (settings.rs api_board). Seitenleisten-Bereiche (To Do, Notizen, Kalender, Lyrics)
   werden für die Zeit in das Feld verschoben – angedockte Seiten folgen ihrer Fläche (reportHole).
   Nutzt aus app.js/widgets.js: $, el, post, BOARDS, USED_PANES, curGroup, curPane, aiTabs, aiKey, aiSelected, syncInds,
   reportHole, postWorkspace, layoutLyrics, base, seekTo, bigRender, GROUPS. */
(() => {
  // Art -> [Name, Breite, Höhe] (Spalten von 4, Zeilen von 3)
  const TYPES = {clock: ['Uhr', 2, 2], cal: ['Kalender', 2, 2], todo: ['To Do', 1, 2], notes: ['Notizen', 1, 2], agenda: ['Termine', 1, 2],
    timer: ['Timer & Stoppuhr', 1, 2], media: ['Musik', 2, 1], lyrics: ['Lyrics', 1, 2], weather: ['Wetter', 2, 2], graphs: ['Leistung', 2, 2], disks: ['Laufwerke', 2, 1]};
  const PANE_T = ['todo', 'notes', 'cal', 'lyrics'];
  window.BOARD_TYPES = TYPES;                                // Einstellungen → Arbeitsbereiche
  const box = $('board'), grid = $('bd-grid'), bar = $('bd-bar'), head = document.querySelector('.ai-head');
  let sel = {}; try { sel = JSON.parse(localStorage.getItem('aio-board') || '{}'); } catch (e) {}
  let shown = false, editing = false, sig = '', live = [], away = [], page = null;
  // Web-App ohne Internet: statt der (leeren) Seite ein Feld mit allem, was offline geht (app.js offUpdate → boardOffline)
  let off = null, offNow = false;
  const OFF_W = [{t: 'clock', w: 2, h: 2}, {t: 'timer', w: 1, h: 2}, {t: 'agenda', w: 1, h: 2}, {t: 'weather', w: 2, h: 1}, {t: 'graphs', w: 2, h: 1}];
  window.boardOffline = a => { const k = a ? a.key : null; if (k === (off && off.key)) return; off = a || null; update(); };
  const ws = () => BOARDS[curGroup] || (BOARDS[curGroup] = {w: [], web: true});
  // gezeigte Widget-Seite (App mit mode 'widgets', nur im aktuellen Arbeitsbereich), sonst das Feld des Arbeitsbereichs
  const pageApp = () => page && APPS.find(a => a.key === page && a.widgets && inGroup(a));
  const cur = () => { const a = pageApp(); return a ? {w: a.widgets, web: true} : offNow ? {w: OFF_W, web: true} : ws(); };
  const curName = () => { const a = pageApp(); return a ? a.name : offNow ? off.name + ' (offline)' : gName(); };
  const gName = () => (GROUPS.find(g => g.id === curGroup) || {name: 'Alle'}).name;
  window.boardWeb = () => ws().web !== false;
  window.boardOn = () => shown;
  window.boardDraw = (now, dt) => live.forEach(x => x.draw && x.draw(now, dt));

  // Reiter „Übersicht“ vor den App-Tabs (renderApps entfernt alle .ai-tab -> boardTabs setzt ihn wieder ein)
  const tab = el('button', 'ai-tab bd-tab'); tab.type = 'button'; tab.title = 'Widgets dieses Arbeitsbereichs';
  tab.innerHTML = '<svg class="ico" viewBox="0 0 24 24"><path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/></svg><span>Übersicht</span>';
  tab.onclick = () => window.boardPick(true, true);
  window.boardTabs = () => { tab.classList.remove('leave'); head.insertBefore(tab, head.querySelector('.ai-tab') || $('ai-sp')); update(); };
  window.boardPick = (on, user) => { page = null; if (user) { sel[curGroup] = on; localStorage.setItem('aio-board', JSON.stringify(sel)); } update(); };
  window.boardPage = key => { page = key; update(); };
  $('btn-board').onclick = () => { editing = !editing; update(); };

  function update() {
    if (page && !pageApp()) page = null;                       // Seite gehört nicht (mehr) zum Arbeitsbereich
    const w = ws(), base = editing || !!page || !w.web || (w.w.length > 0 && sel[curGroup] !== false);
    offNow = !base && !!off;
    const c = cur(), on = base || offNow;
    document.querySelector('.ai').classList.toggle('no-web', !w.web);
    head.dataset.ws = curName() + ' · Widgets';
    // „Übersicht“: mit Web-Apps nur, wenn das Feld Widgets hat; ohne Web-Apps nur, wenn es Widget-Seiten zum Wechseln gibt
    tab.hidden = w.web ? !w.w.length : !aiTabs.some(t => t.classList.contains('wpg'));
    tab.classList.toggle('active', on && !page && !offNow);
    aiTabs.forEach(t => t.classList.toggle('active', page ? t.dataset.key === page : (!on || offNow) && aiSelected && t.dataset.key === aiKey));
    $('btn-board').classList.toggle('on', editing);
    box.hidden = !on;
    const s = curGroup + page + JSON.stringify(c) + editing + (offNow ? off.key : '');
    if (on && s !== sig) build(); else if (!on && shown) clear();
    shown = on; sig = on ? s : '';
    syncInds(); reportHole(); setTimeout(reportHole, 80);
  }

  function build() {
    clear();
    const c = cur();
    box.classList.toggle('editing', editing);
    c.w.forEach((x, i) => grid.append(cell(x, i)));
    if (!c.w.length) grid.append(el('p', 'bd-empty', editing ? 'Noch leer – oben Widgets hinzufügen.' : 'Keine Widgets – über ▦ oben rechts welche hinzufügen.'));
    drawBar();
  }
  function clear() { live.forEach(x => x.stop && x.stop()); live = []; away.forEach(back); away = []; grid.textContent = ''; }

  function cell(x, i) {
    const c = el('div', 'bd-cell bdk-' + x.t), h = el('div', 'bd-head'), names = el('div', 'p-names');
    const t = el('div', 'p-title', TYPES[x.t][0]), s = el('div', 'p-sub'), big = el('div', 'p-big'), body = el('div', 'bx-body bd-body');
    c.style.gridColumn = 'span ' + x.w; c.style.gridRow = 'span ' + x.h;
    names.append(t, s); h.append(el('span', 'g-dot'), names, big); c.append(h, body);
    const H = {sub: s, big, board: true, head: (title, sub, rgb) => { t.textContent = title; s.textContent = sub || ''; c.style.setProperty('--c', rgb); }};
    if (PANE_T.includes(x.t)) pane(x.t, body);
    else live.push((x.t === 'media' ? media(body, H) : bigRender(x.t, body, H)) || {});
    if (editing) h.append(tools(x, i));
    return c;
  }

  /* Seitenleisten-Bereich hierher holen; in der Seitenleiste steht solange ein Hinweis */
  function pane(t, body) {
    const p = $('pane-' + t), ph = el('div', 'pane pane-away' + (curPane === t ? ' on' : '')); ph.dataset.away = t;
    const b = el('button', 'btn ghost small', 'Zur Übersicht'); b.type = 'button'; b.onclick = () => window.boardPick(true, true);
    ph.append(el('p', '', '„' + TYPES[t][0] + '“ ist gerade im großen Bereich geöffnet.'), b);
    p.replaceWith(ph); body.append(p); body.classList.add('bd-pane'); p.classList.add('on', 'in-board');
    away.push([t, p, ph]);
    if (t === 'lyrics') setTimeout(layoutLyrics);
  }
  function back([t, p, ph]) { p.classList.remove('in-board'); ph.replaceWith(p); p.classList.toggle('on', curPane === t); if (t === 'lyrics') layoutLyrics(); }

  /* Musik: Spiegel des Players oben links (gleiche Knöpfe, gleiche Daten) */
  function media(body, H) {
    H.head('Musik', '', 'var(--accent)');
    const w = el('div', 'bd-media'), cv = el('div', 'bd-cover'), img = el('img'), info = el('div', 'bd-minfo');
    const ti = el('b'), ar = el('span'), seek = el('div', 'bd-seek'), fill = el('i'), tm = el('small'), ctl = el('div', 'controls bd-ctl');
    img.alt = ''; cv.append(el('div', 'cover-ph', '♪'), img); seek.append(fill);
    document.querySelectorAll('.card .controls [data-media]').forEach(src => { const b = src.cloneNode(true); b.removeAttribute('data-media'); b.onclick = () => src.click(); ctl.append(b); });
    info.append(ti, ar, seek, tm); w.append(cv, info, ctl); body.append(w);
    seek.onclick = e => { const r = seek.getBoundingClientRect(); if (base.dur) seekTo((e.clientX - r.left) / r.width * base.dur); };
    const upd = () => {
      const c = $('cover'), src = c.classList.contains('on') ? c.getAttribute('src') : null;
      if (img.getAttribute('src') !== src) { if (src) img.src = src; else img.removeAttribute('src'); }
      img.classList.toggle('on', !!src);
      ti.textContent = $('song-title').textContent; ar.textContent = $('song-artist').textContent;
      fill.style.width = $('p-fill').style.width; tm.textContent = $('p-pos').textContent + ' / ' + $('p-dur').textContent;
    };
    upd(); const id = setInterval(upd, 250);
    return {stop: () => clearInterval(id)};
  }

  /* ---------- Bearbeiten: hinzufügen, Größe, Reihenfolge, entfernen, Web an/aus ---------- */
  function tools(x, i) {
    const t = el('div', 'bd-tools'), c = cur();
    const b = (txt, title, fn, off) => { const k = el('button', 'ibtn', txt); k.type = 'button'; k.title = k.ariaLabel = title; k.disabled = !!off; k.onclick = fn; t.append(k); };
    b('‹', 'Nach vorne', () => { c.w.splice(i - 1, 0, c.w.splice(i, 1)[0]); save(); }, i === 0);
    b('›', 'Nach hinten', () => { c.w.splice(i + 1, 0, c.w.splice(i, 1)[0]); save(); }, i === c.w.length - 1);
    b('↔ ' + x.w, 'Breite (1–4 Spalten)', () => { x.w = x.w % 4 + 1; save(); });
    b('↕ ' + x.h, 'Höhe (1–3 Zeilen)', () => { x.h = x.h % 3 + 1; save(); });
    b('✕', 'Entfernen', () => { c.w.splice(i, 1); save(); });
    return t;
  }
  function drawBar() {
    bar.textContent = '';
    if (!editing) return;                                                       // offline: keine Leiste, nur der Hinweis unter dem Wetter
    const c = cur(), used = new Set(c.w.map(x => x.t));
    bar.append(el('b', '', 'Widgets in »' + curName() + '«:'));
    Object.entries(TYPES).filter(([k]) => !used.has(k)).forEach(([k, [n, w, h]]) => {
      const b = el('button', 'mchip', '＋ ' + n); b.type = 'button';
      b.onclick = () => { c.w.push({t: k, w, h}); save(); };
      bar.append(b);
    });
    const l = el('label', 'chk bd-web'), cb = el('input'); l.hidden = !!page; cb.type = 'checkbox'; cb.checked = c.web !== false;
    cb.onchange = () => { c.web = cb.checked; save(); postWorkspace(true); };
    l.append(cb, document.createTextNode(' Web-Apps in diesem Bereich'));
    const done = el('button', 'btn small', 'Fertig'); done.type = 'button'; done.onclick = () => { editing = false; update(); };
    bar.append(l, done);
  }
  let saving = 0;
  function save() {
    update();
    clearTimeout(saving);
    saving = setTimeout(async () => {
      const c = cur(), a = pageApp();
      if (a) { const cfg = BOOT.cfg && BOOT.cfg.apps.find(x => x.id === a.key); if (cfg) cfg.w = c.w; }   // Einstellungen sehen den neuen Stand
      await post('/api/board', a ? {app: a.key, w: c.w} : {group: curGroup, w: c.w, web: c.web});
      // neuer Seitenleisten-Bereich (z. B. To Do als angedockte Seite): Seite einmal neu laden, damit er eingerichtet wird
      if (c.w.some(x => PANE_T.includes(x.t) && !USED_PANES.has(x.t))) location.reload();
    }, 300);
  }
  window.boardTabs();
})();
