'use strict';
const EMBEDDED = BOOT.embedded, SET = BOOT.settings || {};
const AI_QT = EMBEDDED && !!BOOT.webApp;          // Apps werden im Dashboard-Fenster angedockt (aio-web.exe)
const $ = id => document.getElementById(id);
/* Akzentfarbe für Text: Farbton bleibt, Helligkeit wird so weit angehoben, dass der Kontrast zum dunklen Hintergrund >= 7:1 ist */
function lum(c) { const f = v => { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }; return .2126 * f(c[0]) + .7152 * f(c[1]) + .0722 * f(c[2]); }
function inkOf(c) {
  const r = c[0] / 255, g = c[1] / 255, b = c[2] / 255, mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0, l = (mx + mn) / 2, s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (d) h = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  if (s < .15) return inkOf([0, 210, 255]);              // graue/schwarz-weiße Cover haben keine Akzentfarbe -> Standard-Cyan
  s = Math.min(1, Math.max(s, .6));                     // blasse Cover-Farben bleiben als Akzent erkennbar
  const hsl = L => { const k = n => (n + 2 * h) % 12, a = s * Math.min(L, 1 - L), f = n => L - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)); return [f(0), f(8), f(4)].map(v => Math.round(v * 255)); };
  const bg = lum([6, 8, 12]);
  let L = Math.max(.58, Math.min(l, .8)), out = hsl(L);
  while ((lum(out) + .05) / (bg + .05) < 7 && L < .9) { L += .02; out = hsl(L); }
  return out;
}
function hexRgb(h) { return [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)).join(' '); }
function pulse(el, cls) { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); }
/* gleitender Markierer: wandert mit Überschwinger zum aktiven Tab */
function placeInd(ind, btn, instant) {
  if (!btn) { ind.style.opacity = 0; ind.dataset.placed = ''; return; }
  const first = instant || ind.dataset.placed !== '1';
  if (first) ind.style.transition = 'none';
  ind.style.opacity = 1;
  ind.style.width = btn.offsetWidth + 'px'; ind.style.height = btn.offsetHeight + 'px';
  ind.style.transform = 'translate(' + btn.offsetLeft + 'px,' + btn.offsetTop + 'px)';
  const b = btn.style.getPropertyValue('--b'); if (b) ind.style.setProperty('--b', b);
  if (ind.id === 'g-ind') { const g = btn.style.getPropertyValue('--g'); g ? ind.style.setProperty('--g', g) : ind.style.removeProperty('--g'); }
  if (first) { void ind.offsetWidth; ind.style.transition = ''; }
  ind.dataset.placed = '1';
}
let tabSeen = null;
function syncInds(instant) {
  const tabs = [...document.querySelectorAll('.ai-tab')].filter(t => !t.hidden), act = tabs.find(t => t.classList.contains('active'));
  tabs.forEach((t, i) => { t.setAttribute('role', 'tab'); t.setAttribute('aria-selected', String(t === act)); t.tabIndex = (act ? t === act : !i) ? 0 : -1; });
  if (act !== tabSeen) { tabSeen = act; if (act) tabReveal(act, instant); }
  placeInd($('seg-ind'), document.querySelector('.seg .tab.active'), instant);
  placeInd($('ai-ind'), document.querySelector('.ai-tab.active'), instant);
  placeInd($('g-ind'), $('ai-groups').hidden ? null : document.querySelector('.gchip.on'), instant);
}
/* App-Leiste: passen nicht alle Tabs hinein, rollt sie seitlich (Mausrad, weiche Ränder); der aktive Tab bleibt sichtbar */
const tabBar = document.querySelector('.ai-head');
function tabReveal(t, instant) {
  const pad = 40, l = t.offsetLeft - pad, r = t.offsetLeft + t.offsetWidth + pad - tabBar.clientWidth, x = tabBar.scrollLeft;
  const to = l < x ? l : r > x ? r : x;
  if (to !== x) tabBar.scrollTo({left: to, behavior: instant || M.off ? 'auto' : 'smooth'});
}
function tabEdges() {
  const x = tabBar.scrollLeft, max = tabBar.scrollWidth - tabBar.clientWidth;
  tabBar.classList.toggle('more-l', x > 2); tabBar.classList.toggle('more-r', x < max - 2);
}
tabBar.addEventListener('scroll', tabEdges, {passive: true});
tabBar.addEventListener('wheel', e => {
  if (tabBar.scrollWidth <= tabBar.clientWidth + 2 || e.ctrlKey) return;
  e.preventDefault(); tabBar.scrollLeft += (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * (e.deltaMode === 1 ? 33 : 1);
}, {passive: false});
UI.arrows(tabBar, '.ai-tab', {focusOnly: true});
tabBar.addEventListener('dragover', e => {                                       // Tab an den Rand ziehen rollt weiter
  if (!tabDrag) return; const r = tabBar.getBoundingClientRect();
  if (e.clientX < r.left + 44) tabBar.scrollLeft -= 14; else if (e.clientX > r.right - 44) tabBar.scrollLeft += 14;
});
/* ---------------- Darstellung (Einstellungen → Uhr & Wetter / Darstellung) ---------------- */
let LOOK = BOOT.look || {clock: {}, weather: {}, graphs: {}, ui: {}};
let LYRIC_LEAD = 0.25;       // Lyrics-Zeile etwas früher hervorheben (Sekunden)
const fontStack = f => tx('app.segoeUiVariableSegoeUiSystem', {zusatz: f ? '"' + f.replace(/["\\]/g, '') + '",' : ''});
function applyLook(L) {
  LOOK = L;
  const c = L.clock || {}, u = L.ui || {}, w = L.weather || {}, g = L.graphs || {}, root = document.documentElement, ck = $('clock');
  ck.className = 'clock ck-' + (c.style || 'accent') + (c.glow === false ? ' ck-noglow' : '') + (c.blink ? ' ck-blink' : '');
  ck.style.fontFamily = c.font ? fontStack(c.font) : '';
  ck.style.fontWeight = c.weight || 800; ck.style.fontStyle = c.italic ? 'italic' : '';
  ck.style.letterSpacing = (c.spacing != null ? c.spacing : -0.02) + 'em';
  ck.style.setProperty('--cks', c.size || 1);
  ck.style.setProperty('--ck', hexRgb(c.color || '#00d2ff')); ck.style.setProperty('--ck2', hexRgb(c.color2 || '#a855f7'));
  $('c-s').hidden = c.secs === false;
  $('date').hidden = c.date === false && c.weekday === false && c.kw === false;
  $('weather').hidden = w.show === false;
  if (w.city) $('w-city').textContent = w.city;
  document.body.style.fontFamily = u.font ? fontStack(u.font) : '';
  root.style.setProperty('--radius', (u.radius || 16) + 'px');
  const a = u.glass != null ? u.glass : .8;
  root.style.setProperty('--card', `linear-gradient(180deg,rgba(22,27,40,${a}),rgba(13,17,27,${Math.max(.2, a - .04)}))`);
  document.body.classList.toggle('no-bganim', u.bgAnim === false);
  document.body.classList.toggle('no-motion', u.motion === false);
  if (window.M && M.setSpeed) { M.setSpeed(u.speed || 1); M.laufNeu(); }
  document.body.classList.toggle('no-player', u.player === false);
  LYRIC_LEAD = u.lyricsLead != null ? u.lyricsLead : .25;
  if (u.accent === 'fixed') { const rgb = hexRgb(u.accentColor || '#00d2ff').split(' ').map(Number); root.style.setProperty('--cover', rgb.join(' ')); root.style.setProperty('--ink', inkOf(rgb).join(' ')); }
  else if (window.lastCoverRgb) { root.style.setProperty('--cover', lastCoverRgb.join(' ')); root.style.setProperty('--ink', inkOf(lastCoverRgb).join(' ')); }
  else { root.style.removeProperty('--cover'); root.style.removeProperty('--ink'); }
  try { Object.values(graphs).forEach(gr => { gr.smooth = g.smooth !== false; gr.fill = g.fill !== false; }); } catch (e) {}   // Graphen gibt es beim ersten Aufruf noch nicht
  clockFmt = null; lastHm = '';
  if (window.buildWidgets) window.buildWidgets();             // Widget-Plätze (widgets.js) – setzt WCOUNT
  applyLayout();
  if (window.reportHole) setTimeout(reportHole, 30);          // Lage der Apps kann sich geändert haben
}

function post(url, body) {
  return fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body || {})}).catch(() => {});
}
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
const clampN = (v, a, b) => Math.max(a, Math.min(b, v));
/* Abfrage-Schleife: wartet das Ende der letzten Abfrage ab und pausiert, solange das Fenster nicht sichtbar ist */
function every(fn, ms) {
  const run = async () => { if (!document.hidden) { try { await fn(); } catch (e) {} } setTimeout(run, ms); };
  run();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) fn().catch(() => {}); });
}
/* Einstellungen liegen auf der Festplatte (nicht im Browser): überleben Port-Wechsel und Neustarts */
function saveSetting(k, v) {
  UI.keep('/api/settings', {[k]: v}, {merge: true, wait: 300});
}

/* ---------------- Layout: feste Anordnung (Einstellungen → Layout & Widgets), Größen per Drag & Drop ----------------
   Seitenleiste links oder rechts; Widget-Bereich unten, oben, als Spalte links/rechts oder aus. */
const LAY_DEF = {leftW: 420, bottomH: 190, heroH: 0, colW: 320, g: [1, 1, 1, 1]};
const LAY = Object.assign({}, LAY_DEF, SET.layout || {});
let layDrag = false, WCOUNT = 4;                                // WCOUNT: belegte Widget-Plätze (widgets.js)
function layoutOf() {
  const l = LOOK.layout || {};
  return {side: l.side === 'right' ? 'right' : 'left', w: ['top', 'left', 'right', 'off'].includes(l.widgets) ? l.widgets : 'bottom'};
}
function applyLayout() {
  const {side, w} = layoutOf(), body = document.body, shell = document.querySelector('.shell'), left = document.querySelector('.left');
  const bot = $('bottom'), sp = $('sp-bottom'), col = w === 'left' || w === 'right', off = w === 'off', first = w === 'top' || w === 'left';
  const bh = clampN(LAY.bottomH, 110, Math.max(110, Math.round(innerHeight * .55)));
  const cw = clampN(LAY.colW || 320, 200, Math.max(200, Math.round(innerWidth * .4)));
  const lw = clampN(LAY.leftW, 300, Math.max(300, innerWidth - 24 - 12 - 340 - (col ? cw + 12 : 0)));
  body.classList.toggle('no-graphs', off); body.classList.toggle('w-col', col);
  body.dataset.wpos = w; body.dataset.side = side;
  if (off) { body.style.gridTemplateRows = 'minmax(0,1fr)'; body.style.gridTemplateColumns = 'minmax(0,1fr)'; }
  else if (col) { body.style.gridTemplateRows = 'minmax(0,1fr)'; body.style.gridTemplateColumns = w === 'left' ? cw + 'px 12px minmax(0,1fr)' : 'minmax(0,1fr) 12px ' + cw + 'px'; }
  else { body.style.gridTemplateColumns = 'minmax(0,1fr)'; body.style.gridTemplateRows = w === 'top' ? bh + 'px 12px minmax(0,1fr)' : 'minmax(0,1fr) 12px ' + bh + 'px'; }
  bot.style.order = first ? 0 : 2; sp.style.order = 1; shell.style.order = first ? 2 : 0;
  sp.classList.toggle('v', col); sp.classList.toggle('h', !col);
  shell.style.gridTemplateColumns = side === 'right' ? 'minmax(0,1fr) 12px ' + lw + 'px' : lw + 'px 12px minmax(0,1fr)';
  left.style.order = side === 'right' ? 2 : 0; $('sp-left').style.order = 1; document.querySelector('.shell > .ai').style.order = side === 'right' ? 0 : 2;
  left.style.gridTemplateRows = (LAY.heroH ? LAY.heroH + 'px' : 'auto') + ' 12px minmax(0,1fr)';
  const tracks = LAY.g.slice(0, Math.max(1, WCOUNT)).map(x => 'minmax(0,' + x + 'fr)').join(' 12px ');
  if (col) { bot.style.gridTemplateColumns = 'minmax(0,1fr)'; bot.style.gridTemplateRows = tracks; }
  else { bot.style.gridTemplateRows = 'minmax(0,1fr)'; bot.style.gridTemplateColumns = tracks; }
  bot.querySelectorAll(':scope > .split').forEach(s => { s.classList.toggle('h', col); s.classList.toggle('v', !col); });
  document.documentElement.style.setProperty('--lw', lw + 'px');
}
function splitter(id, move, reset) {
  const h = $(id);
  h.addEventListener('pointerdown', e => {
    e.preventDefault(); h.setPointerCapture(e.pointerId);
    h.classList.add('drag'); document.body.classList.add('resizing'); layDrag = true; reportHole();
  });
  h.addEventListener('pointermove', e => { if (layDrag && h.hasPointerCapture(e.pointerId)) { move(e); applyLayout(); padLyrics(); } });
  const end = () => {
    if (!layDrag) return;
    layDrag = false; h.classList.remove('drag'); document.body.classList.remove('resizing');
    saveSetting('layout', LAY); reportHole(); padLyrics();
  };
  h.addEventListener('pointerup', end); h.addEventListener('pointercancel', end);
  h.addEventListener('dblclick', () => { reset(); applyLayout(); saveSetting('layout', LAY); padLyrics(); reportHole(); });
}
splitter('sp-left', e => {
  const r = document.querySelector('.shell').getBoundingClientRect();
  LAY.leftW = clampN(layoutOf().side === 'right' ? r.right - e.clientX - 6 : e.clientX - r.left - 6, 300, r.width - 12 - 340);
}, () => { LAY.leftW = LAY_DEF.leftW; });
splitter('sp-bottom', e => {
  const w = layoutOf().w;
  if (w === 'left' || w === 'right') LAY.colW = clampN(w === 'left' ? e.clientX - 18 : innerWidth - e.clientX - 18, 200, Math.round(innerWidth * .4));
  else LAY.bottomH = clampN(w === 'top' ? e.clientY - 18 : innerHeight - e.clientY - 18, 110, Math.round(innerHeight * .55));
}, () => { LAY.bottomH = LAY_DEF.bottomH; LAY.colW = LAY_DEF.colW; });
splitter('sp-hero', e => {
  const r = document.querySelector('.left').getBoundingClientRect();
  LAY.heroH = clampN(e.clientY - r.top - 6, 180, Math.max(180, r.height - 12 - 160));
}, () => { LAY.heroH = 0; });
/* Trenner zwischen den Widgets (werden von widgets.js angelegt): waagerecht oder senkrecht je nach Lage */
function slotSplitter(id, i) {
  splitter(id, e => {
    const r = $('bottom').getBoundingClientRect(), n = Math.max(2, WCOUNT), col = document.body.classList.contains('w-col');
    const g = LAY.g.slice(0, n), tot = g.reduce((a, b) => a + b, 0), len = (col ? r.height : r.width) - (n - 1) * 12, pxfr = len / tot;
    let start = (col ? r.top : r.left) + i * 12;
    for (let k = 0; k < i; k++) start += g[k] * pxfr;
    const S = LAY.g[i] + LAY.g[i + 1], gi = clampN(((col ? e.clientY : e.clientX) - start - 6) / pxfr, .4, S - .4);
    LAY.g[i] = gi; LAY.g[i + 1] = S - gi;
  }, () => { LAY.g = [1, 1, 1, 1]; });
}
addEventListener('resize', applyLayout);
applyLayout();

/* ---------------- Uhr: HH:MM gross, Sekunden klein; springt exakt auf die volle Sekunde ----------------
   Zeitzone, 12/24 h, Datumsformat usw. aus LOOK.clock; die Formatierer werden nur nach einer Änderung neu gebaut. */
