// Zeigt die echte Oberfläche aus web/ mit erfundenen Daten. Startet weder das Dashboard noch liest es dessen Daten.
import { createServer } from 'node:http';
import { readdirSync, readFileSync } from 'node:fs';

const WEB = new URL('../../web/', import.meta.url);
const datei = name => readFileSync(new URL(name, WEB), 'utf8');

// Sprachpaket wie lang.rs: BOOT.lang und die {{Schlüssel}} in index.html
const json = name => JSON.parse(datei(name));
export const SPRACHEN = readdirSync(new URL('lang/', WEB)).sort((a, b) => (b === 'de') - (a === 'de') || a.localeCompare(b));
function sprache(code) {
  const texts = {};
  for (const f of readdirSync(new URL(`lang/${code}/`, WEB))) if (f[0] !== '_') for (const [k, v] of Object.entries(json(`lang/${code}/${f}`))) texts[f.slice(0, -5) + '.' + k] = v;
  return { code, locale: json(`lang/${code}/_sprache.json`).locale, list: SPRACHEN.map(c => ({ code: c, name: json(`lang/${c}/_sprache.json`).name })), texts };
}

const G = { a: 'ga1b2c3', f: 'gd4e5f6' };
const app = (id, name, color, groups) => ({ id, key: id, name, url: `https://${id}.example.com`, color, groups, hidden: false, icon: '', profile: '', start: false, mode: 'web' });
const APPS = [app('mail', 'Mail', '#ff7f6e', [G.a]), app('chat', 'Chat', '#b8a6ff', [G.a, G.f]), app('wiki', 'Wiki', '#6fe3c1', [G.a]), app('video', 'Video', '#ffd166', [G.f])];
const LOOK = {
  big: { clock: { analog: true, secs: true, date: true, info: true, progress: true, sun: true, timer: true, world: true, zones: null },
    weather: { stats: true, chart: true, hours: true, days: 7 }, graphs: { show: ['cpu', 'gpu', 'ram', 'net'] }, disks: { hide: [] }, agenda: { days: 60 } },
  layout: { side: 'left', widgets: 'bottom' },
  widgets: { slots: ['cpu', 'gpu', 'ram', 'net'], sets: [], set: '', clocks: [{ tz: 'America/New_York', label: 'New York' }],
    click: Object.fromEntries([['graphs', 'detail'], ...['cpu', 'gpu', 'ram', 'net', 'clock', 'weather', 'clocks', 'disks', 'agenda', 'timer', 'aclock'].map(k => [k, 'std'])]) },
  clock: { tz: '', h12: false, secs: true, date: true, weekday: true, kw: true, dateFmt: 'long', font: '', weight: 800, style: 'accent', color: '#00d2ff', color2: '#a855f7',
    size: 1, glow: true, italic: false, spacing: -0.02, blink: false, tz2: '', tz2Label: '' },
  weather: { show: true, city: 'Berlin', lat: 52.52, lon: 13.405, unit: 'C' },
  graphs: { cpu: 'Prozessor', gpu: 'Grafikkarte', ram: 'Arbeitsspeicher', net: 'Netzwerk', gpuSel: '', nicSel: '', netUnit: 'Mbit', fps: 30, smooth: true, fill: true, show: true },
  ui: { bgAnim: false, motion: false, accent: 'cover', accentColor: '#00d2ff', font: '', radius: 16, glass: 0.8, lyricsLead: 0.25, player: true, speed: 1 },
};
const boot = (news, lang) => ({
  lang,
  embedded: false, autostart: true, setup: false, preloadAll: false, profiles: ['Standard'], apps: APPS, extensions: [],
  cfg: { apps: APPS, groups: [{ id: G.a, name: 'Arbeit', color: '#5b9cf2', order: [] }, { id: G.f, name: 'Freizeit', color: '#ff7f6e', order: [] }],
    profiles: [{ name: 'Standard', color: '#5b9cf2', dir: 'Standard' }], logos: [], builtin: [] },
  settings: { leftPane: 'todo', group: 'all' }, todoNative: true, todo: { provider: 'local' },
  side: { panes: ['todo', 'notes', 'cal', 'lyrics'], clocks: [], notes: { provider: 'local' }, cal: { provider: 'local', view: 'month', weekStart: 1, kw: true, ics: [] } }, timer: null,
  boards: { all: { w: [{ t: 'clock', w: 2, h: 2 }, { t: 'weather', w: 2, h: 2 }, { t: 'agenda', w: 2, h: 1 }, { t: 'notes', w: 2, h: 1 }], web: true } }, sideWeb: [], look: LOOK,
  hw: { cpu: 'Prozessor', ram: '', gpus: [], gpuAuto: null, labels: { cpu: 'CPU', gpu: 'GPU', ram: 'RAM', net: 'Netzwerk' } }, webApp: true, news,
});

