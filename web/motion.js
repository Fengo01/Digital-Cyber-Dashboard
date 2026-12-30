'use strict';
/* =====================================================================
   BEWEGUNG – zentrale Animationen (Werte aus theme.css)
   ---------------------------------------------------------------------
   window.M
     M.play(el, keyframes, opts)  Web-Animation mit Theme-Dauer/-Kurve; aus, wenn Animationen abgeschaltet sind
     M.enter(el) / M.swap(el, dir) / M.pop(el) / M.fade(el)   fertige Bewegungen
     M.slide(el, dir, change)     Inhaltswechsel mit seitlichem Aus- und Eingang (Reiter, Modi)
     M.zoomFrom(box, rect) / M.zoomTo(box, rect)              Dialog wächst aus einer Karte / schrumpft zurück
     M.leave(el, fn) / M.stay(el) weich schließen, dann fn / Schließen abbrechen
     M.alarm(el) / M.ok(svg) / M.digit(el, text)               Fehler / Erfolg / neue Zahl
     M.lauf(el, text)             Text setzen; zu langer Text läuft hin und her
     M.hang(el)                   Anführungszeichen am Anfang hängen heraus
     M.done(anim, fn)             fn nach dem Ende (sofort, wenn keine Animation lief)
     M.dur('med'), M.ease('out')  Werte aus theme.css (--m-*, --ease-*)
   Automatisch (ohne dass ein Baustein etwas tun muss):
     • ein Element, dessen `hidden` wegfällt, blendet weich ein
     • neu eingefügte Elemente (z. B. eine neue Zeile in einer Liste) blenden ein –
       ein Neuaufbau mit gleichen Elementen (Aktualisierung) bleibt dagegen ruhig
     • Ausnahmen: Elemente mit eigener CSS-Animation, feste Ebenen (Dialoge),
       Flächen mit angedockten Apps (.hole – deren Lage darf sich nie bewegen)
       und alles in [data-nomotion]
   ===================================================================== */
