// Oberfläche des Installationsprogramms: Schritte Willkommen · Voraussetzungen · Speicherort · Optionen ·
// Installation · Fertig (bzw. Update / Deinstallation). Die Arbeit macht main.rs über invoke().
'use strict';
const inv = (c, a) => window.__TAURI__.core.invoke(c, a);
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

let I = {};             // info() vom Programm
let SPEED = 1;          // Animationstempo aus den Dashboard-Einstellungen
let at = 0;             // aktueller Schritt
let busy = false;       // Installation läuft
let result = null;      // {ok, error}
const S = { where: 'user', custom: '', autostart: true, desktop: true, startmenu: true, launch: true, keep: true, admin: false, dirErr: null };

const dir = () => S.where === 'user' ? I.userDir : S.where === 'all' ? I.allDir : S.custom.trim();

// ---------------------------------------------------------------------------------------------------------------
// Seiten
// ---------------------------------------------------------------------------------------------------------------
const INSTALL = [
  { name: 'Willkommen', draw: welcome },
  { name: 'Voraussetzungen', draw: prereq },
  { name: 'Speicherort', draw: whereTo, ok: () => !S.dirErr && dir() },
  { name: 'Optionen', draw: options, next: 'Installieren' },
  { name: 'Installation', draw: run, start: () => go('start_install') },
  { name: 'Fertig', draw: done },
];
const UPDATE = [
  { name: 'Update', draw: run, start: () => go('start_install') },
  { name: 'Fertig', draw: done },
];
const UNINSTALL = [
  { name: 'Deinstallieren', draw: unWelcome, next: 'Entfernen' },
  { name: 'Entfernen', draw: run, start: () => go('start_uninstall') },
  { name: 'Fertig', draw: done },
];
let PAGES = INSTALL;

function welcome() {
  const ex = I.existing;
  let state = '';
  if (ex) {
    const v = ex.version ? `Version ${esc(ex.version)}` : 'eine frühere Version';
    state = `<div class="card row"><div class="t"><b>Bereits installiert: ${v}</b><small>${esc(ex.dir)}</small></div><span class="badge info">wird aktualisiert</span></div>
      ${ex.legacy ? '' : `<div class="card row"><div class="t"><b>Lieber entfernen?</b><small>Statt zu aktualisieren kannst du das Dashboard auch deinstallieren.</small></div><button class="danger" id="to-un">Deinstallieren …</button></div>`}
      <p class="note">Deine Einstellungen, Anmeldungen und Apps bleiben erhalten – sie liegen getrennt in ${esc(I.dataDir)}.</p>`;
  }
  return `<h1>Willkommen</h1>
    <p class="lead">Dieser Assistent installiert das <b>Digital Cyber Dashboard ${esc(I.version)}</b>: Apps, Websites und Widgets in einem Fenster.</p>
    ${state}
    <ul class="sum">
      <li>Prüft die Voraussetzungen und installiert fehlende Teile</li>
      <li>Du wählst den Speicherort – für dich oder für alle Benutzer</li>
      <li>Autostart, Desktop-Symbol und Startmenü nach Wunsch</li>
      <li>Updates holt sich das Dashboard später selbst von GitHub</li>
      <li>Open Source unter der AGPLv3, ohne Gewährleistung (Lizenztext und Link zum Quellcode in Lizenzen.txt)</li>
    </ul>`;
}

function prereq() {
  const row = (t, s, b) => `<div class="card row"><div class="t"><b>${t}</b><small>${s}</small></div>${b}</div>`;
  return `<h1>Voraussetzungen</h1>
    <p class="lead">Das Dashboard braucht nur wenige Teile von Windows. Fehlendes wurde schon vor diesem Fenster nachinstalliert.</p>
    ${row('Windows 10 oder 11 (64 Bit)', 'Betriebssystem', '<span class="badge ok">vorhanden</span>')}
    ${row('Microsoft Edge WebView2-Runtime', I.webview2 ? `Version ${esc(I.webview2)} – zeigt Dashboard und Websites an` : 'zeigt Dashboard und Websites an', I.webview2 ? '<span class="badge ok">vorhanden</span>' : '<span class="badge err">fehlt</span>')}
    ${row('Visual C++-Laufzeit', 'ist fest in das Programm eingebaut', '<span class="badge ok">nicht nötig</span>')}
    ${row('Internetverbindung', 'nur für Websites, Wetter und Updates – die App selbst ist hier schon enthalten', '<span class="badge info">optional</span>')}`;
}