const p2 = n => String(n).padStart(2, '0');
function isoWeek(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())), day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  return Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7);
}
const tzOk = tz => { if (!tz) return false; try { new Intl.DateTimeFormat(LOCALE, {timeZone: tz}); return true; } catch (e) { return false; } };
let lastHm = '', clockFmt = null;
function makeClockFmt() {
  const c = LOOK.clock || {}, tz = tzOk(c.tz) ? c.tz : undefined, tz2 = tzOk(c.tz2) ? c.tz2 : null;
  const dm = {long: {day: 'numeric', month: 'long', year: 'numeric'}, short: {day: 'numeric', month: 'short', year: 'numeric'},
              numeric: {day: '2-digit', month: '2-digit', year: 'numeric'}}[c.dateFmt] || {day: 'numeric', month: 'long', year: 'numeric'};
  return {
    c, tz2,
    parts: new Intl.DateTimeFormat('en-US', {timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric'}),
    wd: new Intl.DateTimeFormat(LOCALE, {timeZone: tz, weekday: c.dateFmt === 'long' ? 'long' : 'short'}),
    dm: new Intl.DateTimeFormat(LOCALE, Object.assign({timeZone: tz}, dm)),
    t2: tz2 ? new Intl.DateTimeFormat(LOCALE, {timeZone: tz2, hour: c.h12 ? 'numeric' : '2-digit', minute: '2-digit', hour12: !!c.h12, weekday: 'short'}) : null,
  };
}
/* Uhrzeit-Teile in der gewählten Zeitzone */
function zoneParts(f, d) {
  const o = {}; f.parts.formatToParts(d).forEach(p => { o[p.type] = +p.value; });
  return o;
}
function tick() {
  const n = new Date();
  if (!clockFmt) clockFmt = makeClockFmt();
  const F = clockFmt, c = F.c, z = zoneParts(F, n);
  let h = z.hour % 24, ap = '';
  if (c.h12) { ap = h < 12 ? 'AM' : 'PM'; h = h % 12 || 12; }
  const hs = c.h12 ? String(h) : p2(h), hm = hs + ':' + p2(z.minute) + ap;
  $('c-s').textContent = p2(z.second);
  if (hm !== lastHm) {
    lastHm = hm; $('c-h').textContent = hs; $('c-m').textContent = p2(z.minute);
    $('c-ap').hidden = !c.h12; $('c-ap').textContent = ap;
    const local = new Date(z.year, z.month - 1, z.day);
    $('d-wd').textContent = c.weekday === false ? '' : F.wd.format(n);
    $('d-wd').hidden = c.weekday === false;
    const bits = []; if (c.date !== false) bits.push(F.dm.format(n)); if (c.kw !== false) bits.push(tx('app.kw', {n: isoWeek(local)}));
    $('d-rest').textContent = bits.join('  ·  ');
    $('tz2').hidden = !F.t2;
    if (F.t2) $('tz2').textContent = (c.tz2Label || c.tz2.split('/').pop().replace(/_/g, ' ')) + '  ' + F.t2.format(n);
  }
  setTimeout(tick, 1000 - n.getMilliseconds() + 5);
}
applyLook(LOOK);
tick();

/* ---------------- Linke Tabs ---------------- */
/* Bereiche aus den Einstellungen (Linker Bereich): Reihenfolge und welche es gibt */
const SIDE = BOOT.side || {panes: ['todo', 'lyrics'], notes: {}, cal: {}};
const PANE_NAMES = {todo: tx('app.toDo'), notes: tx('app.notizen'), cal: tx('app.kalender'), lyrics: tx('app.lyrics')};
/* Uhr-Reiter: frei kombinierbar aus Uhr, Timer, Stoppuhr, Wecker (side.clocks) – je einer mit eigenem Bereich */
const PART_NAMES = {clock: tx('app.uhr'), timer: tx('app.timer'), watch: tx('app.stoppuhr'), alarm: tx('app.wecker')};
const clockName = c => c.name || (c.parts.length === 4 ? tx('app.uhr') : c.parts.map(p => PART_NAMES[p]).join(' & ').replace(/ & (?=.* & )/g, ', '));
const CLOCKS = SIDE.clocks || [];
/* Widget-Felder im großen Bereich (board.js); Seitenleisten-Bereiche darin gelten als benutzt */
const BOARDS = BOOT.boards || {};
const USED_PANES = new Set([...(SIDE.panes || []), ...Object.values(BOARDS).flatMap(b => (b.w || []).map(x => x.t))]);
CLOCKS.forEach(c => {
  PANE_NAMES[c.id] = clockName(c);
  const p = el('div', 'pane'); p.id = 'pane-' + c.id; p.append(el('div', 'ckp'));
  $('pane-lyrics').before(p);
});
const PANES = (SIDE.panes || []).filter(p => PANE_NAMES[p]);
if (!PANES.length) PANES.push('todo');
/* Neu-laden-Knopf je Bereich: eigene Oberflächen setzen hier ihre Funktion (todo.js, side.js), angedockte Seiten laden hart neu */
const PANE_RELOAD = {todo: () => post('/api/ui/reload/todo'), notes: () => post('/api/ui/reload/notes'), cal: () => post('/api/ui/reload/cal')};
PANES.forEach(p => {
  const b = el('button', 'tab', PANE_NAMES[p]); b.type = 'button'; b.dataset.pane = p; b.setAttribute('role', 'tab');
  b.onclick = () => switchLeft(p);
  $('seg').insertBefore(b, $('todo-reload'));
});
document.querySelector('.tabs-card').classList.toggle('one-pane', PANES.length === 1);
$('seg').setAttribute('role', 'tablist'); $('seg').setAttribute('aria-label', tx('app.seitenleiste')); UI.arrows($('seg'), '.tab');
let curPane = null;
function switchLeft(name) {
  if (!PANES.includes(name)) name = PANES[0];
  document.querySelectorAll('.seg .tab').forEach(b => { const on = b.dataset.pane === name; b.classList.toggle('active', on); b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; });
  document.querySelectorAll('.tabs-card>.pane').forEach(p => p.classList.toggle('on', p.id === 'pane-' + name || p.dataset.away === name));
  $('todo-reload').hidden = !PANE_RELOAD[name];
  $('todo-reload').title = $('todo-reload').ariaLabel = tx('app.neuLaden', {name: PANE_NAMES[name]});
  const pl = document.querySelector(`.tabs-card>[data-away="${name}"]`) || $('pane-' + name);   // im großen Bereich: Hinweis
  pl.classList.remove('fx-r'); void pl.offsetWidth;
  // angedockte Seiten (To Do, Notizen, Kalender als Webseite) gleiten von selbst herein; würde der Bereich hier per CSS
  // verschoben, würde ihre Lage mitten in der Bewegung gemessen -> Fenster saß danach leicht versetzt
  const docked = [...pl.querySelectorAll('.hole')].some(h => h.offsetParent !== null);
  if (curPane && curPane !== name && !docked) pl.classList.add('fx-r');
  curPane = name;
  if (name === 'lyrics') { layoutLyrics(); LY.snap = true; }
  syncInds();
  saveSetting('leftPane', name);
  reportHole(); setTimeout(reportHole, 450);   // nach Ende jeder Einblendung sicher die endgültige Lage melden
}
$('todo-reload').onclick = () => { const f = PANE_RELOAD[curPane]; if (f) f(); };
document.querySelectorAll('[data-open]').forEach(b => b.onclick = () => post('/api/open/' + b.dataset.open));

/* ---------------- KI-Tabs ---------------- */
const APPS = BOOT.apps || [];
let aiKey = APPS.some(a => a.key === SET.aiKey) ? SET.aiKey : (APPS[0] ? APPS[0].key : 'claude');
let aiTabs = [], aiSelected = false, lastDock = null;
const GROUPS = (BOOT.cfg && BOOT.cfg.groups) || [];
let curGroup = (SET.group === 'all' || GROUPS.some(g => g.id === SET.group)) ? SET.group : 'all';
/* Reihenfolge innerhalb einer Gruppe: gespeicherte Liste zuerst, der Rest in der allgemeinen Reihenfolge */
function groupSort(order, arr, idOf) {
  if (!order || !order.length) return arr.slice();
  const pos = new Map(order.map((k, i) => [k, i]));
  return arr.map((a, i) => [a, i, pos.has(idOf(a)) ? pos.get(idOf(a)) : 1e6]).sort((x, y) => x[2] - y[2] || x[1] - y[1]).map(x => x[0]);
}
const inGroup = a => curGroup === 'all' || (a.groups || []).includes(curGroup);
/* Gehört die gewählte App zum gezeigten Arbeitsbereich? Sonst (leerer Bereich, letzte App entfernt oder ausgeblendet) bleibt ihre Fläche weg */
const aiHere = () => APPS.some(a => a.key === aiKey && inGroup(a));
const strHash = t => [...t].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36);
/* Symbol einer App: Farbpunkt, Favicon der Seite oder hochgeladenes Logo (schlägt etwas fehl, bleibt der Punkt) */
function iconEl(a, key) {
  let src = '';
  if (a.icon === 'favicon') src = '/api/icon/' + encodeURIComponent(key) + '?v=' + strHash(a.url);
  else if (a.icon && a.icon.startsWith('data:')) src = a.icon;
  if (!src) return el('i');
  const im = el('img', 'aicon'); im.alt = ''; im.draggable = false; im.src = src;
  im.onerror = () => { if (a.icon === 'favicon') iconFail = true; im.replaceWith(el('i')); };
  return im;
}
/* Tabs, Starter-Kacheln und Gruppen-Auswahl aus der Liste der Apps aufbauen */
function renderApps(smooth) {
  const head = document.querySelector('.ai-head'), sp = $('ai-sp'), tiles = $('tiles'), gbar = $('ai-groups');
  head.querySelectorAll('.ai-tab').forEach(b => b.remove()); tiles.textContent = ''; gbar.querySelectorAll('.gchip').forEach(c => c.remove());
  const used = GROUPS;                                                          // auch Bereiche ohne Apps (nur Widgets oder noch leer)
  if (curGroup !== 'all' && !used.some(g => g.id === curGroup)) curGroup = 'all';
  gbar.hidden = used.length === 0;
  if (used.length) [{id: 'all', name: tx('app.alle')}, ...used].forEach(g => {
    const c = el('button', 'gchip' + (g.id === curGroup ? ' on' : ''), g.name); c.type = 'button'; c.dataset.gid = g.id; c.setAttribute('aria-pressed', String(g.id === curGroup));
    UI.ctx(c, () => groupMenu(g));
    if (g.color) c.style.setProperty('--g', hexRgb(g.color));
    c.onclick = () => setGroup(g.id); gbar.append(c);
  });
  const cg = GROUPS.find(g => g.id === curGroup);
  const shown = cg ? groupSort(cg.order, APPS.filter(inGroup), a => a.key) : APPS.filter(inGroup);
  shown.forEach((a, i) => {
    const b = el('button', 'ai-tab enter' + (a.desktop ? ' desk' : '') + (a.widgets ? ' wpg' : '')); b.style.animationDelay = (i * 0.045) + 's'; b.dataset.key = a.key; b.style.setProperty('--b', a.color);
    b.type = 'button'; b.title = a.name + (a.desktop ? ' – ' + tx('app.oeffnetDesktopApp', {desktop: a.desktop}) : a.widgets ? ' – ' + tx('app.widgetSeite') : a.url ? '\n' + a.url : '');
    UI.ctx(b, () => appMenu(a));
    b.append(iconEl(a, a.key), el('span', '', a.name)); head.insertBefore(b, sp);
    const t = el('button', 'tile'); t.type = 'button'; t.dataset.key = a.key; UI.ctx(t, () => appMenu(a)); t.style.setProperty('--b', a.color); t.style.animationDelay = (i * 0.07) + 's';
    let host = a.widgets ? tx('app.widgets') : a.url; try { host = new URL(a.url).hostname.replace(/^www\./, ''); } catch (e) {}
    t.append(iconEl(a, a.key), el('b', '', a.name), el('span', '', host)); tiles.append(t);
  });
  if (!shown.length) {
    const b = el('button', 'btn ghost small', cg ? tx('app.appsAuswaehlen') : tx('app.appHinzufuegen')), p = el('p', 'tiles-none', cg ? tx('app.liegenNochKeineApps', {name: cg.name}) : tx('app.nochKeineApps'));
    b.type = 'button'; b.onclick = () => cg ? editGroup(cg.id) : openSettings(true, 'apps'); p.append(b); tiles.append(p);
  }
  aiTabs = [...head.querySelectorAll('.ai-tab')];
  aiTabs.forEach(t => { t.onclick = () => selectAi(t.dataset.key, true); t.classList.toggle('active', aiSelected && t.dataset.key === aiKey); });
  tiles.querySelectorAll('.tile').forEach(t => t.onclick = () => selectAi(t.dataset.key, true));
  aiTabs.forEach(t => {                                                         // Reihenfolge per Ziehen (gilt für die gewählte Gruppe)
    t.draggable = true;
    t.ondragstart = e => { tabDrag = t.dataset.key; t.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', tabDrag); };
    t.ondragend = () => { tabDrag = null; aiTabs.forEach(x => x.classList.remove('dragging', 'drop-before', 'drop-after')); };
    t.ondragover = e => {
      if (!tabDrag || tabDrag === t.dataset.key) return;
      e.preventDefault(); const r = t.getBoundingClientRect(), after = e.clientX > r.left + r.width / 2;
      t.classList.toggle('drop-after', after); t.classList.toggle('drop-before', !after);
    };
    t.ondragleave = () => t.classList.remove('drop-before', 'drop-after');
    t.ondrop = e => {
      if (!tabDrag || tabDrag === t.dataset.key) return;
      e.preventDefault(); const r = t.getBoundingClientRect(), after = e.clientX > r.left + r.width / 2;
      const keys = aiTabs.map(x => x.dataset.key).filter(k => k !== tabDrag), at = keys.indexOf(t.dataset.key) + (after ? 1 : 0);
      keys.splice(at, 0, tabDrag); tabDrag = null; applyOrder(keys);
    };
  });
  $('btn-reload').hidden = $('btn-pop').hidden = !AI_QT || !aiHere();
  if (aiSelected) deskShow(aiHere() ? APPS.find(a => a.key === aiKey) : null);
  if (lastDock && window.onAiDock) window.onAiDock(lastDock);
  if (window.boardTabs) boardTabs();                                            // Reiter „Übersicht“ + Widget-Feld (board.js)
  syncInds(!smooth); tabEdges();
}
UI.arrows($('ai-groups'), '.gchip', {focusOnly: true});
let grpTimer = 0, tabDrag = null;
/* ---------- Rechtsklick: App (Tab, Start-Kachel), Arbeitsbereich, Musik, Uhr ---------- */
function editApp(key) { openSettings(true, 'apps'); hlApp(key); }
function editGroup(id) { openSettings(true, 'groups'); hlRow(document.querySelector(`#set-groups [data-k="${id}"]`)); }
/* Neu laden / Lösen wirkt auf die gezeigte App: andere erst zeigen und warten, bis das Programm sie als gezeigt und fertig meldet
   (onAiDock). Wer vorher woanders hinklickt, bricht damit ab; nach 15 s auch. */
let dockWait = null;
function onApp(key, url) {
  dockWait = null;
  if (key === aiKey && aiSelected && !(window.boardOn && boardOn())) { post(url); return; }
  selectAi(key, true); dockWait = {key, url, until: Date.now() + 15000};
}
function dockReady(st) {
  const w = dockWait; if (!w) return;
  if (w.key !== aiKey || !aiSelected || Date.now() > w.until || (st.undocked || []).includes(w.key)) { dockWait = null; return; }
  if (st.current !== w.key || st.loading === w.key || (st.queue || []).includes(w.key) || ![...(st.docked || []), ...(st.foreign || [])].includes(w.key)) return;
  dockWait = null; post(w.url);
}
/* Kleine Änderung an einer App ohne Einstellungen: sofort sichtbar, gespeichert im Hintergrund, mit Rückgängig */
function quickApp(text, change) {
  const cfg = BOOT.cfg, old = {apps: APPS.map(a => [a, a.groups]), cfg: cfg.apps.map(a => [a, a.groups, a.hidden])};
  const store = () => { renderApps(true); UI.keep('/api/apps', {apps: cfg.apps, groups: cfg.groups, profiles: cfg.profiles || [], logos: cfg.logos || [], autostart: BOOT.autostart !== false}, {what: tx('app.apps')}); };
  change(); store();
  UI.note(text, {act: tx('app.rueckgaengig'), icon: 'eyeoff', fn: () => {
    const diff = old.cfg.filter(([a, g, h]) => a.groups !== g || a.hidden !== h).map(([a, g, h]) => ({id: a.id, now: JSON.stringify([a.groups, !!a.hidden]), g, h}));
    APPS.splice(0, APPS.length, ...old.apps.map(([a, g]) => { a.groups = g; return a; })); old.cfg.forEach(([a, g, h]) => { a.groups = g; a.hidden = h; }); store();
    if (!setOpen || !draft) return;                        // offener Entwurf zieht mit (samt Vergleichsstand), sofern dort nichts anderes gewählt wurde
    const base0 = JSON.parse(apps0), back = list => diff.forEach(d => {
      const a = list.find(x => x.id === d.id); if (a && JSON.stringify([a.groups, !!a.hidden]) === d.now) { a.groups = d.g && d.g.slice(); a.hidden = d.h; }
    });
    back(draft.apps); back(base0.apps); apps0 = JSON.stringify(base0); drawSettings(); setMark();
  }});
}
function appMenu(a) {
  const web = AI_QT && !a.desktop && !a.widgets, c = BOOT.cfg && BOOT.cfg.apps.find(x => x.id === a.key), g = GROUPS.find(x => x.id === curGroup);
  const next = () => { const f = APPS.find(x => x !== a && inGroup(x)); if (a.key === aiKey && aiSelected && f) selectAi(f.key); };
  return [{text: tx('app.oeffnen'), icon: 'app', act: () => selectAi(a.key, true)},
    web && {text: tx('app.neuLaden2'), icon: 'reload', act: () => onApp(a.key, '/api/ui/reload')},
    AI_QT && !a.widgets && (!a.desktop || a.embed) && {text: tx('app.eigenemFenster'), icon: 'external', act: () => onApp(a.key, '/api/ui/undock')},
    web && {text: tx('app.grossenFensterAnmelden'), icon: 'user', act: () => signIn(a.key)},
    c && '-', c && {text: tx('app.bearbeiten'), icon: 'edit', act: () => editApp(a.key)},
    c && g && {text: tx('app.ausEntfernen', {name: g.name}), icon: 'minus', act: () => { next(); quickApp(tx('app.ausEntfernt', {name: a.name, name2: g.name}), () => { a.groups = (a.groups || []).filter(x => x !== g.id); c.groups = (c.groups || []).filter(x => x !== g.id); }); }},
    c && {text: tx('app.ausblenden'), icon: 'eyeoff', act: () => { next(); quickApp(tx('app.ausgeblendet', {name: a.name}), () => { APPS.splice(APPS.indexOf(a), 1); c.hidden = true; }); }}];
}
const groupMenu = g => [g.id !== curGroup && {text: tx('app.oeffnen'), icon: 'folder', act: () => setGroup(g.id)}, {text: tx('app.bearbeiten'), icon: 'edit', act: () => editGroup(g.id)}, {text: tx('app.neuerArbeitsbereich'), icon: 'plus', act: () => { openSettings(true, 'groups'); $('set-gname').focus(); }}];
UI.ctx(document.querySelector('.player'), () => {
  const t = $('song-title').textContent, ar = $('song-artist').textContent, has = $('cover').classList.contains('on') || base.dur > 0;
  return [window.openBig && {text: tx('app.grossOeffnen'), icon: 'music', act: () => openBig('media', document.querySelector('.cover-wrap'))},
    {text: tx('app.titelKopieren'), icon: 'copy', off: !has, act: async () => { try { await navigator.clipboard.writeText([ar, t].filter(Boolean).join(' – ')); UI.note(tx('app.titelKopiert'), {ms: 2000}); } catch (e) { UI.note(tx('app.kopierenNichtMoeglich'), {err: true}); } }}];
});
UI.ctx($('clock').parentElement, () => [window.openBig && {text: tx('app.grossOeffnen'), icon: 'clock', act: () => openBig('clock', $('clock').parentElement)}, {text: tx('app.uhrEinstellen'), icon: 'settings', act: () => openSettings(true, 'clock')}]);

/* Neue Reihenfolge der gezeigten Tabs übernehmen (Gruppe: nur dort; "Alle": allgemeine Reihenfolge) und speichern */
function slotReorder(arr, idOf, keys) {
  const set = new Set(keys), slots = [], by = new Map(arr.map(a => [idOf(a), a]));
  arr.forEach((a, i) => { if (set.has(idOf(a))) slots.push(i); });
  slots.forEach((s, j) => { arr[s] = by.get(keys[j]); });
}
function applyOrder(keys) {
  if (curGroup === 'all') {
    slotReorder(APPS, a => a.key, keys);
    if (BOOT.cfg) slotReorder(BOOT.cfg.apps, a => a.id, keys);
  } else { const g = GROUPS.find(x => x.id === curGroup); if (g) g.order = keys.slice(); }
  renderApps(true);
  UI.keep('/api/order', {group: curGroup, keys: keys}, {key: 'order:' + curGroup, what: tx('app.reihenfolgeApps')});
}
function setGroup(id) {
  if (id === curGroup) return;
  curGroup = id; saveSetting('group', id);
  document.querySelectorAll('.gchip').forEach(c => { if (c.dataset.gid) { c.classList.toggle('on', c.dataset.gid === id); c.setAttribute('aria-pressed', String(c.dataset.gid === id)); } });   // Markierer gleitet sofort zur neuen Gruppe
  syncInds();
  const old = [...document.querySelectorAll('.ai-tab')]; old.forEach(t => t.classList.add('leave'));   // alte Tabs blenden aus, neue ein
  clearTimeout(grpTimer);
  grpTimer = setTimeout(() => {
    renderApps(true);
    postWorkspace(true);                                                       // Apps des Bereichs vorladen (nur „Beim Start laden“, außer „alle“ eingestellt)
    const first = APPS.find(inGroup);
    if (!boardWeb()) return;                                                     // Bereich ohne Web-Apps: nur Widgets
    if (first && first.key !== aiKey && !APPS.some(a => a.key === aiKey && inGroup(a))) selectAi(first.key);
    wsStart();
  }, old.length ? 150 : 0);
}
/* Arbeitsbereich (Gruppe) an Qt melden: dessen Apps bleiben wach und werden (preload) zuerst geladen */
function postWorkspace(preload) {
  if (AI_QT) post('/api/ui/workspace', {keys: window.boardWeb && !boardWeb() ? [] : APPS.filter(a => inGroup(a) && !a.widgets).map(a => a.key), preload: !!preload});
}
/* Ladeanzeige beim Wechsel des Arbeitsbereichs: die App-Fenster bleiben verborgen, bis alle Seiten des Bereichs
   geladen sind (oder 25 s vergangen / "Schon jetzt zeigen"). Danach erscheinen sie ohne Flackern. */
let wsOpen = false, wsKeys = [], wsTimer = 0, wsAt = 0, wsDone = 0;
function wsStart() {
  if (!AI_QT || NET === false || (window.boardOn && boardOn())) { if (wsOpen) wsEnd(); return; }   // Widgets im Vordergrund / offline: Apps laden still
  // nur auf Apps warten, die jetzt wirklich laden: vorgeladene („Beim Start laden“ bzw. alle) und die gezeigte –
  // der Rest lädt erst beim ersten Klick. Desktop-Apps laden nicht im Dashboard.
  wsKeys = APPS.filter(a => inGroup(a) && !a.desktop && !a.widgets && (BOOT.preloadAll || a.start === true || a.key === aiKey)).map(a => a.key);
  const loaded = (lastDock && lastDock.loaded) || [];
  if (!wsKeys.length || wsKeys.every(k => loaded.includes(k))) { if (wsOpen) wsEnd(); return; }  // alles da: nur gleiten
  const g = GROUPS.find(x => x.id === curGroup), box = $('ws-load'), list = $('ws-list');
  $('ws-title').textContent = tx('app.wirdGeladen', {zusatz: g ? '»' + g.name + '«' : tx('app.alleApps')});
  list.textContent = '';
  wsKeys.forEach((k, i) => {
    const a = APPS.find(x => x.key === k), li = el('li');
    li.dataset.key = k; li.style.setProperty('--b', a.color); li.style.animationDelay = (i * 0.05) + 's';
    li.append(iconEl(a, k), el('span', '', a.name), el('em'));
    list.append(li);
  });
  const c = (APPS.find(a => a.key === aiKey) || {}).color;
  if (c) box.style.setProperty('--wc', hexRgb(c));
  box.classList.remove('out'); box.hidden = false;
  wsOpen = true; wsAt = performance.now();
  reportHole();
  clearTimeout(wsTimer); wsTimer = setTimeout(wsEnd, 25000);
  wsUpdate(lastDock);
}
function wsUpdate(st) {
  if (!wsOpen || !st) return;
  const loaded = st.loaded || [], docked = st.docked || [];
  let n = 0;
  $('ws-list').querySelectorAll('li').forEach(li => {
    const k = li.dataset.key, ok = loaded.includes(k);
    n += ok;
    li.classList.toggle('ok', ok);
    li.classList.toggle('busy', !ok && (docked.includes(k) || st.loading === k));
  });
  $('ws-bar').style.width = (100 * n / wsKeys.length).toFixed(1) + '%';
  if (n === wsKeys.length) {                                                   // alle da: kurz zeigen, dann weg
    clearTimeout(wsDone);
    wsDone = setTimeout(wsEnd, Math.max(350, 1100 - (performance.now() - wsAt)));
  }
}
function wsEnd() {
  if (!wsOpen) return;
  wsOpen = false; clearTimeout(wsTimer); clearTimeout(wsDone);
  const box = $('ws-load');
  box.classList.add('out');
  setTimeout(() => { if (!wsOpen) box.hidden = true; }, 420);
  reportHole();
}
$('ws-skip').onclick = wsEnd;
/* Desktop-App statt Web-Ansicht: Platzhalter im App-Bereich, Klick (vom Nutzer) startet die App bzw. holt sie nach vorne */
function deskShow(a, user) {
  const box = $('ai-desk');
  box.hidden = !a || !a.desktop;
  $('ai-launcher').classList.toggle('gone', !box.hidden);
  if (box.hidden) return;
  box.style.setProperty('--b', a.color);
  $('desk-ico').replaceChildren(iconEl(a, a.key));
  $('desk-name').textContent = a.name;
  box._und = false; $('desk-hint').hidden = false;
  if (a.embed) {                       // im Dashboard eingebettet: Fenster sucht/hängt das Backend ein (Tab-Klick → /api/ui/ai)
    $('desk-open').textContent = tx('app.insDashboardHolen');
    $('desk-open').onclick = () => post('/api/ui/ai/' + encodeURIComponent(a.key));
    deskState(lastDock);
    return;
  }
  $('desk-prog').textContent = tx('app.laeuftDesktopApp', {desktop: a.desktop});
  $('desk-open').textContent = tx('app.oeffnenNachVorneHolen');
  $('desk-open').onclick = () => post('/api/system/desktop/' + encodeURIComponent(a.key) + '/open');
  if (user) post('/api/system/desktop/' + encodeURIComponent(a.key) + '/open');
}
/* Text der Fläche unter einer eingebetteten Desktop-App (sichtbar, solange ihr Fenster nicht darüber liegt) */
function deskState(st) {
  const a = APPS.find(x => x.key === aiKey); st = st || {};
  if (!a || !a.desktop || !a.embed || $('ai-desk').hidden) return;
  const has = k => (st[k] || []).includes(a.key);
  $('desk-prog').textContent = has('grabbing') ? tx('app.wirdInsDashboardGeholt')
    : has('failed') ? tx('app.fensterNichtGefundenLaesst')
    : has('foreign') ? tx('app.laeuftDashboardKnopfEigenes')
    : tx('app.laeuftGeradeNichtDashboard', {desktop: a.desktop});
}
/* Gezeigte App läuft als eigenes Fenster (gelöst über ⧉): Hinweis mit „Zurück ins Dashboard“ statt leerer Fläche */
function undockShow(und, current) {
  const box = $('ai-desk'), a = APPS.find(x => x.key === aiKey);
  if (!a || a.desktop) return;                                   // Desktop-Apps zeigt deskShow
  const on = und.includes(aiKey) && current !== aiKey && aiHere();
  if (on) {
    box.hidden = false; box._und = true;
    box.style.setProperty('--b', a.color);
    $('desk-ico').replaceChildren(iconEl(a, a.key));
    $('desk-name').textContent = a.name;
    $('desk-prog').textContent = tx('app.laeuftGeradeEigenesFenster');
    $('desk-open').textContent = tx('app.zurueckInsDashboardHolen'); $('desk-hint').hidden = true;
    $('desk-open').onclick = () => selectAi(a.key, true);
  } else if (box._und) { box.hidden = true; box._und = false; }
}
function selectAi(key, user) {
  aiKey = key;
  deskShow(APPS.find(x => x.key === key), user);
  { const l = $('ai-load'), a = APPS.find(x => x.key === key);                  // kurzer Lichtstreifen in der App-Farbe beim Wechsel
    if (a) l.style.setProperty('--lc', a.color); l.classList.remove('flash'); void l.offsetWidth; l.classList.add('flash'); }
  if (AI_QT) {
    aiSelected = true; $('btn-reload').hidden = $('btn-pop').hidden = false;
    aiTabs.forEach(t => t.classList.toggle('active', t.dataset.key === key));
    syncInds();
    saveSetting('aiKey', key);
    post('/api/ui/ai/' + key);
  } else post('/api/open/' + key);
  const wp = APPS.find(x => x.key === key && x.widgets);                        // Widget-Seite: im großen Bereich zeigen
  if (wp && window.boardPage) boardPage(key);
  else if (window.boardPick) boardPick(false, user);                           // App gewählt: Widget-Feld weg
  offUpdate();
}
renderApps();
$('ai-load').addEventListener('animationend', e => { if (e.animationName === 'sweep') e.currentTarget.classList.remove('flash'); });
$('btn-reload').onclick = () => { if (EMBEDDED) post('/api/ui/reload'); };
$('btn-pop').onclick = () => post(AI_QT ? '/api/ui/undock' : '/api/open/' + aiKey);
function toggleFs() {
  if (EMBEDDED) post('/api/ui/fullscreen');
  else if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen().catch(() => {});
}
$('btn-fs').onclick = toggleFs;
window.onFs = on => { document.body.classList.toggle('is-fs', !!on); $('btn-fs').title = on ? tx('app.vollbildBeendenF11') : tx('app.vollbildF11'); $('btn-fs').setAttribute('aria-label', on ? tx('app.vollbildBeenden') : tx('app.vollbild')); };
document.addEventListener('fullscreenchange', () => window.onFs(!!document.fullscreenElement));
document.addEventListener('keydown', e => { if (e.key === 'F11') { e.preventDefault(); toggleFs(); } });

/* Position der echten Browser-Ansichten (Qt legt sie über diese Flächen) */
let holeRaf = 0, holeZero = false, diagOpen = false, diagTimer = 0, setOpen = false, holeSeq = 0, pmOpen = false, extOpen = false, bxOpen = false;
const HOLE_SID = Math.random().toString(36).slice(2, 10);     // pro Seitenaufruf: alte Meldungen eines frueheren Ladens zaehlen nicht
window.aioRelayout = () => { holeZero = false; reportHole(); }; // von Qt nach Vollbild-/Fensterwechsel aufgerufen
function reportHole() {
  if (!EMBEDDED) return;
  cancelAnimationFrame(holeRaf);
  holeRaf = requestAnimationFrame(() => {
    const zero = layDrag || diagOpen || setOpen || pmOpen || extOpen || wsOpen || bxOpen || window.SETUP_OPEN || window.UPD_OPEN || window.PAL_OPEN || window.ASK_OPEN;   // App-Fenster liegen sonst über dem Overlay
    if (zero && holeZero) return;
    holeZero = zero;
    // offene Aufklapp-Fenster (Lautstärke, Verbindung): darunterliegende App-Fläche kurz ausblenden, sonst liegt die Seite darüber
    const pops = [...document.querySelectorAll('.tpop:not([hidden])')].map(p => p.getBoundingClientRect());
    const covered = r => pops.some(p => p.left < r.right && p.right > r.left && p.top < r.bottom && p.bottom > r.top);
    [['ai', 'ai-hole'], ['todo', 'todo-hole'], ['notes', 'notes-hole'], ['cal', 'cal-hole']].filter(([n]) => n !== 'ai' || AI_QT).forEach(([name, id]) => {
      const e = $(id), r = e.getBoundingClientRect(), vis = e.offsetParent !== null && !zero && !covered(r) && !(name === 'ai' && (!aiHere() || (window.boardOn && boardOn())))
        && !(name !== 'ai' && lastDock && (lastDock.offline || []).includes(name));       // Fehlerseite ohne Netz: Hinweis statt Seite
      post('/api/ui/hole', {name: name, x: r.left, y: r.top, w: vis ? r.width : 0, h: vis ? r.height : 0, seq: ++holeSeq, sid: HOLE_SID});
    });
  });
}
$('ai-launcher').hidden = false;                              // Starter-Kacheln, bis die App angedockt ist
$('launcher-note').textContent = AI_QT
  ? tx('app.appWirdHierDashboard')
  : tx('app.oeffnetEigenesFensterSchon');
if (EMBEDDED) {
  const ro = new ResizeObserver(reportHole);
  if (AI_QT) ro.observe($('ai-hole'));
  ['todo-hole', 'notes-hole', 'cal-hole'].forEach(id => ro.observe($(id)));
  addEventListener('resize', reportHole);
  reportHole(); setTimeout(reportHole, 400); setTimeout(reportHole, 1500);
  postWorkspace(!!BOOT.autostart);
  if (!aiHere()) aiKey = (APPS.find(inGroup) || {key: aiKey}).key;
  if (aiHere() && AI_QT && BOOT.autostart) selectAi(aiKey);
} else {
  $('todo-fallback').hidden = false;
}
$('todo-wait').hidden = !AI_QT;

/* Einstellungen: Apps bearbeiten, sortieren, Farben, Gruppen, Autostart, Profil (Browser-Fenster liegen über der Seite -> werden dafür kurz ausgeblendet) */
const PALETTE = ['#00d2ff', '#38bdf8', '#60a5fa', '#7c3aed', '#a78bfa', '#e879f9', '#ff5d8f', '#f43f5e',
                 '#ff7a45', '#ffb020', '#facc15', '#a3e635', '#19c37d', '#2dd4bf', '#94a3b8', '#ffffff'];
let draft = null, popApp = null, popBtn = null, dragRef = null, setView = 'all', setProf = '*';   // setProf: '*' alle, '' Standard, sonst Profilname
const rid = (p, n) => p + Array.from({length: n}, () => '0123456789abcdef'[Math.random() * 16 | 0]).join('');
const rmBtn = (title, fn) => { const b = el('button', 'ibtn'); b.type = 'button'; b.title = b.ariaLabel = title; b.append(UI.icon('x')); b.onclick = fn; return b; };
const normUrl = u => { u = u.trim(); return u && !/^[a-z]+:\/\//i.test(u) ? 'https://' + u : u; };

/* Einstellungsfenster: links die Bereiche, rechts die Seite. Gespeichert wird alles zusammen mit „Speichern“. */
let setPage = 'apps';
function showSetPage(page, focus) {
  if (!document.querySelector(`.setpage[data-page="${page}"]`)) page = 'apps';
  setPage = page; closePop(); ddClose(); findClear();
  if (setOpen && window.sideLists) sideLists();                    // Apps und Profile aus dem Entwurf in die Auswahlen
  if (setOpen && window.tdApps) tdApps(true);
  $('set').classList.toggle('peek', ['look', 'layout', 'clock'].includes(page));      // Vorschau dahinter sichtbar
  document.querySelectorAll('#set-nav [data-page]').forEach(b => {
    const on = b.dataset.page === page;
    b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1;
    if (on && focus) b.focus();
  });
  document.querySelectorAll('.setpage').forEach(s => { const on = s.dataset.page === page; s.hidden = !on; if (on) s.scrollTop = 0; });
}
document.querySelectorAll('#set-nav [data-page]').forEach(b => { b.onclick = () => showSetPage(b.dataset.page); });
$('set-nav').addEventListener('keydown', e => {                 // Pfeiltasten wie in einer Registerkarten-Leiste
  const tabs = [...document.querySelectorAll('#set-nav [data-page]')], i = tabs.findIndex(b => b.dataset.page === setPage);
  const j = {ArrowDown: i + 1, ArrowRight: i + 1, ArrowUp: i - 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1}[e.key];
  if (j === undefined) return;
  e.preventDefault(); showSetPage(tabs[(j + tabs.length) % tabs.length].dataset.page, true);
});
function openSettings(on, page) {
  if (on && setOpen) { if (page) showSetPage(page); return; }     // schon offen: Entwurf behalten
  setOpen = on; closePop(); ddClose(); wcOpen(false);
  if (on) { M.stay($('set')); $('set').hidden = false; document.querySelectorAll('.tpop:not([hidden])').forEach(tpopClose); }
  if (on) {
    const cfg = BOOT.cfg || {apps: [], groups: []};
    draft = {apps: cfg.apps.map(a => Object.assign({}, a)), groups: cfg.groups.map(g => Object.assign({}, g, g.order && {order: g.order.slice()})),
             profiles: (cfg.profiles || []).map(p => Object.assign({}, p)), logos: (cfg.logos || []).map(l => Object.assign({}, l)),
             boards: JSON.parse(JSON.stringify(BOARDS))};
    draft.apps.forEach(a => { if (a.icon && a.icon.startsWith('data:') && !draft.logos.some(l => l.data === a.icon)) draft.logos.push({data: a.icon, host: hostOf(a.url)}); });
    setView = 'all'; setProf = '*'; $('set-auto').checked = BOOT.autostart !== false; $('set-msg').textContent = '';
    $('set-nav-ext').hidden = !BOOT.webApp; extFill();
    drawSettings();
    if (window.tdFillSettings) window.tdFillSettings();   // Seite "To Do" (todo.js)
    if (window.sideFill) window.sideFill();               // Bereiche, Notizen, Kalender, Uhr, Darstellung (side.js)
    if (window.sysFill) window.sysFill();                 // Start & Verhalten, Daten & Speicher, Desktop-Apps (system.js)
    showSetPage(page || setPage);
    addType(addT); naLoad();
    ADD_FORMS.forEach(([, i]) => { $(i).value = ''; }); $('set-name').value = ''; $('sys-lang').value = LANG.code; ddRefresh($('sys-lang'));
    apps0 = JSON.stringify(appsBody()); ext0 = extSig(); setMark();
  } else if (window.sideRevert) window.sideRevert();      // Vorschau der Darstellung zurücknehmen (nicht gespeichert)
  if (on) reportHole(); else M.leave($('set'), () => { $('set').hidden = true; reportHole(); });
}
/* ---------- Suche über alle Seiten der Einstellungen (Wertung wie in der Befehlspalette: PAL.rank) ---------- */
const FIND_KW = {look: [tx('app.theme'), tx('app.farbe'), tx('app.design'), tx('app.aussehen')], layout: [tx('app.anordnung'), tx('app.kacheln'), tx('app.graphen')], clock: [tx('app.zeit'), tx('app.datum'), tx('app.ort'), tx('app.temperatur')], data: [tx('app.backup'), tx('app.export'), tx('app.import'), tx('app.cookies'), tx('app.wiederherstellen'), tx('app.geloescht')],
  perf: ['RAM', tx('app.schlafen')], general: [tx('app.sprache'), 'Language', tx('app.autostart'), tx('app.shortcuts'), tx('app.hotkeys'), tx('app.update'), tx('app.version')], ext: [tx('app.plugins'), tx('app.addOns')], groups: [tx('app.gruppen'), tx('app.workspaces')], profiles: [tx('app.konto'), tx('app.login')], apps: [tx('app.tabs'), tx('app.websites')]};
/* steckt im Menü einer App-Zeile, also nirgends als Beschriftung */
const FIND_APPS = [[tx('app.logoSymbolApp'), [tx('app.icon'), tx('app.favicon'), tx('app.bild')]], [tx('app.farbeApp'), []], [tx('app.anmeldeProfilApp'), [tx('app.konto'), tx('app.login')]], [tx('app.appBeimStartLaden'), [tx('app.vorladen'), tx('app.autostart')]], [tx('app.appAusblenden'), [tx('app.unsichtbar'), tx('app.entfernen')]], [tx('app.appDuplizieren'), [tx('app.kopieren')]], [tx('app.appDesktopAppOeffnen'), [tx('app.programm'), tx('app.oeffnen2')]]];
let finds = null, findCur = 0;
function findIndex() {
  const out = [], seen = new Set();
  document.querySelectorAll('#set-nav [data-page]').forEach(nav => {
    if (nav.hidden) return;
    const page = nav.dataset.page, sec = document.querySelector(`.setpage[data-page="${page}"]`), name = nav.textContent.trim(); let part = '';
    const add = (e, t, text, kw) => {
      t = (t || '').replace(/\s+/g, ' ').trim(); const k = page + '|' + t.toLowerCase();
      if (t.length < 2 || seen.has(k)) return; seen.add(k); out.push({t, page, name, part: part === t ? '' : part, text: (text || '').replace(/\s+/g, ' ').trim(), kw: kw || [], el: e});
    };
    add(sec, name, '', FIND_KW[page]);
    sec.querySelectorAll('h3,label,.dact,.btn,.perf-pre,.theme,.lay-pre,.keys dd,.set-row.app,.sethint').forEach(e => {
      const h = e.closest('[hidden]'); if (h && h !== sec) return;
      if (e.matches('h3')) { part = e.textContent.trim(); const n = e.nextElementSibling; add(e, part, n && n.matches('.sethint') ? n.textContent : ''); }
      else if (e.matches('.dact')) add(e, e.querySelector('b').textContent, e.querySelector('small').textContent);
      else if (e.querySelector('b + small')) { const s = e.querySelector('b + small'); add(e, s.previousElementSibling.textContent, s.textContent); }
      else if (e.matches('.set-row.app')) add(e, e.querySelector('input').value, (e.querySelector('input + input') || {}).value);
      else if (e.matches('.sethint')) { if (e.previousElementSibling && !e.previousElementSibling.matches('h3')) add(e, e.textContent.slice(0, 70) + (e.textContent.length > 70 ? '…' : ''), e.textContent); }
      else if (!e.closest('.dact,.set-row,.addrow,.bk-row,.bk-foot') || e.matches('.set-row label')) add(e, e.textContent, e.title);
    });
    if (page === 'apps') { part = tx('app.jeAppMenue'); FIND_APPS.forEach(([t, kw]) => add($('set-list'), t, '', kw)); }
  });
  return out;
}
function findDraw() {
  const q = $('set-q').value.trim(), box = $('set-hits'); $('set-qx').hidden = !q; $('set-q').setAttribute('aria-expanded', String(!!q));
  if (!q) { findClear(); return; }
  finds = finds || findIndex(); findCur = 0; box.textContent = ''; box.hidden = false; box.scrollTop = 0; closePop(); ddClose();
  document.querySelector('.setpages').classList.add('finding');
  const hits = PAL.rank(q, finds).slice(0, 40);
  if (!hits.length) { box.append(el('p', 'sethint', tx('app.nichtsGefunden', {q}))); return; }
  hits.forEach((r, i) => {
    const x = r.it, b = el('button', 'hit' + (i ? '' : ' on')), w = el('span', 'hit-w', x.el.matches('.setpage') ? tx('app.seite') : x.name + (x.part ? ' › ' + x.part : ''));
    b.type = 'button'; b.id = 'hit-' + i; b.tabIndex = -1; b.setAttribute('role', 'option'); b.setAttribute('aria-selected', String(!i));
    b.append(w, el('b', '', x.t)); if (x.text && x.text !== x.t) b.append(el('small', '', x.text));
    b.onclick = () => findGo(x); b.onmousemove = () => findSel(i); box.append(b);
  });
  $('set-q').setAttribute('aria-activedescendant', 'hit-0');
}
function findSel(i, show) {
  const all = [...document.querySelectorAll('#set-hits .hit')]; if (!all.length) return;
  findCur = (i + all.length) % all.length;
  all.forEach((b, j) => { b.classList.toggle('on', j === findCur); b.setAttribute('aria-selected', String(j === findCur)); });
  $('set-q').setAttribute('aria-activedescendant', 'hit-' + findCur); if (show) all[findCur].scrollIntoView({block: 'nearest'});
}
function findClear(focus) {
  finds = null; $('set-q').value = ''; $('set-qx').hidden = true; $('set-hits').hidden = true; $('set-hits').textContent = '';
  $('set-q').setAttribute('aria-expanded', 'false'); $('set-q').removeAttribute('aria-activedescendant');
  document.querySelector('.setpages').classList.remove('finding'); if (focus) $('set-q').focus();
}
/* zur Einstellung springen, Zeile kurz hervorheben, Bedienelement fokussieren */
function findGo(x) {
  showSetPage(x.page); if (!x.el.isConnected || x.el.matches('.setpage')) { document.querySelector('#set-nav .on').focus(); return; }
  const row = x.el.closest('.optrow,.chk,.dact,.prov,.set-row') || x.el, c = row.querySelector('.ddbtn,input:not([type=hidden]),button') || (row.matches('button') ? row : null);
  hlRow(row); row.scrollIntoView({block: 'center'}); if (c && c.offsetParent) c.focus({preventScroll: true});
}
$('set-q').oninput = findDraw;
$('set-qx').onclick = () => findClear(true);
$('set-q').onkeydown = e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); findSel(findCur + (e.key === 'ArrowDown' ? 1 : -1), true); }
  else if (e.key === 'Enter') { e.preventDefault(); const b = document.querySelectorAll('#set-hits .hit')[findCur]; if (b) b.click(); }
};
/* Beschriftungen ohne Ziel: gelten für das erste Feld ihrer Zeile */
document.querySelectorAll('#set .optrow>label:not([for])').forEach(l => { const f = l.parentElement.querySelector('select,input'); if (f && f.id) l.htmlFor = f.id; });

