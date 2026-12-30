// Misst in der geöffneten Seite, ob die Designregeln (docs/DESIGNREGELN.md) eingehalten sind.
// Läuft im Browser: page.evaluate(pruefeRegeln) liefert eine Liste von Verstößen.

export function pruefeRegeln() {
  const out = new Set();
  const cv = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const farben = new Map();
  const farbe = c => {   // jede CSS-Schreibweise -> [r,g,b,a]
    if (!farben.has(c)) { cv.clearRect(0, 0, 1, 1); cv.fillStyle = c; cv.fillRect(0, 0, 1, 1); const d = cv.getImageData(0, 0, 1, 1).data; farben.set(c, [d[0], d[1], d[2], d[3] / 255]); }
    return farben.get(c);
  };
  const ueber = (o, u) => [0, 1, 2].map(i => o[i] * o[3] + u[i] * (1 - o[3]));
  const hell = c => { const f = c.map(v => (v /= 255) <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * f[0] + .7152 * f[1] + .0722 * f[2]; };
  const kontrast = (a, b) => { const [x, y] = [hell(a), hell(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };
  const name = e => (e.id ? '#' + e.id : e.tagName.toLowerCase()) + [...e.classList].slice(0, 3).map(c => '.' + c).join('');
  const wo = e => (e.parentElement && !e.id ? name(e.parentElement) + ' > ' : '') + name(e);
  const stil = new Map(), S = e => stil.get(e) || (stil.set(e, getComputedStyle(e)), stil.get(e));
  const sichtbar = e => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight; };
  // Verdeckt ein offenes Fenster das Element, zählt es nicht. Verschachtelte Fenster: nur das oberste.
  const dialoge = [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].filter(sichtbar);
  const wurzel = dialoge.at(-1) || document.body;
  const alle = [wurzel, ...wurzel.querySelectorAll('*')].filter(e => !e.closest('svg,.bg,.sr-only,.pal-live') || e.tagName === 'svg').filter(sichtbar);

  const kasten = e => { const s = S(e); return farbe(s.backgroundColor)[3] > .01 || s.backgroundImage !== 'none' || (parseFloat(s.borderTopWidth) > 0 && farbe(s.borderTopColor)[3] > .01) || e.tagName === 'IMG'; };
  const radius = (e, k) => { const s = S(e), r = e.getBoundingClientRect(), v = s['border' + k + 'Radius'].split(' ')[0]; return Math.min(v.endsWith('%') ? r.width * parseFloat(v) / 100 : parseFloat(v), r.height / 2, r.width / 2); };
  const pille = (e, r) => { const b = e.getBoundingClientRect(); return r >= Math.min(b.width, b.height) / 2 - .6; };

  const grund = e => {
    const kette = []; for (let p = e; p; p = p.parentElement) kette.unshift(p);
    let u = [6, 8, 12];
    for (const p of kette) {
      const s = S(p); u = ueber(farbe(s.backgroundColor), u);
      if (s.backgroundImage !== 'none' && s.backgroundClip !== 'text') {
        const stufen = (s.backgroundImage.match(/(?:rgba?|color|oklab|oklch)\([^()]*\)/g) || []).map(c => ueber(farbe(c), u));
        if (stufen.length) u = stufen.sort((a, b) => hell(b) - hell(a))[0];
      }
    }
    return u;
  };

  for (const e of alle) {
    const s = S(e);
    // Regel 9 und 13: lesbarer Text, kein kleiner dünner Text
    const text = [...e.childNodes].filter(n => n.nodeType === 3).map(n => n.data.trim()).join(' ').trim();
    if (text && /[\p{L}\p{N}]/u.test(text) && !e.closest(':disabled,.lyr-wrap,.bm-lyr,.off,[aria-disabled=true]')) {
      const px = parseFloat(s.fontSize);
      if (px < 11.95) out.add(`13 kleiner Text ${px.toFixed(1)}px: ${wo(e)} „${text.slice(0, 20)}“`);
      else if (px < 13 && +s.fontWeight < 500) out.add(`13 dünner kleiner Text: ${wo(e)} „${text.slice(0, 20)}“`);
      if (s.backgroundClip !== 'text' && !/gradient/.test(s.webkitTextFillColor)) {
        const b = grund(e), f = farbe(s.color); let o = f[3]; for (let p = e; p; p = p.parentElement) o *= +S(p).opacity;
        const h = +(s.filter.match(/brightness\(([\d.]+)\)/) || [0, 1])[1], k = kontrast(ueber([...f.slice(0, 3).map(v => Math.min(255, v * h)), o], b), b);
        if (k < 4.5) out.add(`9 Kontrast ${k.toFixed(1)}: ${wo(e)} „${text.slice(0, 20)}“`);
      }
      if (/0/.test(text) && !/slashed-zero/.test(s.fontVariantNumeric)) out.add(`7 Null ohne Strich: ${wo(e)}`);
    }
    // Regel 5: Knöpfe einzeilig
    if (e.matches('button,.btn,[role=button]')) {
      const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
      for (let n; (n = w.nextNode());) if (n.data.trim() && !n.parentElement.closest('small')) {   // Kärtchen mit Beschreibung in <small> dürfen mehrzeilig sein
        const g = document.createRange(); g.selectNodeContents(n);
        const z = new Set([...g.getClientRects()].filter(r => r.width > 1).map(r => Math.round(r.top)));
        if (z.size > 1) out.add(`5 Knopf umbrochen: ${wo(e)} „${n.data.trim().slice(0, 30)}“`);
      }
    }
    // Regel 12: kein seitliches Rollen
    if (/auto|scroll/.test(s.overflowX) && e.scrollWidth - e.clientWidth > 1 && !e.matches('.ai-head,.seg,pre,textarea,input')) out.add(`12 rollt seitlich (${e.scrollWidth - e.clientWidth}px): ${wo(e)}`);
    // Regel 16: farbige Schatten
    for (const c of (s.boxShadow.match(/(?:rgba?|color|oklab)\([^()]*\)(?=[^,]*)/g) || [])) { const f = farbe(c); if (f[3] > .02 && f[0] + f[1] + f[2] < 6) out.add(`16 schwarzer Schatten: ${wo(e)}`); }
    // Regel 3: Bewegung nur auf benannten Eigenschaften
    if (s.transitionProperty === 'all' && parseFloat(s.transitionDuration) > .001) out.add(`3 transition: all: ${wo(e)}`);

    // Verschachtelte Ecken
    if (!kasten(e) || e.closest('.th-prev') && !e.matches('.th-prev')) continue;   // Vorschau der Farbthemen zeigt deren eigene Ecken
    let a = e.parentElement; while (a && wurzel.contains(a) && !(kasten(a) && radius(a, 'TopLeft') > 0)) a = a.parentElement;
    if (!a || !wurzel.contains(a) || S(e).position === 'fixed') continue;
    const r = e.getBoundingClientRect(), q = a.getBoundingClientRect();
    for (const [k, dx, dy] of [['TopLeft', r.left - q.left, r.top - q.top], ['TopRight', q.right - r.right, r.top - q.top], ['BottomLeft', r.left - q.left, q.bottom - r.bottom], ['BottomRight', q.right - r.right, q.bottom - r.bottom]]) {
      const R = radius(a, k), i = radius(e, k), d = Math.min(dx, dy);
      if (R < 3 || pille(a, R) || pille(e, i) || Math.abs(dx - dy) > 7 || d < 1.5 || d >= 2 * R) continue;
      const soll = innenRadius(R, d);
      if (Math.abs(soll - i) > 1.6) out.add(`E Ecke ${k}: ${wo(e)} in ${name(a)}: außen ${R}, Abstand ${d.toFixed(1)}, ist ${i}, soll ${soll.toFixed(1)}`);
    }
  }
  function innenRadius(R, d) { return Math.max(R - d, R / 2, Math.min(R, R / 2 + (d - 1.25 * R) * 2 / 3)); }
  return [...out];
}