function whereTo() {
  const opt = (v, t, s, badge) => `<label class="card row opt${S.where === v ? ' sel' : ''}"><input type="radio" name="w" value="${v}"${S.where === v ? ' checked' : ''}>
    <div class="t"><b>${t}</b><small>${esc(s)}</small></div>${badge}</label>`;
  const adm = '<span class="badge warn">Adminrechte</span>';
  return `<h1>Speicherort</h1>
    <p class="lead">Wohin soll das Programm? Deine Daten liegen immer in deinem Benutzerordner und bleiben bei Updates erhalten.</p>
    ${opt('user', 'Nur für mich', I.userDir, '<span class="badge ok">empfohlen</span>')}
    ${opt('all', 'Für alle Benutzer dieses PCs', I.allDir, adm)}
    <label class="card opt${S.where === 'custom' ? ' sel' : ''}" style="display:block">
      <div class="row"><input type="radio" name="w" value="custom"${S.where === 'custom' ? ' checked' : ''}><div class="t"><b>Eigener Ordner</b><small>beliebiger Ort, z. B. auf einem anderen Laufwerk</small></div>${S.where === 'custom' && S.admin ? adm : ''}</div>
      <div class="path"><input id="cdir" value="${esc(S.custom)}" placeholder="Ordner eingeben …" spellcheck="false"><button id="pick">Durchsuchen …</button></div>
    </label>
    <p class="note${S.dirErr ? ' err' : ''}" id="dnote">${S.dirErr ? esc(S.dirErr) : S.admin ? 'Für diesen Ort fragt Windows gleich nach Administratorrechten.' : 'Keine Administratorrechte nötig.'}</p>`;
}

function options() {
  const ck = (k, t, s) => `<label class="card row opt${S[k] ? ' sel' : ''}"><input type="checkbox" data-k="${k}"${S[k] ? ' checked' : ''}><div class="t"><b>${t}</b><small>${s}</small></div></label>`;
  return `<h1>Optionen</h1>
    <p class="lead">Alles lässt sich später ändern – Autostart auch in den Einstellungen des Dashboards.</p>
    ${ck('autostart', 'Mit Windows starten', 'Das Dashboard öffnet sich nach der Anmeldung automatisch')}
    ${ck('desktop', 'Symbol auf dem Desktop', 'Verknüpfung auf dem Desktop anlegen')}
    ${ck('startmenu', 'Eintrag im Startmenü', 'unter „Alle Apps“; ein vorhandener Eintrag wird durch den neuen ersetzt')}
    <div class="card row"><div class="t"><b>Ziel</b><small>${esc(dir())}</small></div>${S.admin ? '<span class="badge warn">Adminrechte</span>' : ''}</div>`;
}

function unWelcome() {
  return `<h1>Dashboard entfernen</h1>
    <p class="lead">Das Programm, seine Verknüpfungen und der Eintrag unter „Installierte Apps“ werden entfernt.</p>
    <div class="card row"><div class="t"><b>Programmordner</b><small>${esc(I.dir || I.existing?.dir || '')}</small></div></div>
    <label class="card row opt${S.keep ? ' sel' : ''}"><input type="checkbox" data-k="keep"${S.keep ? ' checked' : ''}>
      <div class="t"><b>Einstellungen und Anmeldungen behalten</b><small>${esc(I.dataDir)} – praktisch für eine spätere Neuinstallation</small></div></label>`;
}

function run() {
  const t = I.mode === 'uninstall' ? 'Wird entfernt …' : I.mode === 'update' ? `Update auf Version ${esc(I.version)}` : 'Wird installiert …';
  return `<h1>${t}</h1>
    <p class="lead">${I.mode === 'update' ? 'Das Dashboard wird kurz geschlossen und danach neu gestartet. Deine Daten bleiben erhalten.' : 'Einen Moment bitte.'}</p>
    <div class="bar" id="bar"><i></i></div>
    <div class="log" id="log"></div>`;
}