LANG.list.forEach(l => { const o = el('option', '', l.name); o.value = l.code; o.lang = l.code; $('sys-lang').append(o); });

/* ---------- Ungespeichertes: Vergleich mit dem Stand beim Öffnen (nach dem Füllen gemerkt) ---------- */
/* Eingabezeilen zum Hinzufügen: Ausgefülltes nimmt „Speichern“ mit [Formular, Pflichtfeld, Seite] */
const ADD_FORMS = [['set-add', 'set-url', 'apps'], ['wp-add', 'wp-name', 'apps'], ['set-padd', 'set-pname', 'profiles'], ['set-gadd', 'set-gname', 'groups'], ['set-ics-add', 'set-ics-url', 'cal']];
const pending = ([, i]) => !!($(i).value.trim() || (i === 'set-url' && $('set-name').value.trim()));
let needReload = false, asking = false;
function setDirty() {
  if (!setOpen || !draft) return false;
  return JSON.stringify(appsBody()) !== apps0 || boardsChanged().length > 0 || ADD_FORMS.some(pending)
    || !!(window.tdDirty && tdDirty()) || !!(window.sideDirty && sideDirty()) || !!(window.sysDirty && sysDirty()) || $('sys-lang').value !== LANG.code;
}
let markT = 0;
/* „Speichern“ zeigt, ob es etwas zu speichern gibt */
function setMark() {
  clearTimeout(markT);
  markT = setTimeout(() => { if (setOpen) document.querySelectorAll('#set :is(.mchip,.gchip:not(.padd),.lay-pre,.perf-pre,.theme,.sw)').forEach(b => b.setAttribute('aria-pressed', String(b.classList.contains('on'))));
    if (setOpen && !saving) { const d = setDirty(); $('set-save').classList.toggle('dirty', d); $('set-state').hidden = !d; } }, 90);
}
window.setMark = setMark;
['input', 'change', 'click', 'keyup', 'drop'].forEach(t => document.addEventListener(t, () => { if (setOpen) setMark(); }, true));
/* Schließen über Esc, ✕, Abbrechen, Hintergrund: fragt bei Änderungen nach. true = ist zu */
async function closeSettings() {
  if (!setOpen) return true;
  if (saving || asking) return false;
  if (setDirty()) {
    asking = true;
    const ok = await UI.confirm(tx('app.aenderungenSindNochNicht'), {title: tx('app.aenderungenVerwerfen'), ok: tx('app.verwerfen'), no: tx('app.weiterBearbeiten'), danger: true});
    asking = false; if (!ok) return false;
  }
  if (needReload) { saveGraphs(); location.reload(); return false; }   // ein Teil war schon gespeichert: Seite zeigt sonst den alten Stand
  openSettings(false); return true;
}
/* Hintergrund schließt nur, wenn Drücken UND Loslassen darauf lagen (Text markieren und außerhalb loslassen schließt nichts) */
function bgClose(box, fn) {
  let down = false, up = false;
  box.addEventListener('pointerdown', e => { down = e.target === box && !popApp && !ddMenu; up = false; }, true);
  box.addEventListener('pointerup', e => { up = e.target === box; }, true);
  box.addEventListener('click', e => { if (e.target === box && down && up) fn(); down = up = false; });
}
/* Zeilen per Ziehen am Griff umsortieren (auch per Pfeiltasten am Griff) */
function sortable(row, handle, arr, i, tag, redraw, listId) {
  handle.onmousedown = () => { row.draggable = true; };
  handle.onmouseup = () => { row.draggable = false; };
  row.ondragstart = e => { dragRef = {i: i, tag: tag}; row.classList.add('drag'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', tag); };
  row.ondragend = () => { row.draggable = false; dragRef = null; redraw(); };
  const side = e => { const r = row.getBoundingClientRect(); return e.clientY > r.top + r.height / 2; };
  row.ondragover = e => {
    if (!dragRef || dragRef.tag !== tag) return;
    e.preventDefault(); const a = side(e);
    row.classList.toggle('drop-after', a); row.classList.toggle('drop-before', !a);
  };
  row.ondragleave = () => row.classList.remove('drop-before', 'drop-after');
  row.ondrop = e => {
    if (!dragRef || dragRef.tag !== tag) return;
    e.preventDefault();
    let to = i + (side(e) ? 1 : 0); const from = dragRef.i; dragRef = null;
    const it = arr.splice(from, 1)[0]; if (from < to) to--; arr.splice(to, 0, it); redraw();
  };
  handle.onkeydown = e => {
    const d = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
    if (!d || i + d < 0 || i + d >= arr.length) return;
    e.preventDefault(); const it = arr.splice(i, 1)[0]; arr.splice(i + d, 0, it); redraw();
    const h = $(listId).children[i + d]; if (h) h.querySelector('.handle').focus();
  };
}
function handleBtn() { const h = el('button', 'handle', '⠿'); h.type = 'button'; h.title = tx('app.ziehenSortierenPfeiltasten'); return h; }
function drawSettings() {
  const gl = $('set-groups'); gl.textContent = '';
  const again = () => UI.keepFocus(gl, drawSettings);
  const wsLine = (id, row, color) => {                 // zweite Zeile: Web-Apps an/aus + Widgets im großen Bereich
    const b = draft.boards[id] || (draft.boards[id] = {w: [], web: true}), line = el('div', 'mchips ws-line');
    if (color) line.style.setProperty('--g', hexRgb(color));
    const web = draft.apps.filter(a => a.mode !== 'widgets'), n = id === 'all' ? web.length : web.filter(a => (a.groups || []).includes(id)).length;
    const l = el('label', 'chk'), cb = el('input'); cb.type = 'checkbox'; cb.checked = b.web !== false;
    cb.onchange = () => { b.web = cb.checked; };
    l.append(cb, document.createTextNode(' ' + tx('app.webApps', {n})));
    line.append(l, el('small', '', tx('app.widgets2')));
    Object.entries(window.BOARD_TYPES || {}).forEach(([k, [name, w, h]]) => {
      const on = b.w.some(x => x.t === k), c = el('button', 'mchip' + (on ? ' on' : ''), name); c.type = 'button';
      c.onclick = () => { b.w = on ? b.w.filter(x => x.t !== k) : [...b.w, {t: k, w, h}]; again(); };
      line.append(c);
    });
    row.append(line);
    if (id === 'all' || !draft.apps.length) return;
    const al = el('div', 'mchips ws-line'); al.append(el('small', '', tx('app.apps2')));                       // Apps gleich hier zuordnen
    if (color) al.style.setProperty('--g', hexRgb(color));
    draft.apps.forEach(a => {
      const on = (a.groups || []).includes(id), c = el('button', 'mchip' + (on ? ' on' : ''), a.name || '…'); c.type = 'button';
      c.onclick = () => { a.groups = on ? a.groups.filter(x => x !== id) : [...(a.groups || []), id]; again(); };
      al.append(c);
    });
    row.append(al);
  };
  const all = el('div', 'set-row g ws all'); all.dataset.k = 'all'; all.append(el('span'), el('span', 'ws-dot'), el('b', 'ws-name', tx('app.alle')), el('span'));
  wsLine('all', all); gl.append(all);
  draft.groups.forEach((g, i) => {
    const row = el('div', 'set-row g ws'), h = handleBtn(), col = el('button', 'colbtn'), inp = el('input'); row.dataset.k = g.id; inp.ariaLabel = tx('app.nameArbeitsbereichs');
    col.type = 'button'; col.title = col.ariaLabel = tx('app.farbeWaehlen'); paintColBtn(col, g); col.onclick = e => { e.stopPropagation(); openPop(g, col); };
    inp.value = g.name; inp.maxLength = 20; inp.oninput = () => { g.name = inp.value; drawApps(true); };
    const rm = rmBtn(tx('app.arbeitsbereichEntfernenApps'), () => {
      const D = draft, had = D.apps.filter(a => (a.groups || []).includes(g.id)), bd = D.boards[g.id];
      had.forEach(a => { a.groups = a.groups.filter(x => x !== g.id); }); D.groups.splice(i, 1); delete D.boards[g.id]; drawSettings();
      draftUndo(tx('app.arbeitsbereichEntfernt', {name: g.name}), D, () => { D.groups.splice(Math.min(i, D.groups.length), 0, g); if (bd) D.boards[g.id] = bd; had.forEach(a => { a.groups = [...(a.groups || []), g.id]; }); drawSettings(); });
    });
    row.append(h, col, inp, rm); wsLine(g.id, row, g.color); gl.append(row); sortable(row, h, draft.groups, i, 'g', drawSettings, 'set-groups');
  });
  drawProfiles();
  drawApps(); drawWPages();
}

/* Entfernt im Entwurf: Rückgängig, solange derselbe Entwurf offen ist */
function draftUndo(text, D, back) { setMark(); UI.note(text, {act: tx('app.rueckgaengig'), icon: 'trash', fn: () => { if (setOpen && draft === D) { back(); setMark(); } }}); }
function removeApp(a) {
  const D = draft, i = D.apps.indexOf(a); if (i < 0) return;
  const all = () => { drawApps(); drawProfiles(); naDraw(); drawWPages(); };
  D.apps.splice(i, 1); all();
  draftUndo(tx('app.entfernt', {name: a.name || tx('app.app')}), D, () => { D.apps.splice(Math.min(i, D.apps.length), 0, a); all(); hlApp(a.id); });
}
/* „…“ und Rechtsklick auf eine App-Zeile */
const rowMenu = (a, col) => [
  {text: tx('app.farbeLogoProfil'), icon: 'edit', act: () => openPop(a, col)},
  {text: tx('app.duplizieren'), icon: 'copy', act: () => duplicateApp(a)},
  {text: a.hidden ? tx('app.tabsAnzeigen') : tx('app.ausTabsAusblenden'), icon: 'eyeoff', act: () => { a.hidden = !a.hidden; drawApps(); drawWPages(); }},
  a.mode === 'widgets' && {text: tx('app.widgetsAuswaehlen'), icon: 'widgets', act: () => wcOpen(true, a.id)},
  a.mode !== 'widgets' && {text: tx('app.beimStartLaden'), icon: a.start === true ? 'check' : 'power', on: a.start === true, act: () => { a.start = a.start !== true; drawApps(); }},
  '-', {text: tx('app.entfernen2'), icon: 'trash', danger: true, act: () => removeApp(a)},
];

/* ---------- Anmelde-Profile (draft.profiles: {name, color, dir}; dir = Datenordner, bleibt beim Umbenennen) ---------- */
const PROF_STD = {name: '', color: '#94a3b8'};
const profName = p => p.name || tx('app.standard');
const cleanProfName = v => v.replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 30);
const profOf = name => draft.profiles.find(p => p.name.toLowerCase() === (name || '').toLowerCase());
const profCount = name => draft.apps.filter(a => (a.profile || '').toLowerCase() === (name || '').toLowerCase()).length;
function addProfile(name) {
  name = cleanProfName(name || '').trim();
  const msg = $('set-msg');
  if (!name) return null;
  if (name.toLowerCase() === 'standard' || profOf(name)) { msg.textContent = tx('app.profilGibtSchon', {name}); return null; }
  if (draft.profiles.length >= 20) { msg.textContent = tx('app.maximal20Profile'); return null; }
  const p = {name, color: PALETTE[(draft.profiles.length * 5 + 2) % PALETTE.length]};
  draft.profiles.push(p); return p;
}
function renameProfile(p, nv) {
  const old = p.name; nv = cleanProfName(nv).trim();
  if (!nv || nv === old) return true;
  if (nv.toLowerCase() === 'standard' || draft.profiles.some(x => x !== p && x.name.toLowerCase() === nv.toLowerCase())) return false;
  draft.apps.forEach(a => { if ((a.profile || '').toLowerCase() === old.toLowerCase()) a.profile = nv; });
  if (setProf === old) setProf = nv;
  p.name = nv; if (window.sideProf) sideProf(old, nv);     // Notizen und Kalender nutzen das Profil evtl. auch
  return true;
}
function drawProfiles() {
  const box = $('set-proflist'); if (!box) return;
  box.textContent = '';
  [PROF_STD, ...draft.profiles].forEach(p => {
    const std = p === PROF_STD, row = el('div', 'set-row prof'), col = el('button', 'colbtn'), n = profCount(p.name);
    col.type = 'button';
    if (std) { col.disabled = true; col.style.background = p.color; col.title = tx('app.standardProfil'); }
    else { col.title = tx('app.farbeProfils'); paintColBtn(col, p); col.onclick = e => { e.stopPropagation(); openPop(p, col); }; }
    const inp = el('input'); inp.ariaLabel = tx('app.nameProfils'); inp.value = profName(p); inp.maxLength = 30; inp.disabled = std;
    inp.oninput = () => { const v = cleanProfName(inp.value); if (v !== inp.value) inp.value = v; inp.classList.toggle('bad', !renameProfile(p, v)); drawProfBar(); };
    inp.onchange = () => { inp.value = profName(p); inp.classList.remove('bad'); drawApps(); };
    const cnt = el('button', 'btn ghost small', n === 1 ? tx('app.n1App') : tx('app.apps3', {n})); cnt.type = 'button'; cnt.title = tx('app.appsDiesesProfilsAnzeigen');
    cnt.onclick = () => { setProf = p.name; showSetPage('apps'); drawApps(); };
    row.append(col, inp, cnt);
    if (std) row.append(el('span', 'prof-std', tx('app.fest')));
    else {
      const rm = rmBtn(tx('app.profilLoeschenAppsWechseln'), () => {
        const use = [n && (n === 1 ? tx('app.n1App') : tx('app.apps3', {n})), ...(window.sideProfUse ? sideProfUse(p.name) : [])].filter(Boolean);
        if (use.length && !rm.classList.contains('ask')) { rm.classList.add('ask'); rm.textContent = '?'; rm.title = tx('app.nochmalKlickenDanachProfil', {use: use.join(', ')}); return; }
        draft.apps.forEach(a => { if ((a.profile || '').toLowerCase() === p.name.toLowerCase()) a.profile = ''; });
        draft.profiles.splice(draft.profiles.indexOf(p), 1); if (setProf === p.name) setProf = '*';
        if (window.sideProf) sideProf(p.name, '');
        drawProfiles(); drawApps();
      });
      row.append(rm);
    }
    box.append(row);
  });
}
$('set-padd').onsubmit = e => { e.preventDefault(); if (addProfile($('set-pname').value)) { $('set-pname').value = ''; drawProfiles(); drawApps(); } };
/* Profil-Leiste über der App-Liste: filtern, neues Profil anlegen, App per Ziehen in ein Profil verschieben */
function drawProfBar() {
  const bar = $('set-profs'); if (!bar) return;
  bar.textContent = '';
  bar.append(el('span', 'profbar-h', tx('app.profil')));
  const chip = (id, label, color, n) => {
    const c = el('button', 'gchip pchip' + (setProf === id ? ' on' : '')); c.type = 'button';
    c.append(document.createTextNode(label)); if (n != null) c.append(el('small', '', String(n)));
    if (color) c.style.setProperty('--g', hexRgb(color));
    c.onclick = () => { setProf = id; drawApps(); };
    if (id !== '*') {                                    // App hierher ziehen = in dieses Profil verschieben
      c.ondragover = e => { if (dragRef && dragRef.tag === 'a') { e.preventDefault(); c.classList.add('drop'); } };
      c.ondragleave = () => c.classList.remove('drop');
      c.ondrop = e => { if (!dragRef || dragRef.tag !== 'a' || !dragRef.app) return; e.preventDefault(); dragRef.app.profile = id; dragRef = null; drawApps(); drawProfiles(); };
      c.title = tx('app.appsDiesesProfilsZeigenApp');
    }
    bar.append(c);
  };
  chip('*', tx('app.alle'), null, draft.apps.length);
  chip('', tx('app.standard'), PROF_STD.color, profCount(''));
  draft.profiles.forEach(p => chip(p.name, p.name, p.color, profCount(p.name)));
  const add = el('button', 'gchip padd', tx('app.profil')); add.prepend(UI.icon('plus')); add.type = 'button'; add.title = tx('app.neuesAnmeldeProfilAnlegen');
  add.onclick = () => {
    const inp = el('input', 'pnew'); inp.maxLength = 30; inp.placeholder = tx('app.nameZBArbeit'); inp.setAttribute('aria-label', tx('app.nameNeuenProfils'));
    add.replaceWith(inp); inp.focus();
    const done = ok => { if (inp._done) return; inp._done = true; const p = ok ? addProfile(inp.value) : null; if (p) setProf = p.name; drawApps(); drawProfiles(); };
    inp.oninput = () => { const v = cleanProfName(inp.value); if (v !== inp.value) inp.value = v; };
    inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); done(true); } };
    inp._cancel = () => { done(false); $('set-profs').querySelector('.padd').focus({preventScroll: true}); };      // Esc (über $('set')._esc)
    inp.onblur = () => done(true);
  };
  bar.append(add);
}
/* Profil-Auswahl in einer App-Zeile */
function profSelect(a) {
  const s = el('select'); s.title = tx('app.anmeldeProfilDieserApp');
  const add = (v, t) => { const o = el('option', '', t); o.value = v; s.append(o); };
  add('', tx('app.standard')); draft.profiles.forEach(p => add(p.name, p.name)); add('\u0000new', tx('app.neuesProfil'));
  s.value = profOf(a.profile) ? profOf(a.profile).name : '';
  s.onchange = () => {
    if (s.value === '\u0000new') {
      const nm = prompt(tx('app.nameNeuenAnmeldeProfils'), ''); const p = nm && addProfile(nm);
      if (p) a.profile = p.name;
    } else a.profile = s.value;
  };
  return s;
}
function duplicateApp(a) {
  if (draft.apps.length >= 30) { $('set-msg').textContent = tx('app.maximal30Apps'); return; }
  const base = a.name.replace(/ \(\d+\)$/, ''); let n = 2;
  while (draft.apps.some(x => x.name === base + ' (' + n + ')')) n++;
  const c = Object.assign({}, a, {id: rid('c', 8), name: (base + ' (' + n + ')').slice(0, 24), groups: [...(a.groups || [])], w: a.w && a.w.map(x => Object.assign({}, x))});
  draft.apps.splice(draft.apps.indexOf(a) + 1, 0, c);
  draft.groups.forEach(g => { if (g.order && g.order.includes(a.id)) g.order.splice(g.order.indexOf(a.id) + 1, 0, c.id); });
  drawApps(); drawProfiles(); drawWPages();
}
/* neue Reihenfolge einer Teilliste in die Gesamtliste übernehmen (die Plätze der Teilliste werden neu belegt) */
function permute(full, oldSub, newSub) {
  const set = new Set(oldSub); let k = 0;
  return full.map(x => set.has(x) ? newSub[k++] : x);
}
/* Gruppen-Zuordnung einer App: jede Gruppe ein Schalter (mehrere gleichzeitig möglich) */
function drawChips(box, a) {
  box.textContent = '';
  const tags = [appKind(a), a.profile && tx('app.profil2', {profile: a.profile}), a.start === true && a.mode !== 'widgets' && tx('app.vorgeladen'), a.hidden && tx('app.ausgeblendet2'), a.mode === 'desktop' && tx('app.desktopAppDashboard'), a.mode === 'desktopw' && tx('app.desktopAppEigenesFenster'), a.mode === 'appw' && tx('app.eigenesFenster')].filter(Boolean);
  if (tags.length) box.append(el('small', 'app-tags', tags.join(' · ')));
  box.hidden = !draft.groups.length && !tags.length; if (!draft.groups.length) return;
  box.append(el('small', '', tx('app.arbeitsbereiche')));
  a.groups = a.groups || [];
  draft.groups.forEach(g => {
    const c = el('button', 'mchip' + (a.groups.includes(g.id) ? ' on' : ''), g.name || '…'); c.type = 'button';
    c.style.setProperty('--g', hexRgb(g.color || '#00d2ff'));
    c.onclick = () => { a.groups = a.groups.includes(g.id) ? a.groups.filter(x => x !== g.id) : [...a.groups, g.id]; drawChips(box, a); };
    box.append(c);
  });
}
/* Eigenes Auswahlmenü statt <select>: öffnet sich immer innerhalb des Bildschirms (nach oben, wenn unten kein Platz ist) und scrollt bei vielen Einträgen */
let ddMenu = null;
function ddClose(focus) {
  if (extOpen) { extMenu(false); if (focus === true) $('btn-ext').focus({preventScroll: true}); }   // Esc im Erweiterungen-Menü
  if (!ddMenu) return;
  const b = ddMenu._for._dd; ddMenu.remove(); ddMenu = null;
  b.setAttribute('aria-expanded', 'false'); if (focus === true && b.isConnected) b.focus({preventScroll: true});
}
function ddRefresh(sel) {
  if (!sel._dd) { const b = el('button', 'ddbtn'); b.type = 'button'; b.setAttribute('aria-haspopup', 'listbox'); b.setAttribute('aria-expanded', 'false'); sel.after(b); sel.style.display = 'none'; sel._dd = b;
    b.onclick = e => { e.stopPropagation(); if (ddMenu && ddMenu._for === sel) ddClose(); else ddOpen(sel); };
    b.onkeydown = e => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); ddOpen(sel); } }; }
  const o = sel.options[sel.selectedIndex], t = o ? o.textContent : ''; if (sel._dd.textContent !== t) sel._dd.textContent = t; sel._dd.hidden = sel.hidden; sel._dd.disabled = sel.disabled;
  const l = sel.getAttribute('aria-label') || (sel.labels && sel.labels[0] && sel.labels[0].textContent.trim()) || sel.title; if (l) sel._dd.setAttribute('aria-label', l + ': ' + t);
}
function ddOpen(sel) {
  ddClose(); const b = sel._dd, m = el('div', 'ddmenu'); ddMenu = m; m._for = sel; m.setAttribute('role', 'listbox'); b.setAttribute('aria-expanded', 'true');
  [...sel.options].forEach(o => {
    const it = el('button', 'ddi' + (o.value === sel.value ? ' on' : ''), o.textContent); it.type = 'button'; it.setAttribute('role', 'option'); it.setAttribute('aria-selected', String(o.value === sel.value));
    if (o.dataset.font) it.style.fontFamily = fontStack(o.dataset.font);                // Schriftarten in ihrer eigenen Schrift zeigen
    it.onclick = e => { e.stopPropagation(); sel.value = o.value; sel.dispatchEvent(new Event('change')); ddRefresh(sel); ddClose(true); }; m.append(it);
  });
  document.body.append(m);
  const r = b.getBoundingClientRect(), gap = 6, below = innerHeight - r.bottom - gap - 8, above = r.top - gap - 8, h = m.scrollHeight;
  const down = h <= below || below >= above, room = Math.max(80, down ? below : above);
  m.style.minWidth = r.width + 'px'; m.style.maxWidth = Math.min(innerWidth - 16, 380) + 'px'; m.style.maxHeight = room + 'px';
  m.style.top = (down ? r.bottom + gap : r.top - gap - Math.min(h, room)) + 'px';
  m.style.left = clampN(r.left, 8, innerWidth - m.offsetWidth - 8) + 'px';
  const all = [...m.children], cur = all.find(x => x.classList.contains('on')) || all[0]; let typed = '', typedT = 0;
  if (cur) { cur.focus({preventScroll: true}); cur.scrollIntoView({block: 'nearest'}); }
  m.onkeydown = e => {                                        // Pfeile, Anfang/Ende, Anfangsbuchstaben; Esc macht ui.js
    const i = all.indexOf(document.activeElement), j = {ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: all.length - 1}[e.key];
    if (e.key === 'Tab') { e.preventDefault(); ddClose(true); return; }
    let t = j === undefined ? null : all[(j + all.length) % all.length];
    if (!t && e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.altKey) {
      typed = Date.now() - typedT < 700 ? typed + e.key : e.key; typedT = Date.now();
      t = all.find(x => x.textContent.trim().toLowerCase().startsWith(typed.toLowerCase()));
    }
    if (t) { e.preventDefault(); t.focus(); }
  };
}
document.addEventListener('mousedown', e => { if (ddMenu && !e.target.closest('.ddmenu, .ddbtn')) ddClose(); });
addEventListener('resize', ddClose);
/* Welche Apps die Liste zeigt: alle (allgemeine Reihenfolge) oder eine Gruppe (eigene Reihenfolge nur dort) */
function groupApps() {
  if (setView === 'all') return draft.apps;
  const g = draft.groups.find(x => x.id === setView);
  if (!g) { setView = 'all'; return draft.apps; }
  return groupSort(g.order, draft.apps.filter(a => (a.groups || []).includes(g.id)), a => a.id);
}
/* Liste: Gruppe, dann Profil; immer in der echten Reihenfolge der Tabs, sonst wirkt Sortieren nicht */
function viewApps() {
  if (setProf !== '*' && setProf && !profOf(setProf)) setProf = '*';
  const base = groupApps();
  return setProf === '*' ? base.slice() : base.filter(a => (a.profile || '').toLowerCase() === setProf.toLowerCase());
}
function drawView() {
  const box = $('set-view'); box.textContent = ''; box.hidden = !draft.groups.length;
  if (!draft.groups.length) return;
  [{id: 'all', name: tx('app.alle')}, ...draft.groups].forEach(g => {
    const c = el('button', 'gchip' + (g.id === setView ? ' on' : ''), g.name || '…'); c.type = 'button';
    if (g.color) c.style.setProperty('--g', hexRgb(g.color));
    c.onclick = () => { setView = g.id; drawView(); drawApps(); }; box.append(c);
  });
}
function drawApps(keepFocus) {
  const list = $('set-list'), view = viewApps();
  if (keepFocus) { drawView(); [...list.children].forEach((row, i) => { const b = row.querySelector('.mchips'); if (b && view[i]) drawChips(b, view[i]); }); return; }
  drawView(); drawProfBar(); list.textContent = '';
  const before = view.slice();
  const commit = () => {
    if (setView !== 'all') { const g = draft.groups.find(x => x.id === setView); if (g) g.order = permute(groupApps(), before, view).map(a => a.id); }
    else draft.apps = permute(draft.apps, before, view);
    drawApps();
  };
  if (!view.length) list.append(el('p', 'sethint', setProf !== '*' ? tx('app.diesemProfilNochKeineApp') : tx('app.nochKeineApps')));
  view.forEach((a, i) => {
    const row = el('div', 'set-row app' + (a.hidden ? ' off' : '')), h = handleBtn(), col = el('button', 'colbtn'), nm = el('input'), url = el('input');
    row.dataset.id = a.id;
    col.type = 'button'; col.title = tx('app.appBearbeitenFarbeLogoProfil'); paintColBtn(col, a);
    col.onclick = e => { e.stopPropagation(); openPop(a, col); };
    nm.value = a.name; nm.maxLength = 24; nm.placeholder = nm.ariaLabel = tx('app.name'); nm.oninput = () => { a.name = nm.value; };
    let url2 = url; url.ariaLabel = tx('app.adresse', {name: a.name});
    if (isNative(a)) {                                   // App vom PC: Programm statt Adresse
      url2 = el('div', 'afield', a.pkg ? tx('app.storeApp') : (a.exe || '').split('\\').pop() || tx('app.app')); url2.title = a.exe || a.pkg || a.app;
    } else if (a.mode === 'widgets') {                   // Widget-Seite: Widgets im Widget-Center wählen
      url2 = el('button', 'afield abtn', ' ' + tx('app.widgetsWidgetCenter', {w: (a.w || []).length})); url2.type = 'button'; url2.prepend(UI.icon('widgets'));
      url2.onclick = () => wcOpen(true, a.id);
    } else {
      url.value = a.url; url.placeholder = tx('app.adresse2'); url.oninput = () => { a.url = url.value; }; url.onchange = () => { a.url = normUrl(url.value); url.value = a.url; };
    }
    const rm = rmBtn(a.mode === 'widgets' ? tx('app.widgetSeiteLoeschen') : isNative(a) ? tx('app.appEntfernenBleibtPc') : tx('app.websiteLoeschen'), () => removeApp(a));
    const more = el('button', 'ibtn'); more.type = 'button'; more.title = more.ariaLabel = tx('app.mehr', {name: a.name}); more.setAttribute('aria-haspopup', 'menu'); more.append(UI.icon('more'));
    more.onclick = e => { e.stopPropagation(); UI.menu(more, rowMenu(a, col)); }; UI.ctx(row, () => rowMenu(a, col));
    const pc = profOf(a.profile);
    row.style.setProperty('--pc', hexRgb(pc ? pc.color : PROF_STD.color));
    const chips = el('div', 'mchips'); drawChips(chips, a);
    row.append(h, col, nm, url2, more, rm, chips); list.append(row);
    sortable(row, h, view, i, 'a', commit, 'set-list');
    const ds = row.ondragstart; row.ondragstart = e => { ds(e); dragRef.app = a; };
  });
}
/* Farbwahl: Schnellfarben + Farbrad (native Auswahl) + Hex */
function paintColBtn(btn, a) {
  btn.textContent = ''; btn.style.background = a.color;
  if (a.icon) { const im = iconEl(a, a.id); im.classList.add('cpv'); im.classList.remove('aicon'); btn.append(im); }
}
function fileToIcon(file) {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onerror = rej;
    fr.onload = () => {
      const im = new Image(); im.onerror = rej;
      im.onload = () => {                    // 96 px: bleibt auch auf hochauflösenden Bildschirmen scharf
        const S = 96, w0 = im.naturalWidth || S, h0 = im.naturalHeight || S, k = Math.min(S / w0, S / h0), w = w0 * k, h = h0 * k;
        const c = document.createElement('canvas'); c.width = c.height = S;
        const cx = c.getContext('2d'); cx.imageSmoothingQuality = 'high';
        cx.drawImage(im, (S - w) / 2, (S - h) / 2, w, h);
        let d = c.toDataURL('image/png');
        if (d.length > 85000) d = c.toDataURL('image/webp', .9);          // Fotos: kleiner speichern (Grenze im Backend 90 KB)
        res(d);
      };
      im.src = fr.result;
    };
    fr.readAsDataURL(file);
  });
}
/* oberer Teil des Fensters am Farbpunkt (nur Apps): Profil, Start, ausblenden, duplizieren */
function drawAppSec() {
  const sec = $('pop-appsec'), a = popApp, isApp = a && 'url' in a && draft.apps.includes(a);
  sec.hidden = !isApp; sec.textContent = ''; if (!isApp) return;
  const wp = a.mode === 'widgets';
  const redraw = () => { drawApps(); drawProfiles(); drawWPages(); const b = document.querySelector(`#${$('wcenter').hidden ? 'set' : 'wp'}-list [data-id="${a.id}"] .colbtn`); if (b) popBtn = b; drawAppSec(); };
  if (!wp && !isNative(a)) { const ps = profSelect(a); ps.onchange = (f => () => { f(); redraw(); })(ps.onchange); sec.append(el('label', 'colhint', tx('app.anmeldeProfil')), ps); ddRefresh(ps); }
  const chk = (label, on, fn) => { const l = el('label', 'chk'), c = el('input'); c.type = 'checkbox'; c.checked = on; c.onchange = () => { fn(c.checked); redraw(); }; l.append(c, document.createTextNode(' ' + label)); sec.append(l); };
  if (!wp) chk(tx('app.beimStartLadenVorladen'), a.start === true, v => { a.start = v; });
  if (!wp && AI_QT && a.url && (!a.mode || a.mode === 'web') && APPS.some(x => x.key === a.id)) {   // nur gespeicherte Web-Apps
    const b = el('button', 'btn small ghost', tx('app.grossenFensterAnmelden')); b.type = 'button';
    b.onclick = () => signIn(a.id);
    sec.append(b);
  }
  chk(tx('app.tabsAnzeigen'), !a.hidden, v => { a.hidden = !v; });
  const d = el('button', 'btn ghost small', ' ' + tx('app.duplizieren')); d.type = 'button'; d.prepend(UI.icon('copy')); d.title = tx('app.zBUmDieselbeSeiteEinem');
  d.onclick = () => { duplicateApp(a); closePop(); }; sec.append(d);
}
/* ---------- Widget-Seiten: Apps aus Widgets (mode 'widgets', a.w = [{t, w, h}]); Tab wie eine App, Inhalt im großen Bereich ---------- */
function drawWPages() {
  const list = $('wp-list'); if (!list || !draft) return;
  list.textContent = '';
  const pages = draft.apps.filter(a => a.mode === 'widgets'), before = pages.slice(), T = window.BOARD_TYPES || {};
  if (!pages.length) list.append(el('p', 'sethint', tx('app.nochKeineWidgetSeiteUnten')));
  pages.forEach((a, i) => {
    const row = el('div', 'set-row app wp' + (a.hidden ? ' off' : '')), h = handleBtn(), col = el('button', 'colbtn'), nm = el('input');
    row.dataset.id = a.id; a.w = a.w || [];
    col.type = 'button'; col.title = tx('app.farbeLogoAusblenden'); paintColBtn(col, a);
    col.onclick = e => { e.stopPropagation(); openPop(a, col); };
    nm.value = a.name; nm.maxLength = 24; nm.placeholder = tx('app.name'); nm.oninput = () => { a.name = nm.value; };
    const rm = rmBtn(tx('app.widgetSeiteLoeschen'), () => removeApp(a));
    const ws = el('div', 'mchips wp-w');
    const drawW = () => {
      ws.textContent = ''; ws.append(el('small', '', tx('app.widgets2')));
      Object.entries(T).forEach(([k, [name, w, hh]]) => {
        const on = a.w.some(x => x.t === k), c = el('button', 'mchip' + (on ? ' on' : ''), name); c.type = 'button';
        c.style.setProperty('--g', hexRgb(a.color));
        c.onclick = () => { a.w = on ? a.w.filter(x => x.t !== k) : [...a.w, {t: k, w, h: hh}]; drawW(); cnt.textContent = tx('app.widgets3', {w: a.w.length}); };
        ws.append(c);
      });
    };
    const cnt = el('span', 'wp-cnt', tx('app.widgets3', {w: a.w.length}));
    const chips = el('div', 'mchips'); drawChips(chips, a);
    drawW(); row.append(h, col, nm, cnt, rm, ws, chips); list.append(row);
    sortable(row, h, pages, i, 'w', () => { draft.apps = permute(draft.apps, before, pages); drawWPages(); }, 'wp-list');
  });
}
$('wp-add').onsubmit = e => {
  e.preventDefault();
  const name = $('wp-name').value.trim(); if (!name) return;
  if (draft.apps.length >= 30) { $('set-msg').textContent = tx('app.maximal30AppsWidgetSeiten'); return; }
  draft.apps.push({id: rid('c', 8), name, url: '', mode: 'widgets', color: PALETTE[(draft.apps.length * 3 + 4) % PALETTE.length], icon: '', start: true, hidden: false, profile: '',
                   groups: curGroup !== 'all' ? [curGroup] : [], w: [{t: 'clock', w: 2, h: 2}, {t: 'agenda', w: 1, h: 2}, {t: 'notes', w: 1, h: 2}]});
  $('wp-name').value = ''; drawWPages(); drawApps();
};
/* ---------- Widget-Center: Fenster über den Einstellungen zum Anlegen/Bearbeiten der Widget-Seiten ---------- */
function wcOpen(on, focusId) {
  const w = $('wcenter'); if (!w) return;
  if (!on) { if (!w.hidden && !w._leave) { M.leave(w, () => { w.hidden = true; }); closePop(); if (draft) drawApps(); } return; }
  M.stay(w); w.hidden = false; drawWPages();
  const row = focusId && document.querySelector(`#wp-list [data-id="${focusId}"]`);
  if (row) hlRow(row);
  else $('wp-name').focus();
}
$('wc-open').onclick = () => wcOpen(true);
$('wc-close').onclick = $('wc-done').onclick = () => wcOpen(false);
bgClose($('wcenter'), () => wcOpen(false));
$('wcenter')._esc = () => { if (popApp) closePop(); else wcOpen(false); };       // Esc: ui.js ruft _esc des obersten Fensters

