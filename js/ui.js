// App shell: loading, routing, home screen, runs. Team screens live in ui-team.js, the evolve wizard in ui-evolve.js.
(function () {
  'use strict';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = (id) => document.getElementById(id);
  const A = { route: { v: 'home' }, meta: null, legal: null, pool: null, run: null, wiz: null, ready: false, gps: 0, metaNote: '' };
  const UI = { A, esc, $, views: {}, actions: {}, changes: {}, inputs: {} };
  globalThis.UI = UI;

  // ---------- helpers ----------
  UI.toast = (msg, ms) => { const h = $('toast-host'); h.innerHTML = `<div class="toast" role="status">${esc(msg)}</div>`; clearTimeout(UI._tt); UI._tt = setTimeout(() => { h.innerHTML = ''; }, ms || 3200); };
  UI.dialog = (html, onMount) => { const h = $('dialog-host'); h.innerHTML = `<div class="dialog-bg" data-act="dlg-bg"><div class="dialog" role="dialog" aria-modal="true">${html}</div></div>`; if (onMount) onMount(h); };
  UI.closeDialog = () => { $('dialog-host').innerHTML = ''; };
  UI.copy = async (text) => {
    try { await navigator.clipboard.writeText(text); UI.toast('Copied'); return; } catch (e) { /* fall through */ }
    const ta = document.querySelector('#dialog-host textarea'); if (ta) { ta.focus(); ta.select(); try { document.execCommand('copy'); UI.toast('Copied'); return; } catch (e) { /* ignore */ } }
    UI.toast('Select the text and copy it');
  };
  const typeChips = (types) => types.map(t => `<span class="tchip t-${esc(t)}">${esc(t)}</span>`).join(' ');
  UI.typeChips = typeChips;
  const dotColor = { Normal: '#8a8a74', Fire: '#e0612a', Water: '#3d7fe0', Electric: '#d4a50a', Grass: '#4a9c3a', Ice: '#4ea9b8', Fighting: '#b32e28', Poison: '#8b3d9a', Ground: '#b8934a', Flying: '#7d8fd8', Psychic: '#d94a7a', Bug: '#8a9a16', Rock: '#8f7d2c', Ghost: '#5d4a8a', Dragon: '#5a35cc', Dark: '#5a463a', Steel: '#7a8a9a', Fairy: '#d46aa6' };
  UI.monChip = (set, star) => { const f = Core.battleForm(set, false); return `<span class="monchip${star ? ' star' : ''}"><i style="background:${dotColor[f.types[0]] || '#888'}"></i>${esc(set.species)}${star ? ' ★' : ''}</span>`; };
  UI.teamSig = (sets) => sets.map(s => [s.species, s.item, s.ability, s.nature, Core.STATS.map(k => (s.evs && s.evs[k]) || 0).join('.'), (s.moves || []).join(',')].join('/')).join('#');
  UI.fmtDate = (t) => { try { return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); } catch (e) { return ''; } };
  UI.gpsKnown = () => A.pool && A.pool.lastGps() > 0 ? A.pool.lastGps() : A.gps;
  UI.estLine = (games) => { const g = UI.gpsKnown(); return g > 0 ? `About ${games.toLocaleString()} games, ${PoolKit.fmtRange(PoolKit.etaRange(games, g, true))} on this device.` : `About ${games.toLocaleString()} games. Measuring this device's speed first.`; };
  UI.estimate = (games) => { const g = UI.gpsKnown(); return g > 0 ? PoolKit.fmtRange(PoolKit.etaRange(games, g, true)) : 'measuring this device…'; };

  // Rebuild the working data from the shipped copies plus every saved patch, then refresh the database index and the engine.
  UI.rebuildData = (first) => {
    const patches = (Store.prefs && Store.prefs.patches) || [];
    const r = DexDB.applyAll(A.legal0, A.meta0, patches);
    A.legal = r.legal; A.meta = r.meta;
    Core.setLegal(A.legal); Core.setPatched(r.patched);
    const had = A.enginePatched || 0;
    if (patches.length < had) { UI.toast('Reload the page to remove engine changes from an earlier patch.', 5000); }
    r.engine.slice(had).forEach(e => A.pool && A.pool.patch(e));
    A.enginePatched = Math.max(had, r.engine.length);
    A.db = DexDB.build(A.legal, A.meta, patches);
    if (!first) { render(true); }
  };

  // ---------- loading ----------
  // The scripts loaded below carry the same ?v= as this file's own tag in index.html, so one bump there refreshes them all (the large engine files are left alone).
  const VER = (() => { try { const m = /[?&]v=([\w.-]+)/.exec((document.currentScript && document.currentScript.src) || ''); return m ? m[1] : ''; } catch (e) { return ''; } })();
  const versioned = (src) => (VER && !/^js\/engine(patch)?\.js$/.test(src)) ? src + '?v=' + VER : src;
  function loadScript(src) { return new Promise((res, rej) => { const s = document.createElement('script'); s.src = versioned(src); s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src)); document.head.appendChild(s); }); }
  const bootMsg = (t, p) => { const m = $('bootmsg'); if (m) m.textContent = t; const b = $('bootbar'); if (b && p) b.style.width = p + '%'; };
  async function boot() {
    try {
      bootMsg('Loading the battle engine. The first load is the slowest.', 10);
      await loadScript('js/engine.js'); await loadScript('js/enginepatch.js'); bootMsg('Loading the simulator…', 40);
      for (const f of ['bot.js', 'sim.js', 'core.js', 'damage.js', 'replay.js', 'pool.js', 'evolve-config.js', 'set-guard.js', 'fill.js', 'league.js', 'eval-stats.js', 'calc-meta.js','evaluate.js', 'evolve.js', 'mega-check.js', 'tournament.js', 'charts.js', 'sprite.js', 'dex-text.js', 'db.js', 'guide.js', 'store.js', 'ui-roster.js', 'ui-combo.js', 'ui-info.js', 'ui-team.js', 'ui-evolve.js', 'ui-queue.js', 'ui-db.js', 'ui-lab.js', 'ui-replay.js']) await loadScript('js/' + f);
      const [legal, meta, botParams] = await Promise.all([fetch('data/legal.json').then(r => r.json()), fetch('data/meta.json').then(r => r.json()), fetch('data/bot-params.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : null).catch(() => null)]);
      A.botParams = botParams && botParams.params && Object.keys(botParams.params).length ? botParams : null; // the opponent AI's learned settings (optional file, written by the weekly learning job)
      Core.setLegal(legal); A.legal = legal; A.meta = meta;
      const lim = /[?&]n=(\d+)/.exec(location.search); if (lim) A.meta.teams = A.meta.teams.slice(0, +lim[1]); // test hook: limit the field
      bootMsg('Opening your saved teams…', 75);
      await Store.init();
      Store.on(softRender);
      if (UI.queueInit) UI.queueInit();
      const cloudMeta = await Store.loadMeta();
      if (cloudMeta && cloudMeta.version && cloudMeta.version > meta.version && Array.isArray(cloudMeta.teams) && cloudMeta.teams.length) { A.meta = cloudMeta; A.metaNote = 'updated from the weekly refresh'; }
      A.legal0 = JSON.parse(JSON.stringify(A.legal)); A.meta0 = JSON.parse(JSON.stringify(A.meta));
      A.pool = new PoolKit.Pool({});
      if (A.botParams) A.pool.botOpts = { params: A.botParams.params };
      UI.rebuildData(true);
      A.ready = true;
      Sprites.probe().then(ok => { if (ok) Sprites.enhance(document); });
      window.addEventListener('hashchange', route);
      route();
      A.pool.init().then(() => { A.gps = A.pool.calibratedGps(); softRender(); calibrateSoon(); }).catch(() => { });
    } catch (e) {
      $('app').innerHTML = `<div class="card"><h3>The app could not start</h3><p class="err">${esc(e && e.message || e)}</p><p class="muted">Reload the page. If it keeps failing, your browser may block the files this page needs.</p></div>`;
    }
  }
  async function calibrateSoon() {
    if (A.gps > 0 || A.run) return;
    try { const f = A.meta.teams; const team = f[0].team; A.gps = await A.pool.calibrate(team, f[1].team); softRender(); } catch (e) { /* ignore */ }
  }

  // ---------- routing ----------
  function route() {
    const h = (location.hash || '').replace(/^#/, '');
    if (!A.ready) return;
    const m = /^(team|evolve)-([a-z0-9]+)(?:-(sets|roster|types|results|guide))?$/.exec(h);
    if (m && Store.get(m[2])) A.route = { v: m[1], id: m[2], tab: m[3] || (A.route.id === m[2] && A.route.tab) || 'sets' };
    else if (h === 'database' || h === 'lab' || h === 'replay') A.route = { v: h === 'database' ? 'db' : h };
    else A.route = { v: 'home' };
    if (A.route.v === 'evolve' && !A.wiz) UI.actions['evolve-open'] && UI.actions['evolve-open'](null, A.route.id);
    render();
  }
  UI.go = (v, id, tab) => { const h = v === 'home' ? '' : `${v}-${id}${tab ? '-' + tab : ''}`; if (('#' + h) === (location.hash || '#') || (h === '' && !location.hash)) { route(); } else location.hash = h; };
  UI.rerender = (keep) => render(keep);

  function render(keepScroll) {
    if (!A.ready) return;
    const root = $('app');
    const v = A.route.v;
    if (v === 'home') root.innerHTML = homeHtml();
    else if (v === 'team') root.innerHTML = UI.views.team();
    else if (v === 'evolve') root.innerHTML = UI.views.evolve();
    else if (UI.views[v]) root.innerHTML = UI.views[v]();
    renderTop(); renderRunBar();
    if (globalThis.Sprites) Sprites.enhance(root);
    if (UI.afterRender) UI.afterRender();
    const key = A.route.v + ':' + (A.route.id || '') + ':' + (A.route.tab || '');
    if (key !== A.lastKey && !keepScroll) window.scrollTo(0, 0);
    A.lastKey = key;
  }
  function softRender() { renderTop(); renderRunBar(); if (A.route.v === 'home' && A.ready && !document.activeElement.closest('#app input, #app textarea')) { $('app').innerHTML = homeHtml(); } }
  function renderTop() {
    const nv = A.route.v === 'team' || A.route.v === 'evolve' ? 'home' : A.route.v;
    document.body.dataset.view = nv;
    document.querySelectorAll('#tnav a').forEach(a => { if (a.dataset.nav === nv) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    const s = Store; const t = $('topstatus'); if (!t) return;
    const cloud = s.mode === 'cloud';
    const speed = UI.gpsKnown() > 0 ? `<span class="pill" title="Games per second on this device">${Math.round(UI.gpsKnown() * 60)} games/min</span>` : '';
    t.innerHTML = `${speed}<span class="pill ${cloud ? 'accent' : 'gold'}" title="${esc(s.note || (cloud ? 'Saved to your account; opens the same in the app and on the website.' : ''))}">${cloud ? 'Synced' : 'This device only'}${s.status && /saving|could not|retry/.test(s.status) ? ' · ' + esc(s.status) : ''}</span>`;
  }

  // ---------- home ----------
  function resultPill(t) {
    const r = t.result; if (!r) return '<span class="pill">Not simulated yet</span>';
    const stale = UI.teamSig(t.sets) !== r.sig;
    return `<span class="pill ${stale ? 'gold' : r.planWR >= 0.55 ? 'good' : r.planWR < 0.45 ? 'bad' : 'accent'}">${Math.round(r.planWR * 100)}% vs top ${r.field.length}${stale ? ' · edited since' : ''} · ${esc(UI.fmtDate(r.at))}</span>`;
  }
  function homeHtml() {
    const teams = Store.list(); const run = A.run;
    const unfinished = [...Store.runs.values()].filter(r => r.status === 'running' && !(A.run && A.run.id === r.id));
    let h = '<div class="stack">';
    if (unfinished.length && !run) h += UI.unfinishedCard(unfinished[0]);
    h += UI.queueCard();
    if (Store.mode === 'local') {
      h += `<div class="card flat"><b>${Store.note ? 'Saving on this device only' : 'Saving on this device'}</b><div class="muted small">${esc(Store.note || 'Teams stay in this browser.')} Open the page in the Claude app or website while signed in to sync across both.</div></div>`;
    } else if (Store.localTeamCount() > 0 && !Store.prefs.importedLocal) {
      h += `<div class="card flat row spread"><div><b>${Store.localTeamCount()} team${Store.localTeamCount() > 1 ? 's' : ''} saved on this device</b><div class="muted small">Copy them into your account so they show up everywhere.</div></div><button class="btn primary small" data-act="import-local">Copy to my account</button></div>`;
    }
    h += `<div class="row spread"><h2>My teams</h2><div class="row tight"><button class="btn primary" data-act="new-team">New team</button><button class="btn" data-act="import-dialog">Paste a team</button></div></div>`;
    if (!teams.length) {
      h += `<div class="card"><h3>Start with a team</h3><p>Paste a team from Pokémon Showdown format, build one from scratch, or open the example below, a Virizion and Maushold team the simulator already tested.</p><div class="row"><button class="btn primary" data-act="example-team">Open the example team</button><button class="btn" data-act="import-dialog">Paste a team</button><button class="btn" data-act="new-team">Build from scratch</button></div></div>`;
    } else {
      h += '<div class="stack">' + teams.map(t => `<div class="card team-card" role="button" tabindex="0" data-act="open-team" data-id="${esc(t.id)}"><div class="row spread"><b>${esc(t.name || 'Untitled team')}</b>${resultPill(t)}</div><div class="monrow">${t.sets.map((s, i) => UI.monChip(s, t.star === i)).join('')}</div></div>`).join('') + '</div>';
    }
    const m = A.meta;
    h += `<div class="muted small">Meta data: ${m.teams.length} top teams, updated ${esc(m.date || m.version)}${A.metaNote ? ' (' + esc(A.metaNote) + ')' : ''}. Engine: Pokémon Showdown ${esc(m.engine && m.engine.commit || '')}, Champions rules. The weekly refresh replaces this data without changing the app. Opponent AI: ${A.botParams ? 'learned settings, version ' + esc(A.botParams.version) + (A.botParams.updated ? ', ' + esc(String(A.botParams.updated).slice(0, 10)) : '') : 'hand-set settings'}.</div>`;
    h += '</div>';
    return h;
  }

  // ---------- runs ----------
  function wake() { try { if (navigator.wakeLock) navigator.wakeLock.request('screen').then(l => { A.wakeLock = l; }).catch(() => { }); } catch (e) { /* ignore */ } }
  function unwake() { try { if (A.wakeLock) { A.wakeLock.release(); A.wakeLock = null; } } catch (e) { /* ignore */ } }
  const compactResults = (res) => { const o = {}; for (const k in res) { const r = res[k]; if (k[0] === 's') { o[k] = [r.a, r.b, r.t, r.n]; } else { const entry = { a: r.a, b: r.b, t: r.t, n: r.n, leadsA: r.leadsA }; if (k[0] === 'b' && Array.isArray(r.summaries)) entry.summaries = r.summaries; o[k] = entry; } } return o; };
  const expandResults = (o) => { const r = {}; for (const k in (o || {})) { const v = o[k]; r[k] = Array.isArray(v) ? { id: k, a: v[0], b: v[1], t: v[2], n: v[3], turns: 0, leadsA: {}, picksA: {} } : Object.assign({ id: k, turns: 0, picksA: {} }, v); } return r; };
  UI.runBusy = () => !!A.run;

  UI.unfinishedCard = (r) => { const t = Store.get(r.teamId); return `<div class="card flat row spread"><div><b>Unfinished ${r.kind === 'evolve' ? 'evolution' : 'simulation'}</b><div class="muted small">${t ? esc(t.name) : 'A deleted team'} · started ${esc(UI.fmtDate(r.startedAt))}. Progress was saved.</div></div><div class="row tight">${t ? `<button class="btn primary small" data-act="resume-run" data-id="${esc(r.id)}">Resume</button>` : ''}<button class="btn small" data-act="drop-run" data-id="${esc(r.id)}">Discard</button></div></div>`; };
  async function startEvaluate(teamId, budget, resume) {
    if (A.run) { UI.toast('A run is already in progress.'); return; }
    let team = Store.get(teamId); if (!team) return;
    if (!resume) team = UI.fillTeam(team);
    const problems = Core.validate(team.sets); if (problems.length) { UI.toast('Fix the legality problems first.'); return; }
    await A.pool.init();
    const star = team.star != null && team.star >= 0 ? team.star : -1;
    const run = resume ? Object.assign({}, resume) : { id: Store.newId(), kind: 'evaluate', teamId, budget, star, share: team.share == null ? 0.35 : team.share, startedAt: Date.now(), status: 'running', sig: UI.teamSig(team.sets) };
    A.run = { id: run.id, kind: 'evaluate', teamId, budget: run.budget, progress: null, paused: false, label: team.name || 'Team' };
    wake(); Store.saveRun(run); renderRunBar(); softRender();
    let last = 0; const sets = Core.clone(team.sets);
    try {
      const result = await Evaluate.evaluateTeam(sets, {
        field: A.meta.teams, budget: run.budget, starIndex: run.star, share: run.share, pool: A.pool, resume: resume ? { results: expandResults(resume.results) } : null, seed: 41000,
        onProgress: (p) => { if (!A.run || A.run.id !== run.id) return; A.run.progress = p; renderRunBar(); },
        onCheckpoint: (res) => { const now = Date.now(); if (now - last > 12000) { last = now; Store.saveRun(Object.assign({}, run, { results: compactResults(res) })); } },
      });
      result.sig = run.sig; result.metaVersion = A.meta.version; result.field = result.field || [];
      const cur = Store.get(teamId); if (cur) { Store.saveTeam(Object.assign({}, cur, { result, guideText: cur.guideText && cur.guideSig === run.sig ? cur.guideText : null })); }
      Store.deleteRun(run.id); UI.toast('Simulation finished'); A.gps = A.pool.lastGps() || A.gps;
      if (A.pool.lastGps() > 0) try { localStorage.setItem('pcs.calibration.v1', JSON.stringify({ size: A.pool.size, gps: A.pool.lastGps(), at: Date.now(), mode: A.pool.mode })); } catch (e) { /* ignore */ }
    } catch (e) {
      if (e && e.message === 'cancelled') { Store.deleteRun(run.id); UI.toast('Run cancelled'); } else { Store.deleteRun(run.id); UI.toast('The run stopped: ' + (e && e.message || e), 6000); console.error(e); }
    } finally { A.run = null; unwake(); renderRunBar(); if (A.route.v === 'team' && A.route.id === teamId) { A.route.tab = 'results'; location.hash = `team-${teamId}-results`; render(); } else softRender(); }
  }
  UI.startEvaluate = startEvaluate;

  async function startEvolve(teamId, cfg, resume) {
    if (A.run) { UI.toast('A run is already in progress.'); return; }
    let team = Store.get(teamId); if (!team) return;
    if (!resume) team = UI.fillTeam(team);
    await A.pool.init();
    const run = resume ? Object.assign({}, resume) : { id: Store.newId(), kind: 'evolve', teamId, cfg, startedAt: Date.now(), status: 'running' };
    A.run = { id: run.id, kind: 'evolve', mode: cfg.mode === 'tournament' ? 'tournament' : 'evolve', teamId, budget: cfg.budget, progress: null, paused: false, label: team.name || 'Team' };
    wake(); Store.saveRun(run); renderRunBar(); softRender();
    let last = 0;
    try {
      const out = await (cfg.mode === 'tournament' ? Tournament.runTournament : Evolve.evolveTeam)(Core.clone(team.sets), cfg, {
        pool: A.pool, field: A.meta.teams, meta: A.meta, resume: resume && resume.evo ? resume.evo : null,
        onProgress: (p) => { if (!A.run || A.run.id !== run.id) return; A.run.progress = p; renderRunBar(); },
        onCheckpoint: (st) => { const now = Date.now(); if (now - last > 12000) { last = now; Store.saveRun(Object.assign({}, run, { evo: st })); } },
      });
      const cur = Store.get(teamId);
      if (cur) Store.saveTeam(Object.assign({}, cur, { evo: { at: Date.now(), cfg: { mode: cfg.mode || 'evolve', budget: cfg.budget, starIndex: cfg.starIndex, share: cfg.share, allowSwap: cfg.allowSwap, allowSwapAny: cfg.allowSwapAny }, evolved: out.evolved, changed: out.changed, accepted: out.accepted, tried: out.tried, mode: out.mode || 'evolve', history: out.history || null, offMeta: out.offMeta || null, h2h: out.h2hVsOriginal || null, board: out.board || null, gens: out.gens, games: out.games, seconds: out.seconds, validation: out.validation, baseSig: UI.teamSig(team.sets) , finalSummary: out.finalSummary || null, starSpecies: out.starSpecies || [], promoteCheck: out.promoteCheck || null} }));
      Store.deleteRun(run.id); UI.toast('Evolution finished');
      if (cfg.autoApply && out.changed) UI.applyEvolved(teamId, true);
    } catch (e) {
      if (e && e.message === 'cancelled') { Store.deleteRun(run.id); UI.toast('Run cancelled'); } else { Store.deleteRun(run.id); UI.toast('The run stopped: ' + (e && e.message || e), 6000); console.error(e); }
    } finally { A.run = null; unwake(); renderRunBar(); if (A.route.v === 'evolve' && A.route.id === teamId) { A.wiz = Object.assign({}, A.wiz, { step: 6 }); render(); } else softRender(); }
  }
  UI.startEvolve = startEvolve;

  // Mega check: slot = one Pokémon's position, or null for every Mega holder plus the whole-team comparison
  async function startMegaCheck(teamId, slot, budget) {
    if (A.run) { UI.toast('A run is already in progress.'); return; }
    let team = Store.get(teamId); if (!team) return;
    team = UI.fillTeam(team);
    const problems = Core.validate(team.sets); if (problems.length) { UI.toast('Fix the legality problems first.'); return; }
    if (!A.meta || !A.meta.teams || !A.meta.teams.length) { UI.toast('The meta field has not loaded yet.'); return; }
    await A.pool.init();
    const id = Store.newId(), sig = UI.teamSig(team.sets);
    A.run = { id, kind: 'mega', teamId, budget, progress: null, paused: false, label: team.name || 'Team' };
    const refresh = () => { if (A.route.v === 'team' && A.route.id === teamId) render(true); else softRender(); };
    wake(); refresh();
    try {
      const res = await MegaCheck.run(Core.clone(team.sets), {
        field: A.meta.teams, pool: A.pool, meta: A.meta, budget, only: slot == null ? null : slot,
        onProgress: (p) => { if (!A.run || A.run.id !== id) return; A.run.progress = p; renderRunBar(); },
      });
      const cur = Store.get(teamId);
      if (cur) {
        if (UI.teamSig(cur.sets) !== sig) UI.toast('The team changed while the check ran, so the result was not saved.', 6000);
        else { Store.saveTeam(Object.assign({}, cur, { megaCheck: MegaCheck.merge(cur.megaCheck, res, sig) })); UI.toast('Mega check finished'); }
      }
      A.gps = A.pool.lastGps() || A.gps;
    } catch (e) {
      if (e && e.message === 'cancelled') UI.toast('Run cancelled'); else { UI.toast('The run stopped: ' + (e && e.message || e), 6000); console.error(e); }
    } finally { A.run = null; unwake(); refresh(); }
  }
  UI.startMegaCheck = startMegaCheck;

  // counter test: the most used teams adapt to this team, then its win rate against them is measured again
  async function startLeague(teamId, budget) {
    if (A.run) { UI.toast('A run is already in progress.'); return; }
    let team = Store.get(teamId); if (!team) return;
    team = UI.fillTeam(team);
    const problems = Core.validate(team.sets); if (problems.length) { UI.toast('Fix the legality problems first.'); return; }
    if (!A.meta || !A.meta.teams || !A.meta.teams.length) { UI.toast('The meta field has not loaded yet.'); return; }
    await A.pool.init();
    const id = Store.newId(), sig = UI.teamSig(team.sets);
    A.run = { id, kind: 'league', teamId, budget, progress: null, paused: false, label: team.name || 'Team' };
    const refresh = () => { if (A.route.v === 'team' && A.route.id === teamId) render(true); else softRender(); };
    wake(); refresh();
    try {
      const res = await League.run(Core.clone(team.sets), {
        field: A.meta.teams, pool: A.pool, meta: A.meta, budget,
        onProgress: (p) => { if (!A.run || A.run.id !== id) return; A.run.progress = p; renderRunBar(); },
      });
      const cur = Store.get(teamId);
      if (cur) {
        if (UI.teamSig(cur.sets) !== sig) UI.toast('The team changed while the test ran, so the result was not saved.', 6000);
        else { Store.saveTeam(Object.assign({}, cur, { league: Object.assign({ sig }, res) })); UI.toast('Counter test finished'); }
      }
      A.gps = A.pool.lastGps() || A.gps;
    } catch (e) {
      if (e && e.message === 'cancelled') UI.toast('Run cancelled'); else { UI.toast('The run stopped: ' + (e && e.message || e), 6000); console.error(e); }
    } finally { A.run = null; unwake(); refresh(); }
  }
  UI.startLeague = startLeague;

  // empty item or move slots are filled from the meta before a team is tested
  UI.fillTeam = (team) => {
    if (!A.meta) return team; const r = Core.fillBlanks(team.sets, A.meta); if (!r.changes.length) return team;
    Store.saveTeam(Object.assign({}, team, { sets: r.sets })); UI.toast('Filled the gaps first: ' + r.changes.join('; ') + '.', 7000);
    return Store.get(team.id) || Object.assign({}, team, { sets: r.sets });
  };
  // give the evolved sets to the team, keeping the old ones so it can be undone
  UI.applyEvolved = (teamId, auto) => {
    const t = Store.get(teamId); if (!t || !t.evo || !t.evo.evolved || t.evo.applied) return false;
    Store.saveTeam(Object.assign({}, t, { sets: Core.clone(t.evo.evolved), undoSets: Core.clone(t.sets), evo: Object.assign({}, t.evo, { applied: true }) }));
    const n = (t.evo.accepted || []).length; UI.toast((auto ? 'Gave the improvements to ' : 'Applied to ') + (t.name || 'the team') + (n ? ' (' + n + ' change' + (n > 1 ? 's' : '') + ')' : '') + '. You can undo it on the Evolve screen.', 6000);
    return true;
  };
  UI.undoApply = (teamId) => {
    const t = Store.get(teamId); if (!t || !t.undoSets) return false;
    Store.saveTeam(Object.assign({}, t, { sets: Core.clone(t.undoSets), undoSets: null, evo: t.evo ? Object.assign({}, t.evo, { applied: false }) : t.evo })); UI.toast('Put the earlier sets back.'); return true;
  };

  function renderRunBar() {
    const host = $('runbar-host'); if (!host) return; const r = A.run;
    if (!r) { host.innerHTML = ''; return; }
    const p = r.progress; const frac = p ? Math.min(1, (p.doneGames != null ? p.doneGames : p.spent) / Math.max(1, p.totalGames)) : 0;
    const stage = r.mode === 'tournament' ? (p ? `Epoch ${p.gen || 1} of ${p.epochs} · ${p.stage}` : 'Starting') : (r.kind === 'mega' || r.kind === 'league') ? (p ? p.stage : 'Starting') : r.kind === 'evolve' ? (p ? ({ search: 'Searching', screen: 'Screening changes', confirm: 'Confirming the best', 'swap-check': 'Testing a Pokémon swap on fresh games', generation: 'Next round', validate: 'Final check on fresh games' }[p.stage] || 'Working') + (p.gen ? ` · round ${p.gen}` : '') : 'Starting') : (p ? (p.phase === 1 ? 'Screening every pick' : 'Confirming on fresh games') : 'Starting');
    const eta = p && p.eta ? PoolKit.fmtRange(p.eta) : 'measuring speed…';
    host.innerHTML = `<div class="runbar" role="status" aria-live="polite"><div class="inner"><div class="row spread"><div><b>${r.mode === 'tournament' ? 'Tournament' : r.kind === 'mega' ? 'Mega check' : r.kind === 'league' ? 'Counter test' : r.kind === 'evolve' ? 'Evolving' : 'Simulating'} ${esc(r.label)}</b> <span class="muted small">${esc(stage)}</span></div><div class="row tight"><button class="btn small" data-act="run-pause">${r.paused ? 'Resume' : 'Pause'}</button><button class="btn small danger" data-act="run-cancel">Cancel</button></div></div><div class="bar" aria-hidden="true"><i style="width:${(frac * 100).toFixed(1)}%"></i></div><div class="row spread small muted"><span class="mono">${Math.round(frac * 100)}% · ${p ? (p.doneGames != null ? p.doneGames : p.spent).toLocaleString() : 0} of about ${p ? p.totalGames.toLocaleString() : '…'} games</span><span>${r.paused ? 'Paused' : (p && p.eta ? (p.eta.mid < 20 ? 'Under half a minute left' : 'About ' + esc(eta) + ' left') : 'Measuring speed…')}${p ? ' · ' + PoolKit.fmtDur(p.elapsed) + ' elapsed' : ''}</span></div><div class="muted small">${(r.kind === 'mega' || r.kind === 'league') ? 'Keep this page open. This check cannot be resumed, so cancelling or closing the page means starting it again.' : 'Keep this page open. Progress saves automatically and you can resume on another device.'}</div></div></div>`;
  }

  // ---------- actions ----------
  Object.assign(UI.actions, {
    'open-team': (el) => UI.go('team', el.dataset.id),
    'back-home': () => UI.go('home'),
    'new-team': () => { const t = Store.saveTeam({ id: Store.newId(), name: 'New team', sets: [], star: -1, share: 0.35 }); UI.go('team', t.id, 'sets'); },
    'example-team': async () => { try { const txt = await fetch('data/example-team.txt').then(r => r.text()); const sets = Core.importTeam(txt); const t = Store.saveTeam({ id: Store.newId(), name: 'Virizion + Maushold', sets, star: 0, share: 0.35 }); UI.go('team', t.id, 'sets'); } catch (e) { UI.toast('Could not load the example'); } },
    'import-dialog': () => UI.dialog(`<h3>Paste a team</h3><p class="muted small">Showdown export format. Stat Points go on the EVs line (0 to 32 each, 66 in total).</p><textarea id="imp-text" placeholder="Virizion @ Life Orb&#10;Ability: Justified&#10;..."></textarea><div id="imp-err" class="err small"></div><div class="row" style="margin-top:10px"><button class="btn primary" data-act="import-go">Import</button><button class="btn" data-act="dlg-close">Cancel</button></div>`),
    'import-go': () => {
      const txt = $('imp-text').value; let sets = [];
      try { sets = Core.importTeam(txt); } catch (e) { sets = []; }
      sets = sets.filter(s => s.species && Core.specInfo(s.species));
      if (sets.length < 4) { $('imp-err').textContent = 'No team found. Paste at least four Pokémon, each with a name line, Ability and moves.'; return; }
      const t = Store.saveTeam({ id: Store.newId(), name: 'Imported team', sets: sets.slice(0, 6), star: -1, share: 0.35 }); UI.closeDialog(); UI.go('team', t.id, 'sets');
    },
    'dlg-close': () => UI.closeDialog(),
    'dlg-bg': (el, ev) => { if (ev.target === el) UI.closeDialog(); },
    'import-local': async () => { const n = await Store.importLocalToCloud(); Store.savePrefs({ importedLocal: true }); UI.toast(`Copied ${n} team${n === 1 ? '' : 's'} to your account`); softRender(); },
    'resume-run': (el) => { const r = Store.runs.get(el.dataset.id); if (!r) return; if (r.kind === 'evolve') startEvolve(r.teamId, r.cfg, r); else startEvaluate(r.teamId, r.budget, r); },
    'drop-run': (el) => { Store.deleteRun(el.dataset.id); softRender(); },
    'run-pause': () => { if (!A.run) return; if (A.run.paused) { A.pool.resume(); A.run.paused = false; } else { A.pool.pause(); A.run.paused = true; } renderRunBar(); },
    'run-cancel': () => { if (A.run) { A.pool.cancel(); } },
  });
  // the meta set if there is one, otherwise a set built for the Pokémon (rest = the other Pokémon on the team, so the item stays free)
  UI.defaultSet = (name, rest) => (globalThis.Fill && Fill.buildSet(name, A.meta, rest || [])) || Core.autoSet(name, A.meta.library);

  document.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-act]'); if (!el) return;
    const fn = UI.actions[el.dataset.act]; if (!fn) return;
    // the dialog backdrop only reacts to clicks on itself; clicks inside the dialog must keep their native behaviour
    if (el.dataset.act === 'dlg-bg' && ev.target !== el) return;
    // a native control inside a larger clickable area (a <summary>, label or link) keeps its own behaviour, so <details> can open
    const nat = ev.target.closest && ev.target.closest('summary,label,a[href],input,select,textarea');
    const native = nat && nat !== el && el.contains(nat);
    if (!native && el.tagName !== 'INPUT' && el.tagName !== 'SELECT' && el.tagName !== 'TEXTAREA') ev.preventDefault();
    fn(el, ev);
  });
  document.addEventListener('keydown', (ev) => { if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.matches && ev.target.matches('[role=button][data-act]')) { ev.preventDefault(); ev.target.click(); } if (ev.key === 'Escape') UI.closeDialog(); });
  document.addEventListener('input', (ev) => { const el = ev.target.closest && ev.target.closest('[data-inp]'); if (!el) return; const fn = UI.inputs[el.dataset.inp]; if (fn) fn(el, ev); });
  document.addEventListener('change', (ev) => {
    const el = ev.target.closest && ev.target.closest('[data-chg]'); if (!el) return; const fn = UI.changes[el.dataset.chg]; if (fn) fn(el, ev);
  });

  // keep in-progress UI state across a republish
  try { if (window.claude && claude.hot && claude.hot.snapshot) claude.hot.snapshot(() => ({ route: location.hash })); } catch (e) { /* ignore */ }

  boot();
})();