function done() {
  const ok = result && result.ok;
  if (!ok) {
    const hint = I.mode === 'update' ? 'Das Dashboard läuft in der bisherigen Version weiter, deine Daten sind unverändert.'
      : I.mode === 'uninstall' ? 'Du kannst es gleich erneut versuchen.'
      : 'Mit „Zurück“ kannst du es erneut versuchen. Eine vorhandene Version und deine Daten bleiben erhalten.';
    return `${tick(true)}<h1>Das hat nicht geklappt</h1><p class="lead">${esc(result?.error || 'Unbekannter Fehler')}</p>
      <p class="note">${hint}</p><p class="note">Protokoll: ${esc(I.log)}</p>`;
  }
  if (I.mode === 'uninstall') {
    return `<div class="big">👋</div><h1>Entfernt</h1><p class="lead">Das Digital Cyber Dashboard wurde deinstalliert${S.keep ? ' – deine Einstellungen liegen weiter in ' + esc(I.dataDir) : ''}.</p>`;
  }
  return `${tick()}<h1>${I.mode === 'update' ? 'Aktualisiert' : 'Installiert'}</h1>
    <p class="lead">Das Digital Cyber Dashboard ${esc(I.version)} ist bereit.</p>
    <label class="card row opt${S.launch ? ' sel' : ''}"><input type="checkbox" data-k="launch"${S.launch ? ' checked' : ''}><div class="t"><b>Dashboard jetzt starten</b><small>${esc(dir())}</small></div></label>`;
}

// Kreis + Haken (bzw. Kreuz), die sich zeichnen
const tick = bad => `<svg class="done-ic${bad ? ' bad' : ''}" viewBox="0 0 76 76" aria-hidden="true"><circle cx="38" cy="38" r="34"/>
  <path d="${bad ? 'M27 27 49 49M49 27 27 49' : 'M24 39l10 10 19-21'}"/></svg>`;

// ---------------------------------------------------------------------------------------------------------------
// Ablauf
// ---------------------------------------------------------------------------------------------------------------
let shownAt = -1, shownPages = null;
function draw() {
  const p = PAGES[at];
  const fresh = shownAt !== at || shownPages !== PAGES;     // neue Seite (nicht nur neu gezeichnet, z. B. beim Tippen)
  const prev = shownPages === PAGES ? shownAt : -1;
  shownAt = at; shownPages = PAGES;
  const ol = $('#steps');
  ol.innerHTML = '<span class="mark"></span>' + PAGES.map((x, i) =>
    `<li class="${i === at ? 'on' : i < at ? 'done' : ''}${i < at && i >= prev && prev >= 0 ? ' just' : ''}">${x.name}</li>`).join('');
  const li = ol.querySelectorAll('li')[at], mk = ol.querySelector('.mark');
  // Markierer: von der Lage des vorigen Schritts zum aktuellen gleiten (beim ersten Mal sofort dort)
  mk.style.transition = 'none';
  mk.style.transform = `translateY(${ol._mk ?? li.offsetTop}px)`;
  void mk.offsetWidth;
  mk.style.transition = '';
  mk.style.transform = `translateY(${li.offsetTop}px)`;
  ol._mk = li.offsetTop;
  const pg = $('#page');
  pg.innerHTML = p.draw();
  if (fresh) {
    [...pg.children].forEach((c, i) => c.style.setProperty('--i', i));
    pg.classList.remove('enter'); void pg.offsetWidth; pg.classList.add('enter');
    pg.scrollTop = 0;
  }
  const last = at === PAGES.length - 1;
  $('#back').hidden = at === 0 || busy || last || p.start;
  $('#cancel').hidden = busy || (last && result?.ok);
  $('#cancel').textContent = last ? 'Schließen' : 'Abbrechen';
  $('#next').textContent = last ? (result?.ok ? 'Schließen' : I.mode === 'install' ? 'Zurück' : 'Erneut versuchen') : p.next || 'Weiter';
  $('#next').hidden = busy;
  $('#next').disabled = p.ok ? !p.ok() : false;
  wire();
}

function wire() {
  const un = $('#to-un');
  if (un) un.onclick = () => { I.mode = 'uninstall'; PAGES = UNINSTALL; at = 0; draw(); };
  document.querySelectorAll('input[name=w]').forEach(r => r.onchange = () => { S.where = r.value; checkDir(); });
  document.querySelectorAll('input[data-k]').forEach(c => c.onchange = () => { S[c.dataset.k] = c.checked; c.closest('label').classList.toggle('sel', c.checked); });
  const cd = $('#cdir');
  if (cd) {
    cd.oninput = () => { S.custom = cd.value; S.where = 'custom'; clearTimeout(cd._t); cd._t = setTimeout(checkDir, 250); };
    cd.onfocus = () => { if (S.where !== 'custom') { S.where = 'custom'; checkDir(); } };
  }
  const pk = $('#pick');
  if (pk) pk.onclick = async e => {
    e.preventDefault();
    const d = await inv('pick_folder', { start: S.custom || I.userDir });
    if (d) { S.custom = d.replace(/[\\/]+$/, '').endsWith('Digital Cyber Dashboard') ? d : d.replace(/[\\/]+$/, '') + '\\Digital Cyber Dashboard'; S.where = 'custom'; checkDir(); }
  };
}