(() => {
  const root = document.documentElement;
  const tok = n => getComputedStyle(root).getPropertyValue(n).trim();
  const ms = v => !v ? 0 : v.endsWith('ms') ? parseFloat(v) : parseFloat(v) * 1000;
  const rm = matchMedia('(prefers-reduced-motion: reduce)');
  const off = () => rm.matches || document.body.classList.contains('no-motion');
  // Tempo (Darstellung → Animationstempo): 1 = normal, 2 = doppelt so schnell, 0.5 = halb so schnell
  let K = 1;
  const M = {
    get off() { return off(); },
    get speed() { return K; },
    dur: n => (ms(tok('--m-' + n)) || 280) / K,
    ease: n => tok('--ease-' + n) || 'ease',
    play(el, frames, o) {
      if (!el || !el.animate) return null;
      o = Object.assign({duration: M.dur('med'), easing: M.ease('out')}, o || {});
      if (off()) o.duration = 0;
      try { return el.animate(frames, o); } catch (e) { return null; }
    },
    /* nutzt die eigenen CSS-Eigenschaften `translate`/`scale`: ein vorhandenes `transform` des Elements bleibt unberührt */
    enter: (el, o) => M.play(el, [{opacity: 0, translate: '0 ' + (tok('--m-rise') || '6px'), scale: '.985', offset: 0}], Object.assign({duration: M.dur('enter')}, o)),
    swap: (el, dir, o) => M.play(el, [{opacity: 0, translate: dir ? (dir * 14) + 'px 0' : '0 5px', offset: 0}], Object.assign({duration: M.dur('med')}, o)),
    pop: (el, o) => M.play(el, [{opacity: 0, translate: '0 18px', offset: 0}], Object.assign({duration: M.dur('enter')}, o)),
    fade: (el, o) => M.play(el, [{opacity: 0, offset: 0}], Object.assign({duration: M.dur('med'), easing: 'ease'}, o)),
    /* Dialog-Box wächst aus dem Rechteck `r` (z. B. der angeklickten Karte) */
    zoomFrom(box, r) {
      const b = box.getBoundingClientRect();
      if (!r || !r.width || !r.height) return M.pop(box);
      return M.play(box, [
        {transform: `translate(${r.left + r.width / 2 - (b.left + b.width / 2)}px,${r.top + r.height / 2 - (b.top + b.height / 2)}px) scale(${r.width / b.width},${r.height / b.height})`, opacity: .35},
        {transform: 'none', opacity: 1}], {duration: M.dur('slow') * .8, easing: M.ease('out')});
    },
    zoomTo(box, r) {
      const b = box.getBoundingClientRect();
      const to = r && r.width ? `translate(${r.left + r.width / 2 - (b.left + b.width / 2)}px,${r.top + r.height / 2 - (b.top + b.height / 2)}px) scale(${r.width / b.width},${r.height / b.height})` : 'scale(.92)';
      return M.play(box, [{transform: 'none', opacity: 1}, {transform: to, opacity: 0}], {duration: M.dur('exit') * 1.1, easing: M.ease('in')});
    },
  };
  /* Weich ausblenden, danach fn (z. B. hidden setzen). M.stay(el) bricht das ab, wenn das Element vorher wieder aufgeht. */
  M.leave = (el, fn) => {
    if (el._leave) return;
    if (off() || !el.getClientRects().length) { fn(); return; }
    el.style.pointerEvents = 'none';
    // Fenster: der abgedunkelte Hintergrund blendet nur aus, der Kasten darin sinkt dabei ab
    const win = el.matches('.pmodal,.setmodal') ? el.firstElementChild : null, o = {duration: M.dur('exit') * .8, easing: M.ease('in'), fill: 'forwards'};
    if (win) M.play(win, [{translate: '0 0'}, {translate: '0 14px'}], Object.assign({}, o, {fill: 'none'}));
    const a = el._leave = M.play(el, [{opacity: 1, scale: '1'}, {opacity: 0, scale: win || el.dataset.flat !== undefined ? '1' : '.985'}], o);
    const end = () => { if (el._leave !== a) return; el._leave = null; el.style.pointerEvents = ''; fn(); if (a) a.cancel(); };
    if (a) a.onfinish = end; else end();
  };
  M.stay = el => { const a = el._leave; if (!a) return; el._leave = null; el.style.pointerEvents = ''; a.cancel(); };
  /* Inhaltswechsel wie bei den Web-Apps und der Seitenleiste: der alte Inhalt gleitet zur einen Seite hinaus,
     `change()` tauscht ihn aus, der neue gleitet von der anderen Seite herein. dir = 1 (nach rechts weiter) / -1.
     Ein schneller zweiter Wechsel beendet den ersten sofort (dessen change() läuft trotzdem). */
  M.slide = (el, dir, change) => {
    if (el._slOut) { const a = el._slOut, c = el._slChange; el._slOut = el._slChange = null; a.onfinish = null; a.cancel(); c(); }
    if (off() || !el.isConnected || !el.getClientRects().length) { change(); return; }
    const d = 26 * (dir || 1);
    el.dataset.sliding = '1';                                // Kinder nicht zusätzlich einblenden (siehe skip)
    const out = el.animate([{opacity: 1, translate: '0 0'}, {opacity: 0, translate: (-d) + 'px 0'}], {duration: M.dur('exit') * .8, easing: M.ease('in'), fill: 'forwards'});
    el._slOut = out; el._slChange = change;
    out.onfinish = () => {
      el._slOut = el._slChange = null; change(); out.cancel();
      M.done(M.play(el, [{opacity: 0, translate: d + 'px 0', offset: 0}], {duration: M.dur('enter')}), () => { if (!el._slOut) delete el.dataset.sliding; });
    };
  };
  /* Fehler: ein roter Rahmen löst sich zweimal vom Element */
  M.alarm = el => { const c = tok('--bad'), f = (offset, w, o, col) => ({offset, outline: `${w}px solid ${col}`, outlineOffset: o + 'px'});
    return M.play(el, [f(0, 2, 0, c), f(.45, 2, 7, 'transparent'), f(.5, 2, 0, c), f(1, 2, 7, 'transparent')], {duration: M.dur('slow') * 2, easing: 'linear'}); };
  /* Erfolg: ein Ring in der Akzentfarbe läuft vom Zeichen weg */
  M.ok = svg => svg && M.play(svg, [{borderRadius: '50%', boxShadow: `0 0 0 0 rgb(${tok('--cover')}/.55)`}, {borderRadius: '50%', boxShadow: `0 0 0 11px rgb(${tok('--cover')}/0)`}], {duration: M.dur('slow') * 1.4});
  /* Zahl hat sich geändert: Text setzen, die neue Zahl leuchtet kurz in der Akzentfarbe auf (beim ersten Setzen ruhig) */
  M.digit = (el, text) => { const old = el.textContent; if (old === text) return; el.textContent = text; if (/\d/.test(old)) M.play(el, [{color: `rgb(${tok('--cover')})`, offset: 0}], {duration: M.dur('slow') * 2, easing: 'ease-in'}); };
  /* Laufschrift: Passt der Text nicht in eine Zeile, gleitet er langsam bis zum Ende und zurück, mit Pause an beiden Enden.
     Ohne Animationen wird er mit … gekürzt, der ganze Text steht dann im Hinweis beim Darüberfahren. */
  const runFit = el => {
    const s = el.firstElementChild, cs = getComputedStyle(el); if (!s) return;
    const d = off() ? 0 : Math.ceil(s.offsetWidth - el.clientWidth + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight));
    if (el._runD === d) return;
    if (el._run) { el._run.cancel(); el._run = null; }
    el._runD = d; el.classList.toggle('lauf-an', d > 1);
    if (d <= 1) return;
    const t = d / 30 * 1000, ruhe = 2000, ges = 2 * (t + ruhe), x = -d + 'px 0';
    el._run = s.animate([{translate: '0 0', offset: 0}, {translate: '0 0', offset: ruhe / ges}, {translate: x, offset: (ruhe + t) / ges}, {translate: x, offset: (2 * ruhe + t) / ges}, {translate: '0 0', offset: 1}], {duration: ges, iterations: Infinity});
  };
  const runRo = new ResizeObserver(l => l.forEach(e => runFit(e.target.classList.contains('lauf') ? e.target : e.target.parentElement)));
  M.lauf = (el, text) => {
    let s = el.firstElementChild;
    if (!s) { s = document.createElement('span'); s.dataset.nomotion = ''; s.textContent = el.textContent; el.textContent = ''; el.append(s); el.classList.add('lauf'); runRo.observe(el); runRo.observe(s); }
    if (s.textContent === text && el._runD !== undefined) return;
    s.textContent = text; el.title = text; el._runD = undefined; runFit(el);
  };
  M.laufNeu = () => document.querySelectorAll('.lauf').forEach(runFit);
  /* Beginnt der Text mit einem Anführungszeichen, hängt es links heraus und die Buchstaben stehen in einer Flucht */
  const HANG = /^[„“”"»«‚‘]/; let hangCx = null;
  M.hang = el => {
    const t = el.textContent, on = HANG.test(t); el.classList.toggle('hang', on);
    if (on) { hangCx = hangCx || document.createElement('canvas').getContext('2d'); const s = getComputedStyle(el); hangCx.font = `${s.fontWeight} ${s.fontSize} ${s.fontFamily}`; el.style.setProperty('--hang', hangCx.measureText(t[0]).width + 'px'); }
    return el;
  };
  /* Tempo für ALLE Animationen: Skript-Animationen über M.dur, CSS-Übergänge und -Animationen (auch die fest in
     app.css stehenden) über ihre Abspielrate. Endlose Animationen (Hintergrund, Ladeanzeigen) bleiben, wie sie sind. */
  const rate = el => {
    if (K === 1 && !el._mRate) return;
    el._mRate = 1;
    for (const a of el.getAnimations()) {
      if (a.playbackRate === K || !(a instanceof CSSTransition || a instanceof CSSAnimation)) continue;
      if (a instanceof CSSAnimation && a.effect && a.effect.getTiming().iterations === Infinity) continue;
      a.playbackRate = K;
    }
  };
  document.addEventListener('transitionrun', e => rate(e.target), true);
  document.addEventListener('animationstart', e => rate(e.target), true);
  M.setSpeed = k => { K = Math.min(3, Math.max(.25, +k || 1)); root.style.setProperty('--m-k', K); };
  /* fn nach dem Ende der Animation (auch wenn keine lief) */
  M.done = (a, fn) => { if (a) a.onfinish = a.oncancel = () => fn(); else fn(); };
  window.M = M;

  /* ---------- automatisch ---------- */
  const t0 = performance.now();
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'CANVAS', 'OPTION', 'BR', 'svg', 'line', 'circle', 'path', 'g', 'TEMPLATE', 'LINK']);
  function skip(el) {
    if (off() || performance.now() - t0 < 1500) return true;                // Start: Karten haben ihre eigene Einblendung
    if (!(el instanceof HTMLElement) || SKIP_TAGS.has(el.tagName) || !el.isConnected || el.classList.contains('m-ind')) return true;
    if (el.closest('[data-nomotion],[data-sliding]') || el.classList.contains('hole') || el.querySelector('.hole')) return true;
    if (!el.getClientRects().length) return true;                           // nicht sichtbar
    const cs = getComputedStyle(el);
    if (cs.position === 'fixed' || (cs.animationName && cs.animationName !== 'none')) return true;
    if (el.getAnimations().length) return true;
    return false;
  }

  /* ---------- Umschalt-Gruppen: gleitender Markierer wie bei Seitenleiste, Apps und Gruppen ----------
     [Behälter, aktives Element]. Neue Gruppen hier eintragen – Aussehen des Markierers in theme.css (.X>.m-ind). */
  const SEGS = [
    ['.tm-tabs', ':scope>button.on'], ['.tm-unit', ':scope>button.on'], ['.setnav', ':scope>button.on'],
    ['.profbar', '.gchip.on'], ['#set-view', '.gchip.on'], ['.lay-presets', ':scope>.lay-pre.on'],
    ['.colicons', ':scope>button.on'], ['.td-drawer', '.td-li.on'],
  ];
  const SEG_ANY = SEGS.map(s => s[0]).join(',');
  const segItem = c => { const s = SEGS.find(([sel]) => c.matches(sel)); return s ? c.querySelector(s[1]) : null; };
  const segQ = new Set(); let segRaf = 0;
  const queueSeg = c => { segQ.add(c); if (!segRaf) segRaf = requestAnimationFrame(() => { segRaf = 0; const l = [...segQ]; segQ.clear(); l.forEach(placeSeg); }); };
  const segRO = new ResizeObserver(es => es.forEach(e => queueSeg(e.target)));
  function placeSeg(c) {
    if (!c.isConnected) return;
    let ind = c._mInd;
    if (!ind || ind.parentNode !== c) {
      ind = document.createElement('span'); ind.className = 'm-ind'; ind.setAttribute('aria-hidden', 'true');
      c.prepend(ind); c._mInd = ind; ind._from = c._mLast;                  // nach einem Neuaufbau von der alten Stelle aus gleiten
      if (!c.classList.contains('m-seg')) {
        c.classList.add('m-seg');
        if (getComputedStyle(c).position === 'static') c.style.position = 'relative';
        segRO.observe(c);
      }
    }
    const it = segItem(c);
    if (!it || !it.getClientRects().length || !c.getClientRects().length) { ind.style.opacity = 0; ind._shown = false; return; }
    // Layout-Koordinaten (offset*), NICHT getBoundingClientRect: die sind während Zoom-/Gleit-Animationen verzerrt
    let x = 0, y = 0, e = it;
    while (e && e !== c) { x += e.offsetLeft; y += e.offsetTop; e = e.offsetParent; }
    if (e !== c) return;
    const p = {x, y, w: it.offsetWidth, h: it.offsetHeight};
    ['--g', '--c', '--b'].forEach(v => { const x = it.style.getPropertyValue(v); x ? ind.style.setProperty(v, x) : ind.style.removeProperty(v); });
    ind.style.borderRadius = getComputedStyle(it).borderRadius;
    const put = q => { ind.style.transform = `translate(${q.x}px,${q.y}px)`; ind.style.width = q.w + 'px'; ind.style.height = q.h + 'px'; };
    if (!ind._shown) {                                                       // erstes Zeigen: sofort an Ort und Stelle
      ind.style.transition = 'none'; put(ind._from || p); ind.style.opacity = 1; void ind.offsetWidth; ind.style.transition = '';
      ind._shown = true; ind._from = null;
    }
    put(p); c._mLast = p;
  }
  M.refreshSegs = () => document.querySelectorAll(SEG_ANY).forEach(queueSeg);

  /* ---------- kleiner „Tick“, wenn ein Knopf/Chip eingeschaltet wird (Klasse .on kommt dazu) ---------- */
  const TICK = 'button,label,[role=button],.mchip,.gchip';
  const hasOn = v => (' ' + (v || '') + ' ').includes(' on ');
  function tick(e) {
    if (off() || performance.now() - t0 < 1500 || !e.matches(TICK) || e.closest('.m-seg') || e.offsetWidth > 240 || e.getAnimations().length) return;
    M.play(e, [{scale: '1'}, {scale: '1.12', offset: .4}, {scale: '1'}], {duration: M.dur('slow'), easing: 'ease-out'});
  }

  /* ---------- Schieberegler: gefüllter Teil links vom Griff (--p, siehe theme.css) ---------- */
  const fillRange = r => { const lo = +r.min || 0, hi = r.max === '' ? 100 : +r.max; r.style.setProperty('--p', clampP((+r.value - lo) / ((hi - lo) || 1) * 100) + '%'); };
  const clampP = v => Math.max(0, Math.min(100, v || 0));
  document.addEventListener('input', e => { if (e.target && e.target.type === 'range') fillRange(e.target); }, true);
  setInterval(() => { if (!document.hidden) document.querySelectorAll('input[type=range]').forEach(fillRange); }, 400);   // auch per Code gesetzte Werte

  const sig = e => e.tagName + '.' + e.className;
  const mo = new MutationObserver(recs => {
    const added = new Map();                                               // Elternelement -> {add:[], rem:Map(sig->n)}
    for (const r of recs) {
      if (r.type === 'attributes') {
        const e = r.target;
        if (r.attributeName === 'class') {
          const was = hasOn(r.oldValue), now = e.classList.contains('on');
          if (was === now) continue;
          const c = e.closest(SEG_ANY); if (c) queueSeg(c);
          if (now) tick(e);
          continue;
        }
        if (r.oldValue !== null && !e.hidden && !skip(e)) M.enter(e);
        continue;
      }
      if (r.target.nodeType === 1 && !(r.addedNodes.length === 1 && r.addedNodes[0].classList && r.addedNodes[0].classList.contains('m-ind'))) {
        const c = r.target.closest(SEG_ANY); if (c) queueSeg(c);
      }
      let a = added.get(r.target); if (!a) added.set(r.target, a = {add: [], rem: new Map()});
      r.addedNodes.forEach(n => {
        if (n.nodeType !== 1) return;
        a.add.push(n);
        if (n.matches(SEG_ANY)) queueSeg(n);
        if (n.firstElementChild) n.querySelectorAll(SEG_ANY).forEach(queueSeg);
      });
      r.removedNodes.forEach(n => { if (n.nodeType === 1) a.rem.set(sig(n), (a.rem.get(sig(n)) || 0) + 1); });
    }
    added.forEach(a => {
      const fresh = a.add.filter(n => { const s = sig(n), k = a.rem.get(s) || 0; if (k) { a.rem.set(s, k - 1); return false; } return true; });
      if (!fresh.length || fresh.length > 3) return;                         // großer Neuaufbau: ruhig bleiben
      fresh.forEach(n => { if (!skip(n)) M.enter(n); });
    });
  });
  const start = () => {
    mo.observe(document.body, {subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'class'], attributeOldValue: true});
    M.refreshSegs();
  };
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
