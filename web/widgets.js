/* Widget-Bereich: bis zu vier Plätze (unten, oben oder als Spalte links/rechts, siehe app.js applyLayout).
   Jeder Platz zeigt einen Leistungsgraphen oder ein anderes Widget: Speicherplatz, Wetter, Termine, Weltuhr, Timer.
   Eingestellt unter Einstellungen → Layout & Widgets (LOOK.widgets). Nutzt aus app.js: $, el, LOOK, graphs,
   bindGraphCard, slotSplitter, WCOUNT, fmtUp, clampN, switchLeft, PANES. */
'use strict';
(() => {
  const NAMES = {
    cpu: 'CPU-Auslastung (Graph)', gpu: 'Grafikkarte (Graph)', ram: 'Arbeitsspeicher (Graph)', net: 'Netzwerk (Graph)',
    disks: 'Speicherplatz der Laufwerke', weather: 'Wettervorhersage', agenda: 'Nächste Termine', clocks: 'Weltuhr',
    timer: 'Timer, Stoppuhr & Wecker (allein)', aclock: 'Uhr + Timer (kombiniert)', uclock: 'Uhr (analog, ohne Timer)', none: 'Leer',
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
    return (H.labels || {})[k] || {cpu: 'CPU', gpu: 'GPU', ram: 'RAM', net: 'Netzwerk'}[k];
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

  /* ---------- Speicherplatz ---------- */
  const GiB = 1024 ** 3;
  const fmtSize = b => b >= 1024 * GiB ? (b / 1024 / GiB).toFixed(2).replace('.', ',') + ' TB' : (b >= 100 * GiB ? Math.round(b / GiB) : (b / GiB).toFixed(1).replace('.', ',')) + ' GB';
  function disksW() {
    const w = card('disks', 'Speicherplatz');
    const load = async () => {
      let d; try { d = await (await fetch('/api/system/sys')).json(); } catch (e) { return; }
      w.sub.replaceChildren(el('small', '', 'PC an seit ' + fmtUp(d.uptime || 0)));
      w.sub.title = 'Betriebszeit von Windows';
      w.body.textContent = '';
      (d.disks || []).forEach(x => {
        const f = clampN((x.total - x.free) / x.total, 0, 1), row = el('div', 'dk' + (f > .9 ? ' full' : '')), top = el('div', 'dk-t');
        top.append(el('b', '', x.root + (x.label ? '  ' + x.label : '')), el('span', '', fmtSize(x.free) + ' frei von ' + fmtSize(x.total)));
        const bar = el('div', 'dk-bar'), i = el('i'); i.style.width = (f * 100).toFixed(1) + '%'; bar.append(i);
        row.title = Math.round(f * 100) + ' % belegt';
        row.append(top, bar); w.body.append(row);
      });
      if (!(d.disks || []).length) w.body.append(el('p', 'wid-empty', 'Keine Laufwerke gefunden.'));
    };
    const id = every(load, 60000);
    return {c: w.c, stop: () => clearInterval(id)};
  }

  /* ---------- Wettervorhersage ---------- */
  const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  function weatherW() {
    const w = card('weather', 'Wetter');
    let retry = 0;
    const load = async () => {
      let d; try { d = wxFresh((await (await fetch('/api/weather')).json()).weather); } catch (e) { return; }
      if (!d || !d.days) { w.body.textContent = ''; w.body.append(el('p', 'wid-empty', 'Wetter wird geladen …')); if (retry++ < 6) setTimeout(load, 5000); return; }
      const u = '°' + (d.unit || 'C'), r = v => v == null ? '–' : Math.round(v);
      w.h.querySelector('.g-title').textContent = 'Wetter · ' + (d.city || '');
      w.sub.textContent = d.icon + ' ' + r(d.temp) + u;
      w.body.textContent = '';
      const now = el('div', 'wx-now');
      now.append(el('span', 'wx-big', d.icon), el('b', '', r(d.temp) + u),
        el('small', '', 'gefühlt ' + r(d.feels) + u + ' · Wind ' + r(d.wind) + ' km/h · ' + r(d.humidity) + ' % Feuchte' + wxStand(d, ' · ')));
      const days = el('div', 'wx-days');
      d.days.slice(0, 5).forEach((x, i) => {
        const dt = new Date(x.date + 'T12:00'), c = el('div', 'wx-day');
        c.append(el('span', 'wx-wd', i === 0 ? 'Heute' : WD[dt.getDay()]), el('span', 'wx-ic', x.icon),
          el('b', '', r(x.max) + '°'), el('small', '', r(x.min) + '°'), el('em', '', x.rain == null ? '' : '💧' + r(x.rain) + ' %'));
        days.append(c);
      });
      w.body.append(now, days);
    };
    const id = every(load, 10 * 60000), on = () => { retry = 0; setTimeout(load, 3000); };   // wieder online: frisches Wetter holen
    addEventListener('aio-online', on);
    return {c: w.c, stop: () => { clearInterval(id); removeEventListener('aio-online', on); }};
  }

  /* ---------- Nächste Termine (eigener Kalender + Abos) ---------- */
  function agendaW() {
    const w = card('agenda', 'Nächste Termine');
    const fmtT = d => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    const dayLbl = d => {
      const t = new Date(); t.setHours(0, 0, 0, 0);
      const x = new Date(d); x.setHours(0, 0, 0, 0);
      const n = Math.round((x - t) / 864e5);
      return n === 0 ? 'Heute' : n === 1 ? 'Morgen' : WD[x.getDay()] + ', ' + x.getDate() + '.' + (x.getMonth() + 1) + '.';
    };
    const load = async () => {
      if (!window.calUpcoming) return;
      let list = []; try { list = await window.calUpcoming(14, 8); } catch (e) { return; }
      w.body.textContent = '';
      w.sub.textContent = list.length ? list.length + (list.length === 8 ? '+' : '') : '';
      if (!list.length) { w.body.append(el('p', 'wid-empty', 'Keine Termine in den nächsten 14 Tagen.')); return; }
      let last = '';
      list.forEach(e => {
        const lbl = dayLbl(e.start);
        if (lbl !== last) { w.body.append(el('div', 'ag-h', lbl)); last = lbl; }
        const r = el('div', 'ag-ev'), bar = el('i');
        bar.style.background = e.color || 'rgb(var(--c))';
        r.append(bar, el('span', 'ag-t', e.all ? 'ganztägig' : fmtT(e.start)), el('b', '', e.title || '(ohne Titel)'));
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
    const w = card('clocks', 'Weltuhr');
    const list = ((LOOK.widgets || {}).clocks || []).filter(c => { try { new Intl.DateTimeFormat('de-DE', {timeZone: c.tz}); return true; } catch (e) { return false; } });
    if (!list.length) { w.body.append(el('p', 'wid-empty', 'Zeitzonen wählst du unter Einstellungen → Layout & Widgets.')); return {c: w.c, stop() {}}; }
    const rows = list.map(c => {
      const r = el('div', 'wc'), t = el('b', 'wc-t'), s = el('small', 'wc-d'), ic = el('span', 'wc-i');
      const name = el('span', 'wc-n'); name.append(ic, el('span', '', c.label || c.tz));
      r.append(name, t, s); w.body.append(r);
      return {c, t, s, ic, fmt: new Intl.DateTimeFormat('de-DE', {timeZone: c.tz, hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false})};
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
        r.s.textContent = get('weekday') + ' · ' + (o === 0 ? 'wie hier' : (o > 0 ? '+' : '−') + String(Math.abs(o)).replace('.', ',') + ' Std');
        r.ic.textContent = h >= 6 && h < 20 ? '☀' : '☾';
        r.ic.className = 'wc-i ' + (h >= 6 && h < 20 ? 'day' : 'night');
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
             alarms: [], aRing: null, snz: null, presets: [],
             opt: {sound: 'chime', vol: .6, loop: true, repeat: false, flash: true}};
  const TKEY = 'aio-timer';
  try {
    const s = JSON.parse(localStorage.getItem(TKEY) || sessionStorage.getItem(TKEY) || 'null');
    if (s && typeof s.set === 'number') Object.assign(T, s, {opt: Object.assign({}, T.opt, s.opt || {}),
      laps: Array.isArray(s.laps) ? s.laps : [], alarms: Array.isArray(s.alarms) ? s.alarms : [], presets: Array.isArray(s.presets) ? s.presets : [], aRing: null});
  } catch (e) {}
  if (!['timer', 'watch', 'alarm'].includes(T.mode)) T.mode = 'timer';
  const saveT = () => { try { localStorage.setItem(TKEY, JSON.stringify(T)); } catch (e) {} };
  addEventListener('pagehide', saveT);
  window.TIMER = T;

  /* Signale, alle per WebAudio erzeugt (keine Dateien) */
  const SOUNDS = {chime: 'Glockenspiel', beep: 'Piepen', bell: 'Gong', digital: 'Wecker (digital)', soft: 'Sanft', off: 'Kein Ton'};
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
  const attention = () => { if (T.opt.flash) post('/api/ui/attention'); };
  /* Wecker: Tage 0 = So … 6 = Sa; keine Tage = einmalig (schaltet sich danach aus) */
  const DAYS = [[1, 'Mo'], [2, 'Di'], [3, 'Mi'], [4, 'Do'], [5, 'Fr'], [6, 'Sa'], [0, 'So']];
  const pad2 = n => String(n).padStart(2, '0');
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
    if (T.snz && (!best || T.snz.at < best.at)) best = {a: {t: T.snz.t, label: T.snz.label + ' (Schlummern)'}, at: new Date(T.snz.at)};
    return best;
  };
  const whenTxt = d => {
    const t0 = new Date(); t0.setHours(0, 0, 0, 0); const n = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - t0) / 864e5);
    return (n === 0 ? 'heute' : n === 1 ? 'morgen' : WD[d.getDay()]) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  };
  function ringAlarm(label, t) {
    T.aRing = {label: label || 'Wecker', t, at: Date.now()}; T.lastBeep = Date.now();
    playSound(); attention(); saveT();
  }
  /* Ablauf zentral prüfen: auch wenn gerade keine Anzeige offen ist */
  setInterval(() => {
    const now = Date.now(), d = new Date(now);
    if (T.run && now >= T.end) {
      if (T.opt.repeat && T.set >= 5000) {                        // Intervall: sofort die nächste Runde
        T.rounds++; while (T.end <= now) T.end += T.set;
        if (now - T.end < 60000 + T.set) { playSound(); attention(); }
      } else {
        T.run = false; T.left = 0; T.rang = true; T.endedAt = T.end; T.lastBeep = 0;
        if (now - T.end < 60000) { playSound(); T.lastBeep = now; attention(); }   // nach langem Ausschalten nicht nachträglich lärmen
      }
      saveT();
    }
    const hm = pad2(d.getHours()) + ':' + pad2(d.getMinutes()), key = dayKey(d) + ' ' + hm;
    T.alarms.forEach(a => {
      if (!a.on || a.t !== hm || a.last === key || (a.days.length && !a.days.includes(d.getDay()))) return;
      a.last = key; if (!a.days.length) a.on = false;
      ringAlarm(a.label, a.t);
    });
    if (T.snz && now >= T.snz.at) { const s = T.snz; T.snz = null; ringAlarm(s.label, s.t); }
    const ringing = T.rang ? T.endedAt : T.aRing ? T.aRing.at : 0;
    if (ringing && T.opt.loop && T.lastBeep && now - T.lastBeep > 3500 && now - ringing < 120000) { playSound(); T.lastBeep = now; }
  }, 200);
  const tmA = {
    go() { if (T.rang) return tmA.stopAlarm(); if (T.run) { T.left = T.end - Date.now(); T.run = false; } else { if (T.left <= 0) T.left = T.set; T.end = Date.now() + T.left; T.run = true; } },
    reset() { T.run = false; T.left = T.set; T.rang = false; T.rounds = 0; },
    add(ms) {
      if (T.run) T.end = Math.max(Date.now() + 1000, T.end + ms);
      else { T.set = clampN(T.set + ms, 1000, 100 * 3600000 - 1000); T.left = T.set; }
    },
    snooze(ms) { T.rang = false; T.end = Date.now() + ms; T.left = ms; T.run = true; },
    setTo(ms, start) {
      T.rang = false; T.rounds = 0; T.set = clampN(ms, 1000, 100 * 3600000 - 1000); T.left = T.set; T.run = !!start;
      if (start) T.end = Date.now() + T.set;
    },
    stopAlarm() { T.rang = false; T.left = T.set; },
    swGo() { if (T.swRun) { T.sw += Date.now() - T.swAt; T.swRun = false; } else { T.swAt = Date.now(); T.swRun = true; } },
    swReset() { T.swRun = false; T.sw = 0; T.laps = []; },
    lap() { const t = swNow(); if (!t) return; T.laps.push(t); if (T.laps.length > 99) T.laps.shift(); },
    // Wecker
    aAdd(t, label, days) { if (!/^\d\d:\d\d$/.test(t)) return; T.alarms.push({id: 'a' + Date.now().toString(36), t, label: (label || '').slice(0, 40), days: days || [], on: true, last: ''});
      T.alarms.sort((x, y) => x.t.localeCompare(y.t)); if (T.alarms.length > 20) T.alarms.length = 20; },
    aDel(id) { T.alarms = T.alarms.filter(a => a.id !== id); },
    aToggle(id) { const a = T.alarms.find(a => a.id === id); if (a) a.on = !a.on; },
    aDay(id, d) { const a = T.alarms.find(a => a.id === id); if (!a) return; a.days = a.days.includes(d) ? a.days.filter(x => x !== d) : [...a.days, d]; a.on = true; },
    aStop() { T.aRing = null; },
    aSnooze(min) { if (!T.aRing) return; T.snz = {at: Date.now() + min * 60000, label: T.aRing.label, t: T.aRing.t}; T.aRing = null; },
    aSkipSnooze() { T.snz = null; },
    // eigene Vorgaben
    pAdd(name, ms) { const id = 'p' + Date.now().toString(36); T.presets.push({id, name: String(name).slice(0, 30), ms}); if (T.presets.length > 24) T.presets.shift(); return id; },
    pSet(id, name, ms) { const p = T.presets.find(x => x.id === id); if (p) { p.name = name.slice(0, 30); p.ms = clampN(ms, 1000, 100 * 3600000 - 1000); } },
    pDel(id) { T.presets = T.presets.filter(x => x.id !== id); },
  };
  Object.keys(tmA).forEach(k => { const f = tmA[k]; tmA[k] = (...a) => { const r = f(...a); saveT(); return r; }; });
  window.timerActions = tmA;
  const timerLeft = () => T.run ? T.end - Date.now() : T.left;
  const swNow = () => T.sw + (T.swRun ? Date.now() - T.swAt : 0);
  const UNITS = {h: [3600000, 'Std'], m: [60000, 'Min'], s: [1000, 'Sek']};
  const MODES = ['timer', 'watch', 'alarm'];

  /* Anzeige mit Reitern Timer / Stoppuhr / Wecker.
     ring = Element, das beim Ablauf pulsiert; status = Feld für „läuft“ usw.;
     o = {ring: Fortschrittsring, full: Rundenliste und Weckerliste, label: Name des Timers, keys: Tastenkürzel} */
  function timerBox(ring, status, o) {
    o = o || {};
    const box = el('div', 'tmx' + (o.ring ? ' tm-big' : '')), tabs = el('div', 'tm-tabs'), ms = o.modes || MODES;
    const tb = {timer: el('button', '', 'Timer'), watch: el('button', '', 'Stoppuhr'), alarm: el('button', '', 'Wecker')};
    Object.entries(tb).forEach(([k, b]) => { b.type = 'button'; if (ms.includes(k)) tabs.append(b); });
    tabs.hidden = ms.length < 2;                             // nur eine Art: keine Reiter
    let mode = ms.includes(T.mode) ? T.mode : ms[0], want = mode, editing = false, unit = 'm';
    // Name des Timers
    const lab = document.createElement('input'); lab.className = 'tm-label'; lab.maxLength = 40; lab.placeholder = 'Name (z. B. Pizza)'; lab.value = T.label || '';
    lab.oninput = () => { T.label = lab.value.trim(); saveT(); };
    lab.onclick = e => e.stopPropagation();
    // Zeit + Ring/Balken
    const face = el('div', 'tm-face'), disp = el('div', 'tm-disp'), sub = el('div', 'tm-sub');
    const S = 'http://www.w3.org/2000/svg', svg = document.createElementNS(S, 'svg'), tr = document.createElementNS(S, 'circle'), tp = document.createElementNS(S, 'circle');
    svg.setAttribute('viewBox', '0 0 100 100'); svg.setAttribute('class', 'tm-ringsvg');
    [tr, tp].forEach((c, i) => { c.setAttribute('cx', 50); c.setAttribute('cy', 50); c.setAttribute('r', 46); c.setAttribute('class', i ? 'tp' : 'tr'); c.setAttribute('pathLength', 100); svg.append(c); });
    const bar = el('div', 'tm-bar'), bi = el('i'); bar.append(bi);
    if (o.ring) face.append(svg);
    face.append(disp, sub); if (!o.ring) face.append(bar);
    // Zeit eingeben: Klick auf die Zeit (Timer steht), Mausrad = ± gewählte Einheit
    disp.onclick = e => {
      if (mode !== 'timer' || T.run || T.rang || editing) return;
      e.stopPropagation(); editing = true;
      const inp = document.createElement('input'); inp.className = 'tm-in'; inp.value = fmtDur(T.set); inp.title = '5 · 5:30 · 1:05:00 · 90s · 1h 20m';
      disp.replaceChildren(inp); inp.focus(); inp.select();
      const done = ok => { if (!editing) return; editing = false; const ms = ok ? parseDur(inp.value) : 0; if (ms > 0) tmA.setTo(ms); disp.textContent = ''; draw(); };
      inp.onkeydown = ev => { ev.stopPropagation(); if (ev.key === 'Enter') done(true); if (ev.key === 'Escape') done(false); };
      inp.onblur = () => done(true); inp.onclick = ev => ev.stopPropagation();
    };
    disp.onwheel = e => {
      if (mode !== 'timer' || T.rang || editing) return;
      e.preventDefault(); tmA.add((e.deltaY < 0 ? 1 : -1) * UNITS[unit][0]); draw();
    };
    const mk = (t, cls, fn, title) => { const b = el('button', 'tm-b ' + (cls || ''), t); b.type = 'button'; b.onclick = e => { e.stopPropagation(); fn(); draw(); }; if (title) b.title = b.ariaLabel = title; return b; };
    // Einstellen: Einheit (Std/Min/Sek) + −5 −1 +1 +5
    const useg = el('div', 'tm-unit'), ub = {};
    Object.entries(UNITS).forEach(([k, [, n]]) => { const b = el('button', '', n); b.type = 'button'; b.title = 'Knöpfe ändern die ' + {h: 'Stunden', m: 'Minuten', s: 'Sekunden'}[k];
      b.onclick = e => { e.stopPropagation(); unit = k; draw(); }; ub[k] = b; useg.append(b); });
    const steps = [-5, -1, 1, 5].map(n => mk((n > 0 ? '+' : '−') + Math.abs(n), Math.abs(n) === 5 ? 'sm s5' : 'sm', () => tmA.add(n * UNITS[unit][0])));
    // Hauptknöpfe
    const row = el('div', 'tm-row');
    const go = mk('▶', 'main', () => mode === 'timer' ? tmA.go() : tmA.swGo(), 'Start / Pause (Leertaste)');
    const lapB = mk('⚑', '', () => tmA.lap(), 'Runde / Zwischenzeit (L)');
    const reset = mk('↺', '', () => mode === 'timer' ? tmA.reset() : tmA.swReset(), 'Zurücksetzen (R)');
    const stopA = mk('⏹ Stopp', 'alarm', () => T.aRing ? tmA.aStop() : tmA.stopAlarm(), 'Alarm beenden (Leertaste)');
    const snz = mk('💤 5 min', '', () => T.aRing ? tmA.aSnooze(5) : tmA.snooze(300000), 'Schlummern: in 5 Minuten noch einmal');
    const snz1 = mk('+1', '', () => tmA.snooze(60000), 'Noch 1 Minute');
    const toAlarm = mk('⏰ Wecker stellen', 'wide', () => openBig('timer', box), 'Wecker im großen Timer stellen');
    const skipS = mk('Schlummern aus', 'wide', () => tmA.aSkipSnooze(), 'Geschlummerten Wecker nicht noch einmal klingeln lassen');
    row.append(useg, steps[0], steps[1], stopA, snz, snz1, go, lapB, reset, skipS);   // Start/Zurück in der Mitte von −/+
    if (!o.full) row.append(toAlarm);
    row.append(steps[2], steps[3]);
    // Runden
    const laps = el('div', 'tm-laps'), lapHead = el('div', 'tm-laph'), lapList = el('div', 'tm-lapl');
    const copy = el('button', 'tm-copy', 'Kopieren'); copy.type = 'button'; copy.title = 'Runden in die Zwischenablage';
    copy.onclick = e => { e.stopPropagation();
      const txt = T.laps.map((t, i) => 'Runde ' + (i + 1) + '\t' + fmtDur(t - (T.laps[i - 1] || 0), 2) + '\t' + fmtDur(t, 2)).join('\n');
      navigator.clipboard.writeText(txt).then(() => { copy.textContent = 'Kopiert ✓'; setTimeout(() => { copy.textContent = 'Kopieren'; }, 1500); }).catch(() => {}); };
    lapHead.append(el('span', '', 'Runden'), copy); laps.append(lapHead, lapList);
    // Wecker-Liste + Neu
    const al = el('div', 'tm-alarms'), alList = el('div', 'tm-alist'), form = el('div', 'tm-anew');
    const ti = document.createElement('input'); ti.type = 'time'; ti.value = '07:00'; ti.className = 'tm-time';
    const tl = document.createElement('input'); tl.placeholder = 'Name (optional)'; tl.maxLength = 40; tl.className = 'tm-aname';
    const nd = new Set(), dRow = el('div', 'tm-days');
    DAYS.forEach(([d, n]) => { const b = el('button', '', n); b.type = 'button'; b.onclick = e => { e.stopPropagation(); nd.has(d) ? nd.delete(d) : nd.add(d); b.classList.toggle('on', nd.has(d)); }; dRow.append(b); });
    const addA = el('button', 'tm-b main', '＋ Wecker'); addA.type = 'button';
    addA.onclick = e => { e.stopPropagation(); tmA.aAdd(ti.value, tl.value.trim(), [...nd]); tl.value = ''; nd.clear(); dRow.querySelectorAll('button').forEach(b => b.classList.remove('on')); aSig = ''; draw(); };
    [ti, tl].forEach(x => { x.onclick = e => e.stopPropagation(); x.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') addA.click(); }; });
    form.append(ti, tl, dRow, addA);
    al.append(alList, form);
    if (o.label) box.append(lab);
    box.append(face, row);
    // eigene Vorgaben (große Anzeigen): Klick = laden, ▶ = sofort starten, ✎ = bearbeiten; der Timer geht auch ganz ohne
    const pre = el('div', 'tm-presets'); let pSig = '', pEdit = null, pFocus = false;
    const useP = (p, start) => { tmA.setTo(p.ms, start); T.label = lab.value = p.name; saveT(); };
    function drawPresets() {
      const sig = JSON.stringify(T.presets) + '|' + pEdit + '|' + T.set; if (sig === pSig) return; pSig = sig;
      pre.textContent = '';
      T.presets.forEach(p => {
        if (pEdit === p.id) {
          const f = el('div', 'tm-pe'), n = document.createElement('input'), d = document.createElement('input');
          n.value = p.name; n.maxLength = 30; n.placeholder = 'Name'; d.value = fmtDur(p.ms); d.title = '5 · 5:30 · 1:05:00 · 90s · 1h 20m';
          const ok = mk('✓', 'sm', () => { const ms = parseDur(d.value); if (ms > 0) tmA.pSet(p.id, n.value.trim() || fmtDur(ms), ms); pEdit = null; }, 'Speichern (Enter)');
          const del = mk('✕', 'sm', () => { tmA.pDel(p.id); pEdit = null; }, 'Vorgabe löschen');
          [n, d].forEach(x => { x.onclick = e => e.stopPropagation(); x.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') ok.click(); if (e.key === 'Escape') { pEdit = null; draw(); } }; });
          f.append(n, d, ok, del); pre.append(f);
          if (pFocus) { pFocus = false; setTimeout(() => { n.focus(); n.select(); }); }
          return;
        }
        const c = el('div', 'tm-pc' + (p.ms === T.set ? ' cur' : '')), b = el('button', 'tm-pl'); b.type = 'button'; b.title = 'In den Timer laden';
        b.append(el('b', '', p.name), el('span', '', fmtDur(p.ms)));
        b.onclick = e => { e.stopPropagation(); useP(p, false); draw(); };
        c.append(b, mk('▶', 'sm', () => useP(p, true), 'Sofort starten'), mk('✎', 'sm', () => { pEdit = p.id; pFocus = true; }, 'Bearbeiten'));
        pre.append(c);
      });
      pre.append(mk('＋ Vorgabe', 'sm wide', () => { pEdit = tmA.pAdd(T.label || fmtDur(T.set), T.set); pFocus = true; }, 'Eingestellte Zeit als Vorgabe speichern'));
    }
    if (o.full) box.append(pre, laps, al);
    // Anzahl/Status anklicken = große Ansicht (z. B. Wecker bearbeiten)
    if (status && !o.keys) {
      status.classList.add('tm-open'); status.title = 'Groß öffnen – Timer, Stoppuhr und Wecker bearbeiten';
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
    let lapSig = '', aSig = '';
    const set = (e, v) => { if (e.textContent !== v) e.textContent = v; };
    function drawLaps() {
      const sig = T.laps.length + ':' + (T.laps[T.laps.length - 1] || 0); if (sig === lapSig) return; lapSig = sig;
      const d = T.laps.map((t, i) => t - (T.laps[i - 1] || 0)), best = Math.min(...d), worst = Math.max(...d);
      lapList.textContent = '';
      for (let i = T.laps.length - 1; i >= 0; i--) {
        const r = el('div', 'tm-lap' + (d.length > 2 && d[i] === best ? ' best' : d.length > 2 && d[i] === worst ? ' worst' : ''));
        r.append(el('span', '', 'Runde ' + (i + 1)), el('b', '', fmtDur(d[i], 2)), el('small', '', fmtDur(T.laps[i], 2)));
        lapList.append(r);
      }
    }
    function drawAlarms() {
      const sig = JSON.stringify(T.alarms.map(a => [a.id, a.t, a.on, a.days, a.label])); if (sig === aSig) return; aSig = sig;
      alList.textContent = '';
      if (!T.alarms.length) alList.append(el('p', 'tm-none', 'Noch kein Wecker – unten Zeit wählen und „＋ Wecker“.'));
      T.alarms.forEach(a => {
        const r = el('div', 'tm-al' + (a.on ? ' on' : '')), sw = el('button', 'tm-sw'); sw.type = 'button'; sw.title = a.on ? 'Ausschalten' : 'Einschalten';
        sw.onclick = e => { e.stopPropagation(); tmA.aToggle(a.id); draw(); };
        const info = el('div', 'tm-ai'), nx = nextRing(a);
        info.append(el('b', '', a.t), el('span', '', (a.label ? a.label + ' · ' : '') + (a.days.length ? (a.days.length === 7 ? 'täglich' : DAYS.filter(([d]) => a.days.includes(d)).map(x => x[1]).join(' ')) : 'einmalig') + (nx ? ' · ' + whenTxt(nx) : '')));
        const days = el('div', 'tm-days small');
        DAYS.forEach(([d, n]) => { const b = el('button', a.days.includes(d) ? 'on' : '', n[0]); b.type = 'button'; b.title = n; b.onclick = e => { e.stopPropagation(); tmA.aDay(a.id, d); draw(); }; days.append(b); });
        const del = el('button', 'tm-del', '✕'); del.type = 'button'; del.title = 'Wecker löschen'; del.onclick = e => { e.stopPropagation(); tmA.aDel(a.id); draw(); };
        r.append(sw, info, days, del); alList.append(r);
      });
    }
    function draw() {
      const now = Date.now();
      if (T.aRing && mode !== 'alarm' && ms.includes('alarm')) { mode = want = 'alarm'; }                 // klingelnder Wecker hat Vorrang
      const timer = mode === 'timer', watch = mode === 'watch', alarm = mode === 'alarm';
      Object.entries(tb).forEach(([k, b]) => b.classList.toggle('on', k === want));
      tb.timer.classList.toggle('live', T.run || T.rang); tb.watch.classList.toggle('live', T.swRun);   // Punkt: läuft gerade
      tb.alarm.classList.toggle('live', !!(T.aRing || T.snz || T.alarms.some(a => a.on)));
      box.dataset.mode = mode;
      const tRing = timer && T.rang, aRing = alarm && !!T.aRing;
      stopA.hidden = snz.hidden = !(tRing || aRing); snz1.hidden = !tRing;
      [useg, ...steps].forEach(b => { b.hidden = !timer || tRing; });
      pre.hidden = !timer || tRing; if (o.full && timer) drawPresets();
      go.hidden = alarm || tRing; lapB.hidden = !watch; reset.hidden = alarm || tRing;
      toAlarm.hidden = !alarm || aRing; skipS.hidden = !alarm || aRing || !T.snz;
      laps.hidden = !watch || !T.laps.length; al.hidden = !alarm; lab.hidden = !timer;
      lapB.disabled = !T.swRun;
      Object.entries(ub).forEach(([k, b]) => b.classList.toggle('on', k === unit));
      set(go, (timer ? T.run : T.swRun) ? '❚❚' : '▶');
      go.classList.toggle('run', timer ? T.run : T.swRun);
      let frac = 0, txt, subTxt = '';
      let soon = false, over = false;
      if (timer) {
        const l = timerLeft();
        if (T.rang) { txt = '+' + fmtDur(now - T.endedAt); subTxt = 'überzogen'; frac = 1; over = true; }
        else { txt = fmtDur(l > 0 ? l + 999 : 0); frac = T.set ? clampN(1 - l / T.set, 0, 1) : 0; subTxt = (T.run ? 'von ' : T.left < T.set ? 'pausiert · von ' : '') + (T.run || T.left < T.set ? fmtDur(T.set) : 'Klick auf die Zeit = eintippen · Mausrad') + (T.rounds ? ' · Runde ' + (T.rounds + 1) : ''); }
        if (T.run && l <= 10000) soon = true;
      } else if (watch) {
        const t = swNow(); txt = fmtDur(t, o.ring ? 2 : 1); frac = (t % 60000) / 60000;
        subTxt = T.laps.length ? 'Runde ' + (T.laps.length + 1) + ' · ' + fmtDur(t - T.laps[T.laps.length - 1], 1) : (T.swRun || t ? 'Stoppuhr' : 'bereit');
        drawLaps();
      } else {
        if (T.aRing) { txt = T.aRing.t || '⏰'; subTxt = '⏰ ' + T.aRing.label; soon = true; frac = 1; }
        else {
          const n = nextAlarm(), d = new Date();
          txt = pad2(d.getHours()) + ':' + pad2(d.getMinutes());
          subTxt = n ? 'nächster: ' + whenTxt(n.at) + (n.a.label ? ' · ' + n.a.label : '') : 'kein Wecker aktiv';
          frac = n ? clampN(1 - (n.at - now) / 864e5, 0, 1) : 0;
        }
        if (o.full) drawAlarms();
      }
      disp.classList.toggle('soon', soon); disp.classList.toggle('over', over);   // toggle: keine unnötigen Änderungen
      if (!editing) { set(disp, txt); const ed = timer && !T.run && !T.rang; disp.classList.toggle('editable', ed); disp.title = ed ? 'Klicken zum Eintippen · Mausrad ± ' + UNITS[unit][1] : ''; }
      set(sub, subTxt);
      const p = (timer && !T.run && !T.rang && T.left >= T.set) ? 0 : frac * 100, v = timer ? 100 - p : p;
      tp.setAttribute('stroke-dasharray', v.toFixed(2) + ' 100');
      bi.style.width = v.toFixed(1) + '%';
      if (ring) ring.classList.toggle('ring', !!(T.rang || T.aRing));
      if (status) set(status, T.aRing ? '⏰ ' + T.aRing.label + '!' : timer
        ? [T.label, T.rang ? 'Zeit ist um!' : T.run ? 'läuft' : T.left < T.set ? 'pausiert' : ''].filter(Boolean).join(' · ')
        : watch ? [T.swRun ? 'läuft' : swNow() ? 'angehalten' : '', T.laps.length ? T.laps.length + (T.laps.length === 1 ? ' Runde' : ' Runden') : ''].filter(Boolean).join(' · ')
        : (T.alarms.filter(a => a.on).length || '') + (T.alarms.some(a => a.on) ? ' aktiv' : ''));
    }
    draw();
    const id = setInterval(draw, 50);
    // Tastenkürzel (nur große Ansicht)
    const onKey = e => {
      if (!box.isConnected || e.ctrlKey || e.altKey || e.metaKey || /^(INPUT|SELECT|TEXTAREA)$/.test((e.target || {}).tagName)) return;
      const k = e.key.toLowerCase();
      if (k === ' ' || k === 'enter') { e.preventDefault(); if (T.aRing) tmA.aStop(); else if (mode === 'timer') tmA.go(); else if (mode === 'watch') tmA.swGo(); }
      else if (k === 'r') mode === 'timer' ? tmA.reset() : mode === 'watch' ? tmA.swReset() : 0;
      else if (k === 'l' && mode === 'watch') tmA.lap();
      else if (k === 't') setMode('timer');
      else if (k === 's') setMode('watch');
      else if (k === 'w') setMode('alarm');
      else return;
      draw();
    };
    if (o.keys) { document.addEventListener('keydown', onKey); tabs.title = 'Tasten: T Timer · S Stoppuhr · W Wecker · Leertaste Start/Pause · R zurücksetzen · L Runde'; }
    return {box, tabs, stop: () => { clearInterval(id); document.removeEventListener('keydown', onKey); }};
  }
  function timerW(big, noKeys) {
    const w = card('timer', 'Timer');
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
      d.textContent = p.wd + ', ' + p.day + '. ' + p.month;
      an.set(p.h, p.m, p.s);
    };
    tick(); const id = setInterval(tick, 250);
    return {wrap, stop: () => clearInterval(id)};
  }
  function aclockW() {
    const w = card('aclock', 'Uhr & Timer');
    const f = clockFace(true), t = timerBox(w.c, w.sub);
    w.h.insertBefore(t.tabs, w.sub);
    const b = el('div', 'ckx-body'); b.append(f.wrap, t.box); w.body.append(b);
    return {c: w.c, stop: () => { f.stop(); t.stop(); }};
  }
  /* nur die Uhr (analog + digital), ohne Timer */
  function uclockW() {
    const w = card('uclock', 'Uhr'), f = clockFace(false);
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
      if (!isGraph(t)) { w.c.dataset.wid = t; w.c.addEventListener('click', () => widClick(t, w.c)); }
      w.c.style.animationDelay = (0.06 * i) + 's';
      box.append(w.c); live.push(w);
    });
    markClicks();
  }

  /* ---------- Widget-Sets: Umschalter sitzt in der Trennlinie über den Widgets (braucht keinen Platz) ---------- */
  let setSave = 0, wheelT = 0;
  function drawSets() {
    const sp = $('sp-bottom'), L = LOOK.widgets || {}, sets = L.sets || [];
    let bar = $('wsets');
    if (sets.length < 2 && !(sets.length === 1 && L.set !== sets[0].id)) { if (bar) bar.remove(); return; }
    if (!bar) {
      bar = el('div', 'wsets'); bar.id = 'wsets'; sp.append(bar);
      ['pointerdown', 'dblclick'].forEach(t => bar.addEventListener(t, e => { if (e.target !== bar) e.stopPropagation(); }));
    }
    const sig = JSON.stringify([sets.map(s => [s.id, s.name, s.color]), L.set]);
    if (bar.dataset.sig === sig) return;
    bar.dataset.sig = sig; bar.textContent = '';
    sets.forEach(s => {
      const b = el('button', 'wset' + (s.id === L.set ? ' on' : '')); b.type = 'button';
      b.style.setProperty('--sc', hexRgb(s.color)); b.title = s.name + ' – Widgets umschalten (Mausrad auf der Linie blättert)';
      b.append(el('span', '', s.name)); b.onclick = () => pickSet(s.id); bar.append(b);
    });
  }
  function pickSet(id) {
    const L = LOOK.widgets || {}, s = (L.sets || []).find(x => x.id === id);
    if (!s || L.set === id) return;
    L.slots = s.slots.slice(); L.set = id;
    applyLook(LOOK);
    clearTimeout(setSave);
    setSave = setTimeout(() => post('/api/look', LOOK).then(r => { if (r && r.ok && window.lookStored) window.lookStored(LOOK); }), 400);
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
      case 'clock': return a === 'cal' ? (PANES.includes('cal') ? ['cal', 'Kalender in der Seitenleiste öffnen'] : null) : ['clock', 'große Uhr'];
      case 'clocks': case 'aclock': case 'uclock': return ['clock', 'große Uhr'];
      case 'weather': return ['weather', 'großes Wetter mit Stundenverlauf'];
      case 'disks': return a === 'all' ? ['graphs', 'alle Graphen groß'] : ['disks', 'große Laufwerksansicht'];
      case 'agenda': return a === 'big' || !PANES.includes('cal') ? ['agenda', 'große Terminliste'] : ['cal', 'Kalender in der Seitenleiste öffnen'];
      case 'timer': return ['timer', 'großer Timer'];
    }
    return null;
  }
  function widClick(t, card) {
    const a = action(t); if (!a) return;
    if (a[0] === 'cal') switchLeft('cal'); else openBig(a[0], card);
  }
  /* Zeiger + Hinweis passend zur Einstellung (auch nach der Live-Vorschau in den Einstellungen) */
  function markClicks() {
    const set = (c, a) => { if (!c) return; c.classList.toggle('clickable', !!a); c.title = a ? 'Klick = ' + a[1] : ''; };
    document.querySelectorAll('#bottom .card').forEach(c => {
      if (c.dataset.wid) return set(c, action(c.dataset.wid));
      const k = c.dataset.kind; if (!k) return;
      const g = graphAction(k);
      set(c, g === 'none' ? null : [g, g === 'all' ? 'alle Graphen groß' : 'Details (wie im Task-Manager)']);
    });
    set($('clock') && $('clock').parentElement, action('clock'));
    set($('weather'), action('weather'));
  }
  window.markClicks = markClicks;
  const hdrClock = $('clock') && $('clock').parentElement;
  if (hdrClock) hdrClock.addEventListener('click', () => widClick('clock', hdrClock));
  if ($('weather')) $('weather').addEventListener('click', () => widClick('weather', $('weather')));

  const BIG = {}, EDIT = {};
  let big = null, bigCard = null, bigClosing = false, bigKind = null;

  /* ---------- Große Ansichten anpassen (✎ im Kopf): LOOK.big, gespeichert über /api/look (side.rs clean_look) ---------- */
  const BIG_DEF = {
    clock: {analog: true, secs: true, date: true, info: true, progress: true, sun: true, timer: true, world: true, zones: null},
    weather: {stats: true, chart: true, hours: true, days: 7},
    graphs: {show: ['cpu', 'gpu', 'ram', 'net']},
    disks: {hide: []},
    agenda: {days: 60},
  };
  const bigCfg = k => JSON.parse(JSON.stringify(Object.assign({}, BIG_DEF[k], (LOOK.big || {})[k] || {})));
  let edSave = 0;
  /* Option ändern: Ansicht sofort neu aufbauen, kurz danach speichern */
  function setBig(k, patch, redrawEd) {
    LOOK.big = Object.assign({}, LOOK.big || {}, {[k]: Object.assign(bigCfg(k), patch)});
    rebuildBig();
    if (redrawEd) drawEd();
    clearTimeout(edSave);
    edSave = setTimeout(() => post('/api/look', LOOK).then(r => { if (r && r.ok && window.lookStored) window.lookStored(LOOK); }), 400);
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
  const edBtnEl = (row, text, fn, title) => { const b = el('button', 'btn ghost small', text); b.type = 'button'; if (title) b.title = title; b.onclick = fn; row.append(b); return b; };
  const TZS = (() => { try { return Intl.supportedValuesOf('timeZone'); } catch (e) { return ['Europe/Berlin', 'Europe/London', 'America/New_York', 'Asia/Tokyo', 'UTC']; } })();
  const tzName = tz => tz.split('/').pop().replace(/_/g, ' ');
  /* Zeitzonen wie bisher: zweite Zeitzone der Uhr oben + Weltuhr-Widget */
  const zonesDefault = () => {
    const C = LOOK.clock || {};
    return [...(C.tz2 ? [{tz: C.tz2, label: C.tz2Label || ''}] : []), ...((LOOK.widgets || {}).clocks || [])]
      .filter((z, i, a) => z.tz && a.findIndex(x => x.tz === z.tz) === i).map(z => ({tz: z.tz, label: z.label || ''}));
  };

  EDIT.clock = c => {
    const r = edRow('Anzeigen');
    [['analog', 'Analoguhr'], ['secs', 'Sekunden'], ['date', 'Datum'], ['info', 'KW & Tag des Jahres'], ['progress', 'Tagesfortschritt'],
     ['sun', 'Sonnenauf- und -untergang'], ['timer', 'Timer & Stoppuhr'], ['world', 'Weitere Zeitzonen']]
      .forEach(([k, t]) => edChk(r, t, c[k] !== false, v => setBig('clock', {[k]: v}, k === 'world' || k === 'timer')));
    if (c.timer !== false) edTimer();
    if (c.world === false) return;
    const zr = edRow(c.zones ? 'Weitere Zeitzonen' : 'Weitere Zeitzonen (wie Uhr-Einstellung und Weltuhr-Widget)');
    const list = c.zones || zonesDefault();
    const save = redraw => setBig('clock', {zones: list.filter(z => z.tz)}, redraw);
    list.forEach((z, i) => {
      const w = el('div', 'bxe-zone'), s = document.createElement('select');
      TZS.forEach(v => { const o = el('option', '', v.replace(/_/g, ' ')); o.value = v; s.append(o); });
      s.value = z.tz; s.onchange = () => { z.tz = s.value; n.placeholder = tzName(z.tz); save(); };
      const n = document.createElement('input'); n.maxLength = 24; n.value = z.label || ''; n.placeholder = tzName(z.tz);
      n.title = 'Angezeigter Name (leer = Stadt der Zeitzone)';
      n.onchange = () => { z.label = n.value.trim(); save(); };
      const x = el('button', 'ibtn', '✕'); x.type = 'button'; x.title = x.ariaLabel = 'Zeitzone entfernen';
      x.onclick = () => { list.splice(i, 1); save(true); };
      w.append(s, n, x); zr.append(w);
    });
    if (!list.length) zr.append(el('span', 'bxe-note', 'Keine – unten eine hinzufügen.'));
    const act = el('div', 'bxe-act'); zr.append(act);
    edBtnEl(act, '＋ Zeitzone', () => {
      const used = new Set(list.map(z => z.tz));
      const tz = ['Europe/London', 'America/New_York', 'Asia/Tokyo', 'America/Los_Angeles', 'Australia/Sydney', 'Asia/Dubai', 'Asia/Kolkata', 'Asia/Shanghai'].find(z => !used.has(z)) || 'UTC';
      list.push({tz, label: ''}); save(true);
    }).disabled = list.length >= 8;
    if (c.zones) edBtnEl(act, 'Wie Uhr-Einstellung', () => setBig('clock', {zones: null}, true), 'Zeitzonen wieder aus Einstellungen → Uhr & Wetter und dem Weltuhr-Widget übernehmen');
  };
  EDIT.weather = c => {
    const r = edRow('Anzeigen');
    [['stats', 'Werte (gefühlt, Wind, …)'], ['chart', 'Temperaturkurve 24 h'], ['hours', 'Stundenleiste']].forEach(([k, t]) => edChk(r, t, c[k] !== false, v => setBig('weather', {[k]: v})));
    edSel(r, 'Vorhersage', [[0, 'keine'], [3, '3 Tage'], [5, '5 Tage'], [7, '7 Tage']], c.days, v => setBig('weather', {days: +v}));
  };
  EDIT.graphs = c => {
    const r = edRow('Graphen');
    ['cpu', 'gpu', 'ram', 'net'].forEach(k => edChk(r, gTitle(k), c.show.includes(k), (v, i) => {
      const s = bigCfg('graphs').show.filter(x => x !== k); if (v) s.push(k);
      if (!s.length) { i.checked = true; return; }                       // mindestens einer
      setBig('graphs', {show: ['cpu', 'gpu', 'ram', 'net'].filter(x => s.includes(x))});
    }));
  };
  EDIT.disks = c => {
    const r = edRow('Laufwerke'), wait = el('span', 'bxe-note', 'wird geladen …'); r.append(wait);
    fetch('/api/system/sys').then(x => x.json()).then(d => {
      wait.remove();
      (d.disks || []).forEach(x => edChk(r, x.root + ' ' + (x.label || ''), !c.hide.includes(x.root), v => {
        const h = bigCfg('disks').hide.filter(y => y !== x.root); if (!v) h.push(x.root); setBig('disks', {hide: h});
      }));
    }).catch(() => { wait.textContent = 'Laufwerke nicht lesbar.'; });
  };
  /* Timer-Signal und -Verhalten (gilt für alle Timer-Anzeigen, liegt im gemeinsamen Zustand T) */
  function edTimer() {
    const r = edRow('Timer-Signal'), O = T.opt, sv = () => saveT();
    edSel(r, 'Ton', Object.entries(SOUNDS), O.sound, v => { O.sound = v; sv(); playSound(v); });
    const vl = el('label', 'bxe-sel'), vr = document.createElement('input'); vr.type = 'range'; vr.min = 0; vr.max = 1; vr.step = .05; vr.value = O.vol;
    vr.onchange = () => { O.vol = +vr.value; sv(); playSound(); };
    vl.append(el('span', '', 'Lautstärke'), vr); r.append(vl);
    edBtnEl(r, '▶ Probe', () => playSound(), 'Ton anhören');
    const b = edRow('Verhalten');
    edChk(b, 'Alarm wiederholen, bis gestoppt (max. 2 Min)', O.loop, v => { O.loop = v; sv(); });
    edChk(b, 'Automatisch neu starten (Intervall)', O.repeat, v => { O.repeat = v; sv(); });
    edChk(b, 'Taskleiste blinkt beim Ablauf', O.flash, v => { O.flash = v; sv(); });
  }
  EDIT.timer = () => edTimer();
  EDIT.agenda = c => {
    edSel(edRow('Zeitraum'), 'Termine der nächsten', [[7, '7 Tage'], [14, '14 Tage'], [30, '30 Tage'], [60, '60 Tage'], [90, '90 Tage']], c.days, v => setBig('agenda', {days: +v}));
  };
  function openBig(kind, card) {
    if (bxOpen || bigClosing || !BIG[kind]) return;
    const box = $('bx-box'), body = $('bx-body');
    bxOpen = true; bigCard = card;
    box.className = 'pbox bxbox bxk-' + kind;
    $('bx-title').textContent = ''; $('bx-sub').textContent = ''; $('bx-big').textContent = ''; body.textContent = '';
    bigKind = kind; edOpen(false); $('bx-edit').hidden = !EDIT[kind];
    $('bx').hidden = false;
    big = BIG[kind](body, MH) || {};
    M.zoomFrom(box, card.getBoundingClientRect());      // wächst aus der angeklickten Karte (motion.js)
    M.fade($('bx'));
    reportHole();
    $('bx-close').focus({preventScroll: true});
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
  window.bigRender = (k, body, H) => BIG[k] ? BIG[k](body, H) : null;

  /* ---------- Musik groß (Klick aufs Cover im Player oben): Cover, Titel, Position, Knöpfe, Lautstärke, mitlaufende Lyrics ---------- */
  BIG.media = (body, H) => {
    H.head('Musik', '', 'var(--cover)');
    const w = el('div', 'bm'), bg = el('div', 'bm-bg'), left = el('div', 'bm-left');
    const cv = el('div', 'bm-cover'), img = el('img'); img.alt = ''; cv.append(el('div', 'cover-ph', '♪'), img);
    const ti = el('b', 'bm-ti'), ar = el('span', 'bm-ar'), tt = el('div', 'bm-tt'); tt.append(ti, ar);
    const seek = el('div', 'bm-seek'), track = el('div', 'vbar-t'), fill = el('i'), knob = el('b'); track.append(fill, knob); seek.append(track);
    seek.tabIndex = 0; seek.setAttribute('role', 'slider'); seek.setAttribute('aria-label', 'Position');
    const times = el('div', 'bm-times'), pos = el('span'), dur = el('span'); times.append(pos, dur);
    const ctl = el('div', 'controls bm-ctl');
    document.querySelectorAll('.card .controls [data-media]').forEach(src => { const b = src.cloneNode(true); b.removeAttribute('data-media'); b.onclick = () => src.click(); ctl.append(b); });
    // Lautstärke wie unter dem Wetter (gleicher Zustand, window.VOL)
    const vol = el('div', 'bm-vol'), mute = $('vol-mute').cloneNode(true), vbar = el('div', 'vbar'), vt = el('div', 'vbar-t'), vn = el('span', 'vol-pv');
    mute.removeAttribute('id'); vt.append(el('i'), el('b')); vbar.append(vt); vbar.tabIndex = 0; vbar.setAttribute('role', 'slider'); vbar.setAttribute('aria-label', 'Lautstärke');
    mute.onclick = () => volMute(); volBar(vbar); vol.append(mute, vbar, vn);
    const lyr = el('div', 'bm-lyr'), lyIn = el('div', 'bm-lyin'); lyr.append(lyIn);
    // untereinander: Cover, Titel, Position, Knöpfe, Lautstärke – Lyrics (2–3 Zeilen) nur, wenn es welche gibt
    left.append(cv, tt, seek, times, ctl, vol, lyr); w.append(bg, left); body.append(w);

    const volUpd = () => {
      const V = window.VOL || {}; vol.hidden = V.vol == null; if (V.vol == null) return;
      vbar.style.setProperty('--v', V.vol + '%'); vbar.classList.toggle('muted', !!V.mute); vn.textContent = V.vol;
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
    const upd = () => {
      const c = $('cover'), src = c.classList.contains('on') ? c.getAttribute('src') : null;
      if (img.getAttribute('src') !== src) {
        if (src) img.src = src; else img.removeAttribute('src');
        bg.style.backgroundImage = src ? 'url("' + src + '")' : 'none';
      }
      img.classList.toggle('on', !!src);
      ti.textContent = $('song-title').textContent; ar.textContent = $('song-artist').textContent;
      H.big.textContent = '';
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
      stop() { clearInterval(id); volViews.delete(volUpd); },
    };
  };
  { const cw = document.querySelector('.player .cover-wrap');
    if (cw) { cw.classList.add('bm-open'); cw.title = 'Musik groß anzeigen'; cw.tabIndex = 0; cw.setAttribute('role', 'button');
      cw.addEventListener('click', () => openBig('media', cw));
      cw.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openBig('media', cw); } }); } }

  /* ---------- Alle Graphen groß (Klick auf einen = dessen Details) ---------- */
  BIG.graphs = (body, H) => {
    H.head('Leistung', 'Klick auf einen Graphen = Details wie im Task-Manager', '0 210 255');
    const grid = el('div', 'bx-graphs'), tiles = [], show = bigCfg('graphs').show, n = show.length;
    grid.style.gridTemplateColumns = 'repeat(' + (n === 4 ? 2 : n) + ',minmax(0,1fr))'; grid.style.gridTemplateRows = n === 4 ? '1fr 1fr' : '1fr';
    show.forEach(k => {
      const src = graphs[k], t = el('div', 'bx-g'); t.style.setProperty('--c', GCOL[k]); t.tabIndex = 0; t.setAttribute('role', 'button');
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
        gpu: (d.gpu == null ? 'n/a' : Math.round(d.gpu) + ' %') + (d.gpu_vram ? '  ·  ' + d.gpu_vram[0] + ' / ' + d.gpu_vram[1] + ' GB' : '') + (d.gpu_temp == null ? '' : '  ·  ' + Math.round(d.gpu_temp) + ' °C'),
        ram: d.ram_used + ' / ' + d.ram_total + ' GB',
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
  const partsIn = (tz, d) => {
    const o = {hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'};
    if (tz) o.timeZone = tz;
    let p; try { p = new Intl.DateTimeFormat('de-DE', o).formatToParts(d); } catch (e) { delete o.timeZone; p = new Intl.DateTimeFormat('de-DE', o).formatToParts(d); }
    const g = k => (p.find(x => x.type === k) || {}).value || '';
    return {h: +g('hour'), m: +g('minute'), s: +g('second'), wd: g('weekday'), day: +g('day'), month: g('month'), year: +g('year')};
  };
  const isoWeek = (y, mo, d) => { const t = new Date(Date.UTC(y, mo, d)), n = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - n);
    return Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7); };
  BIG.clock = (body, H) => {
    const C = LOOK.clock || {}, tz = C.tz || '', B = bigCfg('clock');
    if (H.board) B.timer = false;                         // im Widget-Feld gibt es dafür ein eigenes Widget
    H.head('Uhr', tz ? tz.replace(/_/g, ' ') : Intl.DateTimeFormat().resolvedOptions().timeZone.replace(/_/g, ' '), 'var(--accent)');
    const wrap = el('div', 'bx-clock'), an = analog(), dig = el('div', 'bx-dig');
    const hm = el('span', 'bx-hm'), sec = el('span', 'bx-s'), ap = el('span', 'bx-ap');
    const t = el('div', 'bx-time'); t.append(hm, sec, ap);
    const date = el('div', 'bx-date'), info = el('div', 'bx-info'), bar = el('div', 'bx-day'), bi = el('i'); bar.append(bi);
    const tst = el('span', 'ckp-st'), tb = timerBox(dig, tst, {full: true}), th = el('div', 'bx-tmh'); th.append(tb.tabs, tst);
    dig.append(t);
    if (B.date) dig.append(date);
    if (B.info || B.sun) dig.append(info);
    if (B.progress) dig.append(bar);
    if (B.timer) dig.append(th, tb.box);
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
      date.textContent = p.wd + ', ' + p.day + '. ' + p.month + ' ' + p.year;
      const monthIdx = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'].indexOf(p.month);
      const doy = Math.round((Date.UTC(p.year, monthIdx, p.day) - Date.UTC(p.year, 0, 1)) / 864e5) + 1;
      const leap = (p.year % 4 === 0 && p.year % 100 !== 0) || p.year % 400 === 0;
      const frac = (p.h * 3600 + p.m * 60 + p.s) / 86400;
      info.textContent = [B.info ? 'KW ' + isoWeek(p.year, monthIdx, p.day) + '  ·  Tag ' + doy + ' von ' + (leap ? 366 : 365) + '  ·  ' + Math.round(frac * 100) + ' % des Tages vorbei' : '',
        B.sun && sun ? '☀ ' + hhmm(sun.sunrise) + '  ☾ ' + hhmm(sun.sunset) : ''].filter(Boolean).join('  ·  ');
      bi.style.width = (frac * 100).toFixed(2) + '%';
      H.big.textContent = '';
      zs.forEach(x => {
        const q = partsIn(x.z.tz, now), qh = h12 ? (q.h % 12 || 12) : q.h;
        x.v.textContent = String(qh).padStart(2, '0') + ':' + String(q.m).padStart(2, '0') + (h12 ? (q.h < 12 ? ' AM' : ' PM') : '');
        const later = q.year > p.year || (q.year === p.year && (q.month !== p.month ? q.day < p.day : q.day > p.day));   // Monatswechsel: kleinerer Tag = später
        x.d.textContent = q.wd + (q.h >= 6 && q.h < 20 ? ' · ☀ Tag' : ' · ☾ Nacht') + (q.day !== p.day ? (later ? ' · morgen' : ' · gestern') : '');
      });
    };
    tick(); const id = setInterval(tick, 250);
    return {stop: () => { clearInterval(id); tb.stop(); }};
  };

  /* ---------- Großes Wetter: jetzt, 24 Stunden als Kurve, 7 Tage ---------- */
  BIG.weather = (body, H) => {
    H.head('Wetter', 'wird geladen …', '250 204 21');
    const B = bigCfg('weather');
    let ro = null, alive = true;
    (async () => {
      let d; try { d = wxFresh((await (await fetch('/api/weather')).json()).weather); } catch (e) { d = null; }
      if (!alive) return;
      if (!d || !d.days) { body.append(el('p', 'wid-empty', 'Keine Wetterdaten (offline?).')); return; }
      const u = '°' + (d.unit || 'C'), r = v => v == null ? '–' : Math.round(v), hhmm = s => s ? String(s).slice(11, 16) : '–';
      H.head('Wetter · ' + (d.city || ''), d.stale ? 'Open-Meteo · offline' + wxStand(d, ', ') : 'Open-Meteo · stündlich aktualisiert', '250 204 21');
      H.big.textContent = d.icon + ' ' + r(d.temp) + u;
      const t0 = d.days[0] || {};
      const st = el('div', 'p-stats');
      [['Gefühlt', r(d.feels) + u], ['Heute', r(t0.max) + u + ' / ' + r(t0.min) + u], ['Wind', r(d.wind) + ' km/h'], ['Luftfeuchte', r(d.humidity) + ' %'],
       ['Regenrisiko heute', t0.rain == null ? '–' : r(t0.rain) + ' %'], ['Sonne', '☀ ' + hhmm(t0.sunrise) + '  ☾ ' + hhmm(t0.sunset)]]
        .forEach(([k, v]) => { const s = el('div', 'p-stat'); s.append(el('div', 'k', k), el('div', 'v', v)); st.append(s); });
      if (B.stats) body.append(st);
      const hours = d.hours || [];
      if (hours.length > 1 && (B.chart || B.hours)) {
        const ch = el('div', 'bx-wchart'), cv = document.createElement('canvas'); ch.append(cv);
        const strip = el('div', 'bx-hours');
        hours.forEach((h, i) => { if (i % 2) return;
          const c = el('div', 'bx-h'); c.append(el('span', 'tm', String(h.time).slice(11, 16)), el('span', 'ic', h.icon), el('b', '', r(h.temp) + '°'), el('em', '', h.rain ? '💧' + r(h.rain) + ' %' : ''));
          strip.append(c); });
        body.append(el('h4', 'bx-h4', 'Nächste 24 Stunden'));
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
        const dt = new Date(x.date + 'T12:00'), c = el('div', 'bx-dd');
        c.append(el('span', 'wd', i === 0 ? 'Heute' : i === 1 ? 'Morgen' : WD[dt.getDay()] + ', ' + dt.getDate() + '.' + (dt.getMonth() + 1) + '.'), el('span', 'ic', x.icon),
          el('b', '', r(x.max) + '°'), el('small', '', r(x.min) + '°'), el('em', '', x.rain == null ? '' : '💧 ' + r(x.rain) + ' %'),
          el('small', 'sun', '☀ ' + hhmm(x.sunrise) + ' · ☾ ' + hhmm(x.sunset)));
        days.append(c);
      });
      if (B.days) body.append(el('h4', 'bx-h4', 'Die nächsten Tage'), days);
      if (!body.children.length) body.append(el('p', 'wid-empty', 'Alles ausgeblendet – über ✎ wieder einschalten.'));
    })();
    return {stop: () => { alive = false; if (ro) ro.disconnect(); }};
  };

  /* ---------- Laufwerke groß ---------- */
  BIG.disks = (body, H) => {
    H.head('Speicherplatz', '', '56 189 248');
    const load = async () => {
      let d; try { d = await (await fetch('/api/system/sys')).json(); } catch (e) { return; }
      H.sub.textContent = 'PC an seit ' + fmtUp(d.uptime || 0);
      const hide = bigCfg('disks').hide, list = (d.disks || []).filter(x => !hide.includes(x.root)), tot = list.reduce((a, x) => a + x.total, 0), free = list.reduce((a, x) => a + x.free, 0);
      H.big.textContent = tot ? fmtSize(free) + ' frei' : '';
      body.textContent = '';
      const g = el('div', 'bx-disks');
      list.forEach(x => {
        const used = x.total - x.free, f = clampN(used / x.total, 0, 1), c = el('div', 'bx-dk' + (f > .9 ? ' full' : ''));
        const top = el('div', 'bx-dk-t'); top.append(el('b', '', x.root), el('span', '', x.label || 'Laufwerk'), el('em', '', Math.round(f * 100) + ' %'));
        const bar = el('div', 'dk-bar'), i = el('i'); i.style.width = (f * 100).toFixed(1) + '%'; bar.append(i);
        const kv = el('div', 'bx-dk-kv');
        [['Belegt', fmtSize(used)], ['Frei', fmtSize(x.free)], ['Gesamt', fmtSize(x.total)]].forEach(([k, v]) => kv.append(el('span', '', k), el('b', '', v)));
        c.append(top, bar, kv); g.append(c);
      });
      if (!list.length) g.append(el('p', 'wid-empty', hide.length ? 'Alle Laufwerke ausgeblendet – über ✎ wieder einschalten.' : 'Keine Laufwerke gefunden.'));
      body.append(g);
    };
    load(); const id = setInterval(load, 30000);
    return {stop: () => clearInterval(id)};
  };

  /* ---------- Termine groß (60 Tage) ---------- */
  BIG.agenda = (body, H) => {
    const days = bigCfg('agenda').days;
    H.head('Nächste Termine', 'die nächsten ' + days + ' Tage', '232 121 249');
    const fmtT = d => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    const load = async () => {
      let list = []; try { list = window.calUpcoming ? await window.calUpcoming(days, 100) : []; } catch (e) { list = []; }
      if (!alive) return;
      body.textContent = '';
      H.big.textContent = list.length ? list.length + (list.length === 100 ? '+' : '') + (list.length === 1 ? ' Termin' : ' Termine') : '';
      if (!list.length) { body.append(el('p', 'wid-empty', 'Keine Termine in den nächsten ' + days + ' Tagen.')); return; }
      const g = el('div', 'bx-agenda'); let last = '', grp = null;
      list.forEach(e => {
        const d = new Date(e.start), t = new Date(); t.setHours(0, 0, 0, 0); const x = new Date(d); x.setHours(0, 0, 0, 0);
        const n = Math.round((x - t) / 864e5);
        const lbl = (n === 0 ? 'Heute · ' : n === 1 ? 'Morgen · ' : '') + d.toLocaleDateString('de-DE', {weekday: 'long', day: 'numeric', month: 'long'});
        if (lbl !== last) { grp = el('div', 'bx-ag-day'); grp.append(el('div', 'ag-h', lbl)); g.append(grp); last = lbl; }
        const r = el('div', 'ag-ev'), bar = el('i'); bar.style.background = e.color || 'rgb(var(--c))';
        const end = e.end ? new Date(e.end) : null;
        r.append(bar, el('span', 'ag-t', e.all ? 'ganztägig' : fmtT(d) + (end && end > d ? ' – ' + fmtT(end) : '')), el('b', '', e.title || '(ohne Titel)'));
        if (e.src && e.src !== 'local') r.append(el('small', 'ag-src', e.src));
        grp.append(r);
      });
      body.append(g);
      if (PANES.includes('cal')) { const b = el('button', 'btn ghost small', 'Kalender in der Seitenleiste öffnen'); b.type = 'button';
        b.onclick = () => { closeBig(); switchLeft('cal'); }; body.append(b); }
    };
    let alive = true;
    load();
    return {stop: () => { alive = false; }};
  };

  /* ---------- Timer groß (gleicher Zustand wie das Widget) ---------- */
  BIG.timer = (body, H) => {
    H.head('Timer, Stoppuhr & Wecker', 'läuft im Hintergrund weiter – auch nach einem Neustart des Dashboards', 'var(--accent)');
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
  return sep + 'Stand ' + (today ? '' : a.toLocaleDateString('de-DE', { day: 'numeric', month: 'numeric' }) + ' ') + a.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
}