/* ---------- Hinzufügen: Typ „App“ (installiert auf diesem PC) oder „Website“ ---------- */
function isNative(a) { return a.mode === 'app' || a.mode === 'appw'; }
function appKind(a) { return a.mode === 'widgets' ? tx('app.widgetSeite') : isNative(a) ? tx('app.app') : tx('app.website'); }
let addT = 'app', NATIVE = null, naBusy = false;
function addType(t) {
  addT = t;
  document.querySelectorAll('.addtype [data-t]').forEach(b => { const on = b.dataset.t === t; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); });
  $('add-native').hidden = t !== 'app'; $('set-add').hidden = t !== 'web';
}
document.querySelectorAll('.addtype [data-t]').forEach(b => { b.onclick = () => { addType(b.dataset.t); (addT === 'app' ? $('na-q') : $('set-url')).focus(); }; });
async function naLoad() {
  if (NATIVE || naBusy) { naDraw(); return; }
  naBusy = true; $('na-list').textContent = tx('app.installierteAppsWerden');
  try { const r = await fetch('/api/system/native', {cache: 'no-store'}); NATIVE = r.ok ? (await r.json()).apps || [] : []; }
  catch (e) { NATIVE = []; }
  naBusy = false; naDraw();
}
function naDraw() {
  const box = $('na-list'); if (!box || !NATIVE || !draft) return;
  const q = $('na-q').value.trim().toLowerCase(), have = new Set(draft.apps.filter(isNative).map(a => a.app));
  const hits = NATIVE.filter(x => !q || x.name.toLowerCase().includes(q)), max = q ? 60 : 36;
  box.textContent = '';
  if (!NATIVE.length) { box.append(el('p', 'sethint', tx('app.keineInstalliertenApps'))); return; }
  if (!hits.length) { box.append(el('p', 'sethint', tx('app.keineAppPasstInternetseite', {q}))); return; }
  hits.slice(0, max).forEach(x => {
    const added = have.has(x.id), b = el('button', 'na-item' + (added ? ' added' : '')); b.type = 'button';
    b.title = added ? tx('app.schonListe', {name: x.name}) : tx('app.hinzufuegen', {name: x.name, zusatz: x.store ? ' ' + tx('app.storeApp2') : '', zusatz2: x.exe ? '\n' + x.exe : ''});
    const im = el('img'); im.alt = ''; im.loading = 'lazy'; im.src = '/api/system/native/icon?id=' + encodeURIComponent(x.id);
    im.onerror = () => { im.style.visibility = 'hidden'; };
    b.append(im, el('span', '', x.name), el('small', '', added ? tx('app.liste') : x.store ? tx('app.store') : ''));
    b.disabled = added; b.onclick = () => addNative(x);
    box.append(b);
  });
  if (hits.length > max) box.append(el('p', 'sethint na-more', tx('app.weitereObenSuchen', {hits: hits.length - max})));
}
$('na-q').oninput = naDraw;
$('na-q').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); const b = $('na-list').querySelector('.na-item:not(.added)'); if (b) b.click(); } };
async function addNative(x) {
  if (draft.apps.length >= 30) { $('set-msg').textContent = tx('app.maximal30AppsWebsitesWidget'); return; }
  let icon = '';
  try { const r = await fetch('/api/system/native/icon?id=' + encodeURIComponent(x.id)); if (r.ok) icon = await fileToIcon(await r.blob()); } catch (e) { icon = ''; }
  draft.apps.push({id: rid('c', 8), name: x.name.slice(0, 24), url: '', mode: 'app', app: x.id, exe: x.exe || '', pkg: x.pkg || '', icon, start: false,
                   color: PALETTE[draft.apps.length % PALETTE.length], groups: setView !== 'all' ? [setView] : [], hidden: false, profile: ''});
  drawApps(); drawProfiles(); naDraw();
  const row = $('set-list').lastElementChild; if (row) row.scrollIntoView({block: 'nearest'});
  $('set-msg').textContent = tx('app.hinzugefuegtSpeichern', {name: x.name});
}
function setIcon(v) { if (!popApp) return; popApp.icon = v; paintColBtn(popBtn, popApp); drawPop(); }
function openPop(a, btn) {
  const pop = $('set-pop'), r = btn.getBoundingClientRect(); M.stay(pop); popApp = a; popBtn = btn;
  pop.style.visibility = 'hidden'; pop.hidden = false; $('pop-iconsec').hidden = !('url' in a);
  drawPop();                                                                   // erst füllen, dann messen: so passt die Position immer auf den Bildschirm
  const pw = pop.offsetWidth, ph = pop.offsetHeight;
  let top = r.bottom + 8; if (top + ph > innerHeight - 8) top = r.top - 8 - ph;
  pop.style.left = clampN(r.left, 8, innerWidth - pw - 8) + 'px';
  pop.style.top = clampN(top, 8, Math.max(8, innerHeight - ph - 8)) + 'px';
  pop.style.visibility = '';
}
function closePop() {                                                          // weich zu; popApp ist sofort leer (= geschlossen)
  const p = $('set-pop'), b = popBtn, had = p.contains(document.activeElement);
  popApp = popBtn = null; ddClose(); if (p.hidden) return;
  if (had && b && b.isConnected) b.focus({preventScroll: true});
  M.leave(p, () => { p.hidden = true; });
}
function drawPop() {
  if (!popApp) return;
  const g = $('pop-grid'); g.textContent = '';
  PALETTE.forEach(c => { const b = el('button', c === popApp.color ? 'on' : ''); b.type = 'button'; b.style.background = c; b.onclick = () => setPopColor(c); g.append(b); });
  $('pop-wheel').value = popApp.color; $('pop-hex').value = popApp.color;
  drawAppSec();
  if (window.sysDrawMode) window.sysDrawMode(popApp);          // „Öffnen als: Web / Desktop-App“ (system.js)
  const ic = popApp.icon || '';
  $('pop-ic-fav').hidden = isNative(popApp) || popApp.mode === 'widgets';   // Favicon gibt es nur bei Websites
  $('pop-ic-dot').classList.toggle('on', !ic); $('pop-ic-fav').classList.toggle('on', ic === 'favicon'); $('pop-ic-up').classList.toggle('on', ic.startsWith('data:'));
  drawLogos();
}
/* ---------- Gemerkte Logos: jedes hochgeladene Logo bleibt in der Sammlung (draft.logos), passende zuerst ---------- */
const hostOf = u => { try { return new URL(normUrl(u || '')).hostname.replace(/^www\./, '').toLowerCase(); } catch (e) { return ''; } };
const siteOf = h => h.split('.').slice(-2).join('.');               // mail.google.com -> google.com
function rememberLogo(data, host) {
  if (!data || !data.startsWith('data:')) return;
  draft.logos = draft.logos.filter(l => l.data !== data);
  draft.logos.unshift({data, host: host || ''});
  draft.logos = draft.logos.slice(0, 60);
}
function drawLogos() {
  const sec = $('pop-logos-sec'), box = $('pop-logos'); box.textContent = '';
  if (!popApp || !('url' in popApp)) { sec.hidden = true; return; }
  const h = hostOf(popApp.url), site = siteOf(h);
  const rank = l => l.host === h ? 0 : l.host && siteOf(l.host) === site ? 1 : 2;
  const list = draft.logos.map((l, i) => [l, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(x => x[0]);
  sec.hidden = !list.length;
  list.forEach(l => {
    const b = el('button', 'logo' + (popApp.icon === l.data ? ' on' : '') + (rank(l) < 2 ? ' match' : '')); b.type = 'button';
    b.title = (rank(l) < 2 ? tx('app.passtDieserAdresse') : tx('app.gemerktesLogo')) + (l.host ? ' (' + l.host + ')' : '');
    const im = el('img'); im.src = l.data; im.alt = ''; b.append(im);
    b.onclick = () => setIcon(l.data);
    const x = el('span', 'logo-x', '✕'); x.title = tx('app.ausSammlungEntfernenApps');
    x.onclick = e => { e.stopPropagation(); draft.logos = draft.logos.filter(y => y !== l); drawLogos(); };
    b.append(x); box.append(b);
  });
}
function setPopColor(c) {
  if (!popApp || !/^#[0-9a-f]{6}$/i.test(c)) return;
  popApp.color = c.toLowerCase(); paintColBtn(popBtn, popApp); drawPop();
  if (draft && draft.profiles.includes(popApp)) drawProfBar();   // Profilfarbe gleich in der Leiste zeigen
}
$('pop-ic-dot').onclick = () => setIcon('');
$('pop-ic-fav').onclick = () => setIcon('favicon');
/* Hochladen: Ziel-App vorher festhalten - während der Dateiauswahl kann das Fenster den Fokus verlieren und der
   Farbdialog sich schließen; das Logo landet trotzdem bei der richtigen App und in der Sammlung */
let upTarget = null;
$('pop-ic-up').onclick = () => { upTarget = popApp && {a: popApp, btn: popBtn}; $('pop-file').click(); };
$('pop-file').onchange = async e => {
  const f = e.target.files[0], t = upTarget; e.target.value = ''; upTarget = null;
  if (!f || !t) return;
  try {
    const data = await fileToIcon(f);
    t.a.icon = data; rememberLogo(data, hostOf(t.a.url));
    if (t.btn && t.btn.isConnected) paintColBtn(t.btn, t.a);
    if (popApp === t.a) drawPop(); else drawApps();
  } catch (err) { $('set-msg').textContent = tx('app.bildKonnteNichtGelesenWerden'); }
};
$('pop-wheel').oninput = e => setPopColor(e.target.value);
$('pop-hex').oninput = e => { let v = e.target.value.trim(); if (v && v[0] !== '#') v = '#' + v; if (/^#[0-9a-f]{6}$/i.test(v)) setPopColor(v); };
$('set-pop').onclick = e => e.stopPropagation();
$('set-list').addEventListener('scroll', () => { closePop(); });
document.querySelectorAll('.setpage').forEach(s => s.addEventListener('scroll', () => { closePop(); ddClose(); }));
$('set').addEventListener('click', e => { if (!e.target.closest('.colbtn')) closePop(); });

/* Name aus der Adresse: mail.google.com -> Google, notion.so -> Notion */
const nameOf = u => { const p = hostOf(u).split('.'), n = (p.length > 2 && p[p.length - 2].length < 4 ? p[p.length - 3] : p[p.length - 2]) || p[0]; return (n.charAt(0).toUpperCase() + n.slice(1)).slice(0, 24); };
const urlOk = u => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) && (/^[^.\s]+(\.[^.\s]+)+$/.test(x.hostname) || x.hostname === 'localhost' || x.hostname.startsWith('[')); } catch (e) { return false; } };
const setMsg = (t, err) => { $('set-msg').textContent = t || ''; $('set-msg').classList.toggle('err', !!err); };
function addApp() {
  const url = normUrl($('set-url').value), bad = t => { setMsg(t, true); $('set-url').focus(); return false; };
  if (!url) return bad(tx('app.bitteAdresseEintragenZB'));
  if (!urlOk(url)) return bad(tx('app.keineGueltigeAdresseBeispiel', {wert: $('set-url').value.trim()}));
  const name = $('set-name').value.trim() || nameOf(url);
  if (draft.apps.length >= 30) { setMsg(tx('app.maximal30AppsWebsitesWidget'), true); return false; }
  // gemerktes Logo zur gleichen Seite gleich vorschlagen (übernehmen)
  const h = hostOf(url), logo = draft.logos.find(l => l.host && l.host === h);
  draft.apps.push({id: rid('c', 8), start: false, icon: logo ? logo.data : '', name: name, url: url, color: PALETTE[draft.apps.length % PALETTE.length],
                   groups: setView !== 'all' ? [setView] : [], hidden: false, profile: setProf !== '*' ? setProf : ''});
  $('set-name').value = ''; $('set-url').value = ''; drawApps(); drawProfiles();
  hlApp(draft.apps[draft.apps.length - 1].id); setMsg(tx('app.hinzugefuegtSpeichern', {name})); return true;
}
/* Zeile einer App zeigen und kurz hervorheben */
function hlRow(row) { if (!row) return; row.scrollIntoView({block: 'nearest'}); row.classList.add('hl'); setTimeout(() => row.classList.remove('hl'), 1600); }
const hlApp = id => hlRow(document.querySelector(`#set-list [data-id="${id}"]`));
$('btn-set').onclick = () => openSettings(true);
$('set-close').onclick = $('set-cancel').onclick = closeSettings;
bgClose($('set'), closeSettings);
$('set')._esc = () => { const f = document.activeElement; if (f && f._cancel) f._cancel(); else if (popApp) closePop(); else if ($('set-q').value) findClear(true); else closeSettings(); };
addEventListener('keydown', e => {                                  // Strg+S = Speichern
  const k = e.key.toLowerCase();
  if (!setOpen || !(e.ctrlKey || e.metaKey) || e.altKey || (k !== 's' && k !== 'f')) return;
  e.preventDefault(); if (window.ASK_OPEN) return;                   // erst die Rückfrage beantworten
  if (k === 'f') { wcOpen(false); closePop(); $('set-q').focus(); $('set-q').select(); return; }   // Strg+F = Suchen
  if (document.activeElement) document.activeElement.blur(); wcOpen(false); $('set-save').click();
});
$('set-add').onsubmit = e => { e.preventDefault(); addApp(); };
$('set-gadd').onsubmit = e => {
  e.preventDefault(); const n = $('set-gname').value.trim();
  if (!n) return; if (draft.groups.length >= 10) { setMsg(tx('app.maximal10Arbeitsbereiche'), true); return; }
  draft.groups.push({id: rid('g', 6), name: n, color: PALETTE[(draft.groups.length * 3 + 1) % PALETTE.length]}); $('set-gname').value = ''; drawSettings();
};
$('set-restore').onclick = () => {
  const miss = ((BOOT.cfg && BOOT.cfg.builtin) || []).filter(b => !draft.apps.some(a => a.id === b.id)), add = miss.slice(0, Math.max(0, 30 - draft.apps.length));
  add.forEach(b => draft.apps.push({id: b.id, start: false, icon: '', name: b.name, url: b.url, color: b.color, groups: [], hidden: false, profile: ''}));
  drawApps(); drawProfiles();
  const left = miss.slice(add.length).map(b => b.name).join(', ');
  setMsg(!miss.length ? tx('app.alleStandardWebsitesSind') : left ? tx('app.maximal30AppsWebsitesWidget2', {left}) : tx('app.wiederhergestelltSpeichern', {add: add.map(b => b.name).join(', ')}), !!left);
};
/* Apps/Gruppen so, wie sie gespeichert würden (zum Vergleich mit dem Stand beim Öffnen) */
const boardsChanged = () => Object.keys(draft.boards).filter(k => JSON.stringify(draft.boards[k]) !== JSON.stringify(BOARDS[k] || {w: [], web: true}));
const appsBody = () => ({apps: draft.apps.map(a => Object.assign({}, a, {url: normUrl(a.url || '')})),
                         groups: draft.groups, profiles: draft.profiles, logos: draft.logos, autostart: $('set-auto').checked});
/* Auswahl einer App: Einträge aus dem Entwurf; eine gelöschte bleibt als solche stehen, statt still zur ersten zu werden */
const appGone = id => !!id && !draft.apps.some(a => a.id === id);
function appChoices(id, keep, apps) {
  const out = apps.map(a => [a.id, a.name || nameOf(a.url || '')]);
  if (keep && id && !apps.some(a => a.id === id)) out.unshift([id, (draft.apps.find(a => a.id === id) || {}).name || tx('app.appNichtMehrVorhanden')]);
  return out.length ? out : [['', tx('app.keineAppsVorhanden')]];
}
/* im Entwurf entfernt, aber noch in Benutzung: vor dem Speichern melden */
function appCheck(page, what, id) {
  if (appGone(id) && ((BOOT.cfg || {}).apps || []).some(a => a.id === id)) throw pageErr(page, tx('app.nutztAppEntferntHastWaehle', {what}));
}
let apps0 = '', ext0 = '', saving = false;
/* Fehler einer Seite: Meldung mit Namen des Teils, die Seite wird gezeigt */
const pageErr = (page, text) => Object.assign(new Error(text), {page});
/* Vor dem Speichern: Ausgefülltes übernehmen, unvollständige Apps melden (der Server ließe sie sonst still weg) */
function setCheck() {
  for (const x of ADD_FORMS) {
    if (!pending(x)) continue;
    const [f, , page] = x;
    if (f === 'set-add') addType('web');
    setMsg(''); $(f).requestSubmit();
    if (pending(x)) throw pageErr(page, $('set-msg').textContent || tx('app.dieseEingabeKonnteNicht'));
  }
  const a = draft.apps.find(x => x.mode !== 'widgets' && !isNative(x) && !urlOk(normUrl(x.url || '')));
  if (a) { setView = 'all'; setProf = '*'; drawApps(); throw Object.assign(pageErr('apps', tx('app.brauchtGueltigeAdresse', {name: a.name || tx('app.website')})), {app: a.id}); }
  draft.apps.forEach(x => { if (!x.name.trim()) x.name = x.url ? nameOf(x.url) : isNative(x) ? tx('app.app') : tx('app.widgets'); });
  const g = draft.groups.find(x => !x.name.trim()); if (g) throw pageErr('groups', tx('app.jederArbeitsbereichBraucht'));
  if (window.sideCheck) sideCheck();
  if (window.tdCheck) tdCheck();
}
/* Speichern: ein Teil nach dem anderen (Apps zuerst, darauf beziehen sich Widget-Felder und Seitenleiste). Schlägt einer
   fehl, bleibt das Fenster offen und nur die gespeicherten Teile gelten als gespeichert. Neu laden muss die Seite nur, wenn
   sich Apps, Arbeitsbereiche, Seitenleiste oder To Do geändert haben – alles andere wirkt sofort. */
$('set-save').onclick = async () => {
  if (saving) return;
  const step = async (name, page, fn) => { try { return await fn(); } catch (e) { throw pageErr(e.page || page, tx('app.nichtGespeichert', {name, message: e.message || tx('app.unbekannterFehler')})); } };
  try {
    setCheck(); saving = true; setMsg(tx('app.speichere')); $('set-save').disabled = true;
    const body = appsBody(), now = JSON.stringify(body);
    if (now !== apps0) await step(tx('app.apps'), 'apps', async () => { await UI.save('/api/apps', body); apps0 = now; needReload = true; });
    if (extSig() !== ext0) needReload = true;                     // Erweiterungen: Apps laden neu
    for (const k of boardsChanged().filter(k => k === 'all' || draft.groups.some(g => g.id === k))) {
      const g = draft.groups.find(x => x.id === k), b = draft.boards[k];
      await step(tx('app.arbeitsbereich', {zusatz: g ? g.name : tx('app.alle')}), 'groups', () => UI.save('/api/board', Object.assign({group: k}, b)));
      BOARDS[k] = JSON.parse(JSON.stringify(b));
      if (b.w.some(x => PANE_NAMES[x.t] && !USED_PANES.has(x.t))) needReload = true;   // neuer Seitenleisten-Bereich: muss eingerichtet werden
    }
    if (window.tdDirty && tdDirty()) await step(tx('app.toDo'), 'todo', async () => { if (await tdSavePrefs()) needReload = true; });
    if (window.sideSave) await step(tx('app.seitenleisteAussehen'), 'side', async () => { if (await sideSave()) needReload = true; });
    if (window.sysSave) await step(tx('app.startVerhalten'), 'general', () => sysSave());
    if ($('sys-lang').value !== LANG.code) await step(tx('app.sprache'), 'general', async () => { await UI.save('/api/settings', {lang: $('sys-lang').value}); needReload = true; });
    if (needReload) { saveGraphs(); location.reload(); return; }
    if (window.boardTabs) boardTabs();
    saving = false; setMsg(''); openSettings(false); UI.note(tx('app.einstellungenGespeichert'), {ms: 2500});
  } catch (e) {
    if (e.page) showSetPage(e.page);
    if (e.app) hlApp(e.app);
    setMsg(e.message || tx('app.speichernFehlgeschlagen'), true);
  } finally { saving = false; $('set-save').disabled = false; setMark(); }
};
$('set-msg').after(Object.assign(el('span', 'set-state', tx('app.nichtGespeicherteAenderungen')), {id: 'set-state', hidden: true}));

/* Erweiterungen (Chrome Web Store, z. B. Bitwarden): Einstellungsseite + Menü am Puzzle-Symbol */
const BITWARDEN = 'nngceckbapebfimnlniiiahkandclblb';
let EXTS = BOOT.extensions || [];
/* Wartendes Update einer Erweiterung; Name, Version und Rechte sind fremde Texte (nur textContent) */
const EXT_PERM = {tabs: tx('app.offeneTabsSehen'), history: tx('app.verlaufLesen'), bookmarks: tx('app.lesezeichenLesenAendern'), cookies: tx('app.cookiesLesen'), downloads: tx('app.downloadsVerwalten'), webRequest: tx('app.netzwerkverkehrMitlesen'),
  clipboardRead: tx('app.zwischenablageLesen'), nativeMessaging: tx('app.programmenPcSprechen'), '<all_urls>': tx('app.datenAllenWebsitesLesen'), scripting: tx('app.seitenVeraendern'), notifications: tx('app.meldungenZeigen'), geolocation: tx('app.standortLesen'), devtools_page: tx('app.entwicklerwerkzeugeErweitern')};
function extPerm(p) {
  const c = /^externally_connectable: (.+)$/.exec(p);
  const t = c ? (c[1].includes('://') ? tx('app.nachrichtenWebsitesAnnehmen') : c[1] === '*' ? tx('app.nachrichtenAllenAnderen') : tx('app.nachrichtenAnderen')) : EXT_PERM[p];
  return t ? t + ' (' + p + ')' : p;
}
function extUpd(x) {
  const u = x.update, box = el('div', 'ext-upd'), ok = u.state === 'bereit', perms = (u.neu || []).map(extPerm);
  box.append(UI.icon(ok ? 'reload' : 'warn'), el('span', '', ok ? tx('app.neueVersionWirdBeimNaechsten', {version: u.version}) : tx('app.neueVersionVerlangtNeue', {version: u.version, perms: perms.join(', ')})));
  if (ok) return box;
  const b = el('button', 'btn small', tx('app.zulassenAktualisieren')); b.type = 'button';
  b.onclick = async () => {
    b.disabled = true;
    try {
      const j = await UI.save('/api/ext/update/' + x.id, {ok: true, version: u.version});
      if (j && j.extension) EXTS = EXTS.map(y => y.id === x.id ? j.extension : y);
      extFill(); $('set-ext-msg').textContent = tx('app.versionWirdBeimNaechsten', {name: x.name, version: u.version});
    } catch (e) { $('set-ext-msg').textContent = e.message; b.disabled = false; if (e.status === 409 || e.status === 404) extLoad(); }
  };
  box.append(b); return box;
}
async function extLoad() {
  try { const r = await fetch('/api/ext'); if (!r.ok) return; EXTS = (await r.json()).extensions; extFill(); } catch (e) { /* beim nächsten Mal */ }
}
window.onExtUpdate = extLoad;
const extSig = () => JSON.stringify(EXTS.map(x => [x.id, x.version]));           // wartende Updates verlangen kein Neuladen der Seite
function extFill() {
  const box = $('set-ext-list'); box.textContent = '';
  if (!EXTS.length) box.append(el('p', 'sethint', tx('app.nochKeineErweiterung')));
  EXTS.forEach(x => {
    const row = el('div', 'set-row ext'), nm = el('span', 'extname', x.name), ver = el('small', '', x.version ? tx('app.version2', {version: x.version}) : '');
    const rm = rmBtn(tx('app.entfernen3', {name: x.name}), async () => {
      if (!await UI.confirm(tx('app.erweiterungWirdSofort'), {title: tx('app.entfernen4', {name: x.name}), ok: tx('app.entfernen2'), danger: true})) return;
      try { const r = await fetch('/api/ext/' + x.id, {method: 'DELETE'}); if (!r.ok) throw new Error();
            EXTS = EXTS.filter(y => y.id !== x.id); extFill(); $('set-ext-msg').textContent = tx('app.entferntAppsLadenKurzNeu', {name: x.name}); }
      catch (e) { $('set-ext-msg').textContent = tx('app.entfernenFehlgeschlagen'); }
    });
    row.append(nm, ver, rm); if (x.update) row.append(extUpd(x)); box.append(row);
  });
  $('set-ext-bw').hidden = EXTS.some(x => x.id === BITWARDEN);
  $('btn-ext').hidden = !(BOOT.webApp && EXTS.some(x => x.popup));
}
async function extInstall(ref) {
  const msg = $('set-ext-msg'), btns = document.querySelectorAll('#set-ext-add button, #set-ext-bw');
  msg.textContent = tx('app.ladeAusChromeWebStore'); btns.forEach(b => b.disabled = true);
  try {
    const r = await fetch('/api/ext/install', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ref: ref})});
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.message || tx('app.installationFehlgeschlagen'));
    EXTS = EXTS.filter(y => y.id !== j.extension.id).concat([j.extension]); $('set-ext-ref').value = '';
    extFill(); msg.textContent = tx('app.installiertAppsLadenKurzNeu', {name: j.extension.name});
  } catch (e) { msg.textContent = e.message || tx('app.installationFehlgeschlagen'); }
  btns.forEach(b => b.disabled = false);
}
const extIdIn = v => /(^|[^a-p])[a-p]{32}([^a-p]|$)/.test(v.toLowerCase());
$('set-ext-ref').oninput = () => { $('set-ext-go').textContent = extIdIn($('set-ext-ref').value) ? tx('app.installieren') : tx('app.suchen'); };
$('set-ext-add').onsubmit = e => {
  e.preventDefault(); const v = $('set-ext-ref').value.trim();
  if (extIdIn(v)) { extInstall(v); return; }
  post('/api/ext/store', {q: v});
  $('set-ext-msg').textContent = tx('app.chromeWebStoreOeffnetSich');
};
/* Installationen aus dem Store-Fenster erscheinen hier von selbst */
setInterval(async () => {
  if (!setOpen || setPage !== 'ext') return;
  try {
    const j = await (await fetch('/api/ext')).json();
    if (JSON.stringify(j.extensions) !== JSON.stringify(EXTS)) {
      const fresh = j.extensions.filter(x => !EXTS.some(y => y.id === x.id));
      EXTS = j.extensions; extFill();
      if (fresh.length) $('set-ext-msg').textContent = tx('app.installiertAppsLadenKurzNeu2', {fresh: fresh.map(x => x.name).join(', ')});
    }
  } catch (err) {}
}, 2000);
$('set-ext-bw').onclick = () => extInstall(BITWARDEN);
let extMenuEl = null;
function extMenu(on) {
  if (extMenuEl) { extMenuEl.remove(); extMenuEl = null; }
  extOpen = !!on; reportHole();
  if (!on) return;
  const m = el('div', 'ddmenu extmenu'); m.setAttribute('role', 'menu'); extMenuEl = m;
  EXTS.filter(x => x.popup).forEach(x => {
    const it = el('button', 'ddi', x.name); it.type = 'button'; it.setAttribute('role', 'menuitem');
    it.onclick = e => { e.stopPropagation(); extMenu(false); post('/api/ext/' + x.id + '/open', {app: aiKey}); };
    m.append(it);
  });
  document.body.append(m);
  const r = $('btn-ext').getBoundingClientRect();
  m.style.top = (r.bottom + 6) + 'px'; m.style.left = clampN(r.right - m.offsetWidth, 8, innerWidth - m.offsetWidth - 8) + 'px';
  const f = m.querySelector('button'); if (f) f.focus();
}
$('btn-ext').onclick = e => { e.stopPropagation(); extMenu(!extOpen); };
document.addEventListener('mousedown', e => { if (extOpen && !e.target.closest('.extmenu, #btn-ext')) extMenu(false); });
extFill();

