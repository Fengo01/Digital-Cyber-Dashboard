/* Befehlspalette (Strg+K und Lupe): ein Feld für Apps, Bereiche, Ansichten, Aktionen, Einstellungen, Notizen, Aufgaben,
   Termine und zum schnellen Anlegen. Oben die Suche als reine Funktionen (tests/palette.test.js), unten das Fenster.
   PAL.rank(eingabe, eintraege) -> [{it, s, hit: [[von, bis]], kw, text}] nach Wertung; it = {t: Name, kw: [Suchwörter], text: langer Text}
   Wertung: Namensanfang > Wortanfang > mittendrin > Anfangsbuchstaben > Buchstabenfolge; jedes Wort der Eingabe muss vorkommen. */
'use strict';
const PAL = (() => {
  const UML = {ä: ['a', 'ae'], ö: ['o', 'oe'], ü: ['u', 'ue'], ß: ['ss', 'ss']};
  /* Vergleichsform ohne Groß/klein und Akzente; at = Stelle im Original. e = 0: ä -> a, 1: ä -> ae */
  function fold(text, e) {
    let s = ''; const at = [];
    for (let i = 0; i < text.length; i++) {
      const c = text[i].toLowerCase(), f = UML[c] ? UML[c][e] : c < '\x7f' ? c : c.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      for (let j = 0; j < f.length; j++) at.push(i);
      s += f;
    }
    return {s, at};
  }
  const forms = text => { const a = fold(text, 0), e = fold(text, 1); return a.s === e.s ? [a] : [a, e]; };
  const start = (s, i) => i === 0 || !/[\p{L}\p{N}]/u.test(s[i - 1]);
  /* ein Wort in einem Text: {s: Wertung, hit} oder null; loose = auch Anfangsbuchstaben und Buchstabenfolge */
  function find1(q, T, loose) {
    let best = null; const span = (a, b) => [T.at[a], T.at[b - 1] + 1];
    for (let i = T.s.indexOf(q); i >= 0; i = T.s.indexOf(q, i + 1)) {
      const s = i === 0 ? (q.length === T.s.length ? 110 : 100) : start(T.s, i) ? 80 : q.length > 1 ? 50 : 0;
      if (s && (!best || s > best.s)) best = {s, hit: [span(i, i + q.length)]};
      if (s >= 80) break;
    }
    if (best || !loose || q.length < 2) return best;
    const first = []; for (let i = 0; i < T.s.length; i++) if (/[\p{L}\p{N}]/u.test(T.s[i]) && start(T.s, i)) first.push(i);
    const k = first.map(i => T.s[i]).join('').indexOf(q);
    if (k >= 0) return {s: 40, hit: first.slice(k, k + q.length).map(i => span(i, i + 1))};
    if (q.length < 3) return null;
    for (const f of first) {                                    // Buchstabenfolge: beginnt am Wortanfang und bleibt eng beisammen
      if (T.s[f] !== q[0]) continue;
      const p = [f]; for (let j = 1; j < q.length; j++) { const n = T.s.indexOf(q[j], p[j - 1] + 1); if (n < 0) break; p.push(n); }
      if (p.length === q.length && p[p.length - 1] - f < q.length * 3) return {s: 25, hit: p.map(i => span(i, i + 1))};
    }
    return null;
  }
  function find(Q, F, loose) {
    let best = null;
    (Q.length > F.length ? Q : F).forEach((_, i) => { const r = find1((Q[i] || Q[0]).s, F[i] || F[0], loose); if (r && (!best || r.s > best.s)) best = r; });
    return best;
  }
  const memo = new WeakMap();
  const prep = it => { let p = memo.get(it); if (!p) memo.set(it, p = {t: forms(it.t), kw: (it.kw || []).map(forms), text: it.text ? forms(it.text) : null}); return p; };
  function rate(words, whole, it) {
    const p = prep(it), hit = []; let s = 999, sum = 0, kw = -1, text = null;
    for (const w of words) {
      let r = find(w, p.t, true), v = r ? r.s : 0;
      if (r) hit.push(...r.hit);
      if (v < 50) p.kw.forEach((k, i) => { const x = find(w, k, false), y = x && x.s >= 80 ? 46 + Math.floor((x.s - 80) / 10) : x && w[0].s.length > 2 ? 30 : 0; if (y > v) { v = y; kw = i; } });
      if (!v && p.text && w[0].s.length > 1) { const x = find(w, p.text, false); if (x) { v = x.s >= 80 ? 20 : 12; text = text || x.hit[0]; } }
      if (!v) return null;
      s = Math.min(s, v); sum += v;
    }
    if (words.length > 1) { const r = find(whole, p.t, false); if (r) s = r.s + 5; }       // Wörter stehen genau so beisammen
    hit.sort((a, b) => a[0] - b[0]);
    const out = []; hit.forEach(h => { const l = out[out.length - 1]; if (l && h[0] <= l[1]) l[1] = Math.max(l[1], h[1]); else out.push(h.slice()); });
    return {it, s: s + sum / words.length / 100 - Math.min(it.t.length, 90) / 100, hit: out, kw, text};
  }
  function rank(query, items) {
    const q = String(query).trim().replace(/\s+/g, ' '); if (!q) return [];
    const words = q.split(' ').map(forms), whole = forms(q);
    return items.map((it, i) => { const r = rate(words, whole, it); if (r) r.i = i; return r; }).filter(Boolean).sort((a, b) => b.s - a.s || a.i - b.i);
  }
  /* „t Milch“ = Aufgabe, „n Idee“ = Notiz */
  function prefix(text) { const m = /^\s*([tn])\s+(\S.*)$/i.exec(text); return m ? {kind: m[1].toLowerCase(), text: m[2].trim()} : {kind: '', text: String(text).trim()}; }
  /* „timer 7“, „timer 90 s“, „timer 1 h“ -> Millisekunden */
  function timer(text) {
    const m = /^timer\s+(\d{1,3})\s*(std|stunden?|h|sek\w*|s|min\w*|m)?$/i.exec(text.trim()); if (!m || !+m[1]) return 0;
    const u = (m[2] || 'm').toLowerCase(); return +m[1] * (/^(st|h)/.test(u) ? 3600000 : u[0] === 's' ? 1000 : 60000);
  }
  const D2 = n => String(n).padStart(2, '0');
  /* Tag und Uhrzeit kurz: „Fr. 25.12., 14:00–15:00“ */
  function when(d, time, end, now) {
    const hm = t => D2(t[0]) + ':' + D2(t[1]);
    const wd = new Intl.DateTimeFormat(LOCALE, {weekday: 'short'}).format(d).replace('.', ''), jahr = d.getFullYear();
    const v = {wd, tag: d.getDate(), monat: d.getMonth() + 1, jahr};
    return (jahr === now.getFullYear() ? tx('palette.tagKurz', v) : tx('palette.tagKurzJahr', v)) + (time ? ', ' + hm(time) + (end ? '–' + hm(end) : '') : '');
  }
  return {rank, prefix, timer, when};
})();
if (typeof module !== 'undefined') module.exports = PAL;

