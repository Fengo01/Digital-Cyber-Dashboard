/* Einstellungen → Dashboard: „Start & Verhalten“ und „Daten & Speicher“, dazu „Öffnen als“ (Web / Desktop-App) pro App */
(() => {
  const $ = id => document.getElementById(id);
  let DESK = {};             // App-ID → {name, program}: Apps mit installierter Desktop-Version
  let PREFS = null;

  const fmtSize = b => {
    b = +b || 0;
    if (b < 1024 * 1024) return Math.max(0, Math.round(b / 1024)) + ' KB';
    if (b < 1024 ** 3) return UI.num(b / 1024 / 1024, b < 10 * 1024 * 1024 ? 1 : 0) + ' MB';
    return UI.num(b / 1024 ** 3, 2) + ' GB';
  };
  const msg = (t, ok) => { const m = $('du-msg'); m.textContent = t || ''; m.classList.toggle('ok', !!ok); };
  async function getJson(url) { const r = await fetch(url, {cache: 'no-store'}); if (!r.ok) throw new Error(r.status); return r.json(); }
  async function postJson(url, body) {
    const r = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body || {})});
    let j = {}; try { j = await r.json(); } catch (e) { /* leer */ }
    if (!r.ok) throw new Error(j.message || tx('system.fehler', {status: r.status}));
    return j;
  }
  const setVal = (id, v) => { const s = $(id); if (!s) return; s.value = String(v); if (s.selectedIndex < 0) s.selectedIndex = 0; if (window.ddRefresh) ddRefresh(s); };

  /* Gefährliche Knöpfe: erst beim zweiten Klick innerhalb von 4 s ausführen */
  function confirmBtn(btn, text, run) {
    const label = btn.textContent;
    btn.onclick = async () => {
      if (btn.disabled) return;
      if (!btn._armed) {
        btn._armed = true; btn.classList.add('armed'); btn.textContent = tx('system.wirklich');
        msg(text);
        clearTimeout(btn._t); btn._t = setTimeout(() => { btn._armed = false; btn.classList.remove('armed'); btn.textContent = label; msg(''); }, 4000);
        return;
      }
      clearTimeout(btn._t); btn._armed = false; btn.classList.remove('armed'); btn.textContent = label;
      btn.disabled = true;
      try { await run(); } catch (e) { msg(e.message || tx('system.fehlgeschlagen')); } finally { btn.disabled = false; }
    };
  }
  function restarting(t) {
    msg(t || tx('system.dashboardStartetNeu'), true);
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
      $('bk-auto').checked = PREFS.backup !== false; $('bk-auto').disabled = false;
      const w = $('sys-win'); w.checked = !!j.winAutostart; w.disabled = !!j.testRun;
      sys0 = JSON.stringify(sysBody());
      $('sys-win-hint').textContent = j.testRun ? tx('system.dieserTestinstanzNicht')
        : tx('system.legtVerknuepfungAutostart');
    } catch (e) { PREFS = null; $('bk-auto').disabled = true; $('sys-win-hint').textContent = tx('system.einstellungenKonntenNicht'); }
  }
  let sys0 = '';                                // Stand nach dem Laden
  const sysBody = () => {
    const body = {start: $('sys-start').value, sleep: +$('sys-sleep').value, keep: $('sys-keep').value, freeze: $('sys-freeze').checked,
                  idle: +$('sys-idle').value, autoFix: $('sys-fix').checked, updCheck: $('sys-upd').checked, preload: $('sys-preload').value};
    if (!$('sys-win').disabled) body.winAutostart = $('sys-win').checked;
    return body;
  };
  window.sysDirty = () => !!PREFS && JSON.stringify(sysBody()) !== sys0;     // nie geladen → nichts überschreiben
  window.sysSave = async () => {
    if (!sysDirty()) return;
    const body = sysBody();
    await UI.save('/api/system/prefs', body); sys0 = JSON.stringify(body); Object.assign(PREFS, body);
    BOOT.preloadAll = body.preload === 'all';   // gilt sofort, auch ohne Neuladen der Seite
  };

  /* ---------- Leistung & Speicher ---------- */
  // Stufen = fertige Kombinationen der Feineinstellungen; „Ausgewogen“ entspricht dem Auslieferungszustand
  const PERF = [
    [tx('system.sparsam'), tx('system.gezeigteAppBleibtSpeicher'),
      {preload: 'start', keep: 'page', sleep: 60, freeze: true, idle: 1}],
    [tx('system.ausgewogen'), tx('system.arbeitsbereichBleibtSpeicher'),
      {preload: 'start', keep: 'ws', sleep: 60, freeze: true, idle: 0}],
    [tx('system.allesBereit'), tx('system.alleAppsArbeitsbereichsLaden'),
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
        n.textContent = it.kind === 'profile' ? tx('system.profil', {name: it.name}) : it.name;
        const sub = [];
        if (it.apps && it.apps.length) sub.push(it.apps.join(', '));
        if (it.procs > 1) sub.push(tx('system.prozesse', {procs: it.procs}));
        if (sub.length) { const s = document.createElement('small'); s.textContent = sub.join(' · '); n.append(s); }
        const v = document.createElement('b'); v.textContent = fmtSize(it.bytes);
        r.append(n, v); list.append(r);
      });
      if (!(u.items || []).some(i => i.kind === 'profile')) {
        const p = document.createElement('p'); p.className = 'sethint'; p.textContent = tx('system.geradeKeineWebAppGeladen'); list.append(p);
      }
      const t = document.createElement('div'); t.className = 'du-row du-sum';
      t.append(Object.assign(document.createElement('span'), {textContent: tx('system.gesamtArbeitsspeicher')}), Object.assign(document.createElement('b'), {textContent: fmtSize(u.total)}));
      list.append(t);
    } catch (e) { list.innerHTML = '<p class="sethint">' + tx('system.arbeitsspeicherKonnteNicht') + '</p>'; }
  }
  $('ram-refresh').onclick = fillRam;

  /* ---------- Daten & Speicher ---------- */
  function profOptions(sel, profiles, all) {
    const keep = sel.value; sel.textContent = '';
    if (all) { const o = document.createElement('option'); o.value = '*'; o.textContent = tx('system.alleProfile'); sel.append(o); }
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
      (u.profiles || []).forEach(p => { total += p.size; row(tx('system.profil', {name: p.name}), p.size, tx('system.davonCache', {cache: fmtSize(p.cache)})); });
      if (!(u.profiles || []).length) row(tx('system.anmeldeProfile'), 0, tx('system.nochKeine'));
      row(tx('system.dashboardOberflaeche'), u.ui); row(tx('system.erweiterungen'), u.extensions); row(tx('system.symboleFavicons'), u.icons);
      row(tx('system.einstellungenLokaleDaten'), u.data); row(tx('system.protokolle'), u.logs);
      total += (u.ui || 0) + (u.extensions || 0) + (u.icons || 0) + (u.data || 0) + (u.logs || 0);
      const t = document.createElement('div'); t.className = 'du-row du-sum';
      t.append(Object.assign(document.createElement('span'), {textContent: tx('system.gesamt')}), Object.assign(document.createElement('b'), {textContent: fmtSize(total)}));
      list.append(t);
      const f = document.createElement('p'); f.className = 'sethint'; f.textContent = u.folder; list.append(f);
      profOptions($('du-cprof'), u.profiles || [], true);
      profOptions($('du-rprof'), u.profiles || [], false);
      $('du-rprofile').disabled = !(u.profiles || []).length;
    } catch (e) { list.innerHTML = '<p class="sethint">' + tx('system.speicherbelegungKonnteNicht') + '</p>'; }
  }

  $('du-cache').onclick = async () => {
    const b = $('du-cache'); b.disabled = true; msg(tx('system.cacheWirdGeleert'), true);
    try { const j = await postJson('/api/system/cache'); msg(tx('system.freigegeben', {freed: fmtSize(j.freed)}), true); fillUsage(); }
    catch (e) { msg(e.message); } finally { b.disabled = false; }
  };
  confirmBtn($('du-cookies'), tx('system.alleAnmeldungenGewaehlten'), async () => {
    const j = await postJson('/api/system/cookies', {profile: $('du-cprof').value || '*'});
    msg(tx('system.cookiesGeloeschtBistDort', {zusatz: j.profiles ? ' ' + tx('system.geoeffneteAppsLadenNeu') : '.'}), true);
    fillUsage();
  });
  confirmBtn($('du-rprofile'), tx('system.profilWirdBeimNeustart'), async () => {
    await postJson('/api/system/reset', {kind: 'profile:' + $('du-rprof').value});
    restarting();
  });
  confirmBtn($('du-rset'), tx('system.appsGruppenLayoutAussehen'), async () => {
    await postJson('/api/system/reset', {kind: 'settings'});
    restarting();
  });
  confirmBtn($('du-rall'), tx('system.allesWirdGeloescht'), async () => {
    await postJson('/api/system/reset', {kind: 'all'});
    restarting();
  });
  $('du-export').onclick = async () => {
    try {
      const j = await getJson('/api/system/export');
      const d = new Date(), p = n => String(n).padStart(2, '0');
      download(new Blob([JSON.stringify(j, null, 2)], {type: 'application/json'}), `dashboard-sicherung-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.json`);
      UI.note(tx('system.sicherungExportiertEnthaelt'), {ms: 9000});
    } catch (e) { UI.note(tx('system.sicherungKonnteNichtErstellt'), {err: true}); }
  };
  $('du-import').onclick = () => { $('du-file').value = ''; $('du-file').click(); };
  $('du-file').onchange = async () => {
    const f = $('du-file').files[0]; if (!f) return;
    if (f.size > 20 * 1024 * 1024) { UI.note(tx('system.dateiGross'), {err: true}); return; }
    let data;
    try { data = JSON.parse(await f.text()); } catch (e) { UI.note(tx('system.keineSicherungsdatei'), {err: true}); return; }
    if (!await UI.confirm(tx('system.appsEinstellungenNotizen', {name: f.name, zusatz: NEU ? ' ' + tx('system.jetzigeStandWirdVorher') : '', wert: lost()}), {title: tx('system.sicherungEinspielen'), ok: tx('system.ersetzen'), danger: true})) return;
    try { restored(await putBack('/api/system/import', data)); }
    catch (e) { UI.note(tx('system.nichtEingespielt', {message: e.message}), {err: true}); }
  };
  $('du-folder').onclick = () => postJson('/api/system/open/folder').catch(e => msg(e.message));
  $('du-log').onclick = () => postJson('/api/system/open/log').catch(e => msg(e.message));
  $('du-restart').onclick = async () => { try { await postJson('/api/system/restart'); restarting(); } catch (e) { msg(e.message); } };

  /* ---------- Sicherungen, Papierkorb, Export, Diagnosebericht (erst ab der Programmversion mit diesen Schnittstellen) ---------- */
  const NEU = BOOT.timer !== undefined, SHORT = 5;         // lange Listen gekürzt, Rest über „Alle anzeigen“
  const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const btn = (text, cls, fn) => { const b = mk('button', 'btn small ' + cls, text); b.type = 'button'; b.onclick = async () => { b.disabled = true; try { await fn(); } catch (e) { UI.note(e.message || tx('system.fehlgeschlagen'), {err: true}); } finally { b.disabled = false; } }; return b; };
  const when = (ms, mitten) => {              // mitten = mitten im Satz
    const d = new Date(ms), day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()), n = Math.round((day(new Date()) - day(d)) / 864e5);
    return (n === 0 ? (mitten ? tx('system.heuteKlein') : tx('system.heute')) : n === 1 ? (mitten ? tx('system.gesternKlein') : tx('system.gestern')) : d.toLocaleDateString(LOCALE, {weekday: 'short', day: 'numeric', month: 'long', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric'}))
      + ', ' + d.toLocaleTimeString(LOCALE, {hour: '2-digit', minute: '2-digit'});
  };
  const lost = () => window.setDirty && setDirty() ? ' ' + tx('system.nichtGespeicherteAenderungen') : '';
  /* Liste mit Lade-, Leer- und Fehlerzustand; row(x) liefert die Zeile */
  function listing(id, url, none, row, foot) {
    const L = {items: null, all: false, seq: 0};
    L.draw = () => {
      const box = $(id), it = L.items; box.textContent = '';
      if (!it.length) { box.append(mk('p', 'sethint', none)); return; }
      (L.all ? it : it.slice(0, SHORT)).forEach(x => box.append(row(x)));
      const f = mk('div', 'bk-foot');
      if (it.length > SHORT) { const b = mk('button', 'btn small ghost', L.all ? tx('system.wenigerAnzeigen') : tx('system.alleAnzeigen', {it: it.length})); b.type = 'button'; b.onclick = () => { L.all = !L.all; UI.keepFocus(box, L.draw); }; f.append(b); }
      if (foot) f.append(foot()); if (f.firstChild) box.append(f);
    };
    L.set = items => { L.seq++; L.items = items || []; UI.keepFocus($(id), L.draw); };
    L.load = async () => {
      const s = ++L.seq; if (!L.items) $(id).replaceChildren(mk('p', 'sethint', tx('system.wirdGeladen')));
      try { const j = await getJson(url); if (s === L.seq) L.set(j.items); }
      catch (e) { if (s === L.seq) { L.items = null; $(id).replaceChildren(UI.fail(tx('system.listeGeradeNichtLesbar'), L.load)); } }
    };
    return L;
  }
  const line = (ico, title, sub, ...acts) => { const r = mk('div', 'bk-row'), n = mk('div', 'bk-n'); n.append(mk('b', '', title), mk('small', '', sub)); n.firstChild.title = title; r.append(UI.icon(ico), n, ...acts); return r; };
  const named = (b, text) => { b.setAttribute('aria-label', text); return b; };

  const WHY = {taeglich: tx('system.taeglicheSicherung'), manuell: tx('system.dirGesichert'), 'vor-import': tx('system.vorEinspielenSicherung'), 'vor-reset': tx('system.vorZuruecksetzen'), 'vor-update': tx('system.vorEinemUpdate')};
  const BK = listing('bk-list', '/api/system/backups', tx('system.nochKeineSicherungVorhanden'), x => line('clock', when(x.time), (WHY[x.reason] || tx('system.sicherung')) + ' · ' + fmtSize(x.size),
    named(btn(tx('system.wiederherstellen'), 'ghost', async () => {
      if (!await UI.confirm(tx('system.appsEinstellungenEigene', {time: when(x.time), wert: lost()}), {title: tx('system.sicherungWiederherstellen'), ok: tx('system.ersetzenNeuStarten'), danger: true})) return;
      restored(await putBack('/api/system/backups/restore', {name: x.name}));
    }), tx('system.wiederherstellen2', {time: when(x.time)}))));
  /* Einspielen: erst alles Offene speichern, dann den Merker für ungesicherte Timer-Änderungen löschen – sonst überschriebe
     der alte Stand gleich nach dem Neustart den eingespielten. Schlägt es fehl, gilt der Merker wieder. */
  async function putBack(url, body) {
    const K = 'aio-timer-neu'; let mark = null;
    if (window.notesFlush) await notesFlush();
    await UI.undoFlush().catch(() => {}); await UI.settle();
    try { mark = localStorage.getItem(K); localStorage.removeItem(K); } catch (e) {}
    try { return await UI.save(url, body); }
    catch (e) { if (mark) try { localStorage.setItem(K, mark); } catch (x) {} throw e; }
  }
  function restored(j) { const n = j && j.skipped, t = tx('system.sicherungEingespielt', {zusatz: n ? ', ' + tx('system.ausgelassen', {n}) : ''}); restarting(t); UI.note(t, {ms: 15000}); }
  $('bk-now').onclick = async () => {
    const b = $('bk-now'); b.disabled = true;
    try { const j = await UI.save('/api/system/backups'); j && j.items ? BK.set(j.items) : BK.load(); UI.note(tx('system.gesichert')); }
    catch (e) { UI.note(tx('system.nichtGesichert', {message: e.message}), {err: true}); } finally { b.disabled = false; }
  };
  $('bk-auto').onchange = async () => {                      // wirkt sofort wie alles auf dieser Seite; Offenes in „Start & Verhalten“ bleibt offen
    const c = $('bk-auto'), on = c.checked; c.disabled = true;
    try { await UI.save('/api/system/prefs', Object.assign({}, PREFS, {backup: on})); PREFS.backup = on; UI.note(on ? tx('system.dashboardSichertJetztJeden') : tx('system.taeglicheSicherungAusVor')); }
    catch (e) { c.checked = !on; UI.note(tx('system.nichtGespeichert', {message: e.message}), {err: true}); } finally { c.disabled = false; }
  };

  const KIND = {note: ['note', tx('system.notiz')], event: ['calendar', tx('system.termin')], task: ['task', tx('system.aufgabe')], list: ['folder', tx('system.aufgabenliste')]};
  /* betroffenen Bereich neu laden, aber nur, wenn er seine Daten vom Dashboard selbst holt (nicht als Website) */
  function paneFresh(kind) {
    const [k, ui] = kind === 'note' ? ['notes', window.NOTES_UI] : kind === 'event' ? ['cal', window.CAL_UI] : ['todo', window.TODO];
    if (ui && ui.ok() && PANE_RELOAD[k]) PANE_RELOAD[k]();
  }
  const trashUrl = id => '/api/trash/' + encodeURIComponent(id);
  const TR = listing('tr-list', '/api/trash', tx('system.papierkorbLeer'), x => {
    const [ico, kind] = KIND[x.kind] || ['trash', tx('system.eintrag')], title = String(x.title || '').trim() || tx('system.ohneTitel');
    const gone = () => TR.set(TR.items.filter(y => y.id !== x.id));
    const del = rmBtn(tx('system.endgueltigLoeschen', {title}), async () => {
      if (!await UI.confirm(tx('system.laesstSichDanachNicht', {title}), {title: tx('system.endgueltigLoeschen2'), ok: tx('system.loeschen'), danger: true})) return;
      try { await UI.save(trashUrl(x.id), undefined, {method: 'DELETE'}); gone(); } catch (e) { UI.note(tx('system.nichtGeloescht', {message: e.message}), {err: true}); }
    });
    return line(ico, title, tx('system.geloescht', {kind, deleted: when(x.deleted, true)}), named(btn(tx('system.wiederherstellen3'), 'ghost', async () => {
      try { await UI.save(trashUrl(x.id) + '/restore'); }
      catch (e) { if (e.status === 404) TR.load(); throw new Error(e.status === 404 ? tx('system.eintragLiegtNichtMehr') : tx('system.nichtWiederhergestellt', {message: e.message})); }
      gone(); paneFresh(x.kind);
      const p = (BOOT.todo || {}).provider || 'local', local = p === 'local' || !['task', 'list'].includes(x.kind);
      UI.note(tx('system.wieder', {kind, title, zusatz: local ? tx('system.da') : tx('system.deinenLokalenAufgabenToDo', {p: {ms: tx('system.microsoftToDo'), mstodo: tx('system.microsoftToDo'), google: tx('system.googleTasks'), app: tx('system.app'), web: tx('system.website')}[p] || tx('system.anderenDienst')})}), local ? {} : {ms: 9000});
    }), tx('system.wiederherstellen4', {title})), del);
  }, () => btn(tx('system.papierkorbLeeren'), 'ghost danger', async () => {
    const n = TR.items.length;
    if (!await UI.confirm(tx('system.eintraegeEndgueltigGeloescht', {n}), {title: tx('system.papierkorbLeeren2'), ok: tx('system.endgueltigLoeschen3'), danger: true})) return;
    await UI.save('/api/trash', undefined, {method: 'DELETE'}); TR.set([]);
  }));

  function download(blob, name) {
    const a = mk('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  document.querySelectorAll('#ex-open [data-ex]').forEach(b => {
    const [name, what] = {ics: [tx('system.termineIcs'), tx('system.termine')], md: [tx('system.notizenMd'), tx('system.notizen')], csv: [tx('system.aufgabenCsv'), tx('system.aufgaben')]}[b.dataset.ex];
    b.onclick = async () => {
      b.disabled = true;
      try {
        const r = await fetch('/api/system/export/' + b.dataset.ex, {cache: 'no-store'});
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).message || tx('system.dashboardMeldetFehler', {status: r.status}));
        download(await r.blob(), name); UI.note(tx('system.exportiert', {what, name}));
      } catch (e) { UI.note(tx('system.nichtExportiert', {what, message: e.message}), {err: true}); } finally { b.disabled = false; }
    };
  });
  $('dg-copy').onclick = async () => {
    const b = $('dg-copy'), p = $('dg-pre'); b.disabled = true;
    try {
      const r = await fetch('/api/system/diagnose', {cache: 'no-store'}); if (!r.ok) throw new Error();
      p.textContent = await r.text(); p.hidden = false;
      try { await navigator.clipboard.writeText(p.textContent); UI.note(tx('system.diagnoseberichtKopiertUnten')); }
      catch (e) { getSelection().selectAllChildren(p); UI.note(tx('system.kopierenNichtMoeglichText'), {err: true}); }
      p.scrollIntoView({block: 'nearest'});
    } catch (e) { UI.note(tx('system.diagnoseberichtGeradeNicht'), {err: true}); } finally { b.disabled = false; }
  };
  ['bk-sec', 'tr-sec', 'ex-open', 'dg-sec'].forEach(i => { $(i).hidden = !NEU; });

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
    const opts = native ? [['app', tx('system.dashboardFensterEingebettet')], ['appw', tx('system.eigenesFenster')]]
      : [['web', tx('system.webAnsichtDashboard')], ['desktop', tx('system.desktopAppDashboard', {program: d.program || d.name})], ['desktopw', tx('system.desktopAppEigenesFenster')]];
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
  const fmtDate = d => /^\d{4}-\d\d-\d\d$/.test(d) ? new Date(d + 'T00:00').toLocaleDateString(LOCALE, {day: '2-digit', month: '2-digit', year: 'numeric'}) : '';
  const itemsHtml = items => items.map(i => '<div class="up-ver">' + tx('system.version', {version: esc(i.version)}) + '<span>' + fmtDate(i.date) + '</span></div><div class="up-notes">' + (notesHtml(i.notes) || '<p>' + tx('system.keineAngabenAenderungen') + '</p>') + '</div>').join('');
  function updShow(html) { const r = $('upd-res'); r.hidden = !html; r.innerHTML = html || ''; }
  async function updCheck() {
    const b = $('upd-check');
    b.disabled = true; b.textContent = tx('system.suche');
    try {
      const j = await getJson('/api/update/check');
      $('upd-cur').textContent = j.current;
      if (!j.ok) updShow(`<p class="upd-msg bad">${esc(j.error)}</p>`);
      else if (!j.newer) updShow('<p class="upd-msg ok">' + tx('system.hastNeuesteVersion', {latest: esc(j.latest)}) + '</p>');
      else {
        updShow('<div class="upd-new"><b>' + tx('system.versionVerfuegbar', {latest: esc(j.latest)}) + '</b><span>' + fmtSize(j.size) + '</span></div><div class="up-list" tabindex="0">' + itemsHtml(j.notes || []) + '</div><div class="upd-act"><button class="btn small" id="upd-go" type="button">' + tx('system.jetztInstallieren') + '</button><span class="upd-msg" id="upd-st"></span></div>');
        $('upd-go').onclick = updInstall;
      }
    } catch (e) { updShow('<p class="upd-msg bad">' + tx('system.sucheFehlgeschlagen') + '</p>'); }
    b.disabled = false; b.textContent = tx('system.nachUpdatesSuchen');
  }
  // lädt und startet das Update; Knopf und Statuszeile je nach Ort (Einstellungen oder Meldung)
  const updInstall = () => runInstall($('upd-go'), $('upd-st'));
  async function runInstall(go, st, pct) {
    if (updBusy) return;
    updBusy = true;
    go.disabled = true; $('upd-check').disabled = true; st.className = 'upd-msg'; st.textContent = tx('system.wirdVorbereitet');
    try { await postJson('/api/update/install'); } catch (e) { st.textContent = e.message; st.className = 'upd-msg bad'; updBusy = false; go.disabled = false; $('upd-check').disabled = false; return; }
    for (;;) {
      await new Promise(r => setTimeout(r, 400));
      let s; try { s = await getJson('/api/update/state'); } catch (e) { continue; }   // Dashboard schließt sich gerade
      if (s.phase === 'error') { st.textContent = s.error; st.className = 'upd-msg bad'; updBusy = false; go.disabled = false; $('upd-check').disabled = false; return; }
      if (pct) pct(s.phase === 'install' ? 100 : s.pct);
      if (s.phase === 'download') st.textContent = tx('system.wirdGeladen2', {pct: s.pct});
      if (s.phase === 'install') { st.textContent = tx('system.wirdInstalliertDashboard'); st.className = 'upd-msg ok'; document.body.classList.add('restarting'); return; }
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
    $('upm-title').textContent = kind === 'new' ? tx('system.updateVerfuegbar', {version: d.version}) : kind === 'done' ? tx('system.aktualisiert', {current: d.current}) : tx('system.wasNeu');
    $('upm-sub').textContent = kind === 'new' ? tx('system.installiertEinstellungen', {current: d.current, size: fmtSize(d.size)})
      : kind === 'done' ? tx('system.hatSichGeaendert') : tx('system.installiert', {current: d.current});
    $('upm-list').innerHTML = itemsHtml(d.items || []); $('upm-list').scrollTop = 0;
    $('upm-skip').hidden = $('upm-later').hidden = kind !== 'new';
    const go = $('upm-go'); go.disabled = false; go.textContent = kind === 'new' ? tx('system.jetztAktualisieren') : kind === 'done' ? tx('system.allesKlar') : tx('system.schliessen');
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
  $('upm')._esc = upDismiss;                               // Esc und Tab-Falle: ui.js
  $('upd-news').onclick = async () => { try { upOpen('all', await getJson('/api/update/news?all=1')); } catch (e) { msg(tx('system.aenderungenKonntenNicht')); } };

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
    b.disabled = true; st.className = 'upd-msg'; st.textContent = tx('system.wirdGeoeffnet');
    let j; try { j = await postJson('/api/update/uninstall'); } catch (e) { j = {ok: false, error: e.message}; }
    st.className = 'upd-msg ' + (j.ok ? 'ok' : 'bad');
    st.textContent = j.ok ? tx('system.assistentOffenDashboardWird') : j.error;
    setTimeout(() => { b.disabled = false; }, 2500);
  };

  // Lizenztexte stecken im Programm und laden erst beim Aufklappen
  document.querySelectorAll('.ab-lic').forEach(d => d.addEventListener('toggle', async () => {
    const p = d.querySelector('pre');
    if (!d.open || p.dataset.ok) return;
    p.textContent = tx('system.lizenzLaedt');
    try { const r = await fetch('/static/' + d.dataset.text); if (!r.ok) throw 0; p.textContent = await r.text(); p.dataset.ok = '1'; }
    catch (e) { p.textContent = tx('system.lizenzFehler'); }
  }));

  window.sysFill = () => {
    PREFS = null; msg(''); fillPrefs(); fillUsage(); fillDesk(); fillRam(); $('dg-pre').hidden = true; if (NEU) { BK.all = TR.all = false; BK.load(); TR.load(); }
    getJson('/api/update/state').then(s => { $('upd-cur').textContent = s.current; $('sys-uninst').title = s.uninstall ? '' : tx('system.beiInstallationUeber'); }).catch(() => {});
  };
})();