/* ---------------- Graphen (eigener Canvas-Code: fließend, ohne Bibliothek) ---------------- */
class Graph {
  constructor(cv, colors, fixedMax, minMax) {
    this.cv = typeof cv === 'string' ? $(cv) : cv; this.cx = this.cv.getContext('2d');
    this.colors = colors; this.fixedMax = fixedMax; this.minMax = minMax || 1;
    this.N = 120;                                       // 120 Punkte x 1 s = 2 Minuten Verlauf
    this.data = colors.map(() => Array(this.N + 1).fill(0));
    this.count = 0; this.t0 = performance.now(); this.step = 2000; this.max = fixedMax || this.minMax;
    this.w = this.h = 0; this.smooth = (LOOK.graphs || {}).smooth !== false; this.fill = (LOOK.graphs || {}).fill !== false;
    this.s = 1;
    this.ro = new ResizeObserver(es => this.resize(es[es.length - 1])); this.watch();
  }
  /* Größe in echten Bildschirmpixeln beobachten: unabhängig von laufenden CSS-Animationen (scale), meldet sich auch bei
     anderem Monitor / Zoom -> die Kurven werden immer in voller Auflösung gezeichnet und bleiben scharf */
  watch() {
    try { this.ro.observe(this.cv, {box: 'device-pixel-content-box'}); } catch (e) { this.ro.observe(this.cv); }
  }
  /* Verlauf bleibt erhalten, nur die Zeichenfläche wechselt (Widget neu aufgebaut) */
  attach(cv) {
    if (this.cv === cv) return;
    this.ro.disconnect(); this.cv = cv; this.cx = cv.getContext('2d'); this.watch(); this.resize();
  }
  resize(entry) {
    const cv = this.cv, w = cv.clientWidth, h = cv.clientHeight;   // Layoutgröße (ohne transform), nicht getBoundingClientRect
    const d = entry && entry.devicePixelContentBoxSize && entry.devicePixelContentBoxSize[0];
    const dpr = devicePixelRatio || 1;
    const dw = Math.max(1, d ? d.inlineSize : Math.round(w * dpr)), dh = Math.max(1, d ? d.blockSize : Math.round(h * dpr));
    this.w = w; this.h = h;
    if (!w || !h) return;
    if (cv.width !== dw) cv.width = dw;
    if (cv.height !== dh) cv.height = dh;
    this.s = dw / w;
    this.cx.setTransform(dw / w, 0, 0, dh / h, 0, 0);
  }
  /* Linie genau auf ein Bildschirmpixel legen (sonst verschwommene 2-Pixel-Linien) */
  px(v) { return (Math.round(v * this.s) + .5) / this.s; }
  push(vals, stepMs) {
    vals.forEach((v, i) => { const a = this.data[i]; a.push(v); a.shift(); });
    this.count++; this.t0 = performance.now(); this.step = stepMs;
  }
  draw(now, dt) {
    const {cx, w, h, N} = this;
    if (!w || !h) return;
    cx.clearRect(0, 0, w, h);
    let peak = 0;
    if (this.fixedMax) this.max = this.fixedMax;
    else {                                              // automatische Skala, sanft nachgeführt
      this.data.forEach(a => a.forEach(v => { if (v > peak) peak = v; }));
      this.max += (Math.max(this.minMax, peak * 1.2) - this.max) * (1 - Math.exp(-dt * 3));
    }
    const frac = clampN((now - this.t0) / this.step, 0, 1), sx = w / (N - 1);
    const X = i => w + sx * (1 - frac) - (N - i) * sx;
    cx.lineWidth = 1 / this.s; cx.strokeStyle = 'rgba(214,226,250,.06)'; cx.beginPath();
    for (let k = 1; k < 4; k++) { const y = this.px(h * k / 4); cx.moveTo(0, y); cx.lineTo(w, y); }
    for (let i = 0; i <= N; i++) { if ((this.count - N + i) % 10 === 0) { const x = this.px(X(i)); cx.moveTo(x, 0); cx.lineTo(x, h); } }
    cx.stroke();
    const pad = 2, Y = v => h - pad - clampN(v / this.max, 0, 1) * (h - pad * 2);
    this.data.forEach((a, s) => {
      const c = this.colors[s];
      cx.beginPath(); cx.moveTo(X(0), Y(a[0]));
      if (this.smooth) for (let i = 1; i < N; i++) { const mx = (X(i) + X(i + 1)) / 2, my = (Y(a[i]) + Y(a[i + 1])) / 2; cx.quadraticCurveTo(X(i), Y(a[i]), mx, my); }
      else for (let i = 1; i < N; i++) cx.lineTo(X(i), Y(a[i]));
      cx.lineTo(X(N), Y(a[N]));
      cx.strokeStyle = 'rgb(' + c + ')'; cx.lineWidth = 1.8; cx.lineJoin = 'round'; cx.stroke();
      if (!this.fill) return;
      cx.lineTo(X(N), h); cx.lineTo(X(0), h); cx.closePath();
      const g = cx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, 'rgba(' + c + ',.30)'); g.addColorStop(1, 'rgba(' + c + ',.04)');
      cx.fillStyle = g; cx.fill();
    });
  }
}
/* Verläufe laufen immer mit (auch wenn der Graph gerade nicht als Widget zu sehen ist) */
const cvs = () => document.createElement('canvas');
const graphs = {
  cpu: new Graph(cvs(), ['0,210,255'], 100),
  gpu: new Graph(cvs(), ['34,197,94'], 100),
  ram: new Graph(cvs(), ['168,85,247'], 100),
  net: new Graph(cvs(), ['255,159,28', '255,99,146'], 0, .5),
};
/* Verlauf über ein Neuladen der Seite retten (z. B. nach dem Speichern der Einstellungen): sonst begännen alle Graphen
   wieder bei null. Die Lücke (Sekunden des Neuladens) wird mit dem letzten Wert gefüllt. */
