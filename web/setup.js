/* Einrichtung (Assistent): erscheint beim ersten Start (BOOT.setup) oder über Einstellungen → Start & Verhalten →
   „Einrichtung starten“. Diese Datei wird NUR dann nachgeladen (app.js startSetup) – im Alltag lädt das Dashboard
   sie nie. Gespeichert wird über dieselben Schnittstellen wie in den Einstellungen; am Ende setupDone = true.
   Schritte: Willkommen · Apps · Seitenleiste · Anmelden (großes Fenster) · Leistung · Fertig */
(() => {
  const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  async function api(method, url, body) {
    const r = await fetch(url, {method, headers: {'Content-Type': 'application/json'}, body: body === undefined ? undefined : JSON.stringify(body)});
    let j = {}; try { j = await r.json(); } catch (e) { /* leer */ }
    if (!r.ok) throw new Error(j.message || 'Fehler ' + r.status);
    return j;
  }
  const host = u => { try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase(); } catch (e) { return ''; } };
  const rid = () => 'c' + Math.random().toString(16).slice(2, 10);
  const motion = (fn, el, ...a) => { if (window.M && M[fn]) M[fn](el, ...a); };

  /* Vorschläge: beliebte Web-Apps (keine Anmeldedaten, nur Adressen) */
  const SUGGEST = [
    ['ChatGPT', 'https://chatgpt.com', '#19c37d', 'KI'], ['Claude', 'https://claude.ai', '#d97757', 'KI'],
    ['Gemini', 'https://gemini.google.com/app', '#6096ff', 'KI'], ['Copilot', 'https://copilot.microsoft.com', '#966eff', 'KI'],
    ['Gmail', 'https://mail.google.com', '#ea4335', 'Mail'], ['Outlook', 'https://outlook.live.com/mail/', '#0f6cbd', 'Mail'],
    ['WhatsApp', 'https://web.whatsapp.com', '#25d366', 'Chat'], ['YouTube', 'https://www.youtube.com', '#ff3d3d', 'Video'],
    ['Notion', 'https://www.notion.so', '#9b9a97', 'Notizen'], ['Google Drive', 'https://drive.google.com', '#1fa463', 'Dateien'],
  ];
  const PERF = [
    ['Sparsam', 'Wenig Arbeitsspeicher: nur die gezeigte App bleibt geladen. Gut für Laptops und 8 GB RAM.',
      {preload: 'start', keep: 'page', sleep: 60, freeze: true, idle: 1}],
    ['Ausgewogen', 'Empfohlen: Apps laden beim ersten Klick, der Arbeitsbereich bleibt bereit.',
      {preload: 'start', keep: 'ws', sleep: 60, freeze: true, idle: 0}],
    ['Alles bereit', 'Alle Apps laden sofort und bleiben wach. Schnellster Wechsel, braucht am meisten RAM.',
      {preload: 'all', keep: 'ws', sleep: 0, freeze: false, idle: 0}],
  ];
  const STEPS = ['Willkommen', 'Apps', 'Seitenleiste', 'Anmelden', 'Leistung', 'Fertig'];

  const cfg = BOOT.cfg || {apps: [], groups: [], profiles: [], logos: []};
  const isWeb = a => a.url && (!a.mode || a.mode === 'web');
  const S = {step: 0, saved: false, perf: 1,
    apps: [], custom: '',
    side: JSON.parse(JSON.stringify(BOOT.side || {panes: ['todo', 'lyrics'], notes: {provider: 'local'}, cal: {provider: 'local'}})),
    todo: (BOOT.todo || {}).provider || 'local', opened: new Set()};
  // App-Liste: vorhandene Web-Apps (angehakt) + Vorschläge, die es noch nicht gibt
  cfg.apps.filter(isWeb).forEach(a => S.apps.push({id: a.id, name: a.name, url: a.url, color: a.color, on: true, old: true}));
  SUGGEST.forEach(([name, url, color, tag]) => {
    if (!S.apps.some(a => host(a.url) === host(url))) S.apps.push({name, url, color, tag, on: false});
  });

  /* ---------- Gerüst ---------- */
  const css = mk('style');
  css.textContent = `
#setup{position:fixed;inset:0;z-index:90;display:grid;place-items:center;background:rgb(0 0 0/.62);backdrop-filter:blur(6px)}
#setup .su-box{width:min(760px,calc(100vw - 40px));max-height:calc(100vh - 60px);display:flex;flex-direction:column;border-radius:18px;
  border:1px solid var(--line);background:var(--card,#10141c);box-shadow:0 24px 70px rgb(0 0 0/.55);overflow:hidden}
#setup .su-steps{display:flex;gap:6px;padding:16px 22px 0}
#setup .su-steps i{flex:1;height:4px;border-radius:2px;background:var(--line);transition:background var(--m-med,.25s)}
#setup .su-steps i.on{background:rgb(var(--cover)/.85)}
#setup .su-body{padding:18px 24px 8px;overflow:auto;flex:1}
#setup h2{margin:0 0 6px;font-size:1.35rem}#setup h3{margin:16px 0 8px;font-size:.78rem;letter-spacing:.12em;text-transform:uppercase;color:var(--sub)}
#setup p{margin:0 0 10px;color:var(--sub);font-size:.9rem;line-height:1.45}
#setup .su-foot{display:flex;gap:10px;align-items:center;padding:14px 22px;border-top:1px solid var(--line)}
#setup .su-foot .sp{flex:1}#setup .su-msg{font-size:.8rem;color:var(--sub)}
#setup .su-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:8px}
#setup .su-app{display:flex;align-items:center;gap:9px;padding:9px 11px;border-radius:11px;border:1px solid var(--line);background:rgba(255,255,255,.03);cursor:pointer;font-size:.86rem}
#setup .su-app.on{border-color:rgb(var(--cover)/.7);background:rgb(var(--cover)/.12)}
#setup .su-app b{width:10px;height:10px;border-radius:50%;flex:none}#setup .su-app span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#setup .su-app small{color:var(--sub);font-size:.7rem}
#setup .su-row{display:flex;gap:8px;margin-top:10px}#setup .su-row input{flex:1}
#setup .su-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:10px}
#setup .su-card{display:flex;flex-direction:column;gap:4px;align-items:flex-start;text-align:left;padding:12px 14px;border-radius:12px;border:1px solid var(--line);
  background:rgba(255,255,255,.03);color:var(--sub);font:inherit;cursor:pointer}
#setup .su-card b{color:var(--text);font-size:.92rem}#setup .su-card small{font-size:.76rem;line-height:1.4}
#setup .su-card.on{border-color:rgb(var(--cover)/.7);background:rgb(var(--cover)/.12)}
#setup .su-list{display:flex;flex-direction:column;gap:6px}
#setup .su-li{display:flex;align-items:center;gap:10px;padding:8px 12px;border-radius:10px;border:1px solid var(--line)}
#setup .su-li span{flex:1}#setup .su-li em{font-style:normal;font-size:.78rem;color:var(--sub)}
#setup .su-sel{display:flex;align-items:center;gap:10px;margin:6px 0}#setup .su-sel label{min-width:110px;font-size:.88rem}`;
  const root = mk('div'); root.id = 'setup'; root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', 'Einrichtung');
  const box = mk('div', 'su-box'), bar = mk('div', 'su-steps'), body = mk('div', 'su-body'), foot = mk('div', 'su-foot');
  const back = mk('button', 'btn ghost', 'Zurück'), skip = mk('button', 'btn ghost', 'Überspringen'), msg = mk('span', 'su-msg'), next = mk('button', 'btn', 'Weiter');
  [back, skip, next].forEach(b => { b.type = 'button'; });
  foot.append(back, skip, mk('span', 'sp'), msg, next);
  STEPS.forEach(() => bar.append(mk('i')));
  box.append(bar, body, foot); root.append(box);

  function open() {
    if (root.isConnected) return;
    S.step = 0;
    document.head.append(css); document.body.append(root);
    window.SETUP_OPEN = true; if (window.reportHole) reportHole();
    draw(); motion('pop', box);
  }
  function close(reload) {
    window.SETUP_OPEN = false;
    root.remove(); css.remove();
    if (reload) { if (window.saveGraphs) saveGraphs(); location.reload(); } else if (window.reportHole) reportHole();
  }
  window.setupOpen = open;

  /* ---------- Schritte ---------- */
  const signinItems = () => {
    const out = S.apps.filter(a => a.on && a.id).map(a => [a.id, a.name, a.color]);
    const panes = S.side.panes || [];
    if (panes.includes('todo') && S.todo === 'mstodo') out.unshift(['todo', 'Microsoft To Do (Seitenleiste)', '#2564cf']);
    if (panes.includes('notes') && ['keep', 'onenote', 'sticky'].includes(S.side.notes.provider)) out.unshift(['notes', 'Notizen (Seitenleiste)', '#f5ba14']);
    if (panes.includes('cal') && ['google', 'outlook'].includes(S.side.cal.provider)) out.unshift(['cal', 'Kalender (Seitenleiste)', '#38bdf8']);
    return out;
  };
  function select(label, value, opts, onChange) {
    const row = mk('div', 'su-sel'), l = mk('label', '', label), s = mk('select');
    // anderer Anbieter aus den Einstellungen (z. B. Website, Google Tasks): als „Wie bisher“ anbieten statt falsch anzuzeigen
    if (!opts.some(([v]) => v === value)) opts = [[value, 'Wie bisher (in den Einstellungen gewählt)'], ...opts];
    opts.forEach(([v, t]) => { const o = mk('option', '', t); o.value = v; s.append(o); });
    s.value = value; s.onchange = () => onChange(s.value);
    row.append(l, s); return row;
  }
  const VIEWS = [
    () => {
      body.append(mk('h2', '', 'Willkommen im Dashboard'),
        mk('p', '', 'In wenigen Schritten richtest du ein, was du brauchst: deine Web-Apps, die Seitenleiste mit To Do, Notizen und Kalender, Anmeldungen und wie viel Arbeitsspeicher das Dashboard nutzen darf.'),
        mk('p', '', 'Alles lässt sich später unter Einstellungen ändern – dort kannst du diesen Assistenten auch jederzeit wieder starten.'));
    },
    () => {
      body.append(mk('h2', '', 'Welche Apps möchtest du?'),
        mk('p', '', 'Jede App öffnet sich als Tab im großen Bereich. Sie lädt erst, wenn du sie anklickst – ungenutzte Apps kosten keinen Arbeitsspeicher.'));
      if (S.apps.some(a => a.old)) body.append(mk('p', '', 'Abgewählte vorhandene Apps werden beim Weiter entfernt (samt Logo und Gruppen-Zuordnung).'));
      const grid = mk('div', 'su-grid');
      S.apps.forEach(a => {
        const c = mk('label', 'su-app' + (a.on ? ' on' : '')), dot = mk('b');
        dot.style.background = a.color || '#888';
        c.append(dot, mk('span', '', a.name), mk('small', '', a.tag || (a.old ? 'vorhanden' : host(a.url))));
        c.tabIndex = 0;
        const flip = () => { a.on = !a.on; c.classList.toggle('on', a.on); };
        c.onclick = flip; c.onkeydown = e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); flip(); } };
        grid.append(c);
      });
      const row = mk('div', 'su-row'), inp = mk('input', 'tdin'), add = mk('button', 'btn small', '＋ Hinzufügen');
      inp.placeholder = 'Eigene Adresse, z. B. web.telegram.org'; inp.spellcheck = false; add.type = 'button';
      add.onclick = () => {
        let u = inp.value.trim(); if (!u) return;
        if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
        const h = host(u); if (!h) { msg.textContent = 'Keine gültige Adresse.'; return; }
        const name = h.split('.').slice(-2, -1)[0] || h;
        S.apps.push({name: name.charAt(0).toUpperCase() + name.slice(1), url: u, color: '#7c8cff', on: true});
        draw();
      };
      inp.onkeydown = e => { if (e.key === 'Enter') add.click(); };
      row.append(inp, add);
      body.append(grid, row);
    },
    () => {
      body.append(mk('h2', '', 'Seitenleiste'),
        mk('p', '', 'Die Leiste am Rand zeigt deine Werkzeuge. Lokale Varianten funktionieren ohne Konto und brauchen keine Browser-Engine.'));
      const panes = new Set(S.side.panes || []);
      const grid = mk('div', 'su-grid');
      [['todo', 'To Do'], ['notes', 'Notizen'], ['cal', 'Kalender'], ['lyrics', 'Lyrics']].forEach(([k, t]) => {
        const c = mk('label', 'su-app' + (panes.has(k) ? ' on' : '')); c.append(mk('span', '', t)); c.tabIndex = 0;
        c.onclick = () => {
          if (panes.has(k)) { if (panes.size > 1) panes.delete(k); } else panes.add(k);
          S.side.panes = (S.side.panes || []).filter(x => panes.has(x) || !['todo', 'notes', 'cal', 'lyrics'].includes(x));
          panes.forEach(x => { if (!S.side.panes.includes(x)) S.side.panes.push(x); });
          draw();
        };
        grid.append(c);
      });
      body.append(mk('h3', '', 'Bereiche'), grid, mk('h3', '', 'Anbieter'));
      if (panes.has('todo')) body.append(select('To Do', S.todo, [['local', 'Lokale Liste (ohne Konto)'], ['mstodo', 'Microsoft To Do (Anmeldung)']], v => { S.todo = v; }));
      if (panes.has('notes')) body.append(select('Notizen', S.side.notes.provider, [['local', 'Lokale Notizen'], ['keep', 'Google Notizen'], ['onenote', 'OneNote'], ['sticky', 'Kurznotizen (Windows)']], v => { S.side.notes.provider = v; }));
      if (panes.has('cal')) body.append(select('Kalender', S.side.cal.provider, [['local', 'Lokaler Kalender (+ iCal-Abos)'], ['google', 'Google Kalender'], ['outlook', 'Outlook-Kalender']], v => { S.side.cal.provider = v; }));
    },
    () => {
      body.append(mk('h2', '', 'Anmelden'),
        mk('p', '', 'Optional: Melde dich jetzt bei deinen Diensten an. Jede Anmeldung öffnet ein großes Fenster – melde dich an und schließe es danach. Die Anmeldung bleibt im Dashboard gespeichert.'));
      const items = signinItems(), list = mk('div', 'su-list');
      if (!items.length) list.append(mk('p', '', 'Nichts zu tun – deine Auswahl braucht keine Anmeldung.'));
      items.forEach(([key, name, color]) => {
        const li = mk('div', 'su-li'), dot = mk('b'), st = mk('em', '', S.opened.has(key) ? 'Fenster geöffnet' : ''), b = mk('button', 'btn small', 'Anmelden');
        dot.style.cssText = 'width:10px;height:10px;border-radius:50%;background:' + (color || '#888');
        b.type = 'button';
        b.onclick = async () => {
          const ok = window.signIn ? await signIn(key) : false;
          if (ok) S.opened.add(key);
          st.textContent = ok ? 'Fenster geöffnet – danach schließen' : 'Konnte nicht geöffnet werden';
        };
        li.append(dot, mk('span', '', name), st, b); list.append(li);
      });
      body.append(list);
    },
    () => {
      body.append(mk('h2', '', 'Leistung'),
        mk('p', '', 'Jede geladene Web-App braucht grob 150–500 MB Arbeitsspeicher. Wähle, wie sparsam das Dashboard sein soll.'));
      const cards = mk('div', 'su-cards');
      PERF.forEach(([name, desc], i) => {
        const c = mk('button', 'su-card' + (S.perf === i ? ' on' : '')); c.type = 'button';
        c.append(mk('b', '', name), mk('small', '', desc));
        c.onclick = () => { S.perf = i; draw(); };
        cards.append(c);
      });
      body.append(cards);
    },
    () => {
      body.append(mk('h2', '', 'Fertig!'),
        mk('p', '', 'Das Dashboard lädt gleich neu. Tipps: Apps ordnest du in Arbeitsbereiche (Einstellungen → Apps → Arbeitsbereiche), Widgets und Layout änderst du unter „Aussehen“. Den Assistenten findest du unter Einstellungen → Start & Verhalten.'));
    },
  ];

  /* ---------- Speichern beim Verlassen eines Schritts ---------- */
  async function saveApps() {
    const keep = cfg.apps.filter(a => !isWeb(a) || S.apps.some(x => x.old && x.id === a.id && x.on));
    S.apps.filter(a => a.on && !a.old).forEach(a => {
      a.id = rid(); a.old = true;
      keep.push({id: a.id, name: a.name, url: a.url, color: a.color, icon: '', groups: [], hidden: false, profile: '', start: false, mode: 'web'});
    });
    const j = {apps: keep, groups: cfg.groups, profiles: cfg.profiles, logos: cfg.logos || [], autostart: BOOT.autostart !== false};
    const r = await fetch('/api/apps', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(j)});
    if (!r.ok) throw new Error('Apps konnten nicht gespeichert werden.');
    cfg.apps = keep; S.saved = true;
  }
  async function saveSide() {
    await api('POST', '/api/todo/prefs', {provider: S.todo});
    await api('POST', '/api/side', S.side);
    S.saved = true;
  }
  async function savePerf() {
    const p = (await api('GET', '/api/system/prefs')).prefs || {};
    await api('POST', '/api/system/prefs', Object.assign({}, p, PERF[S.perf][2]));
    BOOT.preloadAll = PERF[S.perf][2].preload === 'all';
  }
  const SAVE = [null, saveApps, saveSide, null, savePerf, null];

  function draw() {
    body.textContent = ''; msg.textContent = '';
    [...bar.children].forEach((b, i) => b.classList.toggle('on', i <= S.step));
    VIEWS[S.step]();
    back.hidden = S.step === 0 || S.step === STEPS.length - 1;
    skip.hidden = S.step === STEPS.length - 1;
    next.textContent = S.step === 0 ? 'Los geht’s' : S.step === STEPS.length - 1 ? 'Fertig' : 'Weiter';
  }
  async function go(d) {
    next.disabled = back.disabled = true;
    try {
      if (d > 0 && SAVE[S.step]) { msg.textContent = 'Speichere …'; await SAVE[S.step](); }
      if (S.step === STEPS.length - 1 && d > 0) { await finish(); return; }
      S.step = Math.max(0, Math.min(STEPS.length - 1, S.step + d));
      draw(); motion('swap', body, d);
    } catch (e) { msg.textContent = e.message || 'Speichern fehlgeschlagen.'; }
    finally { next.disabled = back.disabled = false; }
  }
  async function finish() {
    try { await api('POST', '/api/settings', {setupDone: true}); } catch (e) { /* nicht schlimm: erscheint beim nächsten Start erneut */ }
    close(true);
  }
  next.onclick = () => go(1);
  back.onclick = () => go(-1);
  skip.onclick = async () => {
    try { await api('POST', '/api/settings', {setupDone: true}); } catch (e) { /* s. o. */ }
    close(S.saved);
  };
  root.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); skip.click(); } });

  open();
})();
