/* Widget-Bereich: bis zu vier Plätze (unten, oben oder als Spalte links/rechts, siehe app.js applyLayout).
   Jeder Platz zeigt einen Leistungsgraphen oder ein anderes Widget: Speicherplatz, Wetter, Termine, Weltuhr, Timer.
   Eingestellt unter Einstellungen → Layout & Widgets (LOOK.widgets). Nutzt aus app.js: $, el, LOOK, graphs,
   bindGraphCard, slotSplitter, WCOUNT, fmtUp, clampN, switchLeft, PANES. */
'use strict';
(() => {
  const NAMES = {
    cpu: tx('widgets.cpuAuslastungGraph'), gpu: tx('widgets.grafikkarteGraph'), ram: tx('widgets.arbeitsspeicherGraph'), net: tx('widgets.netzwerkGraph'),
    disks: tx('widgets.speicherplatzLaufwerke'), weather: tx('widgets.wettervorhersage'), agenda: tx('widgets.naechsteTermine'), clocks: tx('widgets.weltuhr'),
    timer: tx('widgets.timerStoppuhrWeckerAllein'), aclock: tx('widgets.uhrTimerKombiniert'), uclock: tx('widgets.uhrAnalogOhneTimer'), none: tx('widgets.leer'),
  };
  window.WIDGET_NAMES = NAMES;
  const GCOL = {cpu: '0 210 255', gpu: '34 197 94', ram: '168 85 247', net: '255 159 28'};
  const WCOL = {disks: '56 189 248', weather: '250 204 21', agenda: '232 121 249', clocks: 'var(--accent)', timer: 'var(--accent)', aclock: 'var(--accent)', uclock: 'var(--accent)'};   // Uhr/Timer: globale Akzentfarbe (theme.css)
  const isGraph = t => t in GCOL;
  let built = '', live = [];

  /* Name aus der erkannten Hardware (hw.rs); bei mehreren Grafikkarten die gewählte */
  function autoTitle(k, g) {
    const H = BOOT.hw || {}, gp = (H.gpus || []);
    if (k === 'gpu' && gp.length > 1) {
      const x = gp.find(x => x.id === (g || LOOK.graphs || {}).gpuSel) || gp.find(x => x.id === H.gpuAuto);
      if (x) return 'GPU · ' + x.short;
    }
    return (H.labels || {})[k] || {cpu: 'CPU', gpu: 'GPU', ram: 'RAM', net: tx('widgets.netzwerk')}[k];
  }
  window.autoGraphTitle = autoTitle;
  function gTitle(k) {
    const g = LOOK.graphs || {};
    return g[k] || autoTitle(k, g);
  }
  function updateTitles() {
    document.querySelectorAll('#bottom .graph').forEach(c => { const t = c.querySelector('.g-title'); if (t) t.textContent = gTitle(c.dataset.kind); });
  }

  /* ---------- Leistungsgraph (Verlauf läuft in app.js weiter, hier nur die Kachel) ---------- */
  function graphCard(k) {
    const c = el('div', 'card graph'); c.style.setProperty('--c', GCOL[k]); c.dataset.kind = k;
    const h = el('div', 'g-head'), v = el('span', 'g-val', '…'); v.id = k + '-val';
    h.append(el('span', 'g-dot'), el('span', 'g-title', gTitle(k)), v);
    const box = el('div', 'chart-box'), cv = document.createElement('canvas'); box.append(cv);
    c.append(h, box);
    bindGraphCard(c, k);
    graphs[k].attach(cv);
    return {c};
  }

  /* ---------- Rahmen für die übrigen Widgets ---------- */
  function card(t, title) {
    const c = el('div', 'card wid wid-' + t); c.style.setProperty('--c', WCOL[t]);
    const h = el('div', 'g-head'), sub = el('span', 'g-val');
    h.append(el('span', 'g-dot'), el('span', 'g-title', title), sub);
    const body = el('div', 'wid-body'); c.append(h, body);
    return {c, h, sub, body};
  }
  const every = (fn, ms) => { fn(); return setInterval(() => { if (!document.hidden) fn(); }, ms); };
  const getJson = async url => { const r = await fetch(url); if (!r.ok) throw new Error(url + ': ' + r.status); return r.json(); };
  /* Symbol (und Text) in einen Knopf setzen; ändert nur, wenn nötig (läuft im Takt der Anzeige) */
  const setIco = (b, name, text) => { const s = name + '|' + (text || ''); if (b._ico === s) return b; b._ico = s; b.replaceChildren(UI.icon(name), ...(text ? [el('span', '', text)] : [])); return b; };
  const rainEl = v => { const e = el('em'); if (v != null) e.append(UI.icon('drop'), Math.round(v) + ' %'); return e; };
  /* Enter/Leertaste auf der Karte selbst (nicht auf Knöpfen darin) wirkt wie ein Klick */
  const keyOpen = (c, fn) => c.addEventListener('keydown', e => { if (e.target === c && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); fn(); } });
  /* zuletzt Tastatur oder Maus? Nach einem Mausklick auf „+5“ bleibt die Leertaste Start/Pause, nach Tab löst sie den Knopf aus */
  let byKey = false;
  document.addEventListener('keydown', e => { if (e.key === 'Tab' || e.key.startsWith('Arrow')) byKey = true; }, true);
  document.addEventListener('pointerdown', () => { byKey = false; }, true);
  /* Ansage für Bildschirmleser: nur Start und Ende, nie der laufende Stand */
  const sayEl = el('div', 'sr-only'); sayEl.setAttribute('role', 'status'); document.body.append(sayEl);
  const say = t => { sayEl.textContent = ''; setTimeout(() => { sayEl.textContent = t; }, 60); };
  /* Fehlertext nur, solange noch nichts zu sehen ist – ein alter Stand bleibt stehen */
  const failIn = (body, text, retry) => { if (body.querySelector(':scope>:not(.wid-empty,.ui-fail)')) return; body.replaceChildren(UI.fail(text, retry)); };

  /* ---------- Speicherplatz ---------- */
  const GiB = 1024 ** 3;
  const fmtSize = b => b >= 1024 * GiB ? UI.num(b / 1024 / GiB, 2) + ' TB' : UI.num(b / GiB, b >= 100 * GiB ? 0 : 1) + ' GB';
  function disksW() {
    const w = card('disks', tx('widgets.speicherplatz'));
    const load = async () => {
      let d; try { d = await getJson('/api/system/sys'); } catch (e) { failIn(w.body, tx('widgets.laufwerkeNichtLesbar'), load); return; }
      w.sub.replaceChildren(el('small', '', tx('widgets.pcSeit', {uptime: fmtUp(d.uptime || 0)})));
      w.sub.title = tx('widgets.betriebszeitWindows');
      w.body.textContent = '';
      (d.disks || []).forEach(x => {
        const f = clampN((x.total - x.free) / x.total, 0, 1), row = el('div', 'dk' + (f > .9 ? ' full' : '')), top = el('div', 'dk-t');
        top.append(el('b', '', x.root + (x.label ? '  ' + x.label : '')), el('span', '', tx('widgets.frei', {free: fmtSize(x.free), total: fmtSize(x.total)})));
        const bar = el('div', 'dk-bar'), i = el('i'); i.style.width = (f * 100).toFixed(1) + '%'; bar.append(i);
        row.title = tx('widgets.belegt', {f: Math.round(f * 100)});
        row.append(top, bar); w.body.append(row);
      });
      if (!(d.disks || []).length) w.body.append(el('p', 'wid-empty', tx('widgets.keineLaufwerkeGefunden')));
    };
    const id = every(load, 60000);
    return {c: w.c, stop: () => clearInterval(id)};
  }

  /* ---------- Wettervorhersage ---------- */
  const WD = [tx('widgets.so'), tx('widgets.mo'), tx('widgets.di'), tx('widgets.mi'), tx('widgets.do'), tx('widgets.fr'), tx('widgets.sa')];
  function weatherW() {
    const w = card('weather', tx('widgets.wetter'));
    let retry = 0, again = 0, stopped = false;
    const load = async () => {
      let d; try { d = wxFresh((await getJson('/api/weather')).weather); } catch (e) { d = null; }
      if (stopped) return;
      if (!d || !d.days) {                                   // erst ein paar Versuche, dann deutlich sagen, dass nichts kommt
        clearTimeout(again);
        if (retry++ < 6) { if (!w.body.children.length) w.body.append(el('p', 'wid-empty', tx('widgets.wetterWirdGeladen'))); again = setTimeout(load, 5000); }
        else failIn(w.body, tx('widgets.keineWetterdaten'), () => { retry = 6; load(); });
        return;
      }
      retry = 0;
      const u = '°' + (d.unit || 'C'), r = v => v == null ? '–' : Math.round(v);
      w.h.querySelector('.g-title').textContent = tx('widgets.wetter2', {city: d.city || ''});
      w.sub.textContent = d.icon + ' ' + r(d.temp) + u;
      w.body.textContent = '';
      const now = el('div', 'wx-now');
      now.append(el('span', 'wx-big', d.icon), el('b', '', r(d.temp) + u),
        el('small', '', tx('widgets.gefuehltWindKmHFeuchte', {feels: r(d.feels), u, wind: r(d.wind), humidity: r(d.humidity), d: wxStand(d, ' · ')})));
      const days = el('div', 'wx-days');
      d.days.slice(0, 5).forEach((x, i) => {
        const dt = new Date(x.date + 'T12:00'), c = el('div', 'wx-day');
        c.append(el('span', 'wx-wd', i === 0 ? tx('widgets.heute') : WD[dt.getDay()]), el('span', 'wx-ic', x.icon),
          el('b', '', r(x.max) + '°'), el('small', '', r(x.min) + '°'), rainEl(x.rain));
        days.append(c);
      });
      w.body.append(now, days);
    };
    const id = every(load, 10 * 60000), on = () => { retry = 0; setTimeout(load, 3000); };   // wieder online: frisches Wetter holen
    const moved = () => { retry = 0; load(); };               // Ort gewechselt
    addEventListener('aio-online', on); addEventListener('aio-weather', moved);
    return {c: w.c, stop: () => { stopped = true; clearTimeout(again); clearInterval(id); removeEventListener('aio-online', on); removeEventListener('aio-weather', moved); }};
  }

  /* ---------- Nächste Termine (eigener Kalender + Abos) ---------- */
  function agendaW() {
    const w = card('agenda', tx('widgets.naechsteTermine'));
    const fmtT = d => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    const dayLbl = d => {
      const t = new Date(); t.setHours(0, 0, 0, 0);
      const x = new Date(d); x.setHours(0, 0, 0, 0);
      const n = Math.round((x - t) / 864e5);
      return n === 0 ? tx('widgets.heute') : n === 1 ? tx('widgets.morgen') : WD[x.getDay()] + ', ' + dm(x);
    };
    const load = async () => {
      if (!window.calUpcoming) return;
      let list = []; try { list = await window.calUpcoming(14, 8); } catch (e) { failIn(w.body, tx('widgets.termineNichtLesbar'), load); return; }
      w.body.textContent = '';
      w.sub.textContent = list.length ? list.length + (list.length === 8 ? '+' : '') : '';
      if (!list.length) { w.body.append(el('p', 'wid-empty', tx('widgets.keineTermineNaechsten14Tagen'))); return; }
      let last = '';
      list.forEach(e => {
        const lbl = dayLbl(e.start);
        if (lbl !== last) { w.body.append(el('div', 'ag-h', lbl)); last = lbl; }
        const r = el('div', 'ag-ev'), bar = el('i');
        bar.style.background = e.color || 'rgb(var(--c))';
        r.append(bar, el('span', 'ag-t', e.all ? tx('widgets.ganztaegig') : fmtT(e.start)), el('b', '', e.title || tx('widgets.ohneTitel')));
        if (e.src && e.src !== 'local') r.title = e.src;
        w.body.append(r);
      });
    };
    const id = every(load, 60000), on = () => load();
    addEventListener('aio-cal', on);
    return {c: w.c, stop: () => { clearInterval(id); removeEventListener('aio-cal', on); }};
  }

  /* ---------- Weltuhr ---------- */
  function clocksW() {
    const w = card('clocks', tx('widgets.weltuhr'));
    const list = ((LOOK.widgets || {}).clocks || []).filter(c => { try { new Intl.DateTimeFormat(LOCALE, {timeZone: c.tz}); return true; } catch (e) { return false; } });
    if (!list.length) { w.body.append(el('p', 'wid-empty', tx('widgets.zeitzonenWaehlstUnter'))); return {c: w.c, stop() {}}; }
    const rows = list.map(c => {
      const r = el('div', 'wc'), t = el('b', 'wc-t'), s = el('small', 'wc-d'), ic = el('span', 'wc-i');
      const name = el('span', 'wc-n'); name.append(ic, el('span', '', c.label || c.tz));
      r.append(name, t, s); w.body.append(r);
      return {c, t, s, ic, fmt: new Intl.DateTimeFormat(LOCALE, {timeZone: c.tz, hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false})};
    });
    const off = tz => {   // Abstand zur eigenen Zeit in Stunden
      const d = new Date(), p = new Intl.DateTimeFormat('en-US', {timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric'}).formatToParts(d);
      const g = k => +p.find(x => x.type === k).value;
      return Math.round((Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute')) - (d.getTime() - d.getTimezoneOffset() * 60000)) / 9e5) / 4;
    };
    const tick = () => {
      rows.forEach(r => {
        const parts = r.fmt.formatToParts(new Date()), get = k => (parts.find(x => x.type === k) || {}).value || '';
        const h = +get('hour');
        r.t.textContent = get('hour') + ':' + get('minute');
        const o = off(r.c.tz);
        r.s.textContent = get('weekday') + ' · ' + (o === 0 ? tx('widgets.wieHier') : tx('widgets.std', {zusatz: (o > 0 ? '+' : '−') + Math.abs(o).toLocaleString(LOCALE)}));
        r.ic.className = 'wc-i ' + (h >= 6 && h < 20 ? 'day' : 'night'); r.ic.title = h >= 6 && h < 20 ? tx('widgets.tag') : tx('widgets.nacht');
      });
    };
    tick();
    const id = setInterval(tick, 1000);
    return {c: w.c, stop: () => clearInterval(id)};
  }

  /* ---------- Timer, Stoppuhr & Wecker: EIN gemeinsamer Zustand für alle Anzeigen (Timer-Widget, Uhr-Widget, große Uhr,
     großer Timer, Seitenleiste). Alles läuft unabhängig voneinander; der Zustand liegt in localStorage und übersteht
     Neuladen UND Neustart (ein laufender Timer läuft weiter, ist er inzwischen abgelaufen, klingelt er).
     Optionen (T.opt): Signal, Lautstärke, Alarm wiederholen, automatisch neu starten, Taskleiste blinken. ---------- */
  const T = {mode: 'timer', set: 5 * 60000, run: false, end: 0, left: 5 * 60000, rang: false, endedAt: 0, label: '', rounds: 0, lastBeep: 0,
             swRun: false, sw: 0, swAt: 0, laps: [],
             alarms: [], aRing: null, snz: null, presets: [], chk: 0, missed: null,   // chk = letzte Prüfung der Wecker
             // Fokus (Pomodoro): läuft wie Stoppuhr und Wecker unabhängig vom Timer. Zeiten in Minuten, n = Runde, on = begonnen
             pomo: {work: 25, brk: 5, long: 15, every: 4, auto: true, phase: 'work', n: 1, on: false, run: false, end: 0, left: 25 * 60000, rang: false, endedAt: 0},
             opt: {sound: 'chime', vol: .6, loop: true, repeat: false, flash: true}};
  const TKEY = 'aio-timer';
  try {
    const s = JSON.parse(localStorage.getItem(TKEY) || sessionStorage.getItem(TKEY) || 'null');
    if (s && typeof s.set === 'number') Object.assign(T, s, {opt: Object.assign({}, T.opt, s.opt || {}), pomo: Object.assign({}, T.pomo, s.pomo || {}),
      laps: Array.isArray(s.laps) ? s.laps : [], alarms: Array.isArray(s.alarms) ? s.alarms : [], presets: Array.isArray(s.presets) ? s.presets : [], aRing: null});
  } catch (e) {}
  if (!['timer', 'focus', 'watch', 'alarm'].includes(T.mode)) T.mode = 'timer';
  /* Wecker, Vorgaben, Optionen und eingestellte Zeit liegen zusätzlich in den Einstellungen (BOOT.timer, settings.rs clean_timer) und damit in
     jeder Sicherung; sie gehen dem Browser-Stand vor. Laufendes (Timer, Stoppuhr, Fokus) bleibt im Browser.
     BOOT.timer: undefined = Programmversion kann es noch nicht, null = noch nie gespeichert.
     Merker TNEU: hier geändert, aber noch nicht bestätigt gespeichert – solange gilt der Browser-Stand und wird erneut gesendet
     (Einspielen einer Sicherung löscht ihn) */
  const B = BOOT.timer, TNEU = 'aio-timer-neu';
  let isNew = false; try { isNew = !!localStorage.getItem(TNEU); } catch (e) {}
  T.alarms.forEach(a => { a.last = String(a.last || '').split(' ')[0]; });
  if (B && !isNew) {
    const fresh = !T.run && !T.rang && T.left === T.set;
    if (Array.isArray(B.alarms)) T.alarms = B.alarms.map(a => Object.assign({}, a)).sort((x, y) => x.t.localeCompare(y.t));
    if (Array.isArray(B.presets)) T.presets = B.presets.map(p => Object.assign({}, p));
    Object.assign(T.opt, B.opt);
    if (B.set && fresh) T.set = T.left = B.set;
  }
  const keepPart = () => {
    const o = T.opt;
    return {alarms: T.alarms.map(a => ({id: a.id, t: a.t, label: a.label, days: [...a.days].sort(), on: a.on, last: a.last})), presets: T.presets.map(p => ({id: p.id, name: p.name, ms: p.ms})),
      opt: {sound: o.sound, vol: o.vol, loop: o.loop, repeat: o.repeat, flash: o.flash}, set: T.set};
  };
  // null: eigenen Stand einmal hochladen – aber nur, wenn es einen gibt (ein leerer würde später echte Wecker verdrängen)
  let kept = isNew || (B === null && (T.alarms.length || T.presets.length)) ? '' : JSON.stringify(keepPart());
  function syncT() {
    const p = keepPart(), s = JSON.stringify(p); if (s === kept) return;
    kept = s; try { localStorage.setItem(TNEU, '1'); } catch (e) {}
    if (B !== undefined) UI.keep('/api/settings', {timer: p}, {merge: true, wait: 400, ok: () => { if (kept === s) try { localStorage.removeItem(TNEU); } catch (e) {} }});
  }
  const saveT = () => { try { localStorage.setItem(TKEY, JSON.stringify(T)); } catch (e) {} syncT(); };
  syncT();
  addEventListener('pagehide', saveT);
  window.TIMER = T;

  /* Signale, alle per WebAudio erzeugt (keine Dateien) */
  const SOUNDS = {chime: tx('widgets.glockenspiel'), beep: tx('widgets.piepen'), bell: tx('widgets.gong'), digital: tx('widgets.weckerDigital'), soft: tx('widgets.sanft'), off: tx('widgets.keinTon')};
  function playSound(name, vol) {
    name = name || T.opt.sound; vol = vol == null ? T.opt.vol : vol;
    if (name === 'off' || !vol) return;
    try {
      const ac = new AudioContext(), out = ac.createGain(); out.gain.value = vol * .5; out.connect(ac.destination);
      const tone = (f, t, len, type, peak) => {
        const o = ac.createOscillator(), g = ac.createGain(), at = ac.currentTime + t;
        o.type = type || 'sine'; o.frequency.value = f; o.connect(g); g.connect(out);
        g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(peak || .6, at + .015); g.gain.exponentialRampToValueAtTime(.001, at + len);
        o.start(at); o.stop(at + len + .05);
      };
      if (name === 'chime') [[784, 0], [988, .16], [1319, .32], [1568, .48]].forEach(([f, t]) => tone(f, t, .9));
      else if (name === 'beep') [0, .35, .7].forEach(t => tone(880, t, .25));
      else if (name === 'bell') { tone(523, 0, 2.4, 'sine', .7); tone(1046, 0, 1.6, 'sine', .25); tone(1569, 0, 1, 'sine', .12); }
      else if (name === 'digital') [0, .12, .24, .36, .7, .82, .94, 1.06].forEach(t => tone(1050, t, .08, 'square', .25));
      else if (name === 'soft') [[440, 0], [554, .3], [659, .6]].forEach(([f, t]) => tone(f, t, 1.2, 'triangle', .5));
      setTimeout(() => ac.close(), 3000);
    } catch (e) {}
  }
  const fmtDur = (ms, frac) => {
    const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60;
    const base = (h ? h + ':' + String(m).padStart(2, '0') : String(m).padStart(2, '0')) + ':' + String(x).padStart(2, '0');
    return frac === 2 ? base + ',' + String(Math.floor(ms % 1000 / 10)).padStart(2, '0') : frac ? base + ',' + Math.floor(ms % 1000 / 100) : base;
  };
  /* „5“ = 5 Min · „5:30“ · „1:05:00“ · „90s“ · „1h 20m“ · „45 min“ · „2,5“ = 2½ Min */
  const parseDur = s => {
    s = String(s).trim().toLowerCase().replace(/,/g, '.');
    if (!s) return 0;
    if (/^\d+(:\d{1,2}){1,2}$/.test(s)) { const p = s.split(':').map(Number); return (p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1]) * 1000; }
    let tot = 0, any = false;
    s.replace(/(\d+(?:\.\d+)?)\s*([a-zäöü]*)/g, (_, n, u) => { any = true; tot += +n * (u[0] === 'h' || u.startsWith('st') ? 3600 : u[0] === 's' ? 1 : 60); });
    return any ? Math.round(tot * 1000) : 0;
  };
  const durTxt = ms => { const s = Math.round(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return [h && tx('widgets.std2', {h}), m && tx('widgets.min', {m}), s % 60 && tx('widgets.sek', {s: s % 60})].filter(Boolean).join(' ') || tx('widgets.n0Sek'); };
  /* Fokus: nach jeder Runde eine Pause, nach der letzten die lange, dann von vorn */
  const fDur = P => (P.phase === 'work' ? P.work : P.phase === 'long' ? P.long : P.brk) * 60000;
  const fName = P => P.phase === 'work' ? tx('widgets.fokus', {n: P.n, every: P.every}) : P.phase === 'long' ? tx('widgets.langePause') : tx('widgets.pause');
  function fNext(P) {
    if (P.phase === 'work') P.phase = P.n >= P.every ? 'long' : 'brk';
    else { P.n = P.phase === 'long' ? 1 : P.n + 1; P.phase = 'work'; }
    P.left = fDur(P);
  }
  const attention = () => { if (T.opt.flash) post('/api/ui/attention'); };
  /* Wecker: Tage 0 = So … 6 = Sa; keine Tage = einmalig (schaltet sich danach aus) */
  const DAYS = [[1, tx('widgets.mo')], [2, tx('widgets.di')], [3, tx('widgets.mi')], [4, tx('widgets.do')], [5, tx('widgets.fr')], [6, tx('widgets.sa')], [0, tx('widgets.so')]];
  const pad2 = n => String(n).padStart(2, '0');
  const DM = new Intl.DateTimeFormat(LOCALE, {day: 'numeric', month: 'numeric'}), dm = d => DM.format(d);
  const dayKey = d => d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  /* nächstes Klingeln eines Weckers als Date (oder null) */
  function nextRing(a, from) {
    if (!a.on) return null;
    const [h, m] = a.t.split(':').map(Number), d = new Date(from || Date.now());
    for (let i = 0; i < 8; i++) {
      const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i, h, m, 0, 0);
      if (x <= d) continue;
      if (!a.days.length || a.days.includes(x.getDay())) return x;
    }
    return null;
  }
  const nextAlarm = () => {
    let best = null;
    T.alarms.forEach(a => { const x = nextRing(a); if (x && (!best || x < best.at)) best = {a, at: x}; });
    if (T.snz && (!best || T.snz.at < best.at)) best = {a: {t: T.snz.t, label: tx('widgets.schlummern', {label: T.snz.label})}, at: new Date(T.snz.at)};
    return best;
  };
  const whenTxt = d => {
    const t0 = new Date(); t0.setHours(0, 0, 0, 0); const n = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - t0) / 864e5);
    return (n === 0 ? tx('widgets.heute2') : n === 1 ? tx('widgets.morgen2') : WD[d.getDay()]) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  };
  const LATE = 10 * 60000;
  /* due = geplante Zeit: war der PC da aus oder im Ruhezustand, klingelt es bis 10 Minuten später noch, danach nur ein Hinweis */
  function ringAlarm(label, t, due) {
    const now = Date.now(), late = now - due;
    label = label || tx('widgets.wecker');
    if (late > LATE) {
      T.missed = {label, t, at: due}; saveT();
      UI.note(tx('widgets.verpasstUmPcWarAus', {label, t}), {icon: 'alarm', ms: 30000});
      return;
    }
    T.aRing = {label: label + (late > 60000 ? ' ' + tx('widgets.verpasstUm', {t}) : ''), t, at: now}; T.lastBeep = now;
    playSound(); attention(); saveT();
  }
  /* Ablauf zentral prüfen: auch wenn gerade keine Anzeige offen ist */
  setInterval(() => {
    const now = Date.now();
    if (T.run && now >= T.end) {
      if (T.opt.repeat && T.set >= 5000) {                        // Intervall: sofort die nächste Runde
        const n = Math.floor((now - T.end) / T.set) + 1;            // nach dem Ruhezustand mehrere Runden auf einmal, aber nur ein Signal
        T.rounds += n; T.end += n * T.set;
        if (now - (T.end - T.set) < 60000) { playSound(); attention(); }
      } else {
        T.run = false; T.left = 0; T.rang = true; T.endedAt = T.end; if (!T.aRing) T.lastBeep = 0;
        if (now - T.end < 60000) { playSound(); T.lastBeep = now; attention(); }   // nach langem Ausschalten nicht nachträglich lärmen
      }
      if (T.rang) say(tx('widgets.zeitUm', {zusatz: T.label ? ': ' + T.label : ''}));
      saveT();
    }
    const P = T.pomo;
    if (P.run && now >= P.end) {
      const late = now - P.end, on = late < 120000;                // nach dem Ruhezustand nicht durch die Runden rasen, sondern warten
      P.endedAt = P.end; fNext(P);
      P.run = P.auto && on; P.rang = !P.run; if (P.run) P.end += P.left;
      if (on) { playSound(); attention(); say(fName(P) + (P.run ? ' ' + tx('widgets.laeuft', {left: durTxt(P.left)}) : ' ' + tx('widgets.dran'))); }
      if (P.rang && (on || !T.aRing)) T.lastBeep = on ? now : 0;
      saveT();
    }
    // alles, was seit der letzten Prüfung fällig war – auch, wenn der PC zur Minute geschlafen hat
    const from = T.chk && T.chk <= now ? Math.max(T.chk, now - 8 * 864e5) : now - 1000; T.chk = now;
    T.alarms.forEach(a => {
      let due = null; for (let x = nextRing(a, from); x && x <= now; x = nextRing(a, x)) due = x;
      if (!due) return;
      const key = dayKey(due); if (a.last === key) return;      // die Uhrzeit eines Weckers ist fest: höchstens einmal am Tag
      a.last = key; if (!a.days.length) a.on = false;
      ringAlarm(a.label, a.t, +due);
    });
    if (T.snz && now >= T.snz.at) { const s = T.snz; T.snz = null; ringAlarm(s.label, s.t, s.at); }
    const ringing = Math.max(T.rang ? T.endedAt : 0, T.aRing ? T.aRing.at : 0, P.rang ? P.endedAt : 0);   // das Jüngste zählt
    if (ringing && T.opt.loop && T.lastBeep && now - T.lastBeep > 3500 && now - ringing < 120000) { playSound(); T.lastBeep = now; }
  }, 200);
  const tmA = {
    go() { if (T.rang) return tmA.stopAlarm(); if (T.run) { T.left = T.end - Date.now(); T.run = false; } else { if (T.left <= 0) T.left = T.set; T.end = Date.now() + T.left; T.run = true; say(tx('widgets.timerLaeuft', {left: durTxt(T.left)})); } },
    reset() { T.run = false; T.left = T.set; T.rang = false; T.rounds = 0; },
    add(ms) {
      if (T.run) T.end = Math.max(Date.now() + 1000, T.end + ms);
      else { T.set = clampN(T.set + ms, 1000, 100 * 3600000 - 1000); T.left = T.set; }
    },
    snooze(ms) { T.rang = false; T.end = Date.now() + ms; T.left = ms; T.run = true; },
    setTo(ms, start) {
      T.rang = false; T.rounds = 0; T.set = clampN(ms, 1000, 100 * 3600000 - 1000); T.left = T.set; T.run = !!start;
      if (start) { T.end = Date.now() + T.set; say(tx('widgets.timerLaeuft2', {set: durTxt(T.set)})); }
    },
    stopAlarm() { T.rang = false; T.left = T.set; },
    swGo() { if (T.swRun) { T.sw += Date.now() - T.swAt; T.swRun = false; } else { T.swAt = Date.now(); T.swRun = true; say(tx('widgets.stoppuhrLaeuft')); } },
    swReset() { T.swRun = false; T.sw = 0; T.laps = []; },
    lap() { const t = swNow(); if (!t) return; T.laps.push(t); if (T.laps.length > 99) T.laps.shift(); },
    // Fokus
    fGo() {
      const P = T.pomo;
      if (P.run) { P.left = P.end - Date.now(); P.run = false; return; }
      if (P.left <= 0) P.left = fDur(P);
      P.rang = false; P.on = true; P.end = Date.now() + P.left; P.run = true; say(tx('widgets.laeuft2', {p: fName(P), left: durTxt(P.left)}));
    },
    fReset() { Object.assign(T.pomo, {phase: 'work', n: 1, on: false, run: false, rang: false}); T.pomo.left = fDur(T.pomo); },
    fSkip() { const P = T.pomo; P.rang = false; P.on = true; fNext(P); if (P.run) P.end = Date.now() + P.left; },
    fQuiet() { T.pomo.rang = false; },
    fSet(k, v) {                                             // Zeit (Minuten), Rundenzahl oder „automatisch weiter“
      const P = T.pomo, fresh = !P.run && P.left === fDur(P);
      P[k] = k === 'auto' ? !!v : clampN(Math.round(+v) || 1, k === 'every' ? 2 : 1, k === 'every' ? 8 : 180);
      if (P.n > P.every) P.n = P.every;
      if (fresh) P.left = fDur(P);
    },
    // Wecker
    aAdd(t, label, days) { if (!/^\d\d:\d\d$/.test(t)) return; T.missed = null; T.alarms.push({id: 'a' + Date.now().toString(36), t, label: (label || '').slice(0, 40), days: days || [], on: true, last: ''});
      T.alarms.sort((x, y) => x.t.localeCompare(y.t)); if (T.alarms.length > 20) T.alarms.length = 20; },
    aDel(id) { T.alarms = T.alarms.filter(a => a.id !== id); },
    aBack(a) { T.alarms.push(a); T.alarms.sort((x, y) => x.t.localeCompare(y.t)); },
    aToggle(id) { T.missed = null; const a = T.alarms.find(a => a.id === id); if (a) a.on = !a.on; },
    aDay(id, d) { const a = T.alarms.find(a => a.id === id); if (!a) return; a.days = a.days.includes(d) ? a.days.filter(x => x !== d) : [...a.days, d]; a.on = true; },
    aStop() { T.aRing = null; },
    aSnooze(min) { if (!T.aRing) return; T.snz = {at: Date.now() + min * 60000, label: T.aRing.label, t: T.aRing.t}; T.aRing = null; },
    aSkipSnooze() { T.snz = null; },
    // eigene Vorgaben
    pAdd(name, ms) { const id = 'p' + Date.now().toString(36); T.presets.push({id, name: String(name).slice(0, 30), ms}); if (T.presets.length > 24) T.presets.shift(); return id; },
    pSet(id, name, ms) { const p = T.presets.find(x => x.id === id); if (p) { p.name = name.slice(0, 30); p.ms = clampN(ms, 1000, 100 * 3600000 - 1000); } },
    pBack(p, i) { T.presets.splice(i, 0, p); },
    pDel(id) { T.presets = T.presets.filter(x => x.id !== id); },
  };
  Object.keys(tmA).forEach(k => { const f = tmA[k]; tmA[k] = (...a) => { const r = f(...a); saveT(); return r; }; });
  window.timerActions = tmA;
  const timerLeft = () => T.run ? T.end - Date.now() : T.left;
  const swNow = () => T.sw + (T.swRun ? Date.now() - T.swAt : 0);
  const UNITS = {h: [3600000, tx('widgets.std3')], m: [60000, tx('widgets.min2')], s: [1000, tx('widgets.sek2')]};
  const MODES = ['timer', 'focus', 'watch', 'alarm'];

  /* Anzeige mit Reitern Timer / Fokus / Stoppuhr / Wecker. Fokus gehört zum Timer; kleine Anzeigen zeigen den Reiter erst, wenn er benutzt wird.
     ring = Element, das beim Ablauf pulsiert; status = Feld für „läuft“ usw.;
     o = {ring: Fortschrittsring, full: Rundenliste und Weckerliste, label: Name des Timers, keys: Tastenkürzel} */
  function timerBox(ring, status, o) {
    o = o || {};
    const box = el('div', 'tmx' + (o.ring ? ' tm-big' : '')), tabs = el('div', 'tm-tabs'), ms = MODES.filter(m => !o.modes || o.modes.includes(m === 'focus' ? 'timer' : m));
    const tb = {timer: el('button', '', tx('widgets.timer')), focus: el('button', '', tx('widgets.fokus2')), watch: el('button', '', tx('widgets.stoppuhr')), alarm: el('button', '', tx('widgets.wecker'))};
    Object.entries(tb).forEach(([k, b]) => { b.type = 'button'; b.setAttribute('role', 'tab'); if (ms.includes(k)) tabs.append(b); });
    tabs.setAttribute('role', 'tablist'); tabs.setAttribute('aria-label', tx('widgets.artZeitmessung')); UI.arrows(tabs, 'button');
    tb.focus.title = tx('widgets.fokusRundenPausenPomodoro');
    tabs.hidden = ms.length < 2;                             // nur eine Art: keine Reiter
    let mode = ms.includes(T.mode) ? T.mode : ms[0], want = mode, editing = false, unit = 'm', sawFocus = false;
    // Name des Timers
    const lab = document.createElement('input'); lab.className = 'tm-label'; lab.maxLength = 40; lab.placeholder = tx('widgets.nameZBPizza'); lab.ariaLabel = tx('widgets.nameTimers'); lab.value = T.label || '';
    lab.oninput = () => { T.label = lab.value.trim(); saveT(); };
    lab.onclick = e => e.stopPropagation();
    // Zeit + Ring/Balken
    const face = el('div', 'tm-face'), disp = el('div', 'tm-disp'), sub = el('div', 'tm-sub'), dots = el('div', 'tm-dots'); dots.setAttribute('aria-hidden', 'true');
    const S = 'http://www.w3.org/2000/svg', svg = document.createElementNS(S, 'svg'), tr = document.createElementNS(S, 'circle'), tp = document.createElementNS(S, 'circle');
    svg.setAttribute('viewBox', '0 0 100 100'); svg.setAttribute('class', 'tm-ringsvg');
    [tr, tp].forEach((c, i) => { c.setAttribute('cx', 50); c.setAttribute('cy', 50); c.setAttribute('r', 46); c.setAttribute('class', i ? 'tp' : 'tr'); c.setAttribute('pathLength', 100); svg.append(c); });
    const bar = el('div', 'tm-bar'), bi = el('i'); bar.append(bi);
    if (o.ring) face.append(svg);
    face.append(disp, sub, dots); if (!o.ring) face.append(bar);
    // Zeit eingeben: Klick auf die Zeit (Timer steht), Mausrad = ± gewählte Einheit
    disp.onclick = e => {
      if (mode !== 'timer' || T.run || T.rang || editing) return;
      e.stopPropagation(); editing = true;
      const inp = document.createElement('input'); inp.className = 'tm-in'; inp.value = fmtDur(T.set); inp.title = '5 · 5:30 · 1:05:00 · 90s · 1h 20m'; inp.ariaLabel = tx('widgets.zeitEingebenBeispiel5301h20m');
      const was = inp.value;                                  // unverändert verlassen = nichts tun (ein pausierter Timer behält seinen Rest)
      disp.replaceChildren(inp); inp.focus(); inp.select();
      const done = ok => { if (!editing) return; editing = false; const ms = ok && inp.value !== was ? parseDur(inp.value) : 0; if (ms > 0) tmA.setTo(ms); disp.textContent = ''; draw(); };
      inp.onkeydown = ev => { ev.stopPropagation(); if (ev.key !== 'Enter' && ev.key !== 'Escape') return; ev.preventDefault(); done(ev.key === 'Enter'); disp.focus({preventScroll: true}); };
      inp.onblur = () => done(true); inp.onclick = ev => ev.stopPropagation();
    };
    disp.onkeydown = e => { if (e.target === disp && (e.key === 'Enter' || e.key === ' ') && disp.classList.contains('editable') && byKey) { e.preventDefault(); e.stopPropagation(); disp.click(); } };
    disp.onwheel = e => {
      if (mode !== 'timer' || T.rang || editing) return;
      e.preventDefault(); tmA.add((e.deltaY < 0 ? 1 : -1) * UNITS[unit][0]); draw();
    };
    const mk = (t, cls, fn, title, ico) => { const b = el('button', 'tm-b ' + (cls || ''), t); if (ico) setIco(b, ico, t); b.type = 'button'; b.onclick = e => { e.stopPropagation(); fn(); draw(); }; if (title) b.title = b.ariaLabel = title; return b; };
    // Einstellen: Einheit (Std/Min/Sek) + −5 −1 +1 +5
    const useg = el('div', 'tm-unit'), ub = {};
    Object.entries(UNITS).forEach(([k, [, n]]) => { const b = el('button', '', n); b.type = 'button'; b.title = tx('widgets.knoepfeAendern', {k: {h: tx('widgets.stunden'), m: tx('widgets.minuten'), s: tx('widgets.sekunden')}[k]});
      b.onclick = e => { e.stopPropagation(); unit = k; draw(); }; ub[k] = b; useg.append(b); });
    const STEPS = [-5, -1, 1, 5], steps = STEPS.map(n => mk((n > 0 ? '+' : '−') + Math.abs(n), Math.abs(n) === 5 ? 'sm s5' : 'sm', () => tmA.add(n * UNITS[unit][0])));
    // Hauptknöpfe
    const row = el('div', 'tm-row');
    const goAct = () => mode === 'timer' ? tmA.go() : mode === 'focus' ? tmA.fGo() : tmA.swGo();
    const resetAct = () => mode === 'timer' ? tmA.reset() : mode === 'focus' ? tmA.fReset() : tmA.swReset();
    const go = mk('', 'main', goAct, tx('widgets.startPauseLeertaste'), 'play');
    const lapB = mk(tx('widgets.rundeKnopf'), '', () => tmA.lap(), tx('widgets.rundeZwischenzeitL'));
    const reset = mk('', '', resetAct, tx('widgets.zuruecksetzenR'), 'reload');
    const skipF = mk('', '', () => tmA.fSkip(), tx('widgets.naechstenAbschnittSpringen'), 'right');
    const stopA = mk(tx('widgets.stopp'), 'alarm', () => mode === 'focus' ? tmA.fQuiet() : T.aRing ? tmA.aStop() : tmA.stopAlarm(), tx('widgets.signalBeendenLeertaste'), 'stop');
    const snz = mk(tx('widgets.plus5Min'), '', () => T.aRing ? tmA.aSnooze(5) : tmA.snooze(300000), tx('widgets.schlummern5MinutenNochEinmal'));
    const snz1 = mk('+1', '', () => tmA.snooze(60000), tx('widgets.noch1Minute'));
    const toAlarm = mk(tx('widgets.weckerStellen'), 'wide', () => openBig('timer', box), tx('widgets.weckerGrossenTimerStellen'), 'alarm');
    const skipS = mk(tx('widgets.schlummernAus'), 'wide', () => tmA.aSkipSnooze(), tx('widgets.geschlummertenWeckerNicht'));
    row.append(useg, steps[0], steps[1], stopA, snz, snz1, go, lapB, skipF, reset, skipS);   // Start/Zurück in der Mitte von −/+
    if (!o.full) row.append(toAlarm);
    row.append(steps[2], steps[3]);
    // Runden
    const laps = el('div', 'tm-laps'), lapHead = el('div', 'tm-laph'), lapList = el('div', 'tm-lapl');
    const copy = el('button', 'tm-copy', tx('widgets.kopieren')); copy.type = 'button'; copy.title = tx('widgets.rundenZwischenablage');
    copy.onclick = e => { e.stopPropagation();
      const txt = T.laps.map((t, i) => tx('widgets.runde', {i: i + 1, t: fmtDur(t - (T.laps[i - 1] || 0), 2), t2: fmtDur(t, 2)})).join('\n');
      navigator.clipboard.writeText(txt).then(() => { copy.textContent = tx('widgets.kopiert'); setTimeout(() => { copy.textContent = tx('widgets.kopieren'); }, 1500); }).catch(() => {}); };
    lapHead.append(el('span', '', tx('widgets.runden')), copy); laps.append(lapHead, lapList);
    // Wecker-Liste + Neu
    const al = el('div', 'tm-alarms'), alList = el('div', 'tm-alist'), form = el('div', 'tm-anew');
    const ti = document.createElement('input'); ti.type = 'time'; ti.value = '07:00'; ti.className = 'tm-time'; ti.ariaLabel = tx('widgets.weckzeit');
    const tl = document.createElement('input'); tl.placeholder = tx('widgets.nameOptional'); tl.maxLength = 40; tl.className = 'tm-aname'; tl.ariaLabel = tx('widgets.nameWeckers');
    const nd = new Set(), dRow = el('div', 'tm-days');
    DAYS.forEach(([d, n]) => { const b = el('button', '', n); b.type = 'button'; b.setAttribute('aria-pressed', 'false'); b.onclick = e => { e.stopPropagation(); nd.has(d) ? nd.delete(d) : nd.add(d); b.classList.toggle('on', nd.has(d)); b.setAttribute('aria-pressed', nd.has(d)); }; dRow.append(b); });
    const addA = setIco(el('button', 'tm-b main'), 'plus', tx('widgets.wecker')); addA.type = 'button';
    addA.onclick = e => { e.stopPropagation(); tmA.aAdd(ti.value, tl.value.trim(), [...nd]); tl.value = ''; nd.clear(); dRow.querySelectorAll('button').forEach(b => { b.classList.remove('on'); b.setAttribute('aria-pressed', 'false'); }); aSig = ''; draw(); };
    [ti, tl].forEach(x => { x.onclick = e => e.stopPropagation(); x.onkeydown = e => { if (e.key === 'Escape') return; e.stopPropagation(); if (e.key === 'Enter') addA.click(); }; });
    form.append(ti, tl, dRow, addA, el('small', 'tm-hint', tx('widgets.pcMussDafuerSeinWeckerHolt')));
    al.append(alList, form);
    if (o.label) box.append(lab);
    box.append(face, row);
    // Fokus: Zeiten und Runden direkt hier einstellen (nur große Anzeigen)
    const fset = el('div', 'tm-fset'), fIn = {};
    [['work', tx('widgets.fokus2'), tx('widgets.min2')], ['brk', tx('widgets.pause'), tx('widgets.min2')], ['long', tx('widgets.langePause'), tx('widgets.min2')], ['every', tx('widgets.runden'), '']].forEach(([k, n, u]) => {
      const l = el('label', 'tm-fl'), i = document.createElement('input'), w = el('span', 'tm-fi');
      i.type = 'number'; i.min = k === 'every' ? 2 : 1; i.max = k === 'every' ? 8 : 180; i.title = k === 'every' ? tx('widgets.fokusRundenBisLangenPause') : tx('widgets.minuten');
      i.onchange = () => { tmA.fSet(k, i.value); i.value = T.pomo[k]; draw(); }; i.onkeydown = e => { if (e.key === 'Escape') return; e.stopPropagation(); if (e.key === 'Enter') i.blur(); };
      w.append(i, u); l.append(el('span', '', n), w); l.onclick = e => e.stopPropagation(); fset.append(l); fIn[k] = i;
    });
    { const l = el('label', 'bxe-chk'), i = document.createElement('input'); i.type = 'checkbox'; i.onchange = () => tmA.fSet('auto', i.checked); l.onclick = e => e.stopPropagation();
      l.title = tx('widgets.ausNachJedemAbschnitt'); l.append(i, el('span', '', tx('widgets.automatischWeiter'))); fset.append(l); fIn.auto = i; }
    // eigene Vorgaben (große Anzeigen): Klick = laden, Dreieck = sofort starten, Stift = bearbeiten; der Timer geht auch ganz ohne
    const pre = el('div', 'tm-presets'); let pSig = '', pEdit = null, pFocus = false;
    const useP = (p, start) => { tmA.setTo(p.ms, start); T.label = lab.value = p.name; saveT(); };
    function drawPresets() {
      const sig = JSON.stringify(T.presets) + '|' + pEdit + '|' + T.set; if (sig === pSig) return; pSig = sig;
      pre.textContent = '';
      T.presets.forEach(p => {
        if (pEdit === p.id) {
          const f = el('div', 'tm-pe'), n = document.createElement('input'), d = document.createElement('input');
          n.value = p.name; n.maxLength = 30; n.placeholder = tx('widgets.name'); d.value = fmtDur(p.ms); d.title = '5 · 5:30 · 1:05:00 · 90s · 1h 20m';
          const ok = mk('', 'sm', () => { const ms = parseDur(d.value); if (ms > 0) tmA.pSet(p.id, n.value.trim() || fmtDur(ms), ms); pEdit = null; }, tx('widgets.speichernEnter'), 'check');
          const del = mk('', 'sm', () => {
            const i = T.presets.indexOf(p); tmA.pDel(p.id); pEdit = null;
            UI.undo(tx('widgets.vorgabeGeloescht', {name: p.name}), {id: p.id, run: async () => {}, back: () => tmA.pBack(p, i)});
          }, tx('widgets.vorgabeLoeschen'), 'trash');
          n.ariaLabel = tx('widgets.nameVorgabe'); d.ariaLabel = tx('widgets.dauerVorgabe');
          [n, d].forEach(x => { x.onclick = e => e.stopPropagation(); x.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') ok.click(); if (e.key === 'Escape') { pEdit = null; draw(); } }; });
          f.append(n, d, ok, del); pre.append(f);
          if (pFocus) { pFocus = false; setTimeout(() => { n.focus(); n.select(); }); }
          return;
        }
        const c = el('div', 'tm-pc' + (p.ms === T.set ? ' cur' : '')), b = el('button', 'tm-pl'); b.type = 'button'; b.title = tx('widgets.timerLaden');
        b.append(el('b', '', p.name), el('span', '', fmtDur(p.ms)));
        b.onclick = e => { e.stopPropagation(); useP(p, false); draw(); };
        c.append(b, mk('', 'sm', () => useP(p, true), tx('widgets.sofortStarten', {name: p.name}), 'play'), mk('', 'sm', () => { pEdit = p.id; pFocus = true; }, tx('widgets.bearbeiten', {name: p.name}), 'edit'));
        pre.append(c);
      });
      pre.append(mk(tx('widgets.vorgabe'), 'sm wide', () => { pEdit = tmA.pAdd(T.label || fmtDur(T.set), T.set); pFocus = true; }, tx('widgets.eingestellteZeitVorgabe'), 'plus'));
    }
    if (o.full) box.append(fset, pre, laps, al);
    // Anzahl/Status anklicken = große Ansicht (z. B. Wecker bearbeiten)
    if (status && !o.keys) {
      status.classList.add('tm-open'); status.title = tx('widgets.grossOeffnenTimerFokus');
      status.setAttribute('role', 'button'); keyOpen(status, () => status.click());
      status.onclick = e => {
        e.stopPropagation(); T.mode = mode; saveT();
        if (!bxOpen) openBig('timer', box); else if (bigKind !== 'timer') { closeBig(); setTimeout(() => openBig('timer', box), 420); }
      };
    }
    const setMode = m => {
      if (m === want) return;
      const dir = MODES.indexOf(m) > MODES.indexOf(mode) ? 1 : -1;
      T.mode = want = m; saveT();
      M.slide(box, dir, () => { mode = m; draw(); });      // alter Inhalt gleitet hinaus, neuer herein (motion.js)
    };
    Object.entries(tb).forEach(([k, b]) => { b.onclick = e => { e.stopPropagation(); setMode(k); }; });
    let lapSig = '', aSig = '', uSig = '';
    const set = (e, v) => { if (e.textContent !== v) e.textContent = v; };
    function drawLaps() {
      const sig = T.laps.length + ':' + (T.laps[T.laps.length - 1] || 0); if (sig === lapSig) return; lapSig = sig;
      const d = T.laps.map((t, i) => t - (T.laps[i - 1] || 0)), best = Math.min(...d), worst = Math.max(...d);
      lapList.textContent = '';
      for (let i = T.laps.length - 1; i >= 0; i--) {
        const r = el('div', 'tm-lap' + (d.length > 2 && d[i] === best ? ' best' : d.length > 2 && d[i] === worst ? ' worst' : ''));
        r.append(el('span', '', tx('widgets.runde2', {i: i + 1})), el('b', '', fmtDur(d[i], 2)), el('small', '', fmtDur(T.laps[i], 2)));
        lapList.append(r);
      }
    }
    function drawAlarms() {
      const sig = dayKey(new Date()) + JSON.stringify(T.alarms.map(a => [a.id, a.t, a.on, a.days, a.label, a.last]));   // Tag und letztes Klingeln: „heute/morgen“ stimmt if (sig === aSig) return; aSig = sig;
      UI.keepFocus(alList, fillAlarms);
    }
    function fillAlarms() {
      alList.textContent = '';
      if (!T.alarms.length) alList.append(el('p', 'tm-none', tx('widgets.nochKeinWeckerUntenZeit')));
      T.alarms.forEach(a => {
        const r = el('div', 'tm-al' + (a.on ? ' on' : '')), sw = el('button', 'tm-sw'); sw.type = 'button'; sw.title = a.on ? tx('widgets.ausschalten') : tx('widgets.einschalten');
        sw.setAttribute('role', 'switch'); sw.setAttribute('aria-checked', a.on); sw.ariaLabel = tx('widgets.wecker2', {t: a.t}); r.dataset.k = a.id;
        sw.onclick = e => { e.stopPropagation(); tmA.aToggle(a.id); draw(); };
        const info = el('div', 'tm-ai'), nx = nextRing(a);
        info.append(el('b', '', a.t), el('span', '', (a.label ? a.label + ' · ' : '') + (a.days.length ? (a.days.length === 7 ? tx('widgets.taeglich') : DAYS.filter(([d]) => a.days.includes(d)).map(x => x[1]).join(' ')) : tx('widgets.einmalig')) + (nx ? ' · ' + whenTxt(nx) : '')));
        const days = el('div', 'tm-days small');
        DAYS.forEach(([d, n]) => { const b = el('button', a.days.includes(d) ? 'on' : '', n[0]); b.type = 'button'; b.title = b.ariaLabel = n; b.setAttribute('aria-pressed', a.days.includes(d)); b.onclick = e => { e.stopPropagation(); tmA.aDay(a.id, d); draw(); }; days.append(b); });
        const del = setIco(el('button', 'tm-del'), 'x'); del.type = 'button'; del.title = del.ariaLabel = tx('widgets.weckerLoeschen', {t: a.t});
        del.onclick = e => { e.stopPropagation(); tmA.aDel(a.id); draw(); UI.undo(tx('widgets.weckerGeloescht', {t: a.t}), {id: a.id, run: async () => {}, back: () => tmA.aBack(a)}); };
        r.append(sw, info, days, del); alList.append(r);
      });
    }
    function draw() {
      const now = Date.now();
      if (T.aRing && mode !== 'alarm' && ms.includes('alarm')) { mode = want = 'alarm'; }                 // klingelnder Wecker hat Vorrang
      const P = T.pomo;
      if (P.run && !sawFocus && mode === 'timer' && !editing && ms.includes('focus') && !T.run && !T.rang && T.left >= T.set) mode = want = 'focus';   // Fokus gestartet, Timer frei: überall mitzeigen
      sawFocus = P.run;
      const focus = mode === 'focus', timer = mode === 'timer', watch = mode === 'watch', alarm = mode === 'alarm';
      Object.entries(tb).forEach(([k, b]) => { const on = k === want; if (b._on === on) return; b._on = on; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; });
      tb.focus.hidden = !(o.full || P.on || want === 'focus'); tabs.classList.toggle('four', !tb.focus.hidden); tb.focus.classList.toggle('live', P.run || P.rang);
      tb.timer.classList.toggle('live', T.run || T.rang); tb.watch.classList.toggle('live', T.swRun);   // Punkt: läuft gerade
      tb.alarm.classList.toggle('live', !!(T.aRing || T.snz || T.alarms.some(a => a.on)));
      if (box.dataset.mode !== mode) box.dataset.mode = mode;
      const phase = focus ? P.phase : ''; if (box.dataset.phase !== phase) box.dataset.phase = phase;
      const tRing = timer && T.rang, aRing = alarm && !!T.aRing, fRing = focus && P.rang;
      snz.hidden = !(tRing || aRing); stopA.hidden = snz.hidden && !fRing; snz1.hidden = !tRing;
      [useg, ...steps].forEach(b => { b.hidden = !timer || tRing; });
      pre.hidden = !timer || tRing; if (o.full && timer) drawPresets();
      skipF.hidden = fset.hidden = dots.hidden = !focus; if (o.full && focus) drawFocus();
      go.hidden = alarm || tRing; lapB.hidden = !watch; reset.hidden = alarm || tRing;
      toAlarm.hidden = !alarm || aRing; skipS.hidden = !alarm || aRing || !T.snz;
      laps.hidden = !watch || !T.laps.length; al.hidden = !alarm; lab.hidden = !timer;
      lapB.disabled = !T.swRun;
      if (uSig !== unit) {
        uSig = unit; const n = {h: tx('widgets.stunden'), m: tx('widgets.minuten'), s: tx('widgets.sekunden')}[unit];
        Object.entries(ub).forEach(([k, b]) => { b.classList.toggle('on', k === unit); b.setAttribute('aria-pressed', k === unit); });
        steps.forEach((b, i) => { const v = STEPS[i]; b.title = b.ariaLabel = Math.abs(v) + ' ' + (v === 1 || v === -1 ? n.slice(0, -1) : n) + (v > 0 ? ' ' + tx('widgets.mehr') : ' ' + tx('widgets.weniger')); });
      }
      const running = timer ? T.run : focus ? P.run : T.swRun;
      setIco(go, running ? 'pause' : 'play'); go.classList.toggle('run', running);
      let frac = 0, txt, subTxt = '';
      let soon = false, over = false;
      if (timer) {
        const l = timerLeft();
        if (T.rang) { txt = '+' + fmtDur(now - T.endedAt); subTxt = tx('widgets.ueberzogen'); frac = 1; over = true; }
        else { txt = fmtDur(l > 0 ? l + 999 : 0); frac = T.set ? clampN(1 - l / T.set, 0, 1) : 0; subTxt = (T.run ? tx('widgets.von') + ' ' : T.left < T.set ? tx('widgets.pausiert') + ' ' : '') + (T.run || T.left < T.set ? fmtDur(T.set) : tx('widgets.zeitAnklickenEintippen')) + (T.rounds ? ' · ' + tx('widgets.runde3', {rounds: T.rounds + 1}) : ''); }
        if (T.run && l <= 10000) soon = true;
      } else if (focus) {
        const l = P.run ? P.end - now : P.left, len = fDur(P);
        txt = fmtDur(l > 0 ? l + 999 : 0); frac = clampN(1 - l / len, 0, 1);
        subTxt = fName(P) + (P.phase === 'brk' ? ' · ' + tx('widgets.runde4', {n: P.n, every: P.every}) : '') + (P.rang ? ' ' + tx('widgets.dran') : P.run || l >= len ? '' : ' · ' + tx('widgets.pausiert2'));
        if (P.run && l <= 10000) soon = true;
        const ds = P.every + '|' + P.n + '|' + P.phase;
        if (dots.dataset.s !== ds) {
          dots.dataset.s = ds; dots.textContent = '';
          for (let i = 1; i <= P.every; i++) dots.append(el('i', i < P.n || (i === P.n && P.phase !== 'work') ? 'done' : i === P.n ? 'cur' : ''));
        }
      } else if (watch) {
        const t = swNow(); txt = fmtDur(t, o.ring ? 2 : 1); frac = (t % 60000) / 60000;
        subTxt = T.laps.length ? tx('widgets.runde5', {laps: T.laps.length + 1, t: fmtDur(t - T.laps[T.laps.length - 1], 1)}) : (T.swRun || t ? tx('widgets.stoppuhr') : tx('widgets.bereit'));
        drawLaps();
      } else {
        if (T.aRing) { txt = T.aRing.t; subTxt = T.aRing.label; soon = true; frac = 1; }
        else {
          const n = nextAlarm(), d = new Date();
          txt = pad2(d.getHours()) + ':' + pad2(d.getMinutes());
          subTxt = T.missed && now - T.missed.at < 12 * 3600000 ? tx('widgets.verpasstUm2', {label: T.missed.label, t: T.missed.t}) : n ? tx('widgets.naechster', {at: whenTxt(n.at), zusatz: n.a.label ? ' · ' + n.a.label : ''}) : tx('widgets.keinWeckerAktiv');
          frac = n ? clampN(1 - (n.at - now) / 864e5, 0, 1) : 0;
        }
        if (o.full) drawAlarms();
      }
      disp.classList.toggle('soon', soon); disp.classList.toggle('over', over);   // toggle: keine unnötigen Änderungen
      if (!editing) { set(disp, txt); const ed = timer && !T.run && !T.rang; const ti = ed ? tx('widgets.klickenEintippenMausrad', {unit: UNITS[unit][1]}) : '';
        if (disp.title !== ti) disp.title = ti;
        if (disp.classList.contains('editable') !== ed) { disp.classList.toggle('editable', ed); if (ed) { disp.tabIndex = 0; disp.setAttribute('role', 'button'); } else { disp.removeAttribute('tabindex'); disp.removeAttribute('role'); } } }
      set(sub, subTxt);
      const p = (timer && !T.run && !T.rang && T.left >= T.set) ? 0 : frac * 100, v = timer || focus ? 100 - p : p;
      tp.setAttribute('stroke-dasharray', v.toFixed(2) + ' 100');
      bi.style.width = v.toFixed(1) + '%';
      if (ring) ring.classList.toggle('ring', !!(T.rang || T.aRing || P.rang));
      if (!status) return;
      set(status, T.aRing ? T.aRing.label + '!' : focus && !o.full ? '' : focus ? (P.rang ? (P.phase === 'work' ? tx('widgets.pauseVorbei') : tx('widgets.geschafft')) : P.run ? tx('widgets.laeuft3') : P.left < fDur(P) ? tx('widgets.pausiert2') : '') : timer
        ? [T.label, T.rang ? tx('widgets.zeitUm2') : T.run ? tx('widgets.laeuft3') : T.left < T.set ? tx('widgets.pausiert2') : ''].filter(Boolean).join(' · ')
        : watch ? [T.swRun ? tx('widgets.laeuft3') : swNow() ? tx('widgets.angehalten') : '', T.laps.length ? tx('widgets.rundenAnzahl', {n: T.laps.length}) : ''].filter(Boolean).join(' · ')
        : (T.alarms.filter(a => a.on).length || '') + (T.alarms.some(a => a.on) ? ' ' + tx('widgets.aktiv') : ''));
      if (!o.keys) { const ti = status.textContent ? 0 : -1; if (status.tabIndex !== ti) status.tabIndex = ti; }
    }
    function drawFocus() {
      Object.entries(fIn).forEach(([k, i]) => { if (k === 'auto') i.checked = T.pomo.auto; else if (i !== document.activeElement && i.value !== String(T.pomo[k])) i.value = T.pomo[k]; });
    }
    draw();
    const id = setInterval(draw, 50);
    // Tastenkürzel (nur große Ansicht)
    const onKey = e => {
      if (!box.isConnected || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || UI.top() !== $('bx') || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || e.target.closest('.ctx,#note')) return;
      const k = e.key.toLowerCase();
      if (k === ' ' || k === 'enter') {
        const b = e.target.closest('button,a,[role=button],[role=slider]');
        if (b && (byKey || !box.contains(b))) return;                     // ein mit der Tastatur gewählter Knopf tut, was draufsteht
        e.preventDefault(); if (e.repeat) return;
        if (T.aRing) tmA.aStop(); else if (mode !== 'alarm') goAct();
      }
      else if (k === 'r') { if (mode !== 'alarm') resetAct(); }
      else if (k === 'l' && mode === 'watch') tmA.lap();
      else if (k === 't') setMode('timer');
      else if (k === 'f') setMode('focus');
      else if (k === 's') setMode('watch');
      else if (k === 'w') setMode('alarm');
      else return;
      draw();
    };
    if (o.keys) { document.addEventListener('keydown', onKey); tabs.title = tx('widgets.tastenTTimerFFokusSStoppuhrW'); }
    return {box, tabs, stop: () => { clearInterval(id); document.removeEventListener('keydown', onKey); }};
  }
  function timerW(big, noKeys) {
    const w = card('timer', tx('widgets.timer'));
    const t = timerBox(w.c, w.sub, big ? {ring: true, full: true, label: true, keys: !noKeys} : {});
    w.h.insertBefore(t.tabs, w.sub);
    w.body.append(t.box);
    return {c: w.c, stop: t.stop};
  }

  /* ---------- Uhr (analog + digital) mit Timer/Stoppuhr: Widget und Seitenleisten-Bereich ---------- */
  function clockFace(small) {
    const C = LOOK.clock || {}, tz = C.tz || '', an = analog();
    const wrap = el('div', 'ckx' + (small ? ' small' : '')), dig = el('div', 'ckx-dig'), t = el('div', 'ckx-time'), d = el('div', 'ckx-date');
    dig.append(t, d); wrap.append(an.s, dig);
    const tick = () => {
      const p = partsIn(tz, new Date()), h12 = !!C.h12, hh = h12 ? (p.h % 12 || 12) : p.h;
      t.textContent = String(hh).padStart(2, '0') + ':' + String(p.m).padStart(2, '0') + (h12 ? (p.h < 12 ? ' AM' : ' PM') : '');
      d.textContent = p.kurz;
      an.set(p.h, p.m, p.s);
    };
    tick(); const id = setInterval(tick, 250);
    return {wrap, stop: () => clearInterval(id)};
  }
  function aclockW() {
    const w = card('aclock', tx('widgets.uhrTimer'));
    const f = clockFace(true), t = timerBox(w.c, w.sub);
    w.h.insertBefore(t.tabs, w.sub);
    const b = el('div', 'ckx-body'); b.append(f.wrap, t.box); w.body.append(b);
    return {c: w.c, stop: () => { f.stop(); t.stop(); }};
  }
  /* nur die Uhr (analog + digital), ohne Timer */
  function uclockW() {
    const w = card('uclock', tx('widgets.uhr')), f = clockFace(false);
    w.body.append(f.wrap);
    return {c: w.c, stop: f.stop};
  }
  /* Uhr-Reiter der Seitenleiste (side.clocks): Uhr und/oder Timer/Stoppuhr/Wecker, je nach gewählten Teilen */
  function buildClockPanes() {
    (SIDE.clocks || []).forEach(c => {
      const box = document.querySelector('#pane-' + c.id + ' .ckp'); if (!box) return;
      const modes = c.parts.filter(p => p !== 'clock');
      const ck = c.parts.includes('clock');
      box.classList.toggle('only-clock', !modes.length); box.classList.toggle('no-clock', !ck);
      if (ck) box.append(clockFace(false).wrap);
      if (!modes.length) return;
      const st = el('span', 'ckp-st'), t = timerBox(box, st, {full: true, modes, ring: !ck}), h = el('div', 'ckp-tm');   // ohne Uhr: großer Ring
      h.append(t.tabs, st); box.append(h, t.box);
    });
  }
  const MAKE = {disks: disksW, weather: weatherW, agenda: agendaW, clocks: clocksW, timer: timerW, aclock: aclockW, uclock: uclockW};

  /* ---------- Aufbau: nur wenn sich die Belegung geändert hat (Namen ändern = nur Titel) ---------- */
  function buildWidgets() {
    const L = LOOK.widgets || {};
    let slots = (L.slots || ['cpu', 'gpu', 'ram', 'net']).filter(s => s && s !== 'none' && (isGraph(s) || MAKE[s]));
    slots = slots.filter((s, i) => slots.indexOf(s) === i);                      // jede Art nur einmal
    if (!slots.length) slots = ['cpu'];
    WCOUNT = slots.length;
    const sig = slots.join(',') + '|' + JSON.stringify(L.clocks || []);
    drawSets();
    if (sig === built) { updateTitles(); markClicks(); return; }
    built = sig;
    live.forEach(x => x.stop && x.stop()); live = [];
    const box = $('bottom'); box.textContent = '';
    slots.forEach((t, i) => {
      if (i) { const s = el('div', 'split v'); s.id = 'sp-g' + (i - 1); box.append(s); slotSplitter(s.id, i - 1); }
      const w = isGraph(t) ? graphCard(t) : MAKE[t]();
      if (!isGraph(t)) { w.c.dataset.wid = t; w.c.addEventListener('click', () => widClick(t, w.c)); keyOpen(w.c, () => widClick(t, w.c)); }
      UI.ctx(w.c, e => widMenu(t, w.c, e));
      w.c.style.animationDelay = (0.06 * i) + 's';
      box.append(w.c); live.push(w);
    });
    markClicks();
  }

  /* ---------- Widget-Sets: Umschalter sitzt in der Trennlinie über den Widgets (braucht keinen Platz) ---------- */
  let wheelT = 0;
  /* Darstellung im Hintergrund speichern (Stand von jetzt); Fehler meldet UI.keep */
  function saveLook() { const L = JSON.parse(JSON.stringify(LOOK)); if (window.lookStored) lookStored(L); UI.keep('/api/look', L, {wait: 400, what: tx('widgets.ansicht')}); }
  function drawSets() {
    const sp = $('sp-bottom'), L = LOOK.widgets || {}, sets = L.sets || [];
    let bar = $('wsets');
    if (sets.length < 2 && !(sets.length === 1 && L.set !== sets[0].id)) { if (bar) bar.remove(); return; }
    if (!bar) {
      bar = el('div', 'wsets'); bar.id = 'wsets'; sp.append(bar);
      ['pointerdown', 'dblclick'].forEach(t => bar.addEventListener(t, e => { if (e.target !== bar) e.stopPropagation(); }));
      UI.arrows(bar, '.wset');
    }
    const sig = JSON.stringify([sets.map(s => [s.id, s.name, s.color]), L.set]);
    if (bar.dataset.sig === sig) return;
    bar.dataset.sig = sig; bar.textContent = '';
    sets.forEach(s => {
      const b = el('button', 'wset' + (s.id === L.set ? ' on' : '')); b.type = 'button';
      b.style.setProperty('--sc', hexRgb(s.color)); b.title = tx('widgets.widgetsUmschaltenMausrad', {name: s.name});
      b.ariaLabel = tx('widgets.widgetSet', {name: s.name}); b.setAttribute('aria-pressed', s.id === L.set);
      b.append(el('span', '', s.name)); b.onclick = () => pickSet(s.id); bar.append(b);
    });
  }
  function pickSet(id) {
    const L = LOOK.widgets || {}, s = (L.sets || []).find(x => x.id === id);
    if (!s || L.set === id) return;
    L.slots = s.slots.slice(); L.set = id;
    applyLook(LOOK);
    saveLook();
  }
  $('sp-bottom').addEventListener('wheel', e => {
    const L = LOOK.widgets || {}, s = L.sets || [];
    if (s.length < 2) return;
    e.preventDefault();
    if (Date.now() - wheelT < 300) return;
    wheelT = Date.now();
    const i = s.findIndex(x => x.id === L.set);
    pickSet(s[(i + (e.deltaY > 0 ? 1 : -1) + s.length) % s.length].id);
  }, {passive: false});

  /* ================= Klick auf Widgets: große Ansichten ================= */
  const CK = () => (LOOK.widgets || {}).click || {};
  /* was ein Klick tut -> [Ansicht oder Aktion, Hinweistext]; null = nichts */
  function action(t) {
    const a = CK()[t] || 'std';
    if (a === 'none') return null;
    switch (t) {
      case 'clock': return a === 'cal' ? (PANES.includes('cal') ? ['cal', tx('widgets.kalenderSeitenleisteOeffnen')] : null) : ['clock', tx('widgets.grosseUhr')];
      case 'clocks': case 'aclock': case 'uclock': return ['clock', tx('widgets.grosseUhr')];
      case 'weather': return ['weather', tx('widgets.grossesWetterStundenverlauf')];
      case 'disks': return a === 'all' ? ['graphs', tx('widgets.alleGraphenGross')] : ['disks', tx('widgets.grosseLaufwerksansicht')];
      case 'agenda': return a === 'big' || !PANES.includes('cal') ? ['agenda', tx('widgets.grosseTerminliste')] : ['cal', tx('widgets.kalenderSeitenleisteOeffnen')];
      case 'timer': return ['timer', tx('widgets.grosserTimer')];
    }
    return null;
  }
  function widClick(t, card) {
    const a = action(t); if (!a) return;
    if (a[0] === 'cal') switchLeft('cal'); else openBig(a[0], card);
  }
  /* ---------- Rechtsklick auf eine Widget-Karte ---------- */
  const BIG_OF = {clocks: 'clock', aclock: 'clock', uclock: 'clock', weather: 'weather', disks: 'disks', agenda: 'agenda', timer: 'timer'};
  const G_CLICK = [['std', tx('widgets.wieAlleGraphen')], ['detail', tx('widgets.detailsDiesesGraphen')], ['all', tx('widgets.alleGraphenGross2')], ['none', tx('widgets.nichts')]];
  const CLICKS = {cpu: G_CLICK, gpu: G_CLICK, ram: G_CLICK, net: G_CLICK, weather: [['std', tx('widgets.grossesWetter')], ['none', tx('widgets.nichts')]], clocks: [['std', tx('widgets.grosseUhr2')], ['none', tx('widgets.nichts')]],
    disks: [['std', tx('widgets.grosseLaufwerksansicht2')], ['all', tx('widgets.alleGraphenGross2')], ['none', tx('widgets.nichts')]], agenda: [['std', tx('widgets.kalenderSeitenleiste')], ['big', tx('widgets.grosseTerminliste2')], ['none', tx('widgets.nichts')]],
    timer: [['std', tx('widgets.grosserTimer2')], ['none', tx('widgets.nichts')]], aclock: [['std', tx('widgets.grosseUhr2')], ['none', tx('widgets.nichts')]]};
  const focusItem = () => ({text: T.pomo.run ? tx('widgets.fokusAnhalten') : T.pomo.on ? tx('widgets.fokusFortsetzen') : tx('widgets.fokusStartenMin', {work: T.pomo.work}), icon: T.pomo.run ? 'pause' : 'timer', act: () => tmA.fGo()});
  function widMenu(t, card, e) {
    const r = card.getBoundingClientRect(), at = e.clientX || e.clientY ? {x: e.clientX, y: e.clientY} : {x: r.left + 12, y: r.top + r.height / 2};
    const big = (kind, text) => ({text, icon: 'external', act: () => openBig(kind, card)});
    return [
      ...(isGraph(t) ? [{text: tx('widgets.detailsOeffnen'), icon: 'external', act: () => openPerf(t, card)}, {text: tx('widgets.alleGraphenGross2'), icon: 'widgets', act: () => openBig('graphs', card)}] : [big(BIG_OF[t], tx('widgets.grossOeffnen'))]),
      t === 'aclock' && big('timer', tx('widgets.grosserTimer2')),
      t === 'agenda' && PANES.includes('cal') && {text: tx('widgets.kalenderOeffnen'), icon: 'calendar', act: () => switchLeft('cal')},
      (t === 'timer' || t === 'aclock') && focusItem(),
      '-',
      CLICKS[t] && {text: tx('widgets.beimKlicken'), icon: 'edit', act: () => UI.menu(at, CLICKS[t].map(([v, text]) => ({text, icon: (CK()[t] || 'std') === v ? 'check' : null, on: (CK()[t] || 'std') === v, act: () => setClick(t, v)})))},
      {text: tx('widgets.widgetTauschen'), icon: 'repeat', act: () => UI.menu(at, Object.entries(NAMES).filter(([k]) => k !== 'none' || WCOUNT > 1).map(([k, text]) => ({text, icon: k === t ? 'check' : null, on: k === t, act: () => swapSlot(t, k)})))},
      '-',
      {text: tx('widgets.layoutWidgetsEinstellen'), icon: 'settings', act: () => openSettings(true, 'layout')},
    ];
  }
  function setClick(t, v) {
    const L = LOOK.widgets = LOOK.widgets || {}; L.click = Object.assign({}, L.click, {[t]: v});
    markClicks(); saveLook();
  }
  /* Platz neu belegen; steht das Gewünschte schon woanders, tauschen beide. Das aktive Set merkt sich die Plätze */
  function setSlots(slots, id) {
    const L = LOOK.widgets = LOOK.widgets || {}, s = (L.sets || []).find(x => x.id === id), on = (L.set || '') === (id || '');
    if (!on && !s) return;                                    // Set gibt es nicht mehr
    if (s) s.slots = slots.slice();
    if (on) { L.slots = slots; applyLook(LOOK); }             // inzwischen ein anderes Set aktiv: nur das gemerkte ändern
    saveLook();
  }
  function swapSlot(t, k) {
    if (k === t) return;
    const set = (LOOK.widgets || {}).set;
    const old = ((LOOK.widgets || {}).slots || ['cpu', 'gpu', 'ram', 'net']).slice(), slots = old.slice(), i = slots.indexOf(t), j = slots.indexOf(k); if (i < 0) return;
    slots[i] = k; if (j >= 0 && k !== 'none') slots[j] = t;
    setSlots(slots, set);
    const c = document.querySelector('#bottom [data-wid="' + k + '"],#bottom [data-kind="' + k + '"]'); if (c && c.tabIndex >= 0) c.focus({preventScroll: true});
    if (k === 'none') UI.note(tx('widgets.widgetEntfernt'), {act: tx('widgets.rueckgaengig'), icon: 'trash', fn: () => setSlots(old, set)});
  }
  /* Zeiger + Hinweis passend zur Einstellung (auch nach der Live-Vorschau in den Einstellungen) */
  function markClicks() {
    // Karten mit eigenen Knöpfen (Timer) sind eine Gruppe, die übrigen selbst ein Knopf
    const set = (c, a, name) => {
      if (!c) return; c.classList.toggle('clickable', !!a); c.title = a ? tx('widgets.klick', {a: a[1]}) : '';
      if (!a) { ['tabindex', 'role', 'aria-label'].forEach(x => c.removeAttribute(x)); return; }
      c.tabIndex = 0; c.setAttribute('role', c.querySelector('.tmx') ? 'group' : 'button'); c.setAttribute('aria-label', name + ' – ' + a[1]);
    };
    document.querySelectorAll('#bottom .card').forEach(c => {
      if (c.dataset.wid) return set(c, action(c.dataset.wid), NAMES[c.dataset.wid]);
      const k = c.dataset.kind; if (!k) return;
      const g = graphAction(k);
      set(c, g === 'none' ? null : [g, g === 'all' ? tx('widgets.alleGraphenGross') : tx('widgets.detailsWieTaskManager')], gTitle(k));
    });
    set($('clock') && $('clock').parentElement, action('clock'), tx('widgets.uhr'));
    set($('weather'), action('weather'), tx('widgets.wetter'));
  }
  window.markClicks = markClicks;
  const hdrClock = $('clock') && $('clock').parentElement;
  [['clock', hdrClock], ['weather', $('weather')]].forEach(([t, c]) => { if (!c) return; c.addEventListener('click', () => widClick(t, c)); keyOpen(c, () => widClick(t, c)); });

  const BIG = {}, EDIT = {};
  let big = null, bigCard = null, bigClosing = false, bigKind = null;

  /* ---------- Große Ansichten anpassen (Stift im Kopf): LOOK.big, gespeichert über /api/look (side.rs clean_look) ---------- */
  const BIG_DEF = {
    clock: {analog: true, secs: true, date: true, info: true, progress: true, sun: true, timer: true, world: true, zones: null},
    weather: {stats: true, chart: true, hours: true, days: 7},
    graphs: {show: ['cpu', 'gpu', 'ram', 'net']},
    disks: {hide: []},
    agenda: {days: 60},
  };
  const bigCfg = k => JSON.parse(JSON.stringify(Object.assign({}, BIG_DEF[k], (LOOK.big || {})[k] || {})));
  /* Option ändern: Ansicht sofort neu aufbauen, kurz danach speichern */
  function setBig(k, patch, redrawEd) {
    LOOK.big = Object.assign({}, LOOK.big || {}, {[k]: Object.assign(bigCfg(k), patch)});
    rebuildBig();
    if (redrawEd) drawEd();
    saveLook();
  }
  function rebuildBig() {
    if (!bxOpen || !bigKind) return;
    if (big && big.stop) big.stop();
    const body = $('bx-body'); body.textContent = '';
    big = BIG[bigKind](body, MH) || {};
    M.swap(body);
  }
  const ed = $('bx-ed'), edBtn = $('bx-edit');
  function edOpen(on) {
    ed.hidden = !on; edBtn.classList.toggle('on', on); edBtn.setAttribute('aria-expanded', String(on)); $('bx-box').classList.toggle('editing', on);
    if (on) drawEd(); else ed.textContent = '';
  }
  edBtn.onclick = () => edOpen(ed.hidden);
  function drawEd() { if (ed.hidden || !EDIT[bigKind]) return; ed.textContent = ''; EDIT[bigKind](bigCfg(bigKind)); }
  const edRow = title => { const r = el('div', 'bxe-row'); r.append(el('span', 'bxe-h', title)); ed.append(r); return r; };
  const edChk = (row, label, on, fn) => {
    const l = el('label', 'bxe-chk'), i = document.createElement('input'); i.type = 'checkbox'; i.checked = on;
    i.onchange = () => fn(i.checked, i); l.append(i, el('span', '', label)); row.append(l); return i;
  };
  const edSel = (row, label, opts, val, fn) => {
    const l = el('label', 'bxe-sel'), s = document.createElement('select');
    opts.forEach(([v, t]) => { const o = el('option', '', t); o.value = String(v); s.append(o); });
    s.value = String(val); s.onchange = () => fn(s.value); l.append(el('span', '', label), s); row.append(l); return s;
  };
  const edBtnEl = (row, text, fn, title, ico) => { const b = el('button', 'btn ghost small', text); if (ico) setIco(b, ico, text); b.type = 'button'; if (title) b.title = title; b.onclick = fn; row.append(b); return b; };
  const TZS = (() => { try { return Intl.supportedValuesOf('timeZone'); } catch (e) { return ['Europe/Berlin', 'Europe/London', 'America/New_York', 'Asia/Tokyo', 'UTC']; } })();
  const tzName = tz => tz.split('/').pop().replace(/_/g, ' ');
  /* Zeitzonen wie bisher: zweite Zeitzone der Uhr oben + Weltuhr-Widget */
  const zonesDefault = () => {
    const C = LOOK.clock || {};
    return [...(C.tz2 ? [{tz: C.tz2, label: C.tz2Label || ''}] : []), ...((LOOK.widgets || {}).clocks || [])]
      .filter((z, i, a) => z.tz && a.findIndex(x => x.tz === z.tz) === i).map(z => ({tz: z.tz, label: z.label || ''}));
  };

  EDIT.clock = c => {
    const r = edRow(tx('widgets.anzeigen'));
    [['analog', tx('widgets.analoguhr')], ['secs', tx('widgets.sekunden')], ['date', tx('widgets.datum')], ['info', tx('widgets.kwTagJahres')], ['progress', tx('widgets.tagesfortschritt')],
     ['sun', tx('widgets.sonnenaufUntergang')], ['timer', tx('widgets.timerStoppuhr')], ['world', tx('widgets.weitereZeitzonen')]]
      .forEach(([k, t]) => edChk(r, t, c[k] !== false, v => setBig('clock', {[k]: v}, k === 'world' || k === 'timer')));
    if (c.timer !== false) edTimer();
    if (c.world === false) return;
    const zr = edRow(c.zones ? tx('widgets.weitereZeitzonen') : tx('widgets.weitereZeitzonenWieUhr'));
    const list = c.zones || zonesDefault();
    const save = redraw => setBig('clock', {zones: list.filter(z => z.tz)}, redraw);
    list.forEach((z, i) => {
      const w = el('div', 'bxe-zone'), s = document.createElement('select');
      TZS.forEach(v => { const o = el('option', '', v.replace(/_/g, ' ')); o.value = v; s.append(o); });
      s.value = z.tz; s.onchange = () => { z.tz = s.value; n.placeholder = tzName(z.tz); save(); };
      const n = document.createElement('input'); n.maxLength = 24; n.value = z.label || ''; n.placeholder = tzName(z.tz);
      n.title = tx('widgets.angezeigterNameLeerStadt');
      n.onchange = () => { z.label = n.value.trim(); save(); };
      const x = setIco(el('button', 'ibtn'), 'x'); x.type = 'button'; x.title = x.ariaLabel = tx('widgets.zeitzoneEntfernen');
      x.onclick = () => { list.splice(i, 1); save(true); };
      w.append(s, n, x); zr.append(w);
    });
    if (!list.length) zr.append(el('span', 'bxe-note', tx('widgets.keineFuegeUntenHinzu')));
    const act = el('div', 'bxe-act'); zr.append(act);
    edBtnEl(act, tx('widgets.zeitzone'), () => {
      const used = new Set(list.map(z => z.tz));
      const tz = ['Europe/London', 'America/New_York', 'Asia/Tokyo', 'America/Los_Angeles', 'Australia/Sydney', 'Asia/Dubai', 'Asia/Kolkata', 'Asia/Shanghai'].find(z => !used.has(z)) || 'UTC';
      list.push({tz, label: ''}); save(true);
    }, '', 'plus').disabled = list.length >= 8;
    if (c.zones) edBtnEl(act, tx('widgets.wieUhrEinstellung'), () => setBig('clock', {zones: null}, true), tx('widgets.zeitzonenWiederAus'));
  };
  EDIT.weather = c => {
    const r = edRow(tx('widgets.anzeigen'));
    [['stats', tx('widgets.werteGefuehltWind')], ['chart', tx('widgets.temperaturkurve24H')], ['hours', tx('widgets.stundenleiste')]].forEach(([k, t]) => edChk(r, t, c[k] !== false, v => setBig('weather', {[k]: v})));
    edSel(r, tx('widgets.vorhersage'), [[0, tx('widgets.keine')], [3, tx('widgets.n3Tage')], [5, tx('widgets.n5Tage')], [7, tx('widgets.n7Tage')]], c.days, v => setBig('weather', {days: +v}));
  };
  EDIT.graphs = c => {
    const r = edRow(tx('widgets.graphen'));
    ['cpu', 'gpu', 'ram', 'net'].forEach(k => edChk(r, gTitle(k), c.show.includes(k), (v, i) => {
      const s = bigCfg('graphs').show.filter(x => x !== k); if (v) s.push(k);
      if (!s.length) { i.checked = true; return; }                       // mindestens einer
      setBig('graphs', {show: ['cpu', 'gpu', 'ram', 'net'].filter(x => s.includes(x))});
    }));
  };
  EDIT.disks = c => {
    const r = edRow(tx('widgets.laufwerke')), wait = el('span', 'bxe-note', tx('widgets.wirdGeladen')); r.append(wait);
    getJson('/api/system/sys').then(d => {
      wait.remove();
      (d.disks || []).forEach(x => edChk(r, x.root + ' ' + (x.label || ''), !c.hide.includes(x.root), v => {
        const h = bigCfg('disks').hide.filter(y => y !== x.root); if (!v) h.push(x.root); setBig('disks', {hide: h});
      }));
    }).catch(() => { wait.textContent = tx('widgets.laufwerkeNichtLesbar'); });
  };
  /* Timer-Signal und -Verhalten (gilt für alle Timer-Anzeigen, liegt im gemeinsamen Zustand T) */
  function edTimer() {
    const r = edRow(tx('widgets.timerSignal')), O = T.opt, sv = () => saveT();
    edSel(r, tx('widgets.ton'), Object.entries(SOUNDS), O.sound, v => { O.sound = v; sv(); playSound(v); });
    const vl = el('label', 'bxe-sel'), vr = document.createElement('input'); vr.type = 'range'; vr.min = 0; vr.max = 1; vr.step = .05; vr.value = O.vol;
    vr.onchange = () => { O.vol = +vr.value; sv(); playSound(); };
    vl.append(el('span', '', tx('widgets.lautstaerke')), vr); r.append(vl);
    edBtnEl(r, tx('widgets.probe'), () => playSound(), tx('widgets.tonAnhoeren'), 'play');
    const b = edRow(tx('widgets.verhalten'));
    edChk(b, tx('widgets.alarmWiederholenBisGestoppt'), O.loop, v => { O.loop = v; sv(); });
    edChk(b, tx('widgets.automatischNeuStarten'), O.repeat, v => { O.repeat = v; sv(); });
    edChk(b, tx('widgets.taskleisteBlinktBeimAblauf'), O.flash, v => { O.flash = v; sv(); });
  }
  EDIT.timer = () => edTimer();
  EDIT.agenda = c => {
    edSel(edRow(tx('widgets.zeitraum')), tx('widgets.termineNaechsten'), [[7, tx('widgets.n7Tage')], [14, tx('widgets.n14Tage')], [30, tx('widgets.n30Tage')], [60, tx('widgets.n60Tage')], [90, tx('widgets.n90Tage')]], c.days, v => setBig('agenda', {days: +v}));
  };
  /* card = Element, aus dem die Ansicht wächst; ohne (Befehlssuche, Menü) blendet sie in der Mitte auf */
  function openBig(kind, card) {
    if (bxOpen || bigClosing || !BIG[kind]) return;
    const box = $('bx-box'), body = $('bx-body');
    bxOpen = true; bigCard = card || null;
    box.className = 'pbox bxbox bxk-' + kind;
    $('bx-title').textContent = ''; $('bx-sub').textContent = ''; $('bx-big').textContent = ''; body.textContent = '';
    bigKind = kind; edOpen(false); $('bx-edit').hidden = !EDIT[kind];
    $('bx').hidden = false;
    big = BIG[kind](body, MH) || {};
    M.zoomFrom(box, card && card.getBoundingClientRect());      // wächst aus der angeklickten Karte (motion.js)
    M.fade($('bx'));
    reportHole();                                        // Fokus aufs Fenster und zurück zur Karte: UI (Fenster)
  }
  function closeBig() {
    if (!bxOpen || bigClosing) return;
    bigClosing = true;
    const r = bigCard && bigCard.isConnected ? bigCard.getBoundingClientRect() : null;
    const done = () => {
      if (big && big.stop) big.stop();
      big = null; bigKind = null; $('bx-body').textContent = ''; edOpen(false);
      $('bx').hidden = true; $('bx').classList.remove('closing'); bxOpen = false; bigClosing = false; reportHole();
    };
    $('bx').classList.add('closing');
    M.done(M.zoomTo($('bx-box'), r), done);
  }
  window.openBig = openBig; window.closeBig = closeBig;
  window.bxDraw = (now, dt) => { if (big && big.draw) big.draw(now, dt); };
  $('bx').addEventListener('mousedown', e => { if (e.target === $('bx')) closeBig(); });
  $('bx-close').onclick = closeBig;
  const head = (title, sub, rgb) => { $('bx-title').textContent = title; $('bx-sub').textContent = sub || ''; $('bx-box').style.setProperty('--c', rgb); };
  const MH = {head, big: $('bx-big'), sub: $('bx-sub')};       // Kopf des großen Fensters; das Widget-Feld (board.js) gibt seinen eigenen
  window.bigCan = k => !!BIG[k];
  window.bigRender = (k, body, H) => BIG[k] ? BIG[k](body, H) : null;

  /* ---------- Musik groß (Klick aufs Cover im Player oben): Cover, Titel, Position, Knöpfe, Lautstärke, mitlaufende Lyrics ---------- */
  BIG.media = (body, H) => {
    H.head(tx('widgets.musik'), '', 'var(--cover)');
    const w = el('div', 'bm'), bg = el('div', 'bm-bg'), left = el('div', 'bm-left');
    const cv = el('div', 'bm-cover'), img = el('img'); img.alt = ''; { const ph = el('div', 'cover-ph'); ph.append(UI.icon('music')); cv.append(ph, img); }
    const ti = el('b', 'bm-ti'), ar = el('span', 'bm-ar'), tt = el('div', 'bm-tt'); tt.append(ti, ar);
    const seek = el('div', 'bm-seek'), track = el('div', 'vbar-t'), fill = el('i'), knob = el('b'); track.append(fill, knob); seek.append(track);
    seek.tabIndex = 0; seek.setAttribute('role', 'slider'); seek.setAttribute('aria-label', tx('widgets.position'));
    const times = el('div', 'bm-times'), pos = el('span'), dur = el('span'); times.append(pos, dur);
    const ctl = el('div', 'controls bm-ctl');
    document.querySelectorAll('.card .controls [data-media]').forEach(src => { const b = src.cloneNode(true); b.removeAttribute('data-media'); b.onclick = () => src.click(); ctl.append(b); });
    // Lautstärke wie unter dem Wetter (gleicher Zustand, window.VOL)
    const vol = el('div', 'bm-vol'), mute = $('vol-mute').cloneNode(true), vbar = el('div', 'vbar'), vt = el('div', 'vbar-t'), vn = el('span', 'vol-pv');
    mute.removeAttribute('id'); vt.append(el('i'), el('b')); vbar.append(vt); vbar.tabIndex = 0; vbar.setAttribute('role', 'slider'); vbar.setAttribute('aria-label', tx('widgets.lautstaerke')); vbar.setAttribute('aria-valuemin', 0); vbar.setAttribute('aria-valuemax', 100);
    mute.onclick = () => volMute(); volBar(vbar); vol.append(mute, vbar, vn);
    const lyr = el('div', 'bm-lyr'), lyIn = el('div', 'bm-lyin'); lyr.append(lyIn);
    // untereinander: Cover, Titel, Position, Knöpfe, Lautstärke – Lyrics (2–3 Zeilen) nur, wenn es welche gibt
    left.append(cv, tt, seek, times, ctl, vol, lyr); w.append(left); body.append(w);
    $('bx-box').prepend(bg);                                 // Schein füllt das ganze Fenster (dessen runde Ecken schneiden ihn ab)

    const volUpd = () => {
      const V = window.VOL || {}; vol.hidden = V.vol == null; if (V.vol == null) return;
      vbar.style.setProperty('--v', V.vol + '%'); vbar.classList.toggle('muted', !!V.mute); vn.textContent = V.vol; vbar.setAttribute('aria-valuenow', V.vol); vbar.setAttribute('aria-valuetext', V.vol + ' %' + (V.mute ? ', ' + tx('widgets.stumm') : ''));
      mute.dataset.lv = $('vol-mute').dataset.lv || ''; mute.title = $('vol-mute').title;
    };
    volViews.add(volUpd); volUpd();

    // Position: Klick/Ziehen springt (wie der Balken im Player)
    let drag = null;
    const frac = e => { const r = track.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); };
    seek.addEventListener('pointerdown', e => { if (!base.dur) return; drag = frac(e); seek.classList.add('drag'); seek.setPointerCapture(e.pointerId); });
    seek.addEventListener('pointermove', e => { if (drag != null) drag = frac(e); });
    seek.addEventListener('pointerup', () => { if (drag == null) return; seekTo(drag * base.dur); drag = null; seek.classList.remove('drag'); });
    seek.addEventListener('pointercancel', () => { drag = null; seek.classList.remove('drag'); });
    seek.addEventListener('keydown', e => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); seekTo(curPos() + (e.key === 'ArrowRight' ? 5 : -5)); } });

    // Lyrics: eigene Liste, aktive Zeile mittig; Mausrad = selbst blättern (3,5 s), Klick auf eine Zeile = dorthin springen
    let shown = null, els = [], act = -2, userUntil = 0;
    lyr.addEventListener('wheel', () => { userUntil = performance.now() + 3500; }, {passive: true});
    const buildLyr = () => {
      shown = lines; els = []; act = -2; lyIn.textContent = '';
      lyr.classList.toggle('plain', !synced);
      lyr.hidden = !lines.length;
      if (!lines.length) return;
      lines.forEach(l => {
        const d = el('div', 'bm-line', l.text || '♪'); lyIn.append(d); els.push(d);
        if (synced) d.onclick = () => { userUntil = 0; seekTo(l.time); };
      });
      lyr.scrollTop = 0;
    };
    let bad = false; img.onerror = () => { bad = true; img.classList.remove('on'); bg.style.backgroundImage = 'none'; };
    const upd = () => {
      const c = $('cover'), src = c.classList.contains('on') ? c.getAttribute('src') : null;
      if (img.getAttribute('src') !== src) {
        bad = false; if (src) img.src = src; else img.removeAttribute('src');
        bg.style.backgroundImage = src ? 'url("' + src + '")' : 'none';
      }
      img.classList.toggle('on', !!src && !bad);
      ti.textContent = $('song-title').textContent; ar.textContent = $('song-artist').textContent;
      seek.setAttribute('aria-valuemin', 0); seek.setAttribute('aria-valuemax', Math.round(base.dur || 0)); seek.setAttribute('aria-valuenow', Math.round(Math.min(curPos(), base.dur || 0)));
      seek.setAttribute('aria-valuetext', tx('widgets.von2', {wert: fmtT(curPos()), dur: fmtT(base.dur)}));
      if (shown !== lines) buildLyr();
    };
    upd(); const id = setInterval(upd, 250);
    return {
      draw(now) {
        const p = drag != null ? drag * base.dur : curPos(), pct = base.dur ? Math.min(100, p / base.dur * 100) : 0;
        seek.style.setProperty('--v', pct + '%');
        pos.textContent = fmtT(p); dur.textContent = fmtT(base.dur);
        if (!synced || !els.length) return;
        const t = curPos() + LYRIC_LEAD;
        let lo = 0, hi = lines.length - 1, idx = -1;
        while (lo <= hi) { const m = (lo + hi) >> 1; if (lines[m].time <= t) { idx = m; lo = m + 1; } else hi = m - 1; }
        if (idx === act) return;
        if (els[act]) els[act].classList.remove('on');
        act = idx;
        els.forEach((e, i) => e.classList.toggle('near', idx >= 0 && Math.abs(i - idx) <= 2 && i !== idx));
        if (els[idx]) {
          els[idx].classList.add('on');
          if (now > userUntil) lyr.scrollTo({top: els[idx].offsetTop - lyr.clientHeight / 2 + els[idx].offsetHeight / 2, behavior: document.body.classList.contains('no-motion') ? 'auto' : 'smooth'});
        }
      },
      stop() { clearInterval(id); volViews.delete(volUpd); bg.remove(); },
    };
  };
  { const cw = document.querySelector('.player .cover-wrap');
    if (cw) { cw.classList.add('bm-open'); cw.title = tx('widgets.musikGrossAnzeigen'); cw.tabIndex = 0; cw.setAttribute('role', 'button');
      cw.addEventListener('click', () => openBig('media', cw));
      cw.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openBig('media', cw); } }); } }

  /* ---------- Alle Graphen groß (Klick auf einen = dessen Details) ---------- */
  BIG.graphs = (body, H) => {
    H.head(tx('widgets.leistung'), tx('widgets.klickGraphenDetailsWieTask'), '0 210 255');
    const grid = el('div', 'bx-graphs'), tiles = [], show = bigCfg('graphs').show, n = show.length;
    grid.style.gridTemplateColumns = 'repeat(' + (n === 4 ? 2 : n) + ',minmax(0,1fr))'; grid.style.gridTemplateRows = n === 4 ? '1fr 1fr' : '1fr';
    show.forEach(k => {
      const src = graphs[k], t = el('div', 'bx-g'); t.setAttribute('aria-label', tx('widgets.details', {k: gTitle(k)})); t.style.setProperty('--c', GCOL[k]); t.tabIndex = 0; t.setAttribute('role', 'button');
      const h = el('div', 'g-head'), v = el('span', 'g-val', '…');
      h.append(el('span', 'g-dot'), el('span', 'g-title', gTitle(k)), v);
      const box = el('div', 'chart-box'), cv = document.createElement('canvas'); box.append(cv);
      t.append(h, box); grid.append(t);
      const g = new Graph(cv, src.colors, src.fixedMax, src.minMax); g.max = src.max;
      t.onclick = () => openPerf(k, t);
      t.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPerf(k, t); } };
      tiles.push({k, g, v});
    });
    body.append(grid);
    const vals = () => {
      const d = lastStat; if (!d) return;
      const T = {
        cpu: Math.round(d.cpu) + ' %',
        gpu: (d.gpu == null ? 'n/a' : Math.round(d.gpu) + ' %') + (d.gpu_vram ? '  ·  ' + UI.num(d.gpu_vram[0], 1) + ' / ' + UI.num(d.gpu_vram[1], 1) + ' GB' : '') + (d.gpu_temp == null ? '' : '  ·  ' + Math.round(d.gpu_temp) + ' °C'),
        ram: UI.num(d.ram_used, 1) + ' / ' + UI.num(d.ram_total, 1) + ' GB',
        net: '↓ ' + fmtRate(d.net_down, d.net_unit) + '   ↑ ' + fmtRate(d.net_up, d.net_unit),
      };
      tiles.forEach(x => { x.v.textContent = T[x.k]; });
      H.big.textContent = 'CPU ' + Math.round(d.cpu) + ' %';
    };
    vals(); const id = setInterval(vals, 1000);
    return {
      draw(now, dt) { tiles.forEach(({k, g}) => { const s = graphs[k]; g.data = s.data; g.count = s.count; g.t0 = s.t0; g.step = s.step; if (k === 'net') g.minMax = s.minMax; g.draw(now, dt); }); },
      stop() { clearInterval(id); tiles.forEach(x => x.g.ro.disconnect()); },
    };
  };

  /* ---------- Große Uhr (analog + digital, Datum, Weltuhren) ---------- */
  const SVGNS = 'http://www.w3.org/2000/svg';
  const svgEl = (n, a) => { const e = document.createElementNS(SVGNS, n); Object.entries(a || {}).forEach(([k, v]) => e.setAttribute(k, v)); return e; };
  function analog() {
    const s = svgEl('svg', {viewBox: '-100 -100 200 200', class: 'bx-analog'});
    s.append(svgEl('circle', {r: 96, class: 'face'}));
    for (let i = 0; i < 60; i++) {
      const a = i * 6 * Math.PI / 180, big = i % 5 === 0, r1 = big ? 78 : 86;
      s.append(svgEl('line', {x1: Math.sin(a) * r1, y1: -Math.cos(a) * r1, x2: Math.sin(a) * 92, y2: -Math.cos(a) * 92, class: big ? 'tk big' : 'tk'}));
    }
    const hand = (cls, len, w) => { const l = svgEl('line', {x1: 0, y1: 12, x2: 0, y2: -len, class: cls, 'stroke-width': w}); s.append(l); return l; };
    const H = hand('hh', 48, 7), M = hand('mh', 72, 4.5), S = hand('sh', 84, 1.8);
    s.append(svgEl('circle', {r: 5, class: 'pin'}));
    return {s, set(h, m, sec) {
      H.setAttribute('transform', `rotate(${(h % 12) * 30 + m * .5})`);
      M.setAttribute('transform', `rotate(${m * 6 + sec * .1})`);
      S.setAttribute('transform', `rotate(${sec * 6})`);
    }};
  }
  const partFmt = {};
  const partsIn = (tz, d) => {
    // Zahlen immer gleich lesen, nur der angezeigte Text (kurz/lang) richtet sich nach der Sprache
    const F = partFmt[tz] ||= (() => {
      const zone = tzOk(tz) ? {timeZone: tz} : {}, txt = o => new Intl.DateTimeFormat(LOCALE, {weekday: 'long', day: 'numeric', month: 'long', ...o, ...zone});
      return {zahl: new Intl.DateTimeFormat('en-US', {hourCycle: 'h23', hour: 'numeric', minute: 'numeric', second: 'numeric', day: 'numeric', month: 'numeric', year: 'numeric', ...zone}),
              kurz: txt({}), lang: txt({year: 'numeric'}), wd: new Intl.DateTimeFormat(LOCALE, {weekday: 'long', ...zone})};
    })();
    const p = F.zahl.formatToParts(d), g = k => +(p.find(x => x.type === k) || {}).value;
    return {h: g('hour') % 24, m: g('minute'), s: g('second'), day: g('day'), month: g('month'), year: g('year'), kurz: F.kurz.format(d), lang: F.lang.format(d), wd: F.wd.format(d)};
  };
  const isoWeek = (y, mo, d) => { const t = new Date(Date.UTC(y, mo, d)), n = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - n);
    return Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7); };
  BIG.clock = (body, H) => {
    const C = LOOK.clock || {}, tz = C.tz || '', B = bigCfg('clock');
    if (H.board) B.timer = false;                         // im Widget-Feld gibt es dafür ein eigenes Widget
    H.head(tx('widgets.uhr'), tz ? tz.replace(/_/g, ' ') : Intl.DateTimeFormat().resolvedOptions().timeZone.replace(/_/g, ' '), 'var(--accent)');
    const wrap = el('div', 'bx-clock'), an = analog(), dig = el('div', 'bx-dig');
    const hm = el('span', 'bx-hm'), sec = el('span', 'bx-s'), ap = el('span', 'bx-ap');
    const t = el('div', 'bx-time'); t.append(hm, sec, ap);
    const date = el('div', 'bx-date'), info = el('div', 'bx-info'), bar = el('div', 'bx-day'), bi = el('i'); bar.append(bi);
    let tb = null;
    dig.append(t);
    if (B.date) dig.append(date);
    if (B.info || B.sun) dig.append(info);
    if (B.progress) dig.append(bar);
    if (B.timer) { const st = el('span', 'ckp-st'), th = el('div', 'bx-tmh'); tb = timerBox(dig, st, {full: true}); th.append(tb.tabs, st); dig.append(th, tb.box); }
    sec.hidden = !B.secs;
    if (B.analog) wrap.append(an.s);
    wrap.append(dig); body.append(wrap);
    // Schrift und Farbe wie die Uhr oben – bei jedem Takt neu, damit Farbwechsel (Cover, Einstellungen) sofort greifen
    const paint = () => {
      const src = $('c-hm'); if (!src) return;
      const cs = getComputedStyle(src), ck = getComputedStyle($('clock'));
      Object.assign(hm.style, {color: cs.color, backgroundImage: cs.backgroundImage, webkitBackgroundClip: cs.webkitBackgroundClip,
        backgroundClip: cs.backgroundClip, textShadow: cs.textShadow, fontStyle: cs.fontStyle});
      t.style.fontFamily = ck.fontFamily; t.style.fontWeight = ck.fontWeight;
      wrap.style.setProperty('--hand', cs.color);
    };
    const zones = B.world === false ? [] : (B.zones || zonesDefault());
    const zr = el('div', 'bx-zones'), zs = zones.map(z => {
      const c = el('div', 'bx-zone'), n = el('span', 'n', z.label || tzName(z.tz)), v = el('b'), d = el('small');
      c.append(n, v, d); zr.append(c); return {z, v, d};
    });
    if (zs.length) body.append(zr);
    let sun = null;
    fetch('/api/weather').then(r => r.json()).then(j => { const d = j.weather && j.weather.days && j.weather.days[0]; if (d) sun = d; }).catch(() => {});
    const hhmm = s => s ? String(s).slice(11, 16) : '–';
    const tick = () => {
      paint();
      const now = new Date(), p = partsIn(tz, now), h12 = !!C.h12;
      const hh = h12 ? (p.h % 12 || 12) : p.h;
      hm.textContent = String(hh).padStart(2, '0') + ':' + String(p.m).padStart(2, '0');
      sec.textContent = String(p.s).padStart(2, '0'); ap.textContent = h12 ? (p.h < 12 ? 'AM' : 'PM') : '';
      an.set(p.h, p.m, p.s);
      date.textContent = p.lang;
      const monthIdx = p.month - 1;
      const doy = Math.round((Date.UTC(p.year, monthIdx, p.day) - Date.UTC(p.year, 0, 1)) / 864e5) + 1;
      const leap = (p.year % 4 === 0 && p.year % 100 !== 0) || p.year % 400 === 0;
      const frac = (p.h * 3600 + p.m * 60 + p.s) / 86400;
      info.textContent = [B.info ? tx('widgets.kwTagTagesVorbei', {year: isoWeek(p.year, monthIdx, p.day), doy, zusatz: leap ? 366 : 365, frac: Math.round(frac * 100)}) : '',
        B.sun && sun ? tx('widgets.sonne', {sunrise: hhmm(sun.sunrise), sunset: hhmm(sun.sunset)}) : ''].filter(Boolean).join('  ·  ');
      bi.style.width = (frac * 100).toFixed(2) + '%';
      H.big.textContent = '';
      zs.forEach(x => {
        const q = partsIn(x.z.tz, now), qh = h12 ? (q.h % 12 || 12) : q.h;
        x.v.textContent = String(qh).padStart(2, '0') + ':' + String(q.m).padStart(2, '0') + (h12 ? (q.h < 12 ? ' AM' : ' PM') : '');
        const later = q.year > p.year || (q.year === p.year && (q.month !== p.month ? q.day < p.day : q.day > p.day));   // Monatswechsel: kleinerer Tag = später
        x.d.textContent = q.wd + (q.h >= 6 && q.h < 20 ? ' · ' + tx('widgets.tag') : ' · ' + tx('widgets.nacht')) + (q.day !== p.day ? (later ? ' · ' + tx('widgets.morgen2') : ' · ' + tx('widgets.gestern')) : '');
      });
    };
    tick(); const id = setInterval(tick, 250);
    return {stop: () => { clearInterval(id); if (tb) tb.stop(); }};
  };

  /* ---------- Großes Wetter: jetzt, 24 Stunden als Kurve, 7 Tage ---------- */
  BIG.weather = (body, H) => {
    H.head(tx('widgets.wetter'), tx('widgets.wirdGeladen'), '250 204 21');
    const B = bigCfg('weather');
    let ro = null, alive = true, shown = false;
    const load = async () => {
      let d; try { d = wxFresh((await getJson('/api/weather')).weather); } catch (e) { d = null; }
      if (!alive) return;
      if (!d || !d.days) { if (!shown) { H.head(tx('widgets.wetter'), '', '250 204 21'); failIn(body, tx('widgets.keineWetterdatenVielleicht'), load); } return; }   // sonst bleibt der letzte Stand
      const top = body.scrollTop; shown = true; if (ro) ro.disconnect(); ro = null;
      body.textContent = '';
      const u = '°' + (d.unit || 'C'), r = v => v == null ? '–' : Math.round(v), hhmm = s => s ? String(s).slice(11, 16) : '–';
      H.head(tx('widgets.wetter2', {city: d.city || ''}), d.stale ? tx('widgets.openMeteoOffline', {d: wxStand(d, ', ')}) : tx('widgets.openMeteoStuendlich'), '250 204 21');
      H.big.textContent = d.icon + ' ' + r(d.temp) + u;
      const t0 = d.days[0] || {};
      const st = el('div', 'p-stats');
      [[tx('widgets.gefuehlt'), r(d.feels) + u], [tx('widgets.heute'), r(t0.max) + u + ' / ' + r(t0.min) + u], [tx('widgets.wind'), r(d.wind) + ' km/h'], [tx('widgets.luftfeuchte'), r(d.humidity) + ' %'],
       [tx('widgets.regenrisikoHeute'), t0.rain == null ? '–' : r(t0.rain) + ' %'], [tx('widgets.sonne2'), hhmm(t0.sunrise) + ' – ' + hhmm(t0.sunset)]]
        .forEach(([k, v]) => { const s = el('div', 'p-stat'); s.append(el('div', 'k', k), el('div', 'v', v)); st.append(s); });
      if (B.stats) body.append(st);
      const hours = d.hours || [];
      if (hours.length > 1 && (B.chart || B.hours)) {
        const ch = el('div', 'bx-wchart'), cv = document.createElement('canvas'); ch.append(cv);
        const strip = el('div', 'bx-hours');
        hours.forEach((h, i) => { if (i % 2) return;
          const c = el('div', 'bx-h'); c.append(el('span', 'tm', String(h.time).slice(11, 16)), el('span', 'ic', h.icon), el('b', '', r(h.temp) + '°'), rainEl(h.rain || null));
          strip.append(c); });
        body.append(el('h4', 'bx-h4', tx('widgets.naechste24Stunden')));
        if (B.chart) body.append(ch);
        if (B.hours) body.append(strip);
        const draw = () => {
          const w = cv.clientWidth, hgt = cv.clientHeight, dpr = devicePixelRatio || 1; if (!w || !hgt) return;
          cv.width = Math.round(w * dpr); cv.height = Math.round(hgt * dpr);
          const x = cv.getContext('2d'); x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, w, hgt);
          const temps = hours.map(h => +h.temp), lo = Math.min(...temps) - 1, hi = Math.max(...temps) + 1, n = hours.length - 1;
          const X = i => 14 + i * (w - 28) / n, Y = v => 22 + (1 - (v - lo) / (hi - lo || 1)) * (hgt - 48);
          hours.forEach((h, i) => { const rr = +h.rain || 0; if (!rr) return;          // Regen-Balken
            const bw = (w - 28) / n * .6, bh = rr / 100 * (hgt - 30);
            x.fillStyle = 'rgba(124,196,255,.22)'; x.fillRect(X(i) - bw / 2, hgt - 4 - bh, bw, bh); });
          const g = x.createLinearGradient(0, 0, 0, hgt); g.addColorStop(0, 'rgba(250,204,21,.32)'); g.addColorStop(1, 'rgba(250,204,21,.02)');
          x.beginPath(); x.moveTo(X(0), Y(temps[0]));
          for (let i = 1; i <= n; i++) { const mx = (X(i - 1) + X(i)) / 2; x.bezierCurveTo(mx, Y(temps[i - 1]), mx, Y(temps[i]), X(i), Y(temps[i])); }
          x.strokeStyle = 'rgb(250,204,21)'; x.lineWidth = 2.2; x.stroke();
          x.lineTo(X(n), hgt); x.lineTo(X(0), hgt); x.closePath(); x.fillStyle = g; x.fill();
          x.font = '600 12px ' + getComputedStyle(document.body).fontFamily; x.textAlign = 'center'; x.fillStyle = '#e8edf5';
          temps.forEach((v, i) => { if (i % 3 === 0) { x.beginPath(); x.arc(X(i), Y(v), 3, 0, 7); x.fillStyle = 'rgb(250,204,21)'; x.fill(); x.fillStyle = '#e8edf5'; x.fillText(Math.round(v) + '°', X(i), Y(v) - 8); } });
        };
        ro = new ResizeObserver(draw); ro.observe(cv);
      }
      const days = el('div', 'bx-days');
      d.days.slice(0, B.days).forEach((x, i) => {
        const dt = new Date(x.date + 'T12:00'), c = el('div', 'bx-dd'), sun = el('small', 'sun'); sun.title = tx('widgets.sonnenaufgangUntergang'); sun.append(UI.icon('sun'), hhmm(x.sunrise) + ' – ' + hhmm(x.sunset));
        c.append(el('span', 'wd', i === 0 ? tx('widgets.heute') : i === 1 ? tx('widgets.morgen') : WD[dt.getDay()] + ', ' + dm(dt)), el('span', 'ic', x.icon),
          el('b', '', r(x.max) + '°'), el('small', '', r(x.min) + '°'), rainEl(x.rain), sun);
        days.append(c);
      });
      if (B.days) body.append(el('h4', 'bx-h4', tx('widgets.naechstenTage')), days);
      if (!body.children.length) body.append(el('p', 'wid-empty', tx('widgets.allesAusgeblendetUeberStift')));
      body.scrollTop = top;
    };
    const id = every(load, 10 * 60000), on = () => setTimeout(load, 3000);
    addEventListener('aio-online', on); addEventListener('aio-weather', load);
    return {stop: () => { alive = false; clearInterval(id); removeEventListener('aio-online', on); removeEventListener('aio-weather', load); if (ro) ro.disconnect(); }};
  };

  /* ---------- Laufwerke groß ---------- */
  BIG.disks = (body, H) => {
    H.head(tx('widgets.speicherplatz'), '', '56 189 248');
    let alive = true;
    const load = async () => {
      let d; try { d = await getJson('/api/system/sys'); } catch (e) { if (alive) failIn(body, tx('widgets.laufwerkeNichtLesbar'), load); return; }
      if (!alive) return;
      H.sub.textContent = tx('widgets.pcSeit', {uptime: fmtUp(d.uptime || 0)});
      const hide = bigCfg('disks').hide, list = (d.disks || []).filter(x => !hide.includes(x.root)), tot = list.reduce((a, x) => a + x.total, 0), free = list.reduce((a, x) => a + x.free, 0);
      H.big.textContent = tot ? tx('widgets.frei2', {free: fmtSize(free)}) : '';
      body.textContent = '';
      const g = el('div', 'bx-disks');
      list.forEach(x => {
        const used = x.total - x.free, f = clampN(used / x.total, 0, 1), c = el('div', 'bx-dk' + (f > .9 ? ' full' : ''));
        const top = el('div', 'bx-dk-t'); top.append(el('b', '', x.root), el('span', '', x.label || tx('widgets.laufwerk')), el('em', '', Math.round(f * 100) + ' %'));
        const bar = el('div', 'dk-bar'), i = el('i'); i.style.width = (f * 100).toFixed(1) + '%'; bar.append(i);
        const kv = el('div', 'bx-dk-kv');
        [[tx('widgets.belegt2'), fmtSize(used)], [tx('widgets.frei3'), fmtSize(x.free)], [tx('widgets.gesamt'), fmtSize(x.total)]].forEach(([k, v]) => kv.append(el('span', '', k), el('b', '', v)));
        c.append(top, bar, kv); g.append(c);
      });
      if (!list.length) g.append(el('p', 'wid-empty', hide.length ? tx('widgets.alleLaufwerkeAusgeblendet') : tx('widgets.keineLaufwerkeGefunden')));
      body.append(g);
    };
    load(); const id = setInterval(load, 30000);
    return {stop: () => { alive = false; clearInterval(id); }};
  };

  /* ---------- Termine groß (60 Tage) ---------- */
  BIG.agenda = (body, H) => {
    const days = bigCfg('agenda').days;
    H.head(tx('widgets.naechsteTermine'), tx('widgets.naechstenTage2', {days}), '232 121 249');
    const fmtT = d => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    const load = async () => {
      let list = []; try { list = window.calUpcoming ? await window.calUpcoming(days, 100) : []; } catch (e) { if (alive) failIn(body, tx('widgets.termineNichtLesbar'), load); return; }
      if (!alive) return;
      body.textContent = '';
      H.big.textContent = list.length ? tx('widgets.termineAnzahl', {n: list.length, plus: list.length === 100 ? '+' : ''}) : '';
      if (!list.length) { body.append(el('p', 'wid-empty', tx('widgets.keineTermineNaechstenTagen', {days}))); return; }
      const g = el('div', 'bx-agenda'); let last = '', grp = null;
      list.forEach(e => {
        const d = new Date(e.start), t = new Date(); t.setHours(0, 0, 0, 0); const x = new Date(d); x.setHours(0, 0, 0, 0);
        const n = Math.round((x - t) / 864e5);
        const lbl = (n === 0 ? tx('widgets.heute3') + ' ' : n === 1 ? tx('widgets.morgen3') + ' ' : '') + d.toLocaleDateString(LOCALE, {weekday: 'long', day: 'numeric', month: 'long'});
        if (lbl !== last) { grp = el('div', 'bx-ag-day'); grp.append(el('div', 'ag-h', lbl)); g.append(grp); last = lbl; }
        const r = el('div', 'ag-ev'), bar = el('i'); bar.style.background = e.color || 'rgb(var(--c))';
        const end = e.end ? new Date(e.end) : null;
        r.append(bar, el('span', 'ag-t', e.all ? tx('widgets.ganztaegig') : fmtT(d) + (end && end > d ? ' – ' + fmtT(end) : '')), el('b', '', e.title || tx('widgets.ohneTitel')));
        if (e.src && e.src !== 'local') r.append(el('small', 'ag-src', e.src));
        grp.append(r);
      });
      body.append(g);
      if (PANES.includes('cal')) { const b = el('button', 'btn ghost small', tx('widgets.kalenderSeitenleisteOeffnen')); b.type = 'button';
        b.onclick = () => { closeBig(); switchLeft('cal'); }; body.append(b); }
    };
    let alive = true;
    load(); addEventListener('aio-cal', load);             // Abos treffen nach und nach ein
    return {stop: () => { alive = false; removeEventListener('aio-cal', load); }};
  };

  /* ---------- Timer groß (gleicher Zustand wie das Widget) ---------- */
  BIG.timer = (body, H) => {
    H.head(tx('widgets.timerStoppuhrWecker'), tx('widgets.laeuftHintergrundWeiterAuch'), 'var(--accent)');
    const w = timerW(true, H.board); w.c.classList.add('bx-timer'); body.append(w.c);
    return {stop: w.stop};
  };
  window.buildWidgets = buildWidgets;
  buildClockPanes();
  buildWidgets();
  applyLayout();
  reportHole();
})();

/* Wetter aus dem letzten Abruf (offline): vergangene Tage/Stunden weglassen; „Stand HH:MM“ (bzw. mit Datum) anhängen */
function wxFresh(d) {
  if (!d || !d.days) return d;
  const p = n => String(n).padStart(2, '0'), t = new Date(), day = t.getFullYear() + '-' + p(t.getMonth() + 1) + '-' + p(t.getDate());
  d.days = d.days.filter(x => !x.date || x.date >= day);
  if (d.hours) d.hours = d.hours.filter(x => !x.time || x.time >= day + 'T' + p(t.getHours()) + ':00');
  return d.days.length ? d : null;
}
function wxStand(d, sep) {
  if (!d.stale || !d.at) return '';
  const a = new Date(d.at * 1000), today = a.toDateString() === new Date().toDateString();
  return tx('widgets.stand', {sep, zusatz: today ? '' : a.toLocaleDateString(LOCALE, { day: 'numeric', month: 'numeric' }) + ' ', a: a.toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' })});
}