const zwei = n => String(n).padStart(2, '0');
const tag = (plus, zeit) => { const d = new Date(); d.setDate(d.getDate() + plus); return `${d.getFullYear()}-${zwei(d.getMonth() + 1)}-${zwei(d.getDate())}` + (zeit ? 'T' + zeit : ''); };
const wetter = () => ({ icon: '⛅', temp: 5, feels: 2, wind: 14, humidity: 71, unit: 'C', city: 'Berlin', at: Math.floor(Date.now() / 1000), stale: false,
  days: ['⛅', '🌧️', '☁️', '☀️', '☀️', '⛅', '🌧️'].map((icon, i) => ({ date: tag(i), icon, max: 7, min: 1, rain: 20, sunrise: tag(i, '08:15'), sunset: tag(i, '15:56') })),
  hours: Array.from({ length: 25 }, (_, i) => ({ time: tag(Math.floor(i / 24), zwei(i % 24) + ':00'), temp: 1 + i % 6, rain: 10, icon: '☁️' })) });

const NEUES = [{ version: '9.9.9', date: '2026-01-15', notes: '### Neu\n- Eine erfundene Neuerung mit einer etwas längeren Beschreibung, die umbrechen muss\n- Noch eine Neuerung' }];
let seq = 0;
const ANTWORT = {
  '/api/stats': () => ({ seq: ++seq, interval: .5, cpu: 28, cpu_src: '', gpu: 36, gpu_eng: '3D', gpu_vram: [3.2, 8], gpu_temp: 54, ram_used: 9.8, ram_total: 16, ram_percent: 61, net_down: 24, net_up: 4, nics: [],
    net_unit: 'Mbit', net_min: 10, weather: '⛅ 5°C', online: true, vol: { vol: 36, mute: false } }),
  '/api/media': () => ({ title: 'Leise Regler', artist: 'Beispielband', position: 71, duration: 214, playing: true, has_cover: false, cover_version: 1, lyrics_version: 1, lyrics_status: 'none', lyrics_synced: false, lyrics: [] }),
  '/api/weather': () => ({ weather: wetter() }),
  '/api/volume': () => ({ vol: 36, mute: false }),
  '/api/notes': () => ({ notes: [{ id: 'n0', title: 'Besprechung', text: 'Zeitplan klären', color: '#5b9cf2', pinned: true, updated: Date.now() }] }),
  '/api/cal/events': () => ({ events: [{ id: 'e0', title: 'Team-Besprechung', start: tag(1, '14:00'), end: tag(1, '14:45'), allDay: false, color: '#5b9cf2', text: '', place: '' }] }),
  '/api/todo/state': () => ({ provider: 'local', active: 'local', configured: true, connected: true, caps: {}, prefs: {} }),
  '/api/todo/lists': () => ({ lists: [{ id: 'l1', name: 'Aufgaben', kind: 'defaultList' }] }),
  '/api/update/news': () => ({ current: '9.9.9', items: NEUES }),
};

export async function starteServer() {
  let code = 'de';
  const server = createServer(async (q, a) => {
    const u = new URL(q.url, 'http://x'), p = u.pathname;
    const sende = (typ, inhalt) => { a.setHeader('Content-Type', typ); a.end(inhalt); };
    if (p === '/') {
      // dieselbe Content-Security-Policy wie in pages.rs, damit gesperrte Inhalte hier auffallen
      a.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' 'nonce-test'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'");
      const s = sprache(code), daten = JSON.stringify(boot(u.searchParams.has('news'), s)).replaceAll('<', '\\u003c');
      const html = datei('index.html').replace(/\{\{([\w.]+)\}\}/g, (m, k) => s.texts[k] ?? m).replaceAll('__LANG__', code).replaceAll('__VERSION__', '1.0.0');
      return sende('text/html; charset=utf-8', html.replaceAll('__NONCE__', 'test').replaceAll('__CITY__', 'Berlin').replace('__BOOT__', () => daten));
    }
    if (/^\/static\/[\w-]+\.(css|js)$/.test(p)) return sende(p.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8', datei(p.slice(8)));
    if (p === '/static/inter.woff2') return sende('font/woff2', readFileSync(new URL('inter.woff2', WEB)));
    if (p === '/static/lizenz.txt' || p === '/static/dritte.txt') return sende('text/plain; charset=utf-8', datei(p.endsWith('lizenz.txt') ? '../LICENSE' : '../DRITTANBIETER.md'));
    if (p === '/icon.svg') return sende('image/svg+xml', datei('logo.svg'));
    if (p === '/api/update/state') {
      const avail = !(q.headers.referer || '').includes('?update') ? null : { version: '9.9.9', size: 9e6, items: NEUES };
      return sende('application/json', JSON.stringify({ current: '1.0.0', avail, inUse: false, phase: '', uninstall: false }));
    }
    if (p === '/api/settings' && q.method === 'POST') {
      let body = ''; for await (const t of q) body += t;
      code = JSON.parse(body).lang || code;
      return sende('application/json', '{"status":"ok"}');
    }
    if (p.endsWith('/tasks')) return sende('application/json', JSON.stringify({ tasks: [{ id: 't0', title: 'Paket abholen', important: true, done: false }, { id: 't1', title: 'Pflanzen gießen', important: false, done: true }] }));
    sende('application/json', JSON.stringify(ANTWORT[p] ? ANTWORT[p]() : { status: 'ok', apps: [], items: [], prefs: {} }));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { sprache: c => { code = c; }, adresse: `http://127.0.0.1:${server.address().port}/`, ende: () => { server.close(); server.closeAllConnections(); } };
}