async function checkDir() {
  const d = dir();
  if (!d) { S.dirErr = 'Bitte einen Ordner angeben.'; S.admin = false; }
  else { const r = await inv('needs_admin', { dir: d }); S.admin = r.admin; S.dirErr = r.error; }
  const keepFocus = document.activeElement?.id === 'cdir';
  const pos = $('#cdir')?.selectionStart;
  draw();
  if (keepFocus) { const c = $('#cdir'); c.focus(); c.setSelectionRange(pos, pos); }
}

async function go(cmd) {
  busy = true;
  result = null;
  draw();
  if (cmd === 'start_install') await inv(cmd, { opts: { dir: dir(), autostart: S.autostart, desktop: S.desktop, startmenu: S.startmenu } });
  else await inv(cmd, { keepData: S.keep });
  let shown = 0;
  for (;;) {
    const p = await inv('progress');
    const log = $('#log');
    for (; shown < p.lines.length; shown++) log.insertAdjacentHTML('beforeend', `<div>› ${esc(p.lines[shown])}</div>`);
    if (p.done) {
      if (p.error) log.insertAdjacentHTML('beforeend', `<div class="e">✗ ${esc(p.error)}</div>`);
      log.scrollTop = log.scrollHeight;
      $('#bar').classList.add(p.error ? 'bad' : 'full');
      result = { ok: !p.error, error: p.error };
      break;
    }
    log.scrollTop = log.scrollHeight;
    await new Promise(r => setTimeout(r, 250));
  }
  busy = false;
  await new Promise(r => setTimeout(r, result.ok ? 700 : 300));
  at++;
  draw();
  // Update: ohne Nachfrage neu starten und schließen
  if (I.mode === 'update' && result.ok) {
    await inv('start_dashboard', { dir: dir() });
    setTimeout(() => inv('quit'), 1200);
  }
}

$('#next').onclick = async () => {
  const last = at === PAGES.length - 1;
  if (last) {
    if (!result?.ok) {
      // nochmal versuchen: Update/Deinstallation sofort, Installation ab den Optionen
      const run = PAGES.findIndex(p => p.start);
      if (I.mode === 'install') { at = run - 1; draw(); } else { at = run; PAGES[at].start(); }
      return;
    }
    if (S.launch && I.mode !== 'uninstall' && I.mode !== 'update') await inv('start_dashboard', { dir: dir() });
    return inv('quit');
  }
  await leave(1);
  at++;
  draw();
  if (PAGES[at].start) PAGES[at].start();
};
$('#back').onclick = async () => { if (at > 0) { await leave(-1); at--; draw(); } };
// alte Seite gleitet hinaus, bevor die neue hereinkommt (wie im Dashboard)
function leave(dir) {
  const pg = $('#page');
  if (document.body.classList.contains('no-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches) return Promise.resolve();
  const a = pg.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: `translateX(${-14 * dir}px)` }],
    { duration: 160 / SPEED, easing: 'cubic-bezier(.4,0,.8,.4)', fill: 'forwards' });
  return a.finished.then(() => a.cancel(), () => {});
}
$('#cancel').onclick = () => inv('quit');
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !$('#next').hidden && !$('#next').disabled && e.target.tagName !== 'BUTTON') $('#next').click();
  if (e.key === 'Escape' && !busy) inv('quit');
});
document.addEventListener('contextmenu', e => { if (!e.target.closest('input,.log')) e.preventDefault(); });

(async () => {
  I = await inv('info');
  SPEED = I.speed || 1;
  document.documentElement.style.setProperty('--k', SPEED);
  document.body.classList.toggle('no-motion', I.motion === false);
  $('#ver').textContent = 'Version ' + I.version;
  if (I.mode === 'update') PAGES = UPDATE;
  if (I.mode === 'uninstall') PAGES = UNINSTALL;
  // vorhandene Installation: gleichen Ort und gleiche Optionen vorschlagen
  const ex = I.existing;
  if (I.mode === 'update' && I.dir) { S.where = 'custom'; S.custom = I.dir; }
  else if (ex && !ex.legacy) {
    if (ex.dir === I.userDir) S.where = 'user';
    else if (ex.dir === I.allDir) S.where = 'all';
    else { S.where = 'custom'; S.custom = ex.dir; }
  }
  S.autostart = I.autostart; S.desktop = I.desktop; S.startmenu = I.startmenu;
  await checkDir();
  await inv('show');
  if (PAGES[at].start) PAGES[at].start();
})();