function saveGraphs() {
  try {
    sessionStorage.setItem('aio-graphs', JSON.stringify({t: Date.now(),
      g: Object.fromEntries(Object.entries(graphs).map(([k, g]) => [k, {data: g.data, count: g.count, max: g.max}]))}));
  } catch (e) { /* voll oder gesperrt: dann eben ohne */ }
}
addEventListener('pagehide', saveGraphs);
(() => {
  let s = null;
  try { s = JSON.parse(sessionStorage.getItem('aio-graphs') || 'null'); sessionStorage.removeItem('aio-graphs'); } catch (e) { return; }
  if (!s || !s.g || Date.now() - s.t > 120000) return;
  const gap = Math.max(0, Math.round((Date.now() - s.t) / 1000));
  Object.entries(s.g).forEach(([k, v]) => {
    const g = graphs[k];
    if (!g || !v || !Array.isArray(v.data) || v.data.length !== g.data.length || v.data.some((a, i) => !Array.isArray(a) || a.length !== g.data[i].length)) return;
    g.data = v.data.map(a => { const b = a.map(Number); for (let i = 0; i < gap; i++) { b.push(b[b.length - 1]); b.shift(); } return b; });
    g.count = (+v.count || 0) + gap;
    if (!g.fixedMax && +v.max > 0) g.max = +v.max;
  });
})();
(function loop() {
  let last = performance.now(), acc = 0;
  const frame = now => {
    const dt = (now - last) / 1000; last = now; acc += dt;
    const fps = (LOOK.graphs || {}).fps || 30;
    if (!document.hidden && acc >= 1 / fps - .002) {
      Object.values(graphs).forEach(g => { if (g.cv.isConnected) g.draw(now, acc); });
      if (bxOpen && window.bxDraw) bxDraw(now, acc);      // große Ansicht (z. B. alle Graphen)
      if (window.boardDraw) boardDraw(now, acc);           // Graphen im Widget-Feld
      if (pmOpen) perfDraw(now, acc);                     // großes Leistungsfenster
      acc = 0;
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
})();

const rowsTxt = (rows, unit) => rows.length ? rows.map(r => '  [' + (r[2] ? 'x' : ' ') + '] ' + String(r[1]).padStart(11) + ' B/s  ' + r[0]).join('\n') : '  ' + tx('app.keineDaten');
async function diagRefresh() {
  try {
    const d = await (await fetch('/api/diag')).json(), s = d.shown || {};
    $('diag-pre').textContent = [
      tx('app.messwerteDiagnoseEsc', {zusatz: d.age == null ? tx('app.keineDatenGross') : tx('app.letzteMessungVorS', {age: d.age})}),
      '',
      tx('app.cpuUtilityTaskManagerTime', {cpu_utility: d.cpu_utility, cpu_time: d.cpu_time, cpu_psutil: d.cpu_psutil}),
      '      ' + tx('app.angezeigtWirdCpuMethodOben', {cpu_method: d.cpu_method, cpu: s.cpu}),
      '',
      tx('app.gpuAngezeigtEngineVram', {gpu: s.gpu, gpu_eng: s.gpu_eng, vram: JSON.stringify(d.vram)}),
      d.gpu_engines.map(e => '      ' + String(e[1]).padStart(6) + ' %  ' + e[0]).join('\n'),
      '',
      tx('app.netzwerkAngezeigtSAdapter', {net_down: s.net_down, net_up: s.net_up, net_unit: s.net_unit, nics: (s.nics || []).join(', ')}),
      '  ' + tx('app.empfangenXWird'), rowsTxt(d.rx),
      '  ' + tx('app.gesendet'), rowsTxt(d.tx),
    ].join('\n');
  } catch (e) {}
}
function toggleDiag(on) {
  diagOpen = on; $('diag').hidden = !on; clearInterval(diagTimer);
  if (on) { diagRefresh(); diagTimer = setInterval(diagRefresh, 1000); }
  reportHole();
}
$('diag-close').onclick = () => toggleDiag(false);
$('diag')._esc = () => toggleDiag(false);

const fmtRate = (v, unit) => unit === 'Mbit'
  ? (v >= 100 ? tx('app.mbitS', {v: UI.num(v)}) : v >= 1 ? tx('app.mbitS', {v: UI.num(v, 1)}) : Math.round(v * 1000) + ' kbit/s')
  : (v >= 1 ? UI.num(v, 1) + ' MB/s' : Math.round(v * 1000) + ' KB/s');
const pct = (v, n) => UI.num(v, n) + '\u00a0%', gb = v => typeof v === 'number' ? UI.num(v, 1) : v;
let statSeq = -1;
async function pollStats() {
  const d = await (await fetch('/api/stats')).json();
  if (d.seq === undefined || d.seq === statSeq) return;
  statSeq = d.seq;
  const ms = (d.interval || 2) * 1000, tt = d.gpu_temp;
  const tcol = tt == null ? 'var(--sub)' : (tt >= 90 ? '#ff6b81' : tt >= 80 ? '#fbbf24' : '#7dd3fc');
  const put = (id, html, title) => { const e = $(id); if (!e) return; e.innerHTML = html; if (title != null) e.title = title; };   // Kachel evtl. nicht gezeigt
  put('cpu-val', pct(d.cpu), d.cpu_src || '');
  put('gpu-val', (d.gpu == null ? '–' : pct(d.gpu)) + (d.gpu_vram ? ' <small>' + UI.num(d.gpu_vram[0], 1) + ' / ' + UI.num(d.gpu_vram[1], d.gpu_vram[1] % 1 ? 1 : 0) + ' GB</small>' : '') +
    ' <small style="color:' + tcol + '" title="' + (tt == null ? tx('app.temperatur2') : tx('app.gpuTemperatur')) + '">' + (tt == null ? '– °C' : Math.round(tt) + ' °C') + '</small>',
    d.gpu_eng ? tx('app.hoechsteGpuEngineWieTask', {gpu_eng: d.gpu_eng}) : tx('app.gpuAuslastung'));
  put('ram-val', UI.num(d.ram_used, 1) + ' / ' + UI.num(d.ram_total, 1) + ' <small>GB</small>');
  put('net-val', '↓ ' + fmtRate(d.net_down, d.net_unit) + ' <small>↑ ' + fmtRate(d.net_up, d.net_unit) + '</small>',
    d.nics && d.nics.length ? tx('app.adapterMeistenVerkehr', {nics: d.nics.join(', ')}) : tx('app.netzwerk'));
  if (d.net_min) graphs.net.minMax = d.net_min;
  if (d.online != null) netState(d.online);
  if ('vol' in d) volFromServer(d.vol);
  if (d.weather) { const i = d.weather.indexOf(' '); $('w-ico').textContent = d.weather.slice(0, i); M.digit($('w-temp'), d.weather.slice(i + 1)); }
  graphs.cpu.push([d.cpu], ms); graphs.gpu.push([d.gpu == null ? 0 : d.gpu], ms);
  graphs.ram.push([d.ram_percent], ms); graphs.net.push([d.net_down, d.net_up], ms);
  lastStat = d;
}
let lastStat = null;
every(pollStats, 500);

/* ---------------- Großes Leistungsfenster: Klick auf CPU / GPU / RAM / Netzwerk (wie im Task-Manager) ---------------- */
const PERF = {
  cpu: {title: 'CPU', rgb: '0,210,255'},
  gpu: {title: 'GPU', rgb: '34,197,94'},
  ram: {title: tx('app.arbeitsspeicher'), rgb: '168,85,247'},
  net: {title: tx('app.netzwerk'), rgb: '255,159,28'},
};
let pmKind = null, pmGraph = null, pmCard = null, pmTimer = 0, pmEngs = [], pmPeak = [0, 0], pmClosing = false, pmFail = 0;
const fmtUp = s => { const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
  return (d ? d + ' d ' : '') + String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ':' + String(Math.floor(s % 60)).padStart(2, '0'); };
const fmtMB = mb => mb >= 1024 ? UI.num(mb / 1024, 1) + ' GB' : UI.num(mb) + ' MB';
const fmtNum = n => UI.num(n);

function stat(k, v, unit) {
  const d = el('div', 'p-stat'); d.append(el('div', 'k', k));
  const vv = el('div', 'v', v == null || v === '' ? '–' : String(v)); if (unit && v != null) vv.append(el('small', '', unit));
  d.append(vv); return d;
}
function procList(rows, val, frac) {
  const box = document.createDocumentFragment();
  if (!rows || !rows.length) { box.append(el('div', 'p-sub', tx('app.keineDaten2'))); return box; }
  rows.forEach(r => {
    const row = el('div', 'p-proc'), nm = el('div', 'nm', r.name);
    if (r.n > 1) nm.append(el('small', '', '(' + r.n + ')'));
    const bar = el('div', 'bar'), i = el('i'); i.style.width = clampN(frac(r) * 100, 0, 100) + '%'; bar.append(i);
    row.append(nm, el('div', 'vl', val(r)), bar); box.append(row);
  });
  return box;
}
function kv(pairs) {
  const d = el('div', 'p-kv');
  pairs.forEach(([k, v]) => { if (v != null && v !== '') d.append(el('span', '', k), el('b', '', String(v))); });
  return d;
}

function openPerf(kind, card) {
  if (pmOpen || pmClosing) return;
  const p = PERF[kind], src = graphs[kind];
  pmKind = kind; pmCard = card; pmOpen = true; pmPeak = [0, 0]; pmFail = 0;
  const box = $('pm-box');
  box.style.setProperty('--c', p.rgb.replace(/,/g, ' '));
  $('pm-title').textContent = p.title; $('pm-sub').textContent = ''; $('pm-big').textContent = '–';
  $('pm-stats').textContent = ''; $('pm-extra').textContent = ''; $('pm-right').textContent = '';
  $('pm-right-h').textContent = kind === 'net' ? tx('app.verbindung') : kind === 'gpu' ? tx('app.prozesseGpu') : tx('app.prozesse');
  const leg = $('pm-legend'); leg.textContent = '';
  if (kind === 'net') [[tx('app.empfangen'), src.colors[0]], [tx('app.gesendet2'), src.colors[1]]].forEach(([t, c]) => {
    const s = el('span', '', t), i = el('i'); i.style.background = 'rgb(' + c + ')'; s.prepend(i); leg.append(s); });
  const span = (src.N * (src.step || 1000)) / 1000;
  $('pm-ax-span').textContent = span >= 90 ? tx('app.minuten', {span: Math.round(span / 60)}) : tx('app.sekunden', {span: Math.round(span)});
  $('pm-ax-top').textContent = kind === 'net' ? '' : pct(100);
  $('pm').hidden = false;
  if (!pmGraph) pmGraph = new Graph('pm-canvas', src.colors, src.fixedMax, src.minMax);
  pmGraph.colors = src.colors; pmGraph.fixedMax = src.fixedMax; pmGraph.minMax = src.minMax; pmGraph.max = src.max;
  pmGraph.resize();
  pmEngs = [];
  M.zoomFrom(box, card.getBoundingClientRect());     // aus der Kachel heraus aufziehen (motion.js)
  M.fade($('pm'));
  reportHole();
  perfRefresh(); clearInterval(pmTimer); pmTimer = setInterval(perfRefresh, 1000);
  box.tabIndex = -1; box.focus({preventScroll: true});            // nicht das ✕: sonst Fokusrahmen nach jedem Mausklick
}
function closePerf() {
  if (!pmOpen || pmClosing) return;
  pmClosing = true; clearInterval(pmTimer);
  const done = () => { $('pm').hidden = true; $('pm').classList.remove('closing'); pmOpen = false; pmClosing = false; pmKind = null; reportHole(); pmCard && pmCard.focus && pmCard.focus({preventScroll: true}); };
  $('pm').classList.add('closing');
  M.done(M.zoomTo($('pm-box'), pmCard && pmCard.isConnected ? pmCard.getBoundingClientRect() : null), done);
}

function perfDraw(now, dt) {
  const src = graphs[pmKind];
  if (!src || !pmGraph) return;
  pmGraph.data = src.data; pmGraph.count = src.count; pmGraph.t0 = src.t0; pmGraph.step = src.step;   // gleicher Verlauf wie die Kachel
  pmGraph.draw(now, dt);
  if (pmKind === 'net' && lastStat) $('pm-ax-top').textContent = fmtRate(pmGraph.max, lastStat.net_unit);
  pmEngs.forEach(g => g.draw(now, dt));
}

async function perfRefresh() {
  const kind = pmKind;
  let d;
  try { const r = await fetch('/api/stats/detail/' + kind); if (!r.ok) throw 0; d = await r.json(); if (!d || !d.kind) throw 0; }
  catch (e) {                                                          // alte Werte stehen lassen, erst nach drei Ausfällen melden
    if (pmOpen && kind === pmKind && (++pmFail === 3 || (pmFail === 1 && !$('pm-stats').firstChild))) $('pm-right').replaceChildren(UI.fail(tx('app.messwerteSindGeradeNicht'), perfRefresh));
    return;
  }
  pmFail = 0;
  if (!pmOpen || kind !== pmKind || !d || d.kind !== kind) return;
  const S = $('pm-stats'), X = $('pm-extra'), R = $('pm-right'), big = $('pm-big');
  S.textContent = ''; R.textContent = '';
  const ms = (lastStat && lastStat.interval || 1) * 1000;
  if (kind === 'cpu') {
    $('pm-sub').textContent = d.name || '';
    big.textContent = d.cpu == null ? '–' : pct(d.cpu);
    S.append(stat(tx('app.auslastung'), d.cpu == null ? null : Math.round(d.cpu), '%'),
      stat(tx('app.geschwindigkeit'), d.cur_mhz ? UI.num(d.cur_mhz / 1000, 2) : null, tx('app.ghz')),
      stat(tx('app.basistakt'), d.base_mhz ? UI.num(d.base_mhz / 1000, 2) : null, tx('app.ghz')),
      stat(tx('app.kerneThreads'), d.cores + ' / ' + d.threads),
      stat(tx('app.prozesse'), fmtNum(d.processes)), stat(tx('app.threads'), fmtNum(d.thread_count)),
      stat(tx('app.handles'), fmtNum(d.handles)), stat(tx('app.betriebszeit'), fmtUp(d.uptime)));
    if (!X.firstChild || X.dataset.k !== 'cpu') {
      X.textContent = ''; X.dataset.k = 'cpu';
      X.append(el('h4', '', tx('app.logischeProzessoren')));
      const g = el('div', 'p-cores'); (d.per_core || []).forEach((_, i) => {
        const c = el('div', 'p-core'); c.append(el('i'), el('span', '', '#' + i), el('b', '', pct(0))); g.append(c); });
      X.append(g);
    }
    X.querySelectorAll('.p-core').forEach((c, i) => {
      const v = (d.per_core || [])[i] || 0; c.querySelector('i').style.height = clampN(v, 0, 100) + '%'; c.querySelector('b').textContent = pct(v); });
    R.append(procList(d.top, r => pct(r.cpu, 1), r => r.cpu / 100));
  } else if (kind === 'gpu') {
    $('pm-sub').textContent = d.name || '';
    big.textContent = d.gpu == null ? '–' : pct(d.gpu);
    const vf = d.vram_used != null && d.vram_total ? d.vram_used / d.vram_total : null;
    S.append(stat(tx('app.auslastung'), d.gpu == null ? null : Math.round(d.gpu), '%'),
      stat(tx('app.staerksteEngine'), d.engine ? ((d.engines || []).find(e => e.type === d.engine) || {}).label || d.engine : null),
      stat(tx('app.grafikspeicher'), d.vram_used != null ? gb(d.vram_used) + ' / ' + (d.vram_total ? gb(d.vram_total) : '?') : null, 'GB'),
      stat(tx('app.speicherBelegt'), vf == null ? null : Math.round(vf * 100), '%'),
      stat(tx('app.temperatur'), d.temp == null ? null : Math.round(d.temp), '°C'),
      ...(d.power != null ? [stat(tx('app.leistungsaufnahme'), Math.round(d.power), 'W')] : []),
      ...(d.fan != null || d.rpm != null ? [stat(tx('app.luefter'), d.fan != null ? pct(d.fan) + (d.rpm ? ' · ' + Math.round(d.rpm) + ' U/min' : '') : Math.round(d.rpm) + ' U/min')] : []),
      ...(d.clock != null ? [stat(tx('app.grafiktakt'), Math.round(d.clock), tx('app.mhz'))] : []),
      stat(tx('app.betriebszeit'), fmtUp(d.uptime)));
    if (X.dataset.k !== 'gpu' || X.querySelectorAll('.p-eng').length !== (d.engines || []).length) {
      X.textContent = ''; X.dataset.k = 'gpu'; pmEngs = [];
      X.append(el('h4', '', tx('app.engines')));
      const g = el('div', 'p-engs'); X.append(g);
      (d.engines || []).forEach((e, i) => {
        const c = el('div', 'p-eng'), t = el('div', 't'); t.append(el('span', '', e.label), el('b', '', pct(0)));
        const cv = el('div', 'cv'), can = document.createElement('canvas'); can.id = 'pm-eng-' + i; cv.append(can);
        c.append(t, cv); g.append(c);
        const gr = new Graph(can.id, [PERF.gpu.rgb], 100); gr.N = 60; gr.data = [Array(61).fill(0)]; pmEngs.push(gr);
      });
    }
    (d.engines || []).forEach((e, i) => {
      const g = pmEngs[i]; if (g) g.push([e.pct], ms);
      const b = X.querySelectorAll('.p-eng .t b')[i]; if (b) b.textContent = pct(e.pct); });
    R.append(procList(d.top, r => pct(r.pct, 1), r => r.pct / 100));
    if (d.temp == null) R.append(el('div', 'p-sub', d.vendor === 'nvidia' || d.vendor === 'intel'
      ? tx('app.temperaturGrafiktreiber') : tx('app.temperatur2')));
    if (d.src) R.append(el('div', 'p-sub', tx('app.werteVomTreiber', {src: d.src})));
  } else if (kind === 'ram') {
    $('pm-sub').textContent = tx('app.gbArbeitsspeicher', {total: gb(d.total)});
    big.textContent = ''; big.append(document.createTextNode(gb(d.used) + ' GB'), el('small', '', '/ ' + gb(d.total) + ' GB'));
    S.append(stat(tx('app.verwendung'), gb(d.used), 'GB'), stat(tx('app.verfuegbar'), gb(d.available), 'GB'), stat(tx('app.auslastung'), Math.round(d.percent), '%'),
      stat(tx('app.zugesichert'), d.commit != null ? gb(d.commit) + ' / ' + gb(d.commit_limit) : null, 'GB'),
      stat(tx('app.zwischengespeichert'), gb(d.cache), 'GB'), stat(tx('app.auslagerungsdatei'), gb(d.swap_used) + ' / ' + gb(d.swap_total), 'GB'),
      stat(tx('app.ausgelPool'), d.paged != null ? fmtMB(d.paged) : null), stat(tx('app.nichtAusgelPool'), d.nonpaged != null ? fmtMB(d.nonpaged) : null));
    X.dataset.k = 'ram'; X.textContent = '';
    X.append(el('h4', '', tx('app.speicheraufteilung')));
    const used = d.used / d.total, cache = Math.min(d.cache || 0, d.available) / d.total, bar = el('div', 'p-membar');
    [[used, 'rgb(' + PERF.ram.rgb + ')'], [cache, 'rgba(' + PERF.ram.rgb + ',.35)'], [1 - used - cache, 'transparent']].forEach(([f, c]) => {
      const i = el('i'); i.style.width = clampN(f * 100, 0, 100) + '%'; i.style.background = c; bar.append(i); });
    const lg = el('div', 'p-memleg');
    [[tx('app.verwendung'), 'rgb(' + PERF.ram.rgb + ')'], [tx('app.zwischengespeichertFrei'), 'rgba(' + PERF.ram.rgb + ',.35)'], [tx('app.frei'), 'rgb(var(--grey)/.12)']].forEach(([t, c]) => {
      const s = el('span', '', t), b = el('b'); b.style.background = c; s.prepend(b); lg.append(s); });
    X.append(bar, lg);
    R.append(procList(d.top, r => fmtMB(r.mem), r => r.mem / 1024 / d.total));
  } else if (kind === 'net') {
    $('pm-sub').textContent = (d.link || tx('app.netzwerk')) + (d.adapter ? ' · ' + d.adapter : '');
    pmPeak = [Math.max(pmPeak[0], d.down || 0), Math.max(pmPeak[1], d.up || 0)];
    big.textContent = ''; big.append(document.createTextNode('↓ ' + fmtRate(d.down || 0, d.unit)), el('small', '', '↑ ' + fmtRate(d.up || 0, d.unit)));
    S.append(stat(tx('app.empfangen'), fmtRate(d.down || 0, d.unit)), stat(tx('app.gesendet2'), fmtRate(d.up || 0, d.unit)),
      stat(tx('app.spitzeSeitOeffnen'), fmtRate(pmPeak[0], d.unit)), stat(tx('app.spitzeSeitOeffnen2'), fmtRate(pmPeak[1], d.unit)),
      stat(tx('app.verbindungsgeschw'), d.speed ? (d.speed >= 1000 ? tx('app.gbitS', {speed: UI.num(d.speed / 1000, d.speed % 1000 ? 1 : 0)}) : tx('app.mbitS2', {speed: d.speed})) : null),
      stat(tx('app.betriebszeit'), fmtUp(d.uptime)));
    X.dataset.k = 'net'; X.textContent = '';
    X.append(el('h4', '', tx('app.seitSystemstart')), kv([[tx('app.empfangen'), gb(d.recv_total) + ' GB'], [tx('app.gesendet2'), gb(d.sent_total) + ' GB']]));
    R.append(kv([[tx('app.verbindung'), d.name], [tx('app.adapter'), d.adapter], [tx('app.art'), d.link], [tx('app.ipv4'), d.ipv4], [tx('app.ipv6'), d.ipv6]]));
  }
}

/* Graph-Kachel klickbar machen (von widgets.js für jede neu gebaute Kachel aufgerufen) */
function bindGraphCard(card, kind) {
  card.tabIndex = 0; card.setAttribute('role', 'button');
  card.setAttribute('aria-label', PERF[kind].title);
  card.addEventListener('click', () => graphClick(kind, card));
  card.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); graphClick(kind, card); } });
}
/* Klick auf einen Graphen: Einstellung je Graph ("std" = Standard für alle Graphen), siehe Layout & Widgets → Beim Klicken */
function graphAction(kind) {
  const c = (LOOK.widgets || {}).click || {}, a = c[kind] || 'std';
  return a === 'std' ? (c.graphs || 'detail') : a;
}
function graphClick(kind, card) {
  const a = graphAction(kind);
  if (a === 'detail') openPerf(kind, card);
  else if (a === 'all' && window.openBig) openBig('graphs', card);
}
$('pm').addEventListener('mousedown', e => { if (e.target === $('pm')) closePerf(); });    // Klick auf den dunklen Hintergrund
$('pm-close').onclick = closePerf;
$('pm-diag').onclick = () => toggleDiag(true);
$('pm')._esc = closePerf;
addEventListener('keydown', e => { if (e.key === 'Escape' && bxOpen && !$('bx')._esc && window.closeBig) closeBig(); });

