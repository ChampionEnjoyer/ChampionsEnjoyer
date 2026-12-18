// Persistence. Signed-in people get private, synced storage (the artifact database, under their own id) that is the same
// in the Claude app and on the website. If that is unavailable, teams are kept on this device only and the page says so.
(function () {
  'use strict';
  const LS_TEAMS = 'pcs.teams.v1', LS_RUNS = 'pcs.runs.v1', LS_PREFS = 'pcs.prefs.v1';
  const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } };
  const uuid = () => 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  const S = {
    mode: 'local',            // 'cloud' | 'local'
    note: '',                 // why we are local
    teams: new Map(), runs: new Map(), prefs: {},
    listeners: new Set(), db: null, uid: null, col: null, canWrite: true, unsub: null,
    pending: new Map(), flushing: false, status: 'idle',
    on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); },
    _emit() { for (const f of this.listeners) { try { f(); } catch (e) { console.error(e); } } },

    async init() {
      this._loadLocal();
      let db = null, user = null;
      try {
        if (globalThis.claude && claude.use) { db = await withTimeout(claude.use('db'), 6000); user = await withTimeout(claude.use('user'), 6000); }
      } catch (e) { /* stay local */ }
      if (!db || !user) { this.note = db ? 'Your account id is not available here, so saves stay on this device.' : 'Cloud saving is not available in this view, so saves stay on this device.'; this._emit(); return; }
      let uid = null; try { uid = await user.id(); } catch (e) { uid = null; }
      if (!uid) { this.note = 'You are not signed in, so saves stay on this device.'; this._emit(); return; }
      let can = null; try { can = await user.can('data.write'); } catch (e) { can = null; }
      this.db = db; this.uid = uid; this.canWrite = can !== false;
      if (!this.canWrite) { this.note = 'Your access level cannot save to the cloud, so saves stay on this device.'; this._emit(); return; }
      this.col = db.collection('data/users/' + uid);
      await new Promise((resolve) => {
        let first = true; const timer = setTimeout(() => { if (first) { first = false; resolve(); } }, 10000);
        this.unsub = this.col.onSnapshot((snap) => {
          if (snap.metadata && snap.metadata.fromCache && first) return;
          const teams = new Map(), runs = new Map();
          for (const d of snap.docs) { const v = d.data(); if (!v) continue; if (v.kind === 'team') teams.set(v.id, v); else if (v.kind === 'run') runs.set(v.id, v); else if (v.kind === 'prefs') this.prefs = v.data || {}; }
          this.cloudTeams = teams; this.cloudRuns = runs;
          this.teams = teams; this.runs = runs; this.mode = 'cloud'; this.note = '';
          this._emit();
          if (first) { first = false; clearTimeout(timer); resolve(); }
        }, (err) => { this.mode = 'local'; this.note = 'Cloud saving failed (' + (err && err.code || 'error') + '), so saves stay on this device.'; this._loadLocal(); this._emit(); if (first) { first = false; clearTimeout(timer); resolve(); } });
      });
      if (this.mode !== 'cloud') { this.mode = 'cloud'; this.note = ''; this._emit(); }
    },
    _loadLocal() {
      this.teams = new Map(Object.entries(lsGet(LS_TEAMS, {})));
      this.runs = new Map(Object.entries(lsGet(LS_RUNS, {})));
      this.prefs = lsGet(LS_PREFS, {});
    },
    localTeamCount() { return Object.keys(lsGet(LS_TEAMS, {})).length; },
    list() { return [...this.teams.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)); },
    get(id) { return this.teams.get(id) || null; },
    newId: uuid,

    // Save (create or replace) one team. Coalesces rapid edits; one write at a time per document.
    saveTeam(team) {
      team = Object.assign({}, team, { kind: 'team', updatedAt: Date.now() }); if (!team.createdAt) team.createdAt = team.updatedAt;
      this.teams.set(team.id, team); this._emit();
      this._queue('team_' + team.id, team, LS_TEAMS);
      return team;
    },
    deleteTeam(id) { const t = this.teams.get(id); this.teams.delete(id); this._emit(); this._queue('team_' + id, null, LS_TEAMS, id); return t; },
    saveRun(run) { run = Object.assign({}, run, { kind: 'run', updatedAt: Date.now() }); this.runs.set(run.id, run); this._queue('run_' + run.id, run, LS_RUNS); },
    deleteRun(id) { this.runs.delete(id); this._queue('run_' + id, null, LS_RUNS, id); },
    savePrefs(p) { this.prefs = Object.assign({}, this.prefs, p); if (this.mode === 'cloud') this._queue('prefs', { kind: 'prefs', id: 'prefs', data: this.prefs }, LS_PREFS); else lsSet(LS_PREFS, this.prefs); },

    _queue(docId, data, lsKey, rawId) {
      if (this.mode !== 'cloud') {
        const all = lsGet(lsKey, {}); const id = rawId || (data && data.id);
        if (data) all[id] = data; else delete all[id];
        const ok = lsSet(lsKey, all); this.status = ok ? 'saved on this device' : 'could not save on this device'; this._emit(); return;
      }
      const e = this.pending.get(docId); this.pending.set(docId, { data, t: Date.now(), tries: e ? e.tries : 0 });
      clearTimeout(this._timer); this._timer = setTimeout(() => this._flush(), 700);
    },
    async _flush() {
      if (this.flushing) { this._timer = setTimeout(() => this._flush(), 400); return; }
      this.flushing = true; this.status = 'saving…'; this._emit();
      try {
        for (const [docId, e] of [...this.pending]) {
          const ref = this.col.doc(docId);
          try {
            if (e.data) { await ref.set(JSON.parse(JSON.stringify(e.data))); } else { await ref.delete(); }
            if (this.pending.get(docId) === e) this.pending.delete(docId);
          } catch (err) {
            e.tries++;
            if (err && (err.code === 'quota_exceeded' || err.code === 'invalid_argument') || e.tries > 3) { this.pending.delete(docId); this.status = 'could not save (' + (err && err.code || 'error') + ')'; this.lastError = err; }
            else { this.status = 'retrying save…'; setTimeout(() => this._flush(), 1500 + Math.random() * 1000); }
          }
        }
      } finally { this.flushing = false; if (!this.pending.size && !/could not/.test(this.status)) this.status = 'saved'; this._emit(); }
    },
    // copy teams stored on this device into the cloud account (only when the person asks)
    async importLocalToCloud() {
      if (this.mode !== 'cloud') return 0;
      const all = lsGet(LS_TEAMS, {}); let n = 0;
      for (const id in all) { if (!this.teams.has(id)) { this.saveTeam(all[id]); n++; } }
      return n;
    },
    async loadMeta() {
      try {
        const db = this.db || (globalThis.claude && claude.use ? await withTimeout(claude.use('db'), 6000) : null);
        if (!db) return null;
        const snap = await withTimeout(db.doc('meta/current').get(), 8000);
        return snap && snap.exists ? snap.data() : null;
      } catch (e) { return null; }
    },
  };
  function withTimeout(p, ms) { return new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('timeout')), ms); Promise.resolve(p).then(v => { clearTimeout(t); res(v); }, e => { clearTimeout(t); rej(e); }); }); }
  globalThis.Store = S;
})();
