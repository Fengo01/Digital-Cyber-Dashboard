/* Widget-Feld im großen Bereich: je Arbeitsbereich (Gruppe oder „Alle“) eigene Widgets, Web-Apps dort optional.
   Gespeichert in settings.json „boards“ (settings.rs api_board). Seitenleisten-Bereiche (To Do, Notizen, Kalender, Lyrics)
   werden für die Zeit in das Feld verschoben – angedockte Seiten folgen ihrer Fläche (reportHole).
   Nutzt aus app.js/widgets.js: $, el, post, BOARDS, USED_PANES, curGroup, curPane, aiTabs, aiKey, aiSelected, syncInds,
   reportHole, postWorkspace, layoutLyrics, base, seekTo, bigRender, GROUPS. */
(() => {
  // Art -> [Name, Breite, Höhe] (Spalten von 4, Zeilen von 3)
  const TYPES = {clock: [tx('board.uhr'), 2, 2], cal: [tx('board.kalender'), 2, 2], todo: [tx('board.toDo'), 1, 2], notes: [tx('board.notizen'), 1, 2], agenda: [tx('board.termine'), 1, 2],
    timer: [tx('board.timerStoppuhr'), 1, 2], media: [tx('board.musik'), 2, 1], lyrics: [tx('board.lyrics'), 1, 2], weather: [tx('board.wetter'), 2, 2], graphs: [tx('board.leistung'), 2, 2], disks: [tx('board.laufwerke'), 2, 1]};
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
  const curName = () => { const a = pageApp(); return a ? a.name : offNow ? tx('board.offline', {name: off.name}) : gName(); };
  const icon = (tag, cls, name, text) => { const e = el(tag, cls); e.append(UI.icon(name)); if (text) e.append(el('span', '', text)); return e; };
  const gName = () => (GROUPS.find(g => g.id === curGroup) || {name: tx('board.alle')}).name;
  window.boardWeb = () => ws().web !== false;
  window.boardOn = () => shown;
  window.boardDraw = (now, dt) => live.forEach(x => x.draw && x.draw(now, dt));

  // Reiter „Übersicht“ vor den App-Tabs (renderApps entfernt alle .ai-tab -> boardTabs setzt ihn wieder ein)
  const tab = el('button', 'ai-tab bd-tab'); tab.type = 'button'; tab.title = tx('board.widgetsDiesesArbeitsbereichs');
  tab.innerHTML = '<svg class="ico" viewBox="0 0 24 24"><path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/></svg><span>' + tx('board.uebersicht') + '</span>';
  tab.onclick = () => window.boardPick(true, true);
  window.boardTabs = () => { tab.classList.remove('leave'); head.insertBefore(tab, head.querySelector('.ai-tab') || $('ai-sp')); update(); };
  window.boardPick = (on, user) => { page = null; if (user) { sel[curGroup] = on; localStorage.setItem('aio-board', JSON.stringify(sel)); } update(); };
  window.boardPage = key => { page = key; update(); };
  const edit = on => { editing = on; update(); };
  $('btn-board').onclick = () => edit(!editing);
  addEventListener('keydown', e => { if (e.key === 'Escape' && editing && !e.defaultPrevented && !UI.modals() && !UI.editable(e.target)) edit(false); });

  function update() {
    if (page && !pageApp()) page = null;                       // Seite gehört nicht (mehr) zum Arbeitsbereich
    const w = ws(), base = editing || !!page || !w.web || (w.w.length > 0 && sel[curGroup] !== false);
    offNow = !base && !!off;
    const c = cur(), on = base || offNow;
    document.querySelector('.ai').classList.toggle('no-web', !w.web);
    head.dataset.ws = tx('board.widgets', {wert: curName()});
    // „Übersicht“: mit Web-Apps nur, wenn das Feld Widgets hat; ohne Web-Apps nur, wenn es Widget-Seiten zum Wechseln gibt
    tab.hidden = w.web ? !w.w.length : !aiTabs.some(t => t.classList.contains('wpg'));
    tab.classList.toggle('active', on && !page && !offNow);
    aiTabs.forEach(t => t.classList.toggle('active', page ? t.dataset.key === page : (!on || offNow) && aiSelected && t.dataset.key === aiKey));
    $('btn-board').classList.toggle('on', editing); $('btn-board').setAttribute('aria-pressed', editing);
    box.hidden = !on;
    const s = curGroup + page + JSON.stringify(c) + editing + (offNow ? off.key : '');
    if (on && s !== sig) keep(build); else if (!on && shown) clear();
    shown = on; sig = on ? s : '';
    syncInds(); reportHole(); setTimeout(reportHole, 80);
  }

  function build() {
    clear();
    const c = cur();
    box.classList.toggle('editing', editing);
    c.w.forEach((x, i) => grid.append(cell(x, i)));
    if (!c.w.length) grid.append(invite());
    drawBar();
  }
  function invite() {
    const d = el('div', 'bd-empty'); d.append(UI.icon('widgets'), el('b', '', tx('board.hierPlatzWidgets')), el('p', '', editing ? tx('board.waehleObenAusWasHierSehen') : tx('board.uhrKalenderAufgabenMusikMehr', {wert: curName()})));
    if (!editing) { const b = icon('button', 'btn', 'plus', tx('board.widgetHinzufuegen')); b.type = 'button'; b.onclick = () => { edit(true); const f = bar.querySelector('.mchip'); if (f) f.focus(); }; d.append(b); }
    return d;
  }
  /* Neu aufbauen, ohne beim Anordnen per Tastatur den Fokus zu verlieren: gleiches Widget, gleicher Knopf */
  function keep(draw) {
    const a = document.activeElement, c = grid.contains(a) && a.closest('.bd-cell'), k = c && (c === a || a.dataset.b) ? c.dataset.k : null, b = k && a.dataset.b;
    const chip = a && bar.contains(a) && a.matches('.mchip') ? [...bar.querySelectorAll('.mchip')].indexOf(a) : -1;
    draw();
    const n = k && grid.querySelector('.bd-cell[data-k="' + k + '"]'), chips = bar.querySelectorAll('.mchip');
    const t = n ? (b && n.querySelector('[data-b="' + b + '"]:not(:disabled)')) || n : chip >= 0 ? chips[Math.min(chip, chips.length - 1)] || bar.querySelector('.btn') : null;
    if (t && !t.isSameNode(document.activeElement) && (t !== n || n.tabIndex >= 0)) t.focus({preventScroll: true});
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
    c.dataset.k = x.t; UI.ctx(c, () => cellMenu(x, c));
    if (editing) {
      h.append(tools(x, i));
      c.tabIndex = 0; c.setAttribute('role', 'group');
      c.setAttribute('aria-label', tx('board.platzBreitHochPfeiltasten', {t: TYPES[x.t][0], i: i + 1, w: cur().w.length, w2: x.w, h: x.h}));
      c.addEventListener('keydown', e => {
        if (e.target !== c || e.ctrlKey || e.altKey || e.metaKey) return;
        const s = e.shiftKey, act = {ArrowLeft: () => s ? size(x, -1, 0) : move(x, -1), ArrowRight: () => s ? size(x, 1, 0) : move(x, 1), ArrowUp: () => s ? size(x, 0, -1) : move(x, -1),
          ArrowDown: () => s ? size(x, 0, 1) : move(x, 1), Delete: () => remove(x)}[e.key];
        if (act) { e.preventDefault(); act(); }
      });
    }
    return c;
  }

  /* Seitenleisten-Bereich hierher holen; in der Seitenleiste steht solange ein Hinweis */
  function pane(t, body) {
    const p = $('pane-' + t), ph = el('div', 'pane pane-away' + (curPane === t ? ' on' : '')); ph.dataset.away = t;
    const b = el('button', 'btn ghost small', tx('board.uebersicht2')); b.type = 'button'; b.onclick = () => window.boardPick(true, true);
    ph.append(el('p', '', tx('board.geradeGrossenBereich', {t: TYPES[t][0]})), b);
    p.replaceWith(ph); body.append(p); body.classList.add('bd-pane'); p.classList.add('on', 'in-board');
    away.push([t, p, ph]);
    if (t === 'lyrics') setTimeout(layoutLyrics);
  }
  function back([t, p, ph]) { p.classList.remove('in-board'); ph.replaceWith(p); p.classList.toggle('on', curPane === t); if (t === 'lyrics') layoutLyrics(); }

  /* Musik: Spiegel des Players oben links (gleiche Knöpfe, gleiche Daten) */
  function media(body, H) {
    H.head(tx('board.musik'), '', 'var(--accent)');
    const w = el('div', 'bd-media'), cv = el('div', 'bd-cover'), img = el('img'), info = el('div', 'bd-minfo');
    const ti = el('b'), ar = el('span'), seek = el('div', 'bd-seek'), fill = el('i'), tm = el('small'), ctl = el('div', 'controls bd-ctl');
    img.alt = ''; { const ph = el('div', 'cover-ph'); ph.append(UI.icon('music')); cv.append(ph, img); } seek.append(fill);
    document.querySelectorAll('.card .controls [data-media]').forEach(src => { const b = src.cloneNode(true); b.removeAttribute('data-media'); b.onclick = () => src.click(); ctl.append(b); });
    seek.tabIndex = 0; seek.setAttribute('role', 'slider'); seek.setAttribute('aria-label', tx('board.position')); seek.setAttribute('aria-valuemin', 0);
    seek.onkeydown = e => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); seekTo(curPos() + (e.key === 'ArrowRight' ? 5 : -5)); } };
    info.append(ti, ar, seek, tm); w.append(cv, info, ctl); body.append(w);
    seek.onclick = e => { const r = seek.getBoundingClientRect(); if (base.dur) seekTo((e.clientX - r.left) / r.width * base.dur); };
    let bad = false; img.onerror = () => { bad = true; img.classList.remove('on'); };
    const upd = () => {
      const c = $('cover'), src = c.classList.contains('on') ? c.getAttribute('src') : null;
      if (img.getAttribute('src') !== src) { bad = false; if (src) img.src = src; else img.removeAttribute('src'); }
      img.classList.toggle('on', !!src && !bad);
      ti.textContent = $('song-title').textContent; ar.textContent = $('song-artist').textContent;
      fill.style.width = $('p-fill').style.width; tm.textContent = $('p-pos').textContent + ' / ' + $('p-dur').textContent;
      seek.setAttribute('aria-valuemax', Math.round(base.dur || 0)); seek.setAttribute('aria-valuenow', Math.round(Math.min(curPos(), base.dur || 0))); seek.setAttribute('aria-valuetext', tm.textContent);
    };
    upd(); const id = setInterval(upd, 250);
    return {stop: () => clearInterval(id)};
  }

  /* ---------- Bearbeiten: hinzufügen, Größe, Reihenfolge, entfernen, Web an/aus ---------- */
  function move(x, d) { const w = cur().w, i = w.indexOf(x), j = i + d; if (i < 0 || j < 0 || j >= w.length) return; w.splice(j, 0, w.splice(i, 1)[0]); save(); }
  function size(x, dw, dh) { const w = clampN(x.w + dw, 1, 4), h = clampN(x.h + dh, 1, 3); if (w === x.w && h === x.h) return; x.w = w; x.h = h; save(); }
  /* sofort weg und gespeichert; „Rückgängig“ (oder Strg+Z) setzt es an seinen Platz zurück, auch nach einem Wechsel des Bereichs */
  function remove(x) {
    const t = target(), w = cur().w, i = w.indexOf(x); if (i < 0) return;
    const had = grid.contains(document.activeElement);
    w.splice(i, 1); save();
    const n = editing && had && (grid.children[Math.min(i, w.length - 1)] || bar.querySelector('.mchip')); if (n && n.focus) n.focus({preventScroll: true});
    UI.undo(tx('board.entfernt', {t: TYPES[x.t][0]}), {id: 'board ' + x.t, run: async () => {}, back: () => {
      const b = boardOf(t); if (!b || b.w.some(y => y.t === x.t)) return;
      b.w.splice(Math.min(i, b.w.length), 0, x); save(t);
    }});
  }
  function tools(x, i) {
    const t = el('div', 'bd-tools'), n = cur().w.length;
    const b = (id, ico, txt, title, fn, off) => { const k = ico ? icon('button', 'ibtn', ico) : el('button', 'ibtn', txt); k.type = 'button'; k.dataset.b = id; k.title = k.ariaLabel = title; k.disabled = !!off; k.onclick = fn; t.append(k); };
    b('prev', 'left', '', tx('board.nachVorn'), () => move(x, -1), i === 0);
    b('next', 'right', '', tx('board.nachHinten'), () => move(x, 1), i === n - 1);
    b('w', '', 'B ' + x.w, tx('board.breite4SpaltenKlickenAendern', {w: x.w}), () => { x.w = x.w % 4 + 1; save(); });
    b('h', '', 'H ' + x.h, tx('board.hoehe3ZeilenKlickenAendern', {h: x.h}), () => { x.h = x.h % 3 + 1; save(); });
    b('del', 'x', '', tx('board.entfernen', {t: TYPES[x.t][0]}), () => remove(x));
    return t;
  }
  /* Rechtsklick auf ein Widget im Feld */
  function cellMenu(x, c) {
    const big = window.bigCan && bigCan(x.t) && {text: tx('board.grossOeffnen'), icon: 'external', act: () => openBig(x.t, c)};
    if (offNow) return [big];                                                   // Offline-Feld ist fest
    const w = cur().w, i = w.indexOf(x);
    return [big, big && '-',
      {text: tx('board.nachVorn'), icon: 'left', off: i <= 0, act: () => move(x, -1)}, {text: tx('board.nachHinten'), icon: 'right', off: i === w.length - 1, act: () => move(x, 1)},
      {text: tx('board.breiter'), icon: 'plus', off: x.w >= 4, act: () => size(x, 1, 0)}, {text: tx('board.schmaler'), icon: 'minus', off: x.w <= 1, act: () => size(x, -1, 0)},
      {text: tx('board.hoeher'), icon: 'plus', off: x.h >= 3, act: () => size(x, 0, 1)}, {text: tx('board.niedriger'), icon: 'minus', off: x.h <= 1, act: () => size(x, 0, -1)}, '-',
      {text: editing ? tx('board.anordnenBeenden') : tx('board.widgetsAnordnen'), icon: 'widgets', act: () => edit(!editing)},
      {text: tx('board.entfernen2'), icon: 'trash', danger: true, key: editing ? tx('board.entf') : '', act: () => remove(x)}];
  }
  function drawBar() {
    bar.textContent = '';
    if (!editing) return;                                                       // offline: keine Leiste, nur der Hinweis unter dem Wetter
    const c = cur(), used = new Set(c.w.map(x => x.t));
    bar.append(el('b', '', tx('board.widgets2', {wert: curName()})));
    Object.entries(TYPES).filter(([k]) => !used.has(k)).forEach(([k, [n, w, h]]) => {
      const b = icon('button', 'mchip', 'plus', n); b.type = 'button';
      b.onclick = () => { c.w.push({t: k, w, h}); save(); };
      bar.append(b);
    });
    const l = el('label', 'chk bd-web'), cb = el('input'); l.hidden = !!page; cb.type = 'checkbox'; cb.checked = c.web !== false;
    cb.onchange = () => { c.web = cb.checked; save(); postWorkspace(true); };
    l.append(cb, document.createTextNode(' ' + tx('board.webAppsDiesemBereich')));
    const done = el('button', 'btn small', tx('board.fertig')); done.type = 'button'; done.onclick = () => { edit(false); $('btn-board').focus({preventScroll: true}); };
    bar.append(l, done);
  }
  /* Ziel: Widget-Seite oder Feld eines Arbeitsbereichs. Ziel und Inhalt stehen sofort fest – ein Wechsel danach ändert nichts mehr */
  const target = () => { const a = pageApp(); return a ? {app: a.key} : {group: curGroup}; };
  const boardOf = t => { if (!t.app) return BOARDS[t.group]; const a = APPS.find(x => x.key === t.app); return a && a.widgets ? {w: a.widgets} : null; };
  let reloading = 0;
  function save(t) {
    t = t || target(); const c = boardOf(t); if (!c) return;
    update();
    const w = JSON.parse(JSON.stringify(c.w)), body = t.app ? {app: t.app, w} : {group: t.group, w, web: c.web !== false};
    if (t.app) { const cfg = BOOT.cfg && BOOT.cfg.apps.find(x => x.id === t.app); if (cfg) cfg.w = w; }   // Einstellungen sehen den neuen Stand
    UI.keep('/api/board', body, {key: 'board ' + (t.app || t.group), wait: 300, what: tx('board.widgets3')});
    // neuer Seitenleisten-Bereich (z. B. To Do als angedockte Seite): Seite einmal neu laden, damit er eingerichtet wird
    clearTimeout(reloading);
    if (w.some(x => PANE_T.includes(x.t) && !USED_PANES.has(x.t))) reloading = setTimeout(() => UI.save('/api/board', body).then(() => location.reload(), () => {}), 350);
  }
  window.boardTabs();
})();
