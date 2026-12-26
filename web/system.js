/* Einstellungen → Dashboard: „Start & Verhalten“ und „Daten & Speicher“, dazu „Öffnen als“ (Web / Desktop-App) pro App */
(() => {
  const $ = id => document.getElementById(id);
  let DESK = {};             // App-ID → {name, program}: Apps mit installierter Desktop-Version
  let PREFS = null;

  const fmtSize = b => {
    b = +b || 0;
    if (b < 1024 * 1024) return Math.max(0, Math.round(b / 1024)) + ' KB';
    if (b < 1024 ** 3) return (b / 1024 / 1024).toFixed(b < 10 * 1024 * 1024 ? 1 : 0).replace('.', ',') + ' MB';
    return (b / 1024 ** 3).toFixed(2).replace('.', ',') + ' GB';
  };
  const msg = (t, ok) => { const m = $('du-msg'); m.textContent = t || ''; m.classList.toggle('ok', !!ok); };
  async function getJson(url) { const r = await fetch(url, {cache: 'no-store'}); if (!r.ok) throw new Error(r.status); return r.json(); }
  async function postJson(url, body) {
    const r = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body || {})});
    let j = {}; try { j = await r.json(); } catch (e) { /* leer */ }
    if (!r.ok) throw new Error(j.message || 'Fehler ' + r.status);
    return j;
  }
  const setVal = (id, v) => { const s = $(id); if (!s) return; s.value = String(v); if (s.selectedIndex < 0) s.selectedIndex = 0; if (window.ddRefresh) ddRefresh(s); };

  /* Gefährliche Knöpfe: erst beim zweiten Klick innerhalb von 4 s ausführen */
  function confirmBtn(btn, text, run) {
    const label = btn.textContent;
    btn.onclick = async () => {
      if (btn.disabled) return;
      if (!btn._armed) {
        btn._armed = true; btn.classList.add('armed'); btn.textContent = 'Wirklich?';
        msg(text);
        clearTimeout(btn._t); btn._t = setTimeout(() => { btn._armed = false; btn.classList.remove('armed'); btn.textContent = label; msg(''); }, 4000);
        return;
      }
      clearTimeout(btn._t); btn._armed = false; btn.classList.remove('armed'); btn.textContent = label;
      btn.disabled = true;
      try { await run(); } catch (e) { msg(e.message || 'Fehlgeschlagen.'); } finally { btn.disabled = false; }
    };
  }
  function restarting(t) {
    msg(t || 'Dashboard startet neu …', true);
    document.body.classList.add('restarting');
  }

  /* ---------- Start & Verhalten ---------- */
  async function fillPrefs() {
    try {
      const j = await getJson('/api/system/prefs');
      PREFS = j.prefs || {};
      setVal('sys-start', PREFS.start || 'normal');
      setVal('sys-sleep', PREFS.sleep ?? 60); setVal('sys-keep', PREFS.keep || 'ws'); setVal('sys-idle', PREFS.idle ?? 0);
      setVal('sys-preload', PREFS.preload || 'start');
      $('sys-freeze').checked = PREFS.freeze !== false;
      $('sys-fix').checked = PREFS.autoFix !== false; $('sys-upd').checked = PREFS.updCheck !== false;
      drawPerf();
      const w = $('sys-win'); w.checked = !!j.winAutostart; w.disabled = !!j.testRun;
      $('sys-win-hint').textContent = j.testRun ? 'In dieser Testinstanz nicht verfügbar.'
        : 'Legt eine Verknüpfung im Autostart-Ordner von Windows an (shell:startup).';
    } catch (e) { PREFS = null; $('sys-win-hint').textContent = 'Einstellungen konnten nicht geladen werden.'; }
  }
  window.sysSave = async () => {
    if (!PREFS) return;     // nie geladen → nichts überschreiben
    const body = {start: $('sys-start').value, sleep: +$('sys-sleep').value, keep: $('sys-keep').value, freeze: $('sys-freeze').checked,
                  idle: +$('sys-idle').value, autoFix: $('sys-fix').checked, updCheck: $('sys-upd').checked, preload: $('sys-preload').value};
    if (!$('sys-win').disabled) body.winAutostart = $('sys-win').checked;
    await postJson('/api/system/prefs', body);
    BOOT.preloadAll = body.preload === 'all';   // gilt sofort, auch ohne Neuladen der Seite
  };

  /* ---------- Leistung & Speicher ---------- */
  // Stufen = fertige Kombinationen der Feineinstellungen; „Ausgewogen“ entspricht dem Auslieferungszustand
  const PERF = [
    ['Sparsam', 'Nur die gezeigte App bleibt im Speicher, andere schlafen nach 1 Minute eingefroren. Minimiert wird alles ausgelagert.',
      {preload: 'start', keep: 'page', sleep: 60, freeze: true, idle: 1}],
    ['Ausgewogen', 'Der Arbeitsbereich bleibt im Speicher, andere Apps schlafen nach 1 Minute eingefroren. Apps laden beim ersten Klick.',
      {preload: 'start', keep: 'ws', sleep: 60, freeze: true, idle: 0}],
    ['Alles bereit', 'Alle Apps des Arbeitsbereichs laden sofort und schlafen nie. Schnellster Wechsel, braucht am meisten Speicher.',
      {preload: 'all', keep: 'ws', sleep: 0, freeze: false, idle: 0}],
  ];
  const perfNow = () => ({preload: $('sys-preload').value, keep: $('sys-keep').value, sleep: +$('sys-sleep').value,
                          freeze: $('sys-freeze').checked, idle: +$('sys-idle').value});
  function drawPerf() {
    const box = $('perf-presets'); if (!box) return;
    const cur = perfNow();
    box.textContent = '';
    PERF.forEach(([name, desc, v]) => {
      const b = document.createElement('button'); b.type = 'button';
      b.className = 'perf-pre' + (Object.keys(v).every(k => v[k] === cur[k]) ? ' on' : '');
      const n = document.createElement('b'); n.textContent = name;
      const s = document.createElement('small'); s.textContent = desc;
      b.append(n, s);
      b.onclick = () => {
        setVal('sys-preload', v.preload); setVal('sys-keep', v.keep); setVal('sys-sleep', v.sleep); setVal('sys-idle', v.idle);
        $('sys-freeze').checked = v.freeze;
        drawPerf();
      };
      box.append(b);
    });
  }
  ['sys-preload', 'sys-keep', 'sys-sleep', 'sys-idle', 'sys-freeze'].forEach(id => $(id).addEventListener('change', drawPerf));

  async function fillRam() {
    const list = $('ram-list');
    try {
      const u = await getJson('/api/system/ram');
      list.textContent = '';
      (u.items || []).forEach(it => {
        const r = document.createElement('div'); r.className = 'du-row';
        const n = document.createElement('span'); n.className = 'du-n';
        n.textContent = it.kind === 'profile' ? 'Profil „' + it.name + '“' : it.name;
        const sub = [];
        if (it.apps && it.apps.length) sub.push(it.apps.join(', '));
        if (it.procs > 1) sub.push(it.procs + ' Prozesse');
        if (sub.length) { const s = document.createElement('small'); s.textContent = sub.join(' · '); n.append(s); }
        const v = document.createElement('b'); v.textContent = fmtSize(it.bytes);
        r.append(n, v); list.append(r);
      });
      if (!(u.items || []).some(i => i.kind === 'profile')) {
        const p = document.createElement('p'); p.className = 'sethint'; p.textContent = 'Gerade ist keine Web-App geladen.'; list.append(p);
      }
      const t = document.createElement('div'); t.className = 'du-row du-sum';
      t.append(Object.assign(document.createElement('span'), {textContent: 'Gesamt im Arbeitsspeicher'}), Object.assign(document.createElement('b'), {textContent: fmtSize(u.total)}));
      list.append(t);
    } catch (e) { list.innerHTML = '<p class="sethint">Arbeitsspeicher konnte nicht gemessen werden.</p>'; }
  }
  $('ram-refresh').onclick = fillRam;

  /* ---------- Daten & Speicher ---------- */
  function profOptions(sel, profiles, all) {
    const keep = sel.value; sel.textContent = '';
    if (all) { const o = document.createElement('option'); o.value = '*'; o.textContent = 'Alle Profile'; sel.append(o); }
    profiles.forEach(p => { const o = document.createElement('option'); o.value = p.dir; o.textContent = p.name; sel.append(o); });
    if ([...sel.options].some(o => o.value === keep)) sel.value = keep;
    if (window.ddRefresh) ddRefresh(sel);
  }
  async function fillUsage() {
    const list = $('du-list');
    try {
      const u = await getJson('/api/system/usage');
      list.textContent = '';
      const row = (name, size, sub) => {
        const r = document.createElement('div'); r.className = 'du-row';
        const n = document.createElement('span'); n.className = 'du-n'; n.textContent = name;
        if (sub) { const s = document.createElement('small'); s.textContent = sub; n.append(s); }
        const v = document.createElement('b'); v.textContent = fmtSize(size);
        r.append(n, v); list.append(r);
      };
      let total = 0;
      (u.profiles || []).forEach(p => { total += p.size; row('Profil „' + p.name + '“', p.size, 'davon Cache ' + fmtSize(p.cache)); });
      if (!(u.profiles || []).length) row('Anmelde-Profile', 0, 'noch keine');
      row('Dashboard-Oberfläche', u.ui); row('Erweiterungen', u.extensions); row('Symbole (Favicons)', u.icons);
      row('Einstellungen & lokale Daten', u.data); row('Protokolle', u.logs);
      total += (u.ui || 0) + (u.extensions || 0) + (u.icons || 0) + (u.data || 0) + (u.logs || 0);
      const t = document.createElement('div'); t.className = 'du-row du-sum';
      t.append(Object.assign(document.createElement('span'), {textContent: 'Gesamt'}), Object.assign(document.createElement('b'), {textContent: fmtSize(total)}));
      list.append(t);
      const f = document.createElement('p'); f.className = 'sethint'; f.textContent = u.folder; list.append(f);
      profOptions($('du-cprof'), u.profiles || [], true);
      profOptions($('du-rprof'), u.profiles || [], false);
      $('du-rprofile').disabled = !(u.profiles || []).length;
    } catch (e) { list.innerHTML = '<p class="sethint">Speicherbelegung konnte nicht ermittelt werden.</p>'; }
  }

  $('du-cache').onclick = async () => {
    const b = $('du-cache'); b.disabled = true; msg('Cache wird geleert …', true);
    try { const j = await postJson('/api/system/cache'); msg(fmtSize(j.freed) + ' freigegeben.', true); fillUsage(); }
    catch (e) { msg(e.message); } finally { b.disabled = false; }
  };
  confirmBtn($('du-cookies'), 'Alle Anmeldungen im gewählten Profil gehen verloren. Nochmal klicken zum Löschen.', async () => {
    const j = await postJson('/api/system/cookies', {profile: $('du-cprof').value || '*'});
    msg('Cookies gelöscht – du bist dort abgemeldet' + (j.profiles ? ' (geöffnete Apps laden neu).' : '.'), true);
    fillUsage();
  });
  confirmBtn($('du-rprofile'), 'Das Profil wird beim Neustart vollständig gelöscht (Anmeldungen, Verlauf, Cache). Nochmal klicken.', async () => {
    await postJson('/api/system/reset', {kind: 'profile:' + $('du-rprof').value});
    restarting();
  });
  confirmBtn($('du-rset'), 'Apps, Gruppen, Layout und Aussehen werden auf den Auslieferungszustand gesetzt. Anmeldungen bleiben. Nochmal klicken.', async () => {
    await postJson('/api/system/reset', {kind: 'settings'});
    restarting();
  });
  confirmBtn($('du-rall'), 'ALLES wird gelöscht: Einstellungen, Notizen, Kalender, Aufgaben, Anmeldungen, Erweiterungen. Nochmal klicken.', async () => {
    await postJson('/api/system/reset', {kind: 'all'});
    restarting();
  });
  $('du-export').onclick = async () => {
    try {
      const j = await getJson('/api/system/export');
      const d = new Date(), p = n => String(n).padStart(2, '0');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(j, null, 2)], {type: 'application/json'}));
      a.download = `dashboard-sicherung-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.json`;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      msg('Sicherung erstellt (ohne Anmeldungen und geheime Schlüssel).', true);
    } catch (e) { msg('Sicherung fehlgeschlagen.'); }
  };
  $('du-import').onclick = () => { $('du-file').value = ''; $('du-file').click(); };
  $('du-file').onchange = async () => {
    const f = $('du-file').files[0]; if (!f) return;
    if (f.size > 20 * 1024 * 1024) { msg('Datei ist zu groß.'); return; }
    let data;
    try { data = JSON.parse(await f.text()); } catch (e) { msg('Keine gültige Sicherungsdatei.'); return; }
    try { await postJson('/api/system/import', data); restarting('Sicherung eingespielt – Dashboard startet neu …'); }
    catch (e) { msg(e.message || 'Einspielen fehlgeschlagen.'); }
  };
  $('du-folder').onclick = () => postJson('/api/system/open/folder').catch(e => msg(e.message));
  $('du-log').onclick = () => postJson('/api/system/open/log').catch(e => msg(e.message));
  $('du-restart').onclick = async () => { try { await postJson('/api/system/restart'); restarting(); } catch (e) { msg(e.message); } };

  /* ---------- Öffnen als: Web / Desktop-App ---------- */
  async function fillDesk() {
    try { DESK = (await getJson('/api/system/desktop')).apps || {}; } catch (e) { DESK = {}; }
  }
  window.sysDrawMode = a => {
    const sec = $('pop-modesec'), sel = $('pop-mode'); if (!sec) return;
    const native = a && (a.mode === 'app' || a.mode === 'appw'), d = a && DESK[a.id];
    sec.hidden = !d && !native;
    if (sec.hidden) return;
    // Windows-App vom PC: im Dashboard (Fenster eingebettet) oder eigenes Fenster; Website: Web-Ansicht oder installierte Desktop-App
    const opts = native ? [['app', 'Im Dashboard (Fenster eingebettet)'], ['appw', 'Als eigenes Fenster']]
      : [['web', 'Web-Ansicht im Dashboard'], ['desktop', 'Desktop-App im Dashboard (' + (d.program || d.name) + ')'], ['desktopw', 'Desktop-App als eigenes Fenster']];
    sel.replaceChildren(...opts.map(([v, t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; return o; }));
    sel.value = opts.some(o => o[0] === a.mode) ? a.mode : opts[0][0];
    if (window.ddRefresh) ddRefresh(sel);
    sel.onchange = () => { if (a) a.mode = sel.value; };
  };

  /* ---------- Updates (GitHub) ---------- */
  const esc = t => String(t ?? '').replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[c]);
  let updBusy = false;
  // Patchnotes (kleines Markdown: **Überschrift**, - Punkte, `Code`, Links als Text) → HTML, alles maskiert
  const inline = t => esc(t).replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  function notesHtml(md) {
    let out = '', list = false;
    for (const raw of String(md || '').split('\n')) {
      const l = raw.trim(), li = l.match(/^[-*] (.+)/), h = l.match(/^\*\*([^*]+)\*\*$/) || l.match(/^#+ (.+)/);
      if (!li && list) { out += '</ul>'; list = false; }
      if (li) { if (!list) { out += '<ul>'; list = true; } out += `<li>${inline(li[1])}</li>`; }
      else if (h) out += `<div class="up-kind${/behoben|fix/i.test(h[1]) ? ' fix' : ''}">${esc(h[1])}</div>`;
      else if (l) out += `<p>${inline(l)}</p>`;
    }
    return out + (list ? '</ul>' : '');
  }
  const deDate = d => /^\d{4}-\d\d-\d\d$/.test(d) ? d.split('-').reverse().join('.') : '';
  const itemsHtml = items => items.map(i => `<div class="up-ver">Version ${esc(i.version)}<span>${deDate(i.date)}</span></div><div class="up-notes">${notesHtml(i.notes) || '<p>Keine Angaben zu den Änderungen.</p>'}</div>`).join('');
  function updShow(html) { const r = $('upd-res'); r.hidden = !html; r.innerHTML = html || ''; }
  async function updCheck() {
    const b = $('upd-check');
    b.disabled = true; b.textContent = 'Suche …';
    try {
      const j = await getJson('/api/update/check');
      $('upd-cur').textContent = j.current;
      if (!j.ok) updShow(`<p class="upd-msg bad">${esc(j.error)}</p>`);
      else if (!j.newer) updShow(`<p class="upd-msg ok">✓ Du hast die neueste Version (${esc(j.latest)}).</p>`);
      else {
        updShow(`<div class="upd-new"><b>Version ${esc(j.latest)} ist verfügbar</b><span>${fmtSize(j.size)}</span></div>`
          + `<div class="up-list" tabindex="0">${itemsHtml(j.notes || [])}</div>`
          + `<div class="upd-act"><button class="btn small" id="upd-go" type="button">Jetzt installieren</button><span class="upd-msg" id="upd-st"></span></div>`);
        $('upd-go').onclick = updInstall;
      }
    } catch (e) { updShow('<p class="upd-msg bad">Suche fehlgeschlagen.</p>'); }
    b.disabled = false; b.textContent = 'Nach Updates suchen';
  }
  // lädt und startet das Update; Knopf und Statuszeile je nach Ort (Einstellungen oder Meldung)
  const updInstall = () => runInstall($('upd-go'), $('upd-st'));
  async function runInstall(go, st, pct) {
    if (updBusy) return;
    updBusy = true;
    go.disabled = true; $('upd-check').disabled = true; st.className = 'upd-msg'; st.textContent = 'Wird vorbereitet …';
    try { await postJson('/api/update/install'); } catch (e) { st.textContent = e.message; st.className = 'upd-msg bad'; updBusy = false; go.disabled = false; $('upd-check').disabled = false; return; }
    for (;;) {
      await new Promise(r => setTimeout(r, 400));
      let s; try { s = await getJson('/api/update/state'); } catch (e) { continue; }   // Dashboard schließt sich gerade
      if (s.phase === 'error') { st.textContent = s.error; st.className = 'upd-msg bad'; updBusy = false; go.disabled = false; $('upd-check').disabled = false; return; }
      if (pct) pct(s.phase === 'install' ? 100 : s.pct);
      if (s.phase === 'download') st.textContent = `Wird geladen … ${s.pct} %`;
      if (s.phase === 'install') { st.textContent = 'Wird installiert – das Dashboard startet gleich neu …'; st.className = 'upd-msg ok'; document.body.classList.add('restarting'); return; }
    }
  }
  if ($('upd-check')) $('upd-check').onclick = updCheck;

  /* Meldung über den Apps: kind 'new' = Update verfügbar, 'done' = nach dem Update, 'all' = „Was ist neu?“ */
  const UP_IC = {new: '<svg viewBox="0 0 24 24"><path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 20h14"/></svg>', done: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>'};
  let upKind = '', upVer = '', upClosing = false, upBack = null;
  function upOpen(kind, d) {
    if (upKind) return false;
    upKind = kind; upVer = d.version || ''; upBack = document.activeElement;
    $('upm-ic').innerHTML = UP_IC[kind === 'new' ? 'new' : 'done'];
    $('upm-title').textContent = kind === 'new' ? `Update auf ${d.version} verfügbar` : kind === 'done' ? `Aktualisiert auf ${d.current}` : 'Was ist neu?';
    $('upm-sub').textContent = kind === 'new' ? `Installiert ist ${d.current} · ${fmtSize(d.size)} · Einstellungen und Anmeldungen bleiben erhalten`
      : kind === 'done' ? 'Das hat sich geändert:' : `Installiert ist ${d.current}`;
    $('upm-list').innerHTML = itemsHtml(d.items || []); $('upm-list').scrollTop = 0;
    $('upm-skip').hidden = $('upm-later').hidden = kind !== 'new';
    const go = $('upm-go'); go.disabled = false; go.textContent = kind === 'new' ? 'Jetzt aktualisieren' : kind === 'done' ? 'Alles klar' : 'Schließen';
    $('upm-st').textContent = ''; $('upm-st').className = 'upd-msg'; $('upm-bar').hidden = true;
    window.UPD_OPEN = true; $('upm').hidden = false;
    if (window.M) { M.fade($('upm')); M.enter($('upm-box')); }
    if (window.reportHole) reportHole();
    $('upm-box').focus({preventScroll: true});              // kein Knopf vorgewählt: die Meldung kommt von selbst, Enter/Leertaste sollen nichts auslösen
    return true;
  }
  function upClose() {
    if (!upKind || upClosing) return;
    upClosing = true;
    if (upKind === 'done') { postJson('/api/update/seen').catch(() => {}); BOOT.news = false; }
    if (upKind === 'new') postJson('/api/update/later').catch(() => {});
    $('upm').classList.add('closing');
    setTimeout(() => {
      $('upm').hidden = true; $('upm').classList.remove('closing'); upKind = ''; upClosing = false; window.UPD_OPEN = false;
      if (window.reportHole) reportHole();
      if (upBack && upBack.isConnected && upBack.focus) upBack.focus({preventScroll: true});
    }, document.body.classList.contains('no-motion') ? 0 : 250);
  }
  // während des Ladens bleibt die Meldung offen, danach startet das Dashboard neu
  const upDismiss = () => { if (!(upKind === 'new' && updBusy)) upClose(); };
  $('upm-close').onclick = $('upm-later').onclick = upDismiss;
  $('upm-skip').onclick = async () => { if (updBusy) return; try { await postJson('/api/update/skip', {version: upVer}); } catch (e) { /* dann eben später */ } upClose(); };
  $('upm-go').onclick = async () => {
    if (upKind !== 'new') { upClose(); return; }
    const bar = $('upm-bar'), lock = on => { ['upm-skip', 'upm-later', 'upm-close'].forEach(i => { $(i).disabled = on; }); };
    bar.hidden = false; bar.firstElementChild.style.width = '0'; lock(true);
    await runInstall($('upm-go'), $('upm-st'), p => { bar.firstElementChild.style.width = p + '%'; });
    if (!updBusy) { bar.hidden = true; lock(false); }       // fehlgeschlagen: Grund steht in der Statuszeile
  };
  $('upm').addEventListener('mousedown', e => { if (e.target === $('upm') && upKind === 'all') upClose(); });
  addEventListener('keydown', e => {
    if (!upKind) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); upDismiss(); return; }
    if (e.key !== 'Tab') return;                            // Tab bleibt in der Meldung
    const f = [...$('upm-box').querySelectorAll('button,[tabindex="0"]')].filter(x => !x.disabled && x.offsetParent), i = f.indexOf(document.activeElement);
    if (!f.length) return;
    e.preventDefault(); f[i < 0 ? (e.shiftKey ? f.length - 1 : 0) : (i + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus();
  }, true);
  $('upd-news').onclick = async () => { try { upOpen('all', await getJson('/api/update/news?all=1')); } catch (e) { msg('Änderungen konnten nicht geladen werden.'); } };

  // nichts unterbrechen: warten, solange ein anderes Fenster offen ist oder gerade im Dashboard getippt wird
  const upFree = () => !upKind && !window.SETUP_OPEN && !document.querySelector('.pmodal:not([hidden]),.setmodal:not([hidden]),.diag:not([hidden]),.tpop:not([hidden])');
  let upWait = 0;
  async function upTry() {
    clearTimeout(upWait);
    if (upFree()) {
      try {
        const s = await getJson('/api/update/state');
        if (!s.avail) return;
        if (!s.inUse && !updBusy && upFree()) { upOpen('new', {...s.avail, current: s.current}); return; }
      } catch (e) { /* gleich noch einmal */ }
    }
    upWait = setTimeout(upTry, 3000);
  }
  window.onUpdate = upTry;                                  // update.rs: neue Version gefunden
  async function upNews() {
    if (!BOOT.news || BOOT.setup) return;
    if (!upFree()) { setTimeout(upNews, 3000); return; }
    try { const j = await getJson('/api/update/news'); if (j.items.length) upOpen('done', j); } catch (e) { setTimeout(upNews, 5000); }
  }
  setTimeout(() => { upNews(); upTry(); }, 1500);           // upTry: Seite neu geladen, Version schon bekannt
  if ($('sys-uninst')) $('sys-uninst').onclick = async () => {
    const st = $('sys-uninst-st'), b = $('sys-uninst');
    b.disabled = true; st.className = 'upd-msg'; st.textContent = 'Wird geöffnet …';
    let j; try { j = await postJson('/api/update/uninstall'); } catch (e) { j = {ok: false, error: e.message}; }
    st.className = 'upd-msg ' + (j.ok ? 'ok' : 'bad');
    st.textContent = j.ok ? 'Der Assistent ist offen – das Dashboard wird erst beim Entfernen geschlossen.' : j.error;
    setTimeout(() => { b.disabled = false; }, 2500);
  };

  // Lizenztexte stecken im Programm und laden erst beim Aufklappen
  document.querySelectorAll('.ab-lic').forEach(d => d.addEventListener('toggle', async () => {
    const p = d.querySelector('pre');
    if (!d.open || p.dataset.ok) return;
    p.textContent = 'Wird geladen …';
    try { const r = await fetch('/static/' + d.dataset.text); if (!r.ok) throw 0; p.textContent = await r.text(); p.dataset.ok = '1'; }
    catch (e) { p.textContent = 'Der Text konnte nicht geladen werden. Klappe ihn zu und wieder auf. Er steht auch als Lizenzen.txt im Programmordner.'; }
  }));

  window.sysFill = () => {
    msg(''); fillPrefs(); fillUsage(); fillDesk(); fillRam();
    getJson('/api/update/state').then(s => { $('upd-cur').textContent = s.current; $('sys-uninst').title = s.uninstall ? '' : 'Nur bei Installation über das Installationsprogramm'; }).catch(() => {});
  };
})();
