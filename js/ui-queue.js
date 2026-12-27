// Server queue: hand a long run to the background runner so it keeps going with the app closed.
// The page writes one request to `queue/<your id>`. A scheduled task plays the games in slices and writes progress and the
// result to `results/<your id>`, which this page watches and imports. Everything else you save stays private.
(function () {
  'use strict';
  const { A, esc, $ } = UI;
  const Q = A.queue = { doc: null, unsub: null, err: '', importing: false };
  const SERVER_GPH = 16000; // games per hour the runner gets through: two nine-minute slices a firing at about 15 games a second
  const KIND_LABEL = { evaluate: 'Simulation', evolve: 'Evolution', tournament: 'Tournament search' };
  const BUDGET_LABEL = { quick: 'Quick', standard: 'Standard', thorough: 'Thorough', sprint: 'Meta sprint', focused: 'Focused', rigorous: 'Rigorous', exhaustive: 'Exhaustive' };
  const when = (t) => { if (!t) return ''; const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : Math.round(m / 60) + ' h ago'; };

  UI.queueAvailable = () => Store.mode === 'cloud' && !!Store.db && !!Store.uid;
  const job = () => (Store.prefs && Store.prefs.serverJob) || null;

  UI.queueInit = () => {
    if (Q.unsub || !UI.queueAvailable()) return;
    try {
      Q.unsub = Store.db.doc('results/' + Store.uid).onSnapshot((snap) => { Q.doc = snap && snap.exists ? snap.data() : null; Q.err = ''; tryImport(); UI.rerender(true); }, (e) => { Q.err = (e && e.code) || 'error'; });
    } catch (e) { Q.err = 'error'; }
    Store.on(tryImport);
  };

  const dur = (h) => h < 1 ? 'under an hour' : h < 1.5 ? 'about an hour' : h < 48 ? 'about ' + (h < 10 ? h.toFixed(1).replace('.0', '') : Math.round(h)) + ' hours' : 'about ' + Math.round(h / 24) + ' days';
  UI.serverEta = (games) => dur(Math.max(0.5, games / SERVER_GPH) + 0.5);

  // ---------- importing a finished run ----------
  function tryImport() {
    const j = job(); const d = Q.doc; if (!j || !d || d.jobId !== j.id || j.imported || Q.importing) return;
    if (d.status === 'error') { return; }
    if (d.status !== 'done' || !d.result) return;
    const team = Store.get(j.teamId); if (!team) return;
    Q.importing = true;
    try {
      const out = d.result;
      if (j.kind === 'evaluate') {
        out.sig = j.sig; out.metaVersion = out.metaVersion || A.meta.version; out.field = out.field || [];
        Store.saveTeam(Object.assign({}, team, { result: out, guideText: team.guideText && team.guideSig === j.sig ? team.guideText : null }));
      } else {
        const cfg = j.cfg || {};
        Store.saveTeam(Object.assign({}, team, { evo: { at: Date.now(), cfg: { mode: cfg.mode || 'evolve', budget: cfg.budget, starIndex: cfg.starIndex, share: cfg.share, allowSwap: cfg.allowSwap, allowSwapAny: cfg.allowSwapAny }, evolved: out.evolved, changed: out.changed, accepted: out.accepted, tried: out.tried, mode: out.mode || 'evolve', history: out.history || null, offMeta: out.offMeta || null, h2h: out.h2hVsOriginal || null, board: out.board || null, gens: out.gens, games: out.games, seconds: out.seconds, validation: out.validation, baseSig: j.sig, server: true } }));
        if (j.cfg && j.cfg.autoApply && out.changed) UI.applyEvolved(team.id, true);
      }
      Store.savePrefs({ serverJob: Object.assign({}, j, { imported: true, importedAt: Date.now() }) });
      try { if (Store.db && Store.uid) Promise.resolve(Store.db.doc('queue/' + Store.uid).delete()).catch(() => {}); } catch (e) { /* the runner sees the finished result next hour and skips it */ }
      UI.toast((KIND_LABEL[j.kind] || 'Run') + ' finished on the server. The result is on the team.', 6000);
    } catch (e) { console.error(e); } finally { Q.importing = false; }
  }

  // ---------- enqueue and cancel ----------
  async function enqueue(kind, team, o) {
    if (!UI.queueAvailable()) { UI.toast('The server queue needs cloud saving, which is not available here.', 5000); return false; }
    const cur = job(); if (cur && !cur.imported && !cur.cancelled && !(Q.doc && Q.doc.jobId === cur.id && Q.doc.status === 'error')) { UI.toast('You already have a run in the queue. Cancel it or wait for it to finish.', 5000); return false; }
    team = UI.fillTeam(team);
    const problems = Core.validate(team.sets); if (problems.length) { UI.toast('Fix the legality problems first.'); return false; }
    const id = 'j' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const req = { id, kind, budget: o.budget, teamId: team.id, teamName: String(team.name || '').slice(0, 60), createdAt: Date.now(), sets: Core.clone(team.sets), sig: UI.teamSig(team.sets), star: team.star != null ? team.star : -1, share: team.share == null ? 0.35 : team.share, patches: (Store.prefs.patches || []), metaVersion: A.meta.version, meta: A.meta0 };
    if (kind !== 'evaluate') req.cfg = o.cfg;
    if (JSON.stringify(req).length > 235000) { UI.toast('This request is too large for the queue. Remove some database patches and try again.', 6000); return false; }
    try { await Store.db.doc('queue/' + Store.uid).set(req); }
    catch (e) { UI.toast('The queue did not accept that: ' + ((e && (e.code || e.message)) || 'error') + '. Your access level may not allow it.', 6000); return false; }
    Q.doc = null; Store.savePrefs({ serverJob: { id, kind, budget: o.budget, teamId: team.id, teamName: req.teamName, sig: req.sig, cfg: req.cfg || null, createdAt: req.createdAt, games: o.games || 0, imported: false } });
    UI.toast('Queued. The runner picks it up within the hour.', 5000); UI.rerender(true); return true;
  }
  UI.enqueueEvaluate = (team, budget) => enqueue('evaluate', team, { budget, games: Evaluate.estimateGames(budget, A.meta.teams.length, (team.star != null && team.star >= 0)).total });
  UI.enqueueEvolve = (team, cfg) => enqueue(cfg.mode === 'tournament' ? 'tournament' : 'evolve', team, { budget: cfg.budget, cfg, games: cfg.mode === 'tournament' ? Tournament.estimateGames(cfg.budget, A.meta.teams.length).total : (Evolve.BUDGET_GAMES && Evolve.BUDGET_GAMES[cfg.budget]) || 16000 });

  // ---------- the status card ----------
  UI.queueCard = (teamId) => {
    const j = job(); if (!j || j.imported && Date.now() - (j.importedAt || 0) > 86400e3) return '';
    if (teamId && j.teamId !== teamId) return '';
    const d = Q.doc && Q.doc.jobId === j.id ? Q.doc : null;
    const label = `${KIND_LABEL[j.kind] || 'Run'} · ${BUDGET_LABEL[j.budget] || j.budget} · ${esc(j.teamName || 'team')}`;
    let body = '', actions = '';
    if (j.cancelled) return '';
    if (j.imported) body = `<span class="pill good">Finished on the server and imported</span>`;
    else if (!d) body = `<span class="pill">Waiting for the runner</span><div class="muted small" style="margin-top:4px">Queued ${esc(when(j.createdAt))}. The runner checks the queue every hour and starts within the hour. Expect ${esc(UI.serverEta(j.games || 0))} in total.</div>`;
    else if (d.status === 'error') body = `<span class="pill bad">Stopped</span><div class="small err" style="margin-top:4px">${esc(d.error || 'The runner could not finish this run.')}</div>`;
    else if (d.status === 'done') body = `<span class="pill good">Done</span><div class="muted small">Importing…</div>`;
    else { const p = d.progress || {}; const pc = Math.round((p.pct || 0) * 100); body = `<div class="row spread"><span class="pill accent">Running on the server</span><b class="mono">${pc}%</b></div><div class="bar" style="margin:6px 0"><i style="width:${pc}%"></i></div><div class="muted small">${(d.games || 0).toLocaleString()} games played in ${d.slices || 1} run${(d.slices || 1) === 1 ? '' : 's'} · updated ${esc(when(d.updatedAt))}. Each hourly run adds about 18 minutes of play.</div>`; }
    if (!j.imported) actions = `<div class="row" style="margin-top:8px"><button class="btn small danger" data-act="q-cancel">${d && d.status === 'error' ? 'Dismiss' : 'Cancel this run'}</button></div>`;
    return `<div class="card flat" id="queue-card"><div class="small muted">SERVER QUEUE</div><b>${label}</b><div style="margin-top:6px">${body}</div>${actions}</div>`;
  };

  // the chooser shown in the Evolve wizard and under the simulation controls
  UI.whereChooser = (games) => {
    if (!UI.queueAvailable()) return '';
    const w = A.where === 'server';
    return `<div class="card flat" style="margin-top:12px"><b>Where should it run?</b>
<div class="row tight" style="margin:6px 0"><button class="chip-btn" aria-pressed="${!w}" data-act="q-where" data-k="device">On this device</button><button class="chip-btn" aria-pressed="${w}" data-act="q-where" data-k="server">On the server queue</button></div>
<div class="muted small">${w ? `The server queue keeps going with the app closed, but the runner works in hourly slices on two processor cores, so ${esc(UI.serverEta(games))} for this one. It is the better choice for the long tournament searches. Queueing sends this team, its settings and your database patches to the app owner's background runner so it can play the games. Your other saved data stays private.` : 'This device is faster while the page is open, and it can be paused and resumed. It cannot compute while the app is closed.'}</div></div>`;
  };

  Object.assign(UI.actions, {
    'q-where': (el) => { A.where = el.dataset.k; UI.rerender(true); },
    'q-cancel': async () => {
      const j = job(); if (!j) return;
      try { if (!j.imported) await Store.db.doc('queue/' + Store.uid).delete(); } catch (e) { /* the runner checks again next hour */ }
      Store.savePrefs({ serverJob: Object.assign({}, j, { cancelled: true }) }); UI.toast('Run cancelled'); UI.rerender(true);
    },
    'q-eval': () => { const t = Store.get(A.route.id); if (t) UI.enqueueEvaluate(t, A.budget || 'standard'); },
  });
})();