if (typeof document !== 'undefined') (() => {
  const KEY = 'aio-pal', MAX = 8, box = el('div', 'pmodal'), win = el('div', 'palbox');
  box.id = 'pal'; box.hidden = true; box.dataset.flat = '';
  win.setAttribute('role', 'dialog'); win.setAttribute('aria-modal', 'true'); win.setAttribute('aria-label', tx('palette.suchenBefehle'));
  const top = el('div', 'pal-top'), inp = el('input'), list = el('div', 'pal-list'), err = el('div', 'pal-err'), foot = el('div', 'pal-foot'), live = el('span', 'pal-live');
  inp.type = 'text'; inp.maxLength = 250; inp.spellcheck = false; inp.autocomplete = 'off'; inp.placeholder = tx('palette.suchenAnlegenZBMorgen14Uhr');
  Object.entries({role: 'combobox', 'aria-label': tx('palette.suchenBefehle'), 'aria-autocomplete': 'list', 'aria-expanded': 'true', 'aria-controls': 'pal-list'}).forEach(([k, v]) => inp.setAttribute(k, v));
  list.id = 'pal-list'; list.setAttribute('role', 'listbox'); list.setAttribute('aria-label', tx('palette.treffer')); list.dataset.nomotion = '';
  err.hidden = true; err.setAttribute('role', 'alert'); live.setAttribute('role', 'status');
  const hint = (keys, text) => { const s = el('span'); keys.forEach(k => s.append(el('kbd', 'k', k))); s.append(' ' + text); return s; };
  foot.append(hint(['↑', '↓'], tx('palette.auswaehlen')), hint([tx('palette.enter')], tx('palette.ausfuehren')), hint([tx('palette.esc')], tx('palette.schliessen')), el('i'), hint(['t'], tx('palette.aufgabe')), hint(['n'], tx('palette.notiz')), live);
  top.append(UI.icon('search'), inp); win.append(top, list, err, foot); box.append(win); document.body.append(box);

  let items = [], rows = [], cur = -1, gen = 0, busy = false, mouse = null, waiting = 0;
  const has = (o, f) => !!o && typeof o[f] === 'function', ok = o => { try { return has(o, 'ok') && !!o.ok(); } catch (e) { return false; } };
  const shown = b => !!b && b.getClientRects().length > 0;

  /* ---------- Zuletzt benutzt: nur Kennungen, nie Inhalte ---------- */
  function recent() { try { const a = JSON.parse(localStorage.getItem(KEY)); return Array.isArray(a) ? a.filter(x => typeof x === 'string').slice(0, MAX) : []; } catch (e) { return []; } }
  function used(id) { if (id[0] !== '~') try { localStorage.setItem(KEY, JSON.stringify([id, ...recent().filter(x => x !== id)].slice(0, MAX))); } catch (e) {} }

  /* ---------- Quellen. Eintrag: {id, g: Gruppe, t: Name, sub, kw, text, ico, run, win: öffnet ein Fenster (erst nach dem Schließen)} ---------- */
  const usedGroups = () => GROUPS.filter(g => APPS.some(a => (a.groups || []).includes(g.id)));
  const webOn = id => !(BOARDS[id] && BOARDS[id].web === false);
  function goApp(a) {                                           // App liegt nicht im gezeigten Arbeitsbereich: erst dorthin wechseln
    const inG = id => (id === 'all' || (a.groups || []).includes(id)) && (a.widgets || webOn(id));
    if (!inG(curGroup)) { const g = ['all', ...usedGroups().map(x => x.id)].find(inG); if (g) setGroup(g); }
    selectAi(a.key, true);
  }
  const appIcon = a => { const i = iconEl(a, a.key); i.style.setProperty('--b', a.color); return i; };
  const dot = c => { const i = el('i'); i.style.setProperty('--b', c || 'var(--accent)'); return i; };
  const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } };
  const btn = () => $('btn-pal');
  const big = (kind, sel) => () => { const c = sel && document.querySelector(sel); openBig(kind, shown(c) ? c : btn()); };
  const SETKW = {
    apps: [tx('palette.tabs'), tx('palette.websiteHinzufuegen'), tx('palette.appHinzufuegen'), tx('palette.logo'), tx('palette.farbeApp')], profiles: [tx('palette.anmeldung'), tx('palette.konto'), tx('palette.login')], groups: [tx('palette.gruppen'), tx('palette.widgetsGrossenBereich')],
    ext: [tx('palette.bitwarden'), tx('palette.addOns')], side: [tx('palette.seitenleiste'), tx('palette.reiter'), tx('palette.uhrReiter')], todo: [tx('palette.aufgaben'), tx('palette.microsoftKonto'), tx('palette.googleKonto')], notes: [tx('palette.notizApp')], cal: [tx('palette.termine'), tx('palette.kalenderAbos'), 'iCal', 'ICS', tx('palette.kalenderwoche')],
    layout: [tx('palette.anordnung'), tx('palette.graphen'), tx('palette.fertigeLayouts'), tx('palette.beimKlicken')], clock: [tx('palette.zeitzone'), tx('palette.weltuhr'), tx('palette.ort'), tx('palette.stadt'), tx('palette.sekunden'), tx('palette.datum')],
    look: [tx('palette.farbe'), tx('palette.akzentfarbe'), tx('palette.schriftart'), tx('palette.schriftgroesse'), tx('palette.hintergrund'), tx('palette.animationen'), tx('palette.design'), tx('palette.lyrics')],
    general: [tx('palette.autostart'), tx('palette.windowsStarten'), tx('palette.updates'), tx('palette.einrichtung'), tx('palette.deinstallieren')], perf: [tx('palette.arbeitsspeicher'), 'RAM', tx('palette.energieSparen'), tx('palette.schlafen')],
    data: [tx('palette.sicherung'), tx('palette.backup'), tx('palette.wiederherstellen'), tx('palette.aufraeumen'), tx('palette.cache'), tx('palette.zuruecksetzen'), tx('palette.ordner')],
  };
  function build() {
    const L = [], add = (g, id, t, ico, run, o) => L.push(Object.assign({g, id, t, ico, run}, o));
    APPS.forEach(a => add(tx('palette.apps'), 'app:' + a.key, a.name, () => appIcon(a), () => goApp(a), {sub: a.widgets ? tx('palette.widgetSeite') : a.desktop ? tx('palette.app') : host(a.url), kw: [host(a.url)].filter(Boolean)}));
    const gs = usedGroups();
    if (gs.length) [{id: 'all', name: tx('palette.alle')}, ...gs].forEach(g => add(tx('palette.arbeitsbereiche'), 'ws:' + g.id, g.name, () => dot(g.color && hexRgb(g.color)), () => setGroup(g.id), {sub: g.id === curGroup ? tx('palette.arbeitsbereichAktiv') : tx('palette.arbeitsbereich'), kw: [tx('palette.arbeitsbereich'), tx('palette.gruppe')]}));
    const PI = {todo: 'task', notes: 'note', cal: 'calendar', lyrics: 'music'};
    PANES.forEach(p => add(tx('palette.seitenleiste'), 'pane:' + p, PANE_NAMES[p], PI[p] || 'clock', () => switchLeft(p), {sub: tx('palette.seitenleiste'), kw: [tx('palette.bereich'), ...({todo: [tx('palette.aufgaben')], cal: [tx('palette.termine')], lyrics: [tx('palette.liedtext'), tx('palette.songtext')]}[p] || [])]}));
    // Große Ansichten
    [['clock', tx('palette.grosseUhr'), 'clock', '#clock', [tx('palette.uhrzeit'), tx('palette.weltuhr'), tx('palette.datum')]], ['weather', tx('palette.wetter'), 'sun', '#weather', [tx('palette.vorhersage'), tx('palette.temperatur'), tx('palette.regen')]], ['media', tx('palette.musik'), 'music', '.cover-wrap', [tx('palette.cover'), tx('palette.player'), tx('palette.spotify')]],
     ['graphs', tx('palette.leistungAlleGraphen'), 'widgets', '', [tx('palette.auslastung'), tx('palette.monitor')]], ['disks', tx('palette.laufwerke'), 'folder', '.wid-disks', [tx('palette.speicherplatz'), tx('palette.festplatte'), 'SSD']], ['agenda', tx('palette.naechsteTermine'), 'calendar', '.wid-agenda', [tx('palette.agenda'), tx('palette.kalender')]],
     ['timer', tx('palette.timerStoppuhrWecker'), 'timer', '.wid-timer', [tx('palette.countdown'), tx('palette.alarm')]]].forEach(([k, t, ico, sel, kw]) => add(tx('palette.ansichten'), 'big:' + k, t, ico, big(k, sel), {sub: tx('palette.grosseAnsicht'), kw: [...kw, tx('palette.grosseAnsicht')], win: true}));
    ['cpu', 'gpu', 'ram', 'net'].forEach(k => add(tx('palette.ansichten'), 'perf:' + k, PERF[k].title, () => dot(PERF[k].rgb.replace(/,/g, ' ')), () => { const c = document.querySelector(`#bottom .graph[data-kind="${k}"]`); openPerf(k, shown(c) ? c : btn()); },
      {sub: tx('palette.leistungDetail'), win: true, kw: {cpu: [tx('palette.prozessor'), tx('palette.prozesse')], gpu: [tx('palette.grafikkarte')], ram: ['RAM', tx('palette.speicher')], net: [tx('palette.internet'), tx('palette.download'), tx('palette.upload')]}[k]}));
    // Aktionen
    const act = (id, t, ico, run, o) => add(tx('palette.aktionen'), 'do:' + id, t, ico, run, Object.assign({sub: tx('palette.aktion')}, o)), app = APPS.find(a => a.key === aiKey), name = app ? app.name : tx('palette.app');
    act('settings', tx('palette.einstellungen'), 'settings', () => openSettings(true), {win: true, kw: [tx('palette.optionen'), tx('palette.zahnrad')], sub: ''});
    if (shown(document.querySelector('.bd-tab'))) act('board', tx('palette.uebersichtZeigen'), 'widgets', () => boardPick(true, true), {kw: [tx('palette.widgets')]});
    act('boardedit', tx('palette.widgetsBearbeiten'), 'edit', () => $('btn-board').click(), {kw: [tx('palette.uebersicht'), tx('palette.anpassen')]});
    if (shown($('btn-reload'))) act('reload', tx('palette.appNeuLaden'), 'reload', () => $('btn-reload').click(), {sub: name, kw: [tx('palette.aktualisieren')]});
    if (shown($('btn-pop'))) act('pop', tx('palette.eigenesFensterLoesen'), 'external', () => $('btn-pop').click(), {sub: name, kw: [tx('palette.abdocken')]});
    act('fs', document.body.classList.contains('is-fs') ? tx('palette.vollbildBeenden') : tx('palette.vollbild'), 'app', toggleFs, {sub: 'F11', kw: [tx('palette.fullscreen')]});
    const media = k => () => document.querySelector(`.controls [data-media="${k}"]`).click(), music = [tx('palette.musik'), tx('palette.lied'), tx('palette.song'), tx('palette.spotify')];
    act('play', base.playing ? tx('palette.musikAnhalten') : tx('palette.musikAbspielen'), base.playing ? 'pause' : 'play', media('playpause'), {kw: [tx('palette.play'), tx('palette.pause'), ...music]});
    act('next', tx('palette.naechstesLied'), 'right', media('next'), {kw: [tx('palette.weiter'), tx('palette.ueberspringen'), ...music]});
    act('prev', tx('palette.vorigesLied'), 'left', media('prev'), {kw: [tx('palette.zurueck'), ...music]});
    if (VOL.vol != null) act('mute', VOL.mute ? tx('palette.ton') : tx('palette.tonStummSchalten'), 'music', () => volMute(), {kw: [tx('palette.lautstaerke'), tx('palette.mute'), tx('palette.leise')]});
    [5, 10, 25].forEach(m => L.push(timerItem(m * 60000)));
    if (window.TIMER && TIMER.run) act('tstop', tx('palette.timerAnhalten'), 'pause', () => { if (TIMER.run) timerActions.go(); }, {sub: tx('palette.noch', {end: fmtT((TIMER.end - Date.now()) / 1000)})});
    act('net', tx('palette.verbindungPruefen'), 'info', async () => { await netRetry(); UI.note(NET ? tx('palette.internetVerbunden') : tx('palette.keineInternetverbindung'), NET ? {} : {icon: 'warn'}); }, {kw: [tx('palette.internet'), tx('palette.netzwerk'), tx('palette.online'), tx('palette.offline'), 'WLAN']});
    act('diag', tx('palette.diagnoseMesswerte'), 'warn', () => toggleDiag(true), {win: true, kw: [tx('palette.rohwerte'), tx('palette.zaehler')]});
    // Einstellungsseiten: Namen aus der Leiste, Suchwörter dazu die Überschriften der Seite
    document.querySelectorAll('#set-nav [data-page]').forEach(b => {
      const p = b.dataset.page; if (p === 'ext' && !BOOT.webApp) return;
      const heads = [...document.querySelectorAll(`.setpage[data-page="${p}"] :is(h2,h3)`)].map(h => h.textContent.trim());
      add(tx('palette.einstellungen'), 'set:' + p, b.textContent.trim(), () => b.querySelector('svg').cloneNode(true), () => openSettings(true, p), {sub: tx('palette.einstellungen'), win: true, kw: [...new Set([...(SETKW[p] || []), ...heads, tx('palette.einstellungen')])]});
    });
    return L;
  }
  function timerItem(ms) {
    const t = ms % 3600000 === 0 ? tx('palette.std', {ms: ms / 3600000}) : ms % 60000 === 0 ? tx('palette.min', {ms: ms / 60000}) : tx('palette.sek', {ms: ms / 1000});
    return {g: tx('palette.aktionen'), id: 'do:timer' + ms / 1000, t: tx('palette.timer', {t}), ico: 'timer', kw: [tx('palette.countdown'), tx('palette.timerStarten')], sub: window.TIMER && TIMER.run ? tx('palette.ersetztLaufendenTimer') : tx('palette.aktion'),
      run: () => { timerActions.setTo(ms, true); UI.note(tx('palette.timerLaeuft', {t}), {act: tx('palette.oeffnen'), fn: big('timer', '.wid-timer')}); }};
  }
  const asDate = v => v instanceof Date ? v : /^\d{4}-\d\d-\d\d$/.test(v) ? new Date(v + 'T00:00') : new Date(v);
  /* Notizen, Aufgaben, Termine: jede Quelle für sich, eine fehlende oder langsame stört die anderen nicht.
     Serien erscheinen einmal (nächster Termin); Termine aus Abos haben keine Kennung (~) und kommen nicht zu „Zuletzt benutzt“ */
  const LIVE = [
    [tx('palette.notizen'), () => ok(window.NOTES_UI) && has(NOTES_UI, 'list') && NOTES_UI.list(), n => { const text = n.text || '', t = n.title || text.trim().split('\n')[0].slice(0, 120); return t && {id: 'note:' + n.id, t, text: n.title ? text : '', ico: 'note', sub: tx('palette.notiz'), win: true, run: () => NOTES_UI.open(n.id)}; }],
    [tx('palette.aufgaben'), () => ok(window.TODO) && has(TODO, 'tasks') && TODO.tasks(), x => ({id: 'task:' + x.id, t: x.title, ico: x.done ? 'check' : 'task', sub: (x.list || tx('palette.aufgabe')) + (x.done ? ' · ' + tx('palette.erledigt') : ''), win: true, run: () => TODO.open(x.id)})],
    [tx('palette.termine'), () => ok(window.CAL_UI) && has(CAL_UI, 'upcoming') && CAL_UI.upcoming(60), (e, n) => { const d = asDate(e.start); return isFinite(d) && {id: e.id ? 'cal:' + e.id : '~' + n, t: e.title, ico: 'calendar', sub: PAL.when(d, e.allDay ? null : [d.getHours(), d.getMinutes()], null, new Date()), win: true, run: () => CAL_UI.open(d)}; }],
  ];
  function loadLive() {
    const my = ++gen;
    LIVE.forEach(async ([g, get, map]) => {
      let a; try { a = await get(); } catch (e) { return; }
      if (my !== gen || !Array.isArray(a)) return;
      const seen = new Set(items.map(i => i.id));
      a.forEach((x, n) => { const i = map(x, n); if (i && i.t && !seen.has(i.id)) { seen.add(i.id); items.push(Object.assign(i, {g})); } });
      if (!busy) draw(true);
    });
  }

  /* ---------- Neu anlegen ---------- */
  function creators(p) {
    const min = p.kind ? 2 : 3, text = p.text, out = [];
    if (text.length < min) return out;
    const mk = (id, t, ico, run) => out.push({g: tx('palette.neuAnlegen'), id: 'new:' + id, t, ico, make: run});
    const q = !p.kind && window.CAL_UI && ok(CAL_UI) && has(CAL_UI, 'add') ? QUICK.parse(text, new Date()) : null;
    if (q && q.date && q.title) {
      const rep = {daily: ', ' + tx('palette.taeglich'), weekly: ', ' + tx('palette.woechentlich')}[q.repeat] || '';
      mk('cal', tx('palette.terminAnlegen', {title: q.title, pal: PAL.when(q.date, q.time, q.end, new Date())}) + rep, 'calendar', async () => { await CAL_UI.add(q); return [tx('palette.terminAngelegt', {title: q.title}), () => CAL_UI.open(q.date)]; });
    }
    const idOf = r => r && typeof r === 'object' ? r.id : r;
    if (ok(window.TODO) && has(TODO, 'add')) mk('task', (tx('palette.aufgabeAnlegen') + ' ') + text, 'task', async () => { const id = idOf(await TODO.add(text)); return [tx('palette.aufgabeAngelegt', {text}), () => id && has(TODO, 'open') ? TODO.open(id) : switchLeft('todo')]; });
    if (ok(window.NOTES_UI) && has(NOTES_UI, 'add')) mk('note', (tx('palette.notizAnlegen') + ' ') + text, 'note', async () => { const id = idOf(await NOTES_UI.add(text)); return [tx('palette.notizAngelegt'), () => id && has(NOTES_UI, 'open') ? NOTES_UI.open(id) : switchLeft('notes')]; });
    if (p.kind === 'n') out.reverse();
    return out;
  }

  /* ---------- Trefferliste ---------- */
  function results() {
    const raw = inp.value, p = PAL.prefix(raw), out = [];             // [Überschrift, [{it, hit, kw, text}]]
    if (!raw.trim()) {
      const by = new Map(items.map(i => [i.id, i])), rec = recent().map(id => by.get(id)).filter(Boolean), skip = new Set(rec.map(i => i.id));
      const first = [...items.filter(i => i.g === tx('palette.apps') && inGroup(APPS.find(a => 'app:' + a.key === i.id))).slice(0, 6), ...['do:settings', 'big:timer', 'set:look', 'big:graphs', 'do:timer600', 'do:play'].map(id => by.get(id))];
      const sug = first.filter(i => i && !skip.has(i.id)).slice(0, Math.max(4, 11 - rec.length));
      if (rec.length) out.push([tx('palette.zuletztBenutzt'), rec.map(it => ({it}))]);
      out.push([tx('palette.vorschlaege'), sug.map(it => ({it}))]);
      return {out, pick: 0};
    }
    const by = new Map(), ms = PAL.timer(raw), news = creators(p).map(it => ({it}));
    if (ms) { const t = timerItem(ms); by.set(tx('palette.aktionen'), [{it: t, hit: [[0, t.t.length]]}]); }
    PAL.rank(raw, items).forEach(r => { const g = r.it.g; if (!by.has(g)) by.set(g, []); const a = by.get(g); if (a.length < 8 && !a.some(x => x.it.id === r.it.id)) a.push(r); });
    by.forEach((a, g) => out.push([g, a]));                           // Gruppen in der Reihenfolge ihres besten Treffers
    if (news.length) p.kind ? out.unshift([tx('palette.neuAnlegen'), news]) : out.push([tx('palette.neuAnlegen'), news]);
    // Ohne Treffer legt Enter nichts versehentlich an (Tippfehler): erst mit Präfix, erkanntem Tag oder Pfeiltaste
    const strong = by.size || p.kind || (news[0] && news[0].it.id === 'new:cal');
    return {out, pick: strong ? 0 : -1, none: !by.size && !p.kind && !(news[0] && news[0].it.id === 'new:cal')};
  }
  function mark(node, text, hit) {
    let at = 0; (hit || []).forEach(([a, b]) => { if (a > at) node.append(text.slice(at, a)); node.append(el('mark', '', text.slice(a, b))); at = b; });
    if (at < text.length) node.append(text.slice(at));
  }
  function row(r, n) {
    const it = r.it, d = el('div', 'pal-i'), t = el('span', 'pal-t'), ic = el('span', 'pal-ic'), s = el('small');
    d.id = 'pal-o' + n; d.setAttribute('role', 'option'); d.setAttribute('aria-selected', 'false');
    ic.append(typeof it.ico === 'function' ? it.ico() : UI.icon(it.ico)); mark(t, it.t, r.hit); t.title = it.t;
    if (r.text) { const a = Math.max(0, r.text[0] - 18); s.append(a ? '… ' : ''); mark(s, it.text.slice(a, a + 60).replace(/\s/g, ' '), [[r.text[0] - a, Math.min(60, r.text[1] - a)]]); }
    else { const k = r.kw >= 0 && !(r.hit || []).length ? it.kw[r.kw] : ''; s.textContent = [it.sub, k && !(it.sub || '').includes(k) && k].filter(Boolean).join(' · '); }   // gefunden über ein Suchwort: es zeigen
    d.append(ic, t, s); return d;
  }
  function draw(keep) {
    const old = keep && rows[cur] && rows[cur].it.id, y = list.scrollTop, res = results();
    rows = []; list.textContent = '';
    if (res.none) list.append(el('div', 'pal-none', tx('palette.nichtsGefunden', {inp: inp.value.trim()})));
    res.out.forEach(([name, a], i) => {
      if (!a.length) return;
      const g = el('div', 'pal-g'), h = el('div', 'pal-h', name); h.id = 'pal-g' + i; g.setAttribute('role', 'group'); g.setAttribute('aria-labelledby', h.id); g.append(h);
      a.forEach(r => { const n = rows.length, d = row(r, n); rows.push({it: r.it, d}); d.onclick = () => run(n); g.append(d); });
      list.append(g);
    });
    list.scrollTop = keep ? y : 0;
    const k = old ? rows.findIndex(r => r.it.id === old) : -1;
    cur = -1; select(k >= 0 ? k : rows.length ? res.pick : -1, k >= 0);
    live.textContent = inp.value.trim() ? (rows.length === 1 ? tx('palette.n1Eintrag') : tx('palette.eintraege', {rows: rows.length})) : '';
  }
  function select(n, still) {
    if (rows[cur]) { rows[cur].d.classList.remove('on'); rows[cur].d.setAttribute('aria-selected', 'false'); }
    cur = n; const r = rows[n];
    if (!r) { inp.removeAttribute('aria-activedescendant'); return; }
    r.d.classList.add('on'); r.d.setAttribute('aria-selected', 'true'); inp.setAttribute('aria-activedescendant', r.d.id);
    if (!still) { if (n === 0) list.scrollTop = 0; else r.d.scrollIntoView({block: 'nearest'}); }
  }
  function fail(text) { err.hidden = !text; err.replaceChildren(); if (text) err.append(UI.icon('warn'), el('span', '', text)); }

  async function run(n) {
    const r = rows[n]; if (!r || busy || !isOpen()) return;                 // beim Ausblenden zählt kein weiteres Enter
    const it = r.it, text = inp.value, my = gen;
    if (!it.make) { used(it.id); if (it.win) close(it.run); else { close(); it.run(); } return; }
    busy = true; fail(''); win.classList.add('busy'); inp.readOnly = true;
    try {
      const [msg, open] = await it.make();
      if (my === gen) close();
      UI.note(msg.length > 90 ? msg.slice(0, 88) + '…' : msg, {icon: 'check', act: tx('palette.oeffnen'), fn: open});
    } catch (e) {
      const m = tx('palette.nichtAngelegt', {e: e && e.message || tx('palette.bitteNochEinmalVersuchen')});
      if (my === gen) fail(m); else UI.note(m, {err: true, act: tx('palette.zurueckEingabe'), fn: () => open(text)});   // Fenster war schon zu: Text trotzdem behalten
    } finally { busy = false; win.classList.remove('busy'); inp.readOnly = false; if (my === gen) inp.focus(); }
  }

  /* ---------- Öffnen und Schließen ---------- */
  const isOpen = () => !box.hidden && !box._leave;
  const blocked = () => setOpen || window.SETUP_OPEN || window.UPD_OPEN || wsOpen || window.ASK_OPEN || layDrag;
  function open(text) {
    if (isOpen() || blocked() || box._then) return;                 // _then: gewählte Ansicht geht gleich auf
    if (diagOpen) toggleDiag(false);
    if (bxOpen || pmOpen) {                                     // große Ansicht zuerst schließen lassen
      if (bxOpen) closeBig(); else closePerf();
      clearTimeout(waiting); const end = Date.now() + 2000;
      (function w() { if (!bxOpen && !pmOpen) open(text); else if (Date.now() < end) waiting = setTimeout(w, 30); })();
      return;
    }
    UI.menuClose(); ddClose(); document.querySelectorAll('.tpop:not([hidden])').forEach(tpopClose);
    M.stay(box); window.PAL_OPEN = true; items = build(); mouse = null; fail(''); inp.value = text || '';
    box.hidden = false; M.fade(box, {duration: M.dur('fast')}); M.enter(win, {duration: M.dur('med')}); reportHole();
    draw(); loadLive(); Promise.resolve().then(() => inp.focus({preventScroll: true}));      // danach: ui.js merkt sich zuerst, wohin der Fokus zurück soll
  }
  /* then: läuft, wenn das Fenster weg und der Fokus zurück ist (davor fände ein neues Fenster den Hintergrund noch gesperrt) */
  function close(then) {
    if (!isOpen()) return;
    gen++; box._then = then || null;
    M.leave(box, () => {
      box.hidden = true; window.PAL_OPEN = false; items = []; rows = []; list.textContent = ''; select(-1);
      const f = box._then; box._then = null;
      Promise.resolve().then(() => { if (f) f(); reportHole(); });
    });
  }
  box._esc = () => close();
  box.addEventListener('pointerdown', e => { if (e.target === box) close(); });
  win.addEventListener('mousedown', e => { if (e.target !== inp) e.preventDefault(); });          // Fokus bleibt im Feld
  /* nur echte Mausbewegung wählt, nicht das Öffnen oder Rollen unter dem stehenden Zeiger */
  list.addEventListener('pointermove', e => {
    const was = mouse; mouse = [e.clientX, e.clientY]; if (!was || (was[0] === mouse[0] && was[1] === mouse[1])) return;
    const n = rows.findIndex(r => r.d.contains(e.target)); if (n >= 0 && n !== cur) select(n, true);
  });
  inp.addEventListener('input', () => { fail(''); draw(); });
  inp.addEventListener('keydown', e => {
    if (e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
    const n = rows.length, j = {ArrowDown: cur + 1, ArrowUp: cur < 0 ? n - 1 : cur - 1, PageDown: Math.min(n - 1, cur + 8), PageUp: Math.max(0, cur - 8)}[e.key];
    if (e.key === 'Enter') { e.preventDefault(); if (!e.repeat) run(cur); return; }
    if (j === undefined || !n || busy) return;
    e.preventDefault(); select((j + n) % n);
  });
  addEventListener('keydown', e => {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'k') return;
    e.preventDefault(); e.stopPropagation(); if (e.repeat) return;
    if (isOpen()) close(); else open();
  }, true);
  if (btn()) btn().onclick = () => open();
  window.palOpen = open;
})();