/* ---------------- Cover + Farbe ---------------- */
function boost(rgb) {
  let r = rgb[0] / 255, g = rgb[1] / 255, b = rgb[2] / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  let h = 0, s = 0, l = (mx + mn) / 2;
  if (mx !== mn) {
    const d = mx - mn;
    s = l > .5 ? d / (2 - mx - mn) : d / (mx + mn);
    h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h /= 6;
  }
  if (s > .12) s = Math.max(s, .55);
  l = clampN(l, .5, .68);
  const f = (p, q, t) => {
    if (t < 0) t += 1; if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  if (s === 0) { const v = Math.round(l * 255); return [v, v, v]; }
  const q = l < .5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  return [f(p, q, h + 1 / 3), f(p, q, h), f(p, q, h - 1 / 3)].map(v => Math.round(v * 255));
}
function coverColor(img) {
  try {
    const c = document.createElement('canvas'); c.width = c.height = 16;
    const x = c.getContext('2d', {willReadFrequently: true});
    x.drawImage(img, 0, 0, 16, 16);
    const d = x.getImageData(0, 0, 16, 16).data;
    let r = 0, g = 0, b = 0, w = 0;
    for (let i = 0; i < d.length; i += 4) {
      const R = d[i], G = d[i + 1], B = d[i + 2], mx = Math.max(R, G, B), mn = Math.min(R, G, B), sat = (mx - mn) / (mx || 1);
      const wt = .1 + sat * sat * 3 + (mx / 255) * .3;
      r += R * wt; g += G * wt; b += B * wt; w += wt;
    }
    return boost([r / w, g / w, b / w]);
  } catch (e) { return null; }
}
let coverTok = 0;
function setCover(url, again) {
  const img = $('cover'), bg = $('lyr-bg'), root = document.documentElement, tok = ++coverTok;   // nur das zuletzt angeforderte Bild zählt
  const fixed = (LOOK.ui || {}).accent === 'fixed';                 // feste Akzentfarbe: Cover färbt nichts um
  // kein Cover (Songwechsel: das neue kommt meist gleich): erst nach 3,5 s leeren – sonst blitzen Platzhalter und Standardfarbe kurz auf
  // Bis dahin wird das alte Cover sofort abgedunkelt, damit es nicht als Cover des neuen Songs durchgeht.
  img.classList.toggle('wait', !url);
  if (!url) { setTimeout(() => { if (tok !== coverTok) return;
    img.classList.remove('on', 'wait'); img.removeAttribute('src'); bg.style.backgroundImage = 'none'; window.lastCoverRgb = null;
    if (!fixed) { root.style.removeProperty('--cover'); root.style.removeProperty('--ink'); } }, 3500); return; }
  const t = new Image();
  t.onload = () => {
    if (tok !== coverTok) return;                              // inzwischen kam ein neueres Cover (schneller Songwechsel)
    img.src = url; img.classList.add('on'); pulse(img, 'cover-pop'); bg.style.backgroundImage = 'url(' + url + ')';
    const c = coverColor(t); window.lastCoverRgb = c;
    if (c && (LOOK.ui || {}).accent !== 'fixed') { root.style.setProperty('--cover', c.join(' ')); root.style.setProperty('--ink', inkOf(c).join(' ')); }
  };
  t.onerror = () => {                                          // einmal erneut, dann wie „kein Cover“ (sonst bliebe das alte stehen)
    if (tok !== coverTok) return;
    img.classList.add('wait');
    if (again) setCover(null); else setTimeout(() => { if (tok === coverTok) setCover(url, true); }, 1500);
  };
  t.src = url;
}

/* ---------------- Player + Lyrics ---------------- */
/* Der Server liefert alle 1 s die echte Position; dazwischen läuft die Uhr lokal (exakt, ohne Ruckeln). */
let lyricsVersion = -1, coverVer = -1, lines = [], lineEls = [], activeIdx = -2, synced = true;
let dragging = false, seekHoldUntil = 0, userScrollUntil = 0, browseTimer = 0;
const base = {pos: 0, dur: 0, playing: false, at: performance.now()};
const curPos = () => clampN(base.pos + (base.playing ? (performance.now() - base.at) / 1000 : 0), 0, base.dur > 0 ? base.dur : 1e9);
let playHoldUntil = 0;
const held = () => dragging || Date.now() < seekHoldUntil;
const fmtT = s => { s = Math.max(0, Math.floor(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

/* Lyrics-Engine: Position kommt aus der lokalen Uhr, die Animation ist zeitbasiert (dt-genau) und bewegt nur
   transform. Ruckelt das Fenster (Verschieben, Größe ändern, Last), holt sie beim nächsten Bild exakt auf. */
const vp = $('lyr-scroll'), track = $('lyr-track'), emptyEl = $('lyr-empty');
const LY = {y: 0, user: 0, vh: 0, th: 0, tops: [], hs: [], last: performance.now(), snap: true, browseUntil: 0, moved: false, browsing: false};
function layoutLyrics() {
  LY.vh = vp.clientHeight;
  if (!LY.vh) return;
  const p = synced && lines.length ? Math.round(LY.vh * .42) : 16;
  track.style.paddingTop = track.style.paddingBottom = p + 'px';
  LY.tops = lineEls.map(e => e.offsetTop); LY.hs = lineEls.map(e => e.offsetHeight); LY.th = track.offsetHeight;
}
function padLyrics() { layoutLyrics(); }
new ResizeObserver(layoutLyrics).observe(vp);
new ResizeObserver(layoutLyrics).observe(track);
const lyMax = () => Math.max(0, LY.th - LY.vh);

function renderLyrics(status) {
  track.replaceChildren(); lineEls = []; activeIdx = -2; LY.user = 0; LY.snap = true;
  vp.classList.toggle('plain', !synced && lines.length > 0);
  emptyEl.hidden = lines.length > 0;
  if (!lines.length) {
    const ic = el('b'); ic.append(UI.icon('music'));
    emptyEl.replaceChildren(ic, document.createTextNode(
      status === 'loading' ? tx('app.sucheLyrics') : status === 'none' ? tx('app.keineLyricsGefunden') : tx('app.starteSongSpotify')));
    layoutLyrics(); return;
  }
  lines.forEach((l, i) => {
    const d = el('div', 'lyric far', l.text); d.dataset.t = l.text;
    if (synced) d.onclick = () => { if (LY.moved) return; LY.browseUntil = 0; seekTo(l.time); setActive(i); };
    track.append(d); lineEls.push(d);
  });
  layoutLyrics();
}
function setActive(idx) {
  if (idx === activeIdx) return;
  activeIdx = idx;
  lineEls.forEach((e, i) => {
    const d = Math.abs(i - idx), far = d > 6;
    e.classList.toggle('far', far);
    if (!far) e.style.setProperty('--d', Math.min(d, 5));
    e.classList.toggle('active', i === idx);
  });
}
function autoTarget() {
  if (!LY.tops.length || activeIdx < 0) return 0;
  return clampN(LY.tops[activeIdx] + LY.hs[activeIdx] / 2 - LY.vh / 2, 0, lyMax());
}
function lyrFrame(now) {
  requestAnimationFrame(lyrFrame);
  const dt = Math.min((now - LY.last) / 1000, .066); LY.last = now;   // nach einem Hänger nicht springen, sondern zügig nachziehen
  if (document.hidden || !lineEls.length || !LY.vh || !$('pane-lyrics').classList.contains('on')) return;
  if (synced && !held()) {                                  // aktive Zeile (letzte mit time <= Position) per binärer Suche
    const t = curPos() + LYRIC_LEAD;
    let lo = 0, hi = lines.length - 1, idx = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (lines[m].time <= t) { idx = m; lo = m + 1; } else hi = m - 1; }
    setActive(idx);
  }
  const browsing = now < LY.browseUntil;
  if (browsing !== LY.browsing) { LY.browsing = browsing; vp.classList.toggle('browsing', browsing); }
  const tgt = (browsing || !synced) ? clampN(LY.user, 0, lyMax()) : autoTarget(), diff = tgt - LY.y;
  if (LY.snap) { LY.y = tgt; LY.snap = false; }
  else {
    const k = browsing ? 22 : 5.5 + Math.min(Math.abs(diff) / LY.vh, 3) * 4;   // weiter Weg = etwas schneller
    LY.y += diff * (1 - Math.exp(-dt * k));
    if (Math.abs(tgt - LY.y) < .05) LY.y = tgt;
  }
  track.style.transform = 'translate3d(0,' + (-LY.y).toFixed(2) + 'px,0)';
}
requestAnimationFrame(lyrFrame);
(function () {                                              // Mausrad + Ziehen zum Blättern
  const userBase = () => (performance.now() < LY.browseUntil || !synced) ? LY.user : LY.y;
  vp.addEventListener('wheel', e => {
    e.preventDefault();
    LY.user = clampN(userBase() + e.deltaY * (e.deltaMode === 1 ? 16 : 1), 0, lyMax());
    LY.browseUntil = performance.now() + 3500;
  }, {passive: false});
  let drag = null;
  vp.addEventListener('pointerdown', e => { drag = {y: e.clientY, start: userBase(), id: e.pointerId, moved: false}; });
  vp.addEventListener('pointermove', e => {
    if (!drag) return;
    const dy = drag.y - e.clientY;
    if (!drag.moved && Math.abs(dy) > 5) { drag.moved = true; LY.moved = true; vp.setPointerCapture(drag.id); }
    if (drag.moved) { LY.user = clampN(drag.start + dy, 0, lyMax()); LY.browseUntil = performance.now() + 3500; }
  });
  const end = () => { if (drag && drag.moved) setTimeout(() => { LY.moved = false; }, 0); drag = null; };
  vp.addEventListener('pointerup', end); vp.addEventListener('pointercancel', end);
})();

function setProgress(pos, dur) {
  const pct = (dur > 0 ? clampN(pos / dur, 0, 1) * 100 : 0) + '%';
  $('p-fill').style.width = pct; $('p-seek').style.setProperty('--p', pct);
  $('p-pos').textContent = fmtT(pos); $('p-dur').textContent = fmtT(dur);
  $('p-seek').setAttribute('aria-valuenow', Math.floor(pos)); $('p-seek').setAttribute('aria-valuemax', Math.floor(dur));
}
function seekTo(sec) {
  sec = clampN(sec, 0, base.dur > 0 ? base.dur : sec);
  base.pos = sec; base.at = performance.now(); seekHoldUntil = Date.now() + 700;
  setProgress(sec, base.dur);
  post('/api/media/seek', {pos: sec});
}
(function () {
  const bar = $('p-seek'), frac = e => { const r = bar.getBoundingClientRect(); return clampN((e.clientX - r.left) / r.width, 0, 1); };
  bar.addEventListener('pointerdown', e => {
    if (!base.dur) return;
    dragging = true; bar.classList.add('drag'); bar.setPointerCapture(e.pointerId);
    setProgress(frac(e) * base.dur, base.dur);
  });
  bar.addEventListener('pointermove', e => { if (dragging) setProgress(frac(e) * base.dur, base.dur); });
  bar.addEventListener('pointerup', e => { if (!dragging) return; dragging = false; bar.classList.remove('drag'); seekTo(frac(e) * base.dur); });
  bar.addEventListener('pointercancel', () => { dragging = false; bar.classList.remove('drag'); });
  bar.addEventListener('keydown', e => {                       // Pfeiltasten: ±5 s
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); seekTo(curPos() + (e.key === 'ArrowRight' ? 5 : -5)); }
  });
})();

/* Anmelden im großen Fenster: App oder Seitenleisten-Seite (todo/notes/cal) vorübergehend als eigenes Fenster.
   Liefert false, wenn sie (noch) nicht als Webseite eingerichtet ist – z. B. Anbieter gewählt, aber nicht gespeichert. */
async function signIn(key) {
  try { const r = await fetch('/api/ui/signin/' + encodeURIComponent(key), {method: 'POST'}); return r.ok; } catch (e) { return false; }
}
window.signIn = signIn;
document.querySelectorAll('[data-signin]').forEach(b => b.onclick = async () => {
  const ok = await signIn(b.dataset.signin);
  const m = $('set-msg'); if (m) m.textContent = ok ? tx('app.fensterGeoeffnetMeldeDich') : tx('app.erstSpeichernDannAnmelden');
});
/* Einrichtung: setup.js wird nur beim ersten Start oder auf Wunsch nachgeladen (sonst nie) */
function startSetup() {
  if (window.setupOpen) { window.setupOpen(); return; }
  const s = document.createElement('script'); s.src = '/static/setup.js'; document.head.append(s);
}
window.startSetup = startSetup;
if ($('sys-setup')) $('sys-setup').onclick = async () => { if (await closeSettings()) startSetup(); };
if (BOOT.setup && EMBEDDED) setTimeout(startSetup, 800);

let polling = false, pollAgain = false;
async function pollMedia() {
  if (polling) { pollAgain = true; return; }         // läuft gerade: danach gleich nochmal (sonst ginge ein Ereignis verloren)
  polling = true; pollAgain = false;
  try {
    const d = await (await fetch('/api/media?v=' + lyricsVersion)).json();
    if ($('song-title').textContent !== d.title) { M.lauf($('song-title'), d.title); pulse($('song-title'), 'swap'); pulse($('song-artist'), 'swap'); }
    M.lauf($('song-artist'), d.artist);
    if (!held()) { base.pos = d.position; base.at = performance.now(); }
    base.dur = d.duration;
    if (Date.now() >= playHoldUntil) { base.playing = !!d.playing; document.body.classList.toggle('is-playing', base.playing); }
    if (d.cover_version !== coverVer) { coverVer = d.cover_version; setCover(d.has_cover ? '/api/cover?v=' + coverVer : null); }
    if (d.lyrics !== undefined) {
      lyricsVersion = d.lyrics_version; lines = d.lyrics; synced = d.lyrics_synced !== false;
      renderLyrics(d.lyrics_status);
    }
  } finally { polling = false; if (pollAgain) pollMedia(); }
}
every(pollMedia, 1000);
/* Der Server meldet Pause, Songwechsel und neues Cover sofort (Windows-Mediensteuerung) – dann gleich abfragen */
window.onMedia = () => pollMedia();

/* Fortschrittsbalken aus der lokalen Uhr, 10x pro Sekunde */
setInterval(() => { if (!document.hidden && !held()) setProgress(curPos(), base.dur); }, 100);

document.querySelectorAll('[data-media]').forEach(b => b.onclick = () => {
  const a = b.dataset.media;
  if (a === 'playpause') { base.pos = curPos(); base.at = performance.now(); base.playing = !base.playing; playHoldUntil = Date.now() + 1200; document.body.classList.toggle('is-playing', base.playing); }
  post('/api/media/control/' + a);
  setTimeout(pollMedia, 350); setTimeout(pollMedia, 900);
});

/* Status der angedockten KI-Fenster (kommt von Qt): Tab-Punkt leuchtet, wenn geladen; pulsiert beim Laden */
window.onAiDock = st => {
  const offl = st.offline || [], noNet = st.online === false;
  const waitTxt = {todo: tx('app.toDo'), notes: tx('app.notizen'), cal: tx('app.kalender')};
  ['todo', 'notes', 'cal'].forEach(k => {
    const w = $(k + '-wait'), docked = (st.docked || []).includes(k) && !offl.includes(k);
    w.hidden = (k !== 'todo' && !(window.SIDE_WEB || {})[k]) || docked;
    w.textContent = offl.includes(k) || (noNet && !docked) ? tx('app.offlineLaedtSobaldInternet', {k: waitTxt[k]})
      : k === 'todo' ? tx('app.toDoWirdGeladen') : tx('app.werdenGeladen', {k: waitTxt[k]});
  });
  const und = st.undocked || [];
  aiTabs.forEach(t => {
    t.classList.toggle('docked', (st.docked || []).includes(t.dataset.key) || und.includes(t.dataset.key) || (st.foreign || []).includes(t.dataset.key));
    t.classList.toggle('undocked', und.includes(t.dataset.key));
    t.classList.toggle('offline', (st.offline || []).includes(t.dataset.key));   // ohne Netz geladen, lädt neu, sobald es wieder da ist
    t.classList.toggle('loading', st.loading === t.dataset.key || (st.queue || []).includes(t.dataset.key) || (st.grabbing || []).includes(t.dataset.key));
  });
  undockShow(und, st.current);
  deskState(st);
  $('ai-launcher').classList.toggle('gone', !!(aiHere() && st.current && (st.docked || []).includes(st.current)) || !$('ai-desk').hidden);
  $('ai-load').classList.toggle('on', !!st.loading || (st.queue || []).length > 0);
};
{ const _od = window.onAiDock; window.onAiDock = st => { const was = lastDock; lastDock = st; _od(st); dockReady(st); wsUpdate(st); if (st.online != null) netState(st.online); offUpdate();
    if (was && JSON.stringify(was.offline || []) !== JSON.stringify(st.offline || [])) reportHole(); }; }

/* ---------- Netzstatus (net.rs): Hinweis unter dem Wetter, Offline-Fläche statt einer Web-App ohne Internet ---------- */
var NET = null, iconFail = false, netAt = 0;   // var: wsStart/iconEl laufen evtl. vor dieser Zeile
function netState(on) {
  if (on == null) return;
  netAt = Date.now();
  if (on === NET) { if (!$('net-pop').hidden) netPopDraw(); return; }
  const first = NET == null; NET = on;
  netChip(on ? (first ? tx('app.online') : tx('app.wiederOnline')) : tx('app.offline'), on);
  if (on && !first) {
    if (iconFail) { iconFail = false; renderApps(true); }                  // Favicons, die offline fehlten, jetzt holen
    dispatchEvent(new Event('aio-online'));                                    // Widgets (Wetter) laden neu
  }
  offUpdate();
}
/* Weltkugel unter dem Wetter: 5 s in Farbe, dann ausgeblendet (online ganz weg, offline beim Darüberfahren grau) */
function netChip(text, on) {
  const c = $('net-chip');
  c.classList.toggle('off', !on); c.classList.remove('dim'); c.hidden = false;
  $('net-btn').title = text + (on ? ' – ' + tx('app.internetVerbunden') : ' – ' + tx('app.keineInternetverbindungKlick'));
  clearTimeout(c._t); c._t = setTimeout(() => c.classList.add('dim'), 5000);
  if (!$('net-pop').hidden) netPopDraw();
}
let netBusy = false;
window.netRetry = async () => {
  if (netBusy) return;
  netBusy = true;
  const bs = [$('net-retry'), $('np-go')];
  bs.forEach(b => { b.disabled = true; b.classList.add('busy'); });
  $('np-go').lastChild.textContent = tx('app.pruefeVerbindung');
  let on = null; try { on = (await (await fetch('/api/net/retry', {method: 'POST'})).json()).online; } catch (e) {}
  bs.forEach(b => { b.disabled = false; b.classList.remove('busy'); });
  $('np-go').lastChild.textContent = tx('app.verbindungWiederherstellen');
  netBusy = false;
  if (on === NET) { netAt = Date.now(); netChip(on ? tx('app.online') : tx('app.weiterhinOffline'), on); } else netState(on);
  if (on && !$('net-pop').hidden) setTimeout(() => tpopClose($('net-pop')), 1200);   // geklappt: kurz zeigen, dann zu
};
function netPopDraw() {
  const p = $('net-pop'), on = NET !== false;
  p.classList.toggle('off', !on);
  $('np-title').textContent = NET == null ? tx('app.verbindungWirdGeprueft') : on ? tx('app.internetVerbunden2') : tx('app.keineInternetverbindung');
  $('np-text').textContent = on ? tx('app.webAppsWetterKalenderLaden')
    : tx('app.webAppsWartenLadenSelbst');
  $('np-at').textContent = netAt ? tx('app.zuletztGeprueft', {netAt: new Date(netAt).toLocaleTimeString(LOCALE)}) : '';
}
$('net-retry').onclick = e => { e.stopPropagation(); netRetry(); };
$('net-btn').onclick = e => { e.stopPropagation(); if ($('net-pop').hidden || $('net-pop')._leave) { netPopDraw(); tpopOpen($('net-pop'), $('net-btn')); } else tpopClose($('net-pop')); };
$('np-go').onclick = () => netRetry();
$('np-set').onclick = () => post('/api/net/settings', {});
document.querySelector('.w-tools').addEventListener('click', e => e.stopPropagation());   // kein Klick auf das Wetter

/* ---------- Aufklapp-Fenster unter den Symbolen (fest positioniert, rechtsbündig unter dem Knopf) ---------- */
function tpopPlace(p, btn) {
  const r = btn.getBoundingClientRect(), w = p.offsetWidth;
  if (p.classList.contains('vol-pop')) {
    // Lautstärke: über dem Symbol, dort wo das Wetter steht, und innerhalb der eigenen Karte –
    // so liegt sie nie über dem App-Bereich und keine App muss dafür ausgeblendet werden
    const card = (btn.closest('.card') || document.body).getBoundingClientRect(), ck = $('clock').getBoundingClientRect();
    const wv = clampN(card.right - 6 - Math.max(card.left, ck.right) - 8, 200, Math.min(378, card.width - 12)); p.style.width = wv + 'px';   // neben der Uhr
    p.style.top = Math.round(Math.max(card.top + 6, r.top - p.offsetHeight - 4)) + 'px';
    p.style.left = Math.round(Math.max(card.left + 6, Math.min(card.right - 6 - wv, r.left + r.width / 2 - wv / 2))) + 'px';
    return;
  }
  p.style.top = Math.round(r.bottom + 6) + 'px';
  p.style.left = Math.round(Math.max(8, Math.min(innerWidth - w - 8, r.right - w + 4))) + 'px';
}
function tpopOpen(p, btn) {
  document.querySelectorAll('.tpop').forEach(x => { if (x !== p) tpopClose(x); });
  M.stay(p); p.hidden = false; p._btn = btn; btn.classList.add('on'); btn.setAttribute('aria-expanded', 'true');
  if (btn.closest('.net-chip')) btn.closest('.net-chip').classList.add('open');
  tpopPlace(p, btn); reportHole();
}
function tpopClose(p) {
  if (p.hidden || p._leave) return;
  if (p._btn) { p._btn.classList.remove('on'); p._btn.setAttribute('aria-expanded', 'false'); const c = p._btn.closest('.net-chip'); if (c) c.classList.remove('open'); }
  const end = () => { p.hidden = true; p.classList.remove('peek', 'out'); reportHole(); };
  if (p.classList.contains('out')) end(); else M.leave(p, end);         // App-Flächen kommen erst nach dem Ausblenden zurück
}
document.addEventListener('pointerdown', e => {
  document.querySelectorAll('.tpop:not([hidden])').forEach(p => { if (!p.contains(e.target) && !(p._btn && p._btn.contains(e.target))) tpopClose(p); });
}, true);
addEventListener('resize', () => document.querySelectorAll('.tpop:not([hidden])').forEach(p => p._btn && tpopPlace(p, p._btn)));

/* ---------- Lautstärke des Rechners (volume.rs): Symbol unter dem Wetter, Leiste zum Ziehen, Mausrad ---------- */
const VOL = {vol: null, mute: false, hold: 0, busy: false, again: false};
const volViews = new Set();                         // weitere Anzeigen (große Musik-Ansicht) melden sich hier an
function volLevel() { return VOL.mute ? 'm' : VOL.vol <= 0 ? '0' : VOL.vol < 34 ? '1' : VOL.vol < 67 ? '2' : '3'; }
function volDraw() {
  const b = $('vol-btn');
  b.hidden = VOL.vol == null;                       // kein Wiedergabegerät: Symbol weg
  if (VOL.vol == null) return;
  const lv = volLevel(), pct = VOL.vol + '%';
  b.dataset.lv = lv; $('vol-n').textContent = VOL.vol;
  b.title = tx('app.lautstaerkeKlickLeiste', {vol: VOL.vol, zusatz: VOL.mute ? ' ' + tx('app.stumm') : ''});
  $('vol-mute').dataset.lv = lv; $('vol-mute').title = $('vol-mute').ariaLabel = VOL.mute ? tx('app.ton') : tx('app.stummSchalten');
  $('vol-pv').textContent = VOL.vol;
  $('vol-bar').style.setProperty('--v', pct); $('vol-bar').classList.toggle('muted', VOL.mute); $('vol-bar').setAttribute('aria-valuenow', VOL.vol);
  volViews.forEach(f => f());
}
/* senden: immer nur eine Anfrage unterwegs, danach der neueste Stand (Ziehen bleibt flüssig) */
async function volPush(patch) {
  VOL.hold = Date.now() + 1500; VOL.pending = Object.assign(VOL.pending || {}, patch);
  if (VOL.busy) return;
  VOL.busy = true;
  while (VOL.pending) {
    const p = VOL.pending; VOL.pending = null;
    try { await post('/api/volume', p); } catch (e) {}
  }
  VOL.busy = false; VOL.hold = Date.now() + 600;
}
window.volSet = v => {
  v = Math.round(clampN(v, 0, 100));
  if (v === VOL.vol && !(VOL.mute && v > 0)) return;
  VOL.vol = v; if (v > 0) VOL.mute = false;          // wie Windows: lauter machen hebt Stumm auf
  volDraw(); volPush({vol: v});
};
window.volMute = m => { VOL.mute = m == null ? !VOL.mute : !!m; volDraw(); volPush({mute: VOL.mute}); };
window.VOL = VOL; window.volViews = volViews;
function volFromServer(d) {
  if (Date.now() < VOL.hold || VOL.busy) return;     // eigene Änderung läuft noch: nicht zurückspringen
  const v = d ? d.vol : null, m = !!(d && d.mute);
  if (v === VOL.vol && m === VOL.mute) return;
  VOL.vol = v; VOL.mute = m; volDraw();
}
/* Mausrad: eine Raste = 2 % (wie Windows); Touchpads summieren kleine Schritte */
let volAcc = 0;
window.volWheel = e => {
  e.preventDefault();
  if (VOL.vol == null) return;
  volAcc += -e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 300 : 1);
  const steps = Math.trunc(volAcc / 50);              // 100 px = eine Raste = 2 %
  if (!steps) return;
  volAcc -= steps * 50; volSet(VOL.vol + steps);
};
/* Leiste ziehen (Klick, Ziehen, Pfeiltasten, Mausrad) – genutzt von der Aufklapp-Leiste und der großen Musik-Ansicht */
window.volBar = bar => {
  const frac = e => { const r = bar.firstElementChild.getBoundingClientRect(); return clampN((e.clientX - r.left) / r.width, 0, 1); };
  let drag = false;
  bar.addEventListener('pointerdown', e => { drag = true; bar.classList.add('drag'); bar.setPointerCapture(e.pointerId); volSet(frac(e) * 100); });
  bar.addEventListener('pointermove', e => { if (drag) volSet(frac(e) * 100); });
  const end = () => { drag = false; bar.classList.remove('drag'); };
  bar.addEventListener('pointerup', end); bar.addEventListener('pointercancel', end);
  bar.addEventListener('wheel', volWheel, {passive: false});
  bar.addEventListener('keydown', e => {
    const d = {ArrowRight: 2, ArrowUp: 2, ArrowLeft: -2, ArrowDown: -2, PageUp: 10, PageDown: -10}[e.key];
    if (d) { e.preventDefault(); volSet(VOL.vol + d); } else if (e.key === 'Home') volSet(0); else if (e.key === 'End') volSet(100);
  });
};
volBar($('vol-bar'));
$('vol-mute').onclick = () => volMute();
$('vol-pop').addEventListener('wheel', volWheel, {passive: false});
{
  const b = $('vol-btn'), p = $('vol-pop');
  let peekT = 0;
  const peekEnd = () => { clearTimeout(peekT); if (p.classList.contains('peek')) { p.classList.add('out'); peekT = setTimeout(() => tpopClose(p), 130); } };
  b.onclick = () => {
    if (!p.hidden && !p._leave && !p.classList.contains('peek')) { tpopClose(p); return; }
    clearTimeout(peekT); p.classList.remove('peek', 'out'); tpopOpen(p, b); $('vol-bar').focus({preventScroll: true});
  };
  /* Mausrad auf dem Symbol: Leiste nur als Vorschau (durchsichtig, nicht anklickbar), gleich danach wieder weg */
  b.addEventListener('wheel', e => {
    volWheel(e);
    if (VOL.vol == null) return;
    if (p.hidden || p._leave) { M.stay(p); p.classList.add('peek'); p.hidden = false; p._btn = null; tpopPlace(p, b); reportHole(); }
    if (p.classList.contains('peek')) { p.classList.remove('out'); clearTimeout(peekT); peekT = setTimeout(peekEnd, 450); }
  }, {passive: false});
  b.addEventListener('mouseleave', peekEnd);
}
fetch('/api/volume').then(r => r.json()).then(volFromServer).catch(() => {});
/* gewählte Web-App ohne Internet (noch nicht geladen oder mit Fehlerseite): Offline-Feld (board.js) statt Seite */
function offUpdate() {
  const st = lastDock || {}, a = APPS.find(x => x.key === aiKey);
  const web = AI_QT && a && !a.desktop && !a.widgets && aiSelected && inGroup(a);
  const ok = (st.loaded || []).includes(aiKey), bad = (st.offline || []).includes(aiKey);
  if (window.boardOffline) boardOffline(web && (bad || (NET === false && !ok)) ? a : null);
}
/* Karten-Einblendung verschiebt die Flächen kurz -> danach Position der Browser-Ansichten neu melden */
addEventListener('animationend', e => { if (e.target.classList && (e.target.classList.contains('card') || e.target.classList.contains('pane'))) reportHole(); }, true);
new ResizeObserver(() => syncInds(true)).observe(document.querySelector('.seg'));
new ResizeObserver(() => { syncInds(true); tabEdges(); const t = document.querySelector('.ai-tab.active'); if (t) tabReveal(t, true); }).observe(tabBar);
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => syncInds(true));

renderLyrics('idle');
switchLeft(SET.leftPane);
