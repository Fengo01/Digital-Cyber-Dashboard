/* Einrichtung (Assistent): erscheint beim ersten Start (BOOT.setup) oder über Einstellungen → Start & Verhalten →
   „Einrichtung starten“. Diese Datei wird NUR dann nachgeladen (app.js startSetup) – im Alltag lädt das Dashboard
   sie nie. Gespeichert wird über dieselben Schnittstellen wie in den Einstellungen; am Ende setupDone = true.
   Schritte: Willkommen · Apps · Seitenleiste · Anmelden (großes Fenster) · Leistung · Fertig */
(() => {
  const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  async function api(method, url, body) {
    const r = await fetch(url, {method, headers: {'Content-Type': 'application/json'}, body: body === undefined ? undefined : JSON.stringify(body)});
    let j = {}; try { j = await r.json(); } catch (e) { /* leer */ }
    if (!r.ok) throw new Error(j.message || tx('setup.fehler', {status: r.status}));
    return j;
  }
  const host = u => { try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase(); } catch (e) { return ''; } };
  const rid = () => 'c' + Math.random().toString(16).slice(2, 10);
  const motion = (fn, el, ...a) => { if (window.M && M[fn]) M[fn](el, ...a); };

  /* Vorschläge: beliebte Web-Apps (keine Anmeldedaten, nur Adressen) */
  const SUGGEST = [
    [tx('setup.chatgpt'), 'https://chatgpt.com', '#19c37d', tx('setup.ki')], [tx('setup.claude'), 'https://claude.ai', '#d97757', tx('setup.ki')],
    [tx('setup.gemini'), 'https://gemini.google.com/app', '#6096ff', tx('setup.ki')], [tx('setup.copilot'), 'https://copilot.microsoft.com', '#966eff', tx('setup.ki')],
    [tx('setup.gmail'), 'https://mail.google.com', '#ea4335', tx('setup.mail')], [tx('setup.outlook'), 'https://outlook.live.com/mail/', '#0f6cbd', tx('setup.mail')],
    [tx('setup.whatsapp'), 'https://web.whatsapp.com', '#25d366', tx('setup.chat')], [tx('setup.youtube'), 'https://www.youtube.com', '#ff3d3d', tx('setup.video')],
    [tx('setup.notion'), 'https://www.notion.so', '#9b9a97', tx('setup.notizen')], [tx('setup.googleDrive'), 'https://drive.google.com', '#1fa463', tx('setup.dateien')],
  ];
  const PERF = [
    [tx('setup.sparsam'), tx('setup.wenigArbeitsspeicherGezeigte'),
      {preload: 'start', keep: 'page', sleep: 60, freeze: true, idle: 1}],
    [tx('setup.ausgewogen'), tx('setup.empfohlenAppsLadenBeimErsten'),
      {preload: 'start', keep: 'ws', sleep: 60, freeze: true, idle: 0}],
    [tx('setup.allesBereit'), tx('setup.alleAppsLadenSofortBleiben'),
      {preload: 'all', keep: 'ws', sleep: 0, freeze: false, idle: 0}],
  ];
  const STEPS = [tx('setup.willkommen'), tx('setup.apps'), tx('setup.seitenleiste'), tx('setup.anmelden'), tx('setup.leistung'), tx('setup.fertig')];

  const cfg = BOOT.cfg || {apps: [], groups: [], profiles: [], logos: []};
  const isWeb = a => a.url && (!a.mode || a.mode === 'web');
  /* Auswahl aus dem gespeicherten Stand, bei jedem Öffnen neu (sonst käme Verworfenes beim nächsten Mal zurück) */
  let S;
  function fresh() {
    S = {step: 0, saved: false, perf: 1, perf0: 1, prefs: null,      // perf: Nummer der Stufe, -1 = eigene Einstellungen behalten
      apps: [], custom: '',                                          // custom: getippte eigene Adresse
      side: JSON.parse(JSON.stringify(BOOT.side || {panes: ['todo', 'lyrics'], notes: {provider: 'local'}, cal: {provider: 'local'}})),
      todo: (BOOT.todo || {}).provider || 'local', opened: new Set()};
    // App-Liste: vorhandene Web-Apps (angehakt) + Vorschläge, die es noch nicht gibt
    cfg.apps.filter(isWeb).forEach(a => S.apps.push({id: a.id, name: a.name, url: a.url, color: a.color, on: true, old: true}));
    SUGGEST.forEach(([name, url, color, tag]) => {
      if (!S.apps.some(a => host(a.url) === host(url))) S.apps.push({name, url, color, tag, on: false});
    });
    S.sideSaved = JSON.stringify(S.side); S.todoSaved = S.todo;    // nur Geändertes speichern
  }

  /* ---------- Gerüst ---------- */
  const css = mk('style');
  css.textContent = `
#setup{position:fixed;inset:0;z-index:80;display:grid;place-items:center;background:rgba(4,6,10,.72);backdrop-filter:blur(6px)}
#setup .su-box{width:min(760px,calc(100vw - 40px));max-height:calc(100vh - 60px);display:flex;flex-direction:column;border-radius:18px;
  border:1px solid var(--line);background:var(--card,#10141c);box-shadow:0 24px 70px color-mix(in srgb,var(--shade) 55%,transparent);overflow:hidden}
#setup .su-steps{display:flex;gap:6px;padding:16px 22px 0}
#setup .su-steps i{flex:1;height:4px;border-radius:2px;background:var(--line);transition:var(--fade)}
#setup .su-steps i.on{background:rgb(var(--cover)/.85)}
#setup .su-body{padding:18px 24px 8px;overflow:auto;flex:1}
#setup h2{margin:0 0 6px;font-size:1.35rem}#setup h3{margin:16px 0 8px;font-size:.78rem;letter-spacing:.12em;text-transform:uppercase;color:var(--sub)}
#setup p{margin:0 0 10px;color:var(--sub);font-size:.9rem;line-height:1.45}
#setup .su-foot{display:flex;gap:10px;align-items:center;padding:14px 22px;border-top:1px solid var(--line)}
#setup .su-foot .sp{flex:1}#setup .su-msg{font-size:.82rem;color:var(--sub)}
#setup .su-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:8px}
#setup .su-app{display:flex;align-items:center;gap:9px;padding:9px 11px;border-radius:11px;border:1px solid var(--line);background:rgb(var(--grey)/.03);cursor:pointer;font-size:.86rem}
#setup .su-app.on{border-color:rgb(var(--cover)/.7);background:rgb(var(--cover)/.12)}
#setup .su-app b{width:10px;height:10px;border-radius:50%;flex:none}#setup .su-app span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#setup .su-app small{color:var(--sub);font-size:.75rem;font-weight:500}
#setup .su-row{display:flex;gap:8px;margin-top:10px}#setup .su-row input{flex:1}
#setup .su-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:10px}
#setup .su-card{display:flex;flex-direction:column;gap:4px;align-items:flex-start;text-align:left;padding:12px 14px;border-radius:12px;border:1px solid var(--line);
  background:rgb(var(--grey)/.03);color:var(--sub);font:inherit;cursor:pointer}
#setup .su-card b{color:var(--text);font-size:.92rem}#setup .su-card small{font-size:.76rem;font-weight:500;line-height:1.4}
#setup .su-card.on{border-color:rgb(var(--cover)/.7);background:rgb(var(--cover)/.12)}
#setup .su-list{display:flex;flex-direction:column;gap:6px}
#setup .su-li{display:flex;align-items:center;gap:10px;padding:8px 12px;border-radius:10px;border:1px solid var(--line)}
#setup .su-li span{flex:1}#setup .su-li em{font-style:normal;font-size:.78rem;font-weight:500;color:var(--sub)}
#setup .su-sel{display:flex;align-items:center;gap:10px;margin:6px 0}#setup .su-sel label{min-width:110px;font-size:.88rem}`;
  const root = mk('div'); root.id = 'setup'; root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', tx('setup.einrichtung'));
  const box = mk('div', 'su-box'), bar = mk('div', 'su-steps'), body = mk('div', 'su-body'), foot = mk('div', 'su-foot');
  const back = mk('button', 'btn ghost', tx('setup.zurueck')), skip = mk('button', 'btn ghost', BOOT.setup ? tx('setup.spaeterEinrichten') : tx('setup.schliessen')), msg = mk('span', 'su-msg'), next = mk('button', 'btn', tx('setup.weiter'));
  [back, skip, next].forEach(b => { b.type = 'button'; });
  foot.append(back, skip, mk('span', 'sp'), msg, next);
  STEPS.forEach(t => { const i = mk('i'); i.title = t; bar.append(i); });
  bar.setAttribute('role', 'img');
  box.append(bar, body, foot); root.append(box);

  function open() {
    if (root.isConnected) return;
    fresh();
    document.head.append(css); document.body.append(root);
    window.SETUP_OPEN = true; if (window.reportHole) reportHole();
    draw(); motion('pop', box); next.focus({preventScroll: true});
    readPerf();
  }
  function close(reload) {
    window.SETUP_OPEN = false;
    root.remove(); css.remove();
    if (reload) { if (window.saveGraphs) saveGraphs(); location.reload(); } else if (window.reportHole) reportHole();
  }
  window.setupOpen = open;

  /* eingestellte Stufe vorwählen; eigene Feineinstellungen erscheinen als „Wie bisher“ */
  async function readPerf() {
    const s = S;
    try {
      s.prefs = (await api('GET', '/api/system/prefs')).prefs || {};
      s.perf = PERF.findIndex(([, , v]) => Object.keys(v).every(k => v[k] === s.prefs[k]));
    } catch (e) { s.perf = -1; }
    s.perf0 = s.perf;
    if (S.step === 4) draw();
  }

  /* ---------- Schritte ---------- */
  const signinItems = () => {
    const out = S.apps.filter(a => a.on && a.id).map(a => [a.id, a.name, a.color]);
    const panes = S.side.panes || [];
    if (panes.includes('todo') && S.todo === 'mstodo') out.unshift(['todo', tx('setup.microsoftToDoSeitenleiste'), '#2564cf']);
    if (panes.includes('notes') && ['keep', 'onenote', 'sticky'].includes(S.side.notes.provider)) out.unshift(['notes', tx('setup.notizenSeitenleiste'), '#f5ba14']);
    if (panes.includes('cal') && ['google', 'outlook'].includes(S.side.cal.provider)) out.unshift(['cal', tx('setup.kalenderSeitenleiste'), '#38bdf8']);
    return out;
  };
  function select(label, value, opts, onChange) {
    const row = mk('div', 'su-sel'), l = mk('label', '', label), s = mk('select');
    // anderer Anbieter aus den Einstellungen (z. B. Website, Google Tasks): als „Wie bisher“ anbieten statt falsch anzuzeigen
    if (!opts.some(([v]) => v === value)) opts = [[value, tx('setup.wieBisherEinstellungen')], ...opts];
    opts.forEach(([v, t]) => { const o = mk('option', '', t); o.value = v; s.append(o); });
    s.value = value; s.onchange = () => onChange(s.value);
    row.append(l, s); return row;
  }
  /* getippte eigene Adresse übernehmen („Hinzufügen“ und „Weiter“); Ungültiges wird gemeldet */
  function takeCustom() {
    if (!S.custom.trim()) return;
    const u = normUrl(S.custom), bad = t => { const i = body.querySelector('.su-row input'); if (i) i.focus(); throw new Error(t); };
    if (!urlOk(u)) bad(tx('setup.keineGueltigeAdresseBeispiel'));
    if (S.apps.some(a => a.on && host(a.url) === host(u))) bad(tx('setup.dieseSeiteSchonAusgewaehlt'));
    S.apps.push({name: nameOf(u), url: u, color: '#7c8cff', on: true}); S.custom = '';
  }
  const VIEWS = [
    () => {
      body.append(mk('h2', '', tx('setup.willkommenDashboard')),
        mk('p', '', tx('setup.wenigenSchrittenRichtestWas')),
        mk('p', '', tx('setup.allesLaesstSichSpaeterUnter')));
    },
    () => {
      body.append(mk('h2', '', tx('setup.welcheAppsMoechtest')),
        mk('p', '', tx('setup.jedeAppOeffnetSichTabGrossen')));
      if (S.apps.some(a => a.old)) body.append(mk('p', '', tx('setup.abgewaehlteVorhandeneApps')));
      const grid = mk('div', 'su-grid');
      S.apps.forEach(a => {
        const c = mk('label', 'su-app' + (a.on ? ' on' : '')), dot = mk('b');
        dot.style.background = a.color || '#888';
        c.append(dot, mk('span', '', a.name), mk('small', '', a.tag || (a.old ? tx('setup.vorhanden') : host(a.url))));
        c.tabIndex = 0; c.setAttribute('role', 'checkbox'); c.setAttribute('aria-checked', String(a.on));
        const flip = () => { a.on = !a.on; c.classList.toggle('on', a.on); c.setAttribute('aria-checked', String(a.on)); };
        c.onclick = flip; c.onkeydown = e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); flip(); } };
        grid.append(c);
      });
      const row = mk('div', 'su-row'), inp = mk('input', 'tdin'), add = mk('button', 'btn small', tx('setup.hinzufuegen'));
      inp.placeholder = tx('setup.eigeneAdresseZBWebTelegram'); inp.spellcheck = false; add.type = 'button';
      inp.setAttribute('aria-label', tx('setup.eigeneAdresse')); inp.value = S.custom; inp.oninput = () => { S.custom = inp.value; };
      add.onclick = () => { try { takeCustom(); draw(); } catch (e) { msg.textContent = e.message; } };
      inp.onkeydown = e => { if (e.key === 'Enter') add.click(); };
      row.append(inp, add);
      body.append(grid, row);
    },
    () => {
      body.append(mk('h2', '', tx('setup.seitenleiste')),
        mk('p', '', tx('setup.leisteRandZeigtWerkzeuge')));
      const panes = new Set(S.side.panes || []);
      const grid = mk('div', 'su-grid');
      [['todo', tx('setup.toDo')], ['notes', tx('setup.notizen')], ['cal', tx('setup.kalender')], ['lyrics', tx('setup.lyrics')]].forEach(([k, t]) => {
        const c = mk('label', 'su-app' + (panes.has(k) ? ' on' : '')); c.append(mk('span', '', t)); c.tabIndex = 0; c.dataset.k = k;
        c.setAttribute('role', 'checkbox'); c.setAttribute('aria-checked', String(panes.has(k)));
        c.onkeydown = e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); c.click(); } };
        c.onclick = () => {
          if (panes.has(k)) { if (panes.size > 1) panes.delete(k); } else panes.add(k);
          S.side.panes = (S.side.panes || []).filter(x => panes.has(x) || !['todo', 'notes', 'cal', 'lyrics'].includes(x));
          panes.forEach(x => { if (!S.side.panes.includes(x)) S.side.panes.push(x); });
          draw();
        };
        grid.append(c);
      });
      body.append(mk('h3', '', tx('setup.bereiche')), grid, mk('h3', '', tx('setup.anbieter')));
      if (panes.has('todo')) body.append(select(tx('setup.toDo'), S.todo, [['local', tx('setup.lokaleListeOhneKonto')], ['mstodo', tx('setup.microsoftToDoAnmeldung')]], v => { S.todo = v; }));
      if (panes.has('notes')) body.append(select(tx('setup.notizen'), S.side.notes.provider, [['local', tx('setup.lokaleNotizen')], ['keep', tx('setup.googleNotizen')], ['onenote', tx('setup.onenote')], ['sticky', tx('setup.kurznotizenWindows')]], v => { S.side.notes.provider = v; }));
      if (panes.has('cal')) body.append(select(tx('setup.kalender'), S.side.cal.provider, [['local', tx('setup.lokalerKalenderIcalAbos')], ['google', tx('setup.googleKalender')], ['outlook', tx('setup.outlookKalender')]], v => { S.side.cal.provider = v; }));
    },
    () => {
      body.append(mk('h2', '', tx('setup.anmelden')),
        mk('p', '', tx('setup.optionalMeldeDichJetztBei')));
      const items = signinItems(), list = mk('div', 'su-list');
      if (!items.length) list.append(mk('p', '', tx('setup.nichtsTunAuswahlBrauchtKeine')));
      items.forEach(([key, name, color]) => {
        const li = mk('div', 'su-li'), dot = mk('b'), st = mk('em', '', S.opened.has(key) ? tx('setup.fensterGeoeffnet') : ''), b = mk('button', 'btn small', tx('setup.anmelden'));
        dot.style.cssText = 'width:10px;height:10px;border-radius:50%;background:' + (color || '#888');
        b.type = 'button';
        b.onclick = async () => {
          const ok = window.signIn ? await signIn(key) : false;
          if (ok) S.opened.add(key);
          st.textContent = ok ? tx('setup.fensterGeoeffnetDanach') : tx('setup.konnteNichtGeoeffnetWerden');
        };
        li.append(dot, mk('span', '', name), st, b); list.append(li);
      });
      body.append(list);
    },
    () => {
      body.append(mk('h2', '', tx('setup.leistung')),
        mk('p', '', tx('setup.jedeGeladeneWebAppBraucht')));
      const cards = mk('div', 'su-cards');
      const cardsOf = PERF.map(([name, desc], i) => [name, desc, i]);
      if (S.perf < 0 || S.own) { S.own = true; cardsOf.unshift([tx('setup.wieBisher'), tx('setup.eigenenFeineinstellungen'), -1]); }
      cardsOf.forEach(([name, desc, i]) => {
        const c = mk('button', 'su-card' + (S.perf === i ? ' on' : '')); c.type = 'button'; c.dataset.k = 'p' + i; c.setAttribute('aria-pressed', String(S.perf === i));
        c.append(mk('b', '', name), mk('small', '', desc));
        c.onclick = () => { S.perf = i; draw(); };
        cards.append(c);
      });
      body.append(cards);
    },
    () => {
      body.append(mk('h2', '', tx('setup.fertig2')),
        mk('p', '', tx('setup.dashboardLaedtGleichNeuTipps')));
    },
  ];

  /* ---------- Speichern beim Verlassen eines Schritts ---------- */
  const appsTouched = () => S.apps.some(a => a.on !== !!a.old);
  async function saveApps() {
    if (S.custom.trim()) { takeCustom(); draw(); }
    if (!appsTouched()) return;
    const off = S.apps.filter(a => a.old && !a.on).map(a => tx('setup.inAnfuehrung', {name: a.name}));
    if (off.length && !await UI.confirm(tx('setup.ausDashboardEntferntSamtLogo', {off: off.join(', '), n: off.length}),
      {title: tx('setup.appsEntfernen', {n: off.length}), ok: tx('setup.entfernen'), no: tx('setup.zurueckAuswahl'), danger: true})) return false;
    const keep = cfg.apps.filter(a => !isWeb(a) || S.apps.some(x => x.old && x.id === a.id && x.on));
    const fresh = S.apps.filter(a => a.on && !a.old);
    if (keep.length + fresh.length > 30) throw new Error(tx('setup.maximal30AppsWaehlePaarAb'));
    fresh.forEach(a => {
      a.id = a.id || rid();
      keep.push({id: a.id, name: a.name, url: a.url, color: a.color, icon: '', groups: [], hidden: false, profile: '', start: false, mode: 'web'});
    });
    const j = {apps: keep, groups: cfg.groups, profiles: cfg.profiles, logos: cfg.logos || [], autostart: BOOT.autostart !== false};
    try { await UI.save('/api/apps', j); } catch (e) { throw new Error(tx('setup.appsNichtGespeichert', {message: e.message})); }
    S.apps.forEach(a => { a.old = a.on; });
    cfg.apps = keep; S.saved = true;
  }
  async function saveSide() {
    if (S.todo !== S.todoSaved) { await UI.save('/api/todo/prefs', {provider: S.todo}); S.todoSaved = S.todo; S.saved = true; }
    const now = JSON.stringify(S.side);
    if (now !== S.sideSaved) { await UI.save('/api/side', S.side); S.sideSaved = now; S.saved = true; }
  }
  async function savePerf() {
    if (S.perf < 0) return;                                   // eigene Einstellungen: nichts anfassen
    const i = S.perf, p = (await api('GET', '/api/system/prefs')).prefs || {}, v = PERF[i][2];
    if (!Object.keys(v).every(k => p[k] === v[k])) {
      await UI.save('/api/system/prefs', Object.assign({}, p, v));
      BOOT.preloadAll = v.preload === 'all';
    }
    S.perf0 = i;
  }
  const SAVE = [null, saveApps, saveSide, null, savePerf, null];

  function draw() {
    body.textContent = ''; msg.textContent = '';
    [...bar.children].forEach((b, i) => b.classList.toggle('on', i <= S.step));
    bar.setAttribute('aria-label', tx('setup.schritt', {step: S.step + 1, steps: STEPS.length, step2: STEPS[S.step]}));
    VIEWS[S.step]();
    back.hidden = S.step === 0 || S.step === STEPS.length - 1;
    skip.hidden = S.step === STEPS.length - 1;
    next.textContent = S.step === 0 ? tx('setup.losGehtS') : S.step === STEPS.length - 1 ? tx('setup.fertig') : tx('setup.weiter');
  }
  async function go(d) {
    next.disabled = back.disabled = true;
    try {
      if (d > 0 && SAVE[S.step]) { msg.textContent = tx('setup.speichere'); if (await SAVE[S.step]() === false) { msg.textContent = ''; return; } }
      if (S.step === STEPS.length - 1 && d > 0) { await finish(); return; }
      S.step = Math.max(0, Math.min(STEPS.length - 1, S.step + d));
      draw(); motion('swap', body, d);
    } catch (e) { msg.textContent = e.message || tx('setup.speichernFehlgeschlagen'); }
    finally { next.disabled = back.disabled = false; }
  }
  async function finish() {
    try { await api('POST', '/api/settings', {setupDone: true}); } catch (e) { /* nicht schlimm: erscheint beim nächsten Start erneut */ }
    close(true);
  }
  next.onclick = () => go(1);
  back.onclick = () => go(-1);
  /* offene Auswahl aller Schritte (auch nach „Zurück“), die beim Schließen verloren ginge */
  const unsaved = () => appsTouched() || !!S.custom.trim() || S.todo !== S.todoSaved || JSON.stringify(S.side) !== S.sideSaved || S.perf !== S.perf0;
  let asking = false;
  skip.onclick = async () => {
    if (asking || next.disabled) return;
    if (unsaved()) {
      asking = true;
      const ok = await UI.confirm(tx('setup.auswahlNochNichtVollstaendig'), {title: tx('setup.einrichtungSchliessen'), ok: tx('setup.verwerfen'), no: tx('setup.weiterEinrichten'), danger: true});
      asking = false; if (!ok) return;
    }
    if (BOOT.setup) UI.note(tx('setup.einrichtungFindestJederzeit'), {ms: 7000});
    try { await api('POST', '/api/settings', {setupDone: true}); } catch (e) { /* s. o. */ }
    close(S.saved);
  };
  root._esc = () => skip.click();

  open();
})();
