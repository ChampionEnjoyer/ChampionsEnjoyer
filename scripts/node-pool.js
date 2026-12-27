// Shared pieces of the headless runners (run-evolve.js, learn-bot.js): the app's scripts loaded into a plain Node context,
// the worker-thread pool that plays match jobs in parallel, and small helpers. Workers start from this same file.
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm'), os = require('os'), crypto = require('crypto');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const SITE = path.resolve(__dirname, '..');              // repository root: holds js/ and data/
const WORKER_SCRIPTS = ['engine.js', 'enginepatch.js', 'bot.js', 'sim.js'];
const MAIN_SCRIPTS = ['engine.js', 'enginepatch.js', 'bot.js', 'sim.js', 'core.js', 'db.js', 'pool.js', 'evolve-config.js', 'set-guard.js', 'fill.js', 'eval-stats.js', 'evaluate.js', 'evolve.js', 'tournament.js', 'sweep.js'];

// The browser scripts expect `globalThis`, `self`, TextEncoder, timers and crypto. Nothing else is needed.
function newContext(files) {
  const ctx = { console, TextEncoder, TextDecoder, setTimeout, clearTimeout, crypto: crypto.webcrypto };
  ctx.globalThis = ctx; ctx.self = ctx; vm.createContext(ctx);
  for (const f of files) vm.runInContext(fs.readFileSync(path.join(SITE, 'js', f), 'utf8') + (f === 'engine.js' ? '\n;globalThis.PSEngine = PSEngine;' : ''), ctx, { filename: f });
  return ctx;
}

// ------------------------------------------------------------------ worker thread: plays one match job at a time
if (!isMainThread) {
  const ctx = newContext(WORKER_SCRIPTS);
  for (const p of workerData.enginePatches) ctx.EnginePatch.apply(p);
  parentPort.on('message', (m) => {
    try { parentPort.postMessage({ id: m.job.id, res: ctx.Sim.runMatch(m.job) }); }
    catch (e) { parentPort.postMessage({ id: m.job.id, error: String(e && e.message || e) }); }
  });
  parentPort.postMessage({ ready: true });
}

// ------------------------------------------------------------------ options
function opt(name, env, dflt) {
  const i = process.argv.indexOf('--' + name);
  if (i > 0 && i + 1 < process.argv.length && !process.argv[i + 1].startsWith('--')) return process.argv[i + 1];
  const v = process.env[env]; return v !== undefined && v !== '' ? v : dflt;
}
const flag = (name) => process.argv.includes('--' + name);
const EVOLVE_DEPTHS = ['quick', 'standard', 'thorough'], TOURNAMENT_DEPTHS = ['sprint', 'focused', 'rigorous'];
const pct = (x, d = 1) => (x * 100).toFixed(d) + '%';
const fmtDur = (s) => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return (h ? h + ' h ' : '') + (h || m ? m + ' min ' : '') + (s % 60) + ' s'; };
function die(msg) { console.error('ERROR: ' + msg); process.exit(1); }

// ------------------------------------------------------------------ a worker-thread pool with the same interface the app's pool has
class NodePool {
  constructor(enginePatches, threads, deadline) {
    this.enginePatches = enginePatches; this.size = threads; this.deadline = deadline; this.workers = [];
    this.cache = new Map(); this.meter = new PoolKit.Meter(0); this.over = false; this.chain = Promise.resolve(); this.hits = 0; this.playedGames = 0;
    this._closing = false; this._onWorkerFail = null; this._workerError = null;
  }
  async init() {
    await Promise.all(Array.from({ length: this.size }, () => new Promise((resolve, reject) => {
      const w = new Worker(__filename, { workerData: { enginePatches: this.enginePatches } });
      let ready = false;
      w.once('message', (m) => { if (m.ready) { ready = true; resolve(); } });
      w.on('error', (err) => {
        if (!ready) { reject(err); return; }
        this._workerError = err;
        if (this._onWorkerFail) this._onWorkerFail(err);
      });
      w.on('exit', (code) => {
        if (this._closing || code === 0) return;
        const err = new Error(`Worker exited unexpectedly with code ${code}`);
        if (!ready) { reject(err); return; }
        this._workerError = err;
        if (this._onWorkerFail) this._onWorkerFail(err);
      });
      this.workers.push(w);
    })));
  }
  beginRun() { this.meter = new PoolKit.Meter(this.meter.gps()); }
  lastGps() { return this.meter.gps(); }
  static key(job) { return crypto.createHash('sha1').update(JSON.stringify([job.A, job.B, job.n, job.seed, job.mustA || null, job.mustB || null, job.track ? 1 : 0, job.bot || null, job.botA || null, job.botB || null])).digest('base64').slice(0, 14); }
  run(jobs, onResult) {
    // the opponent AI's learned settings (data/bot-params.json) ride along on every job; a job's own bot options win
    if (this.botOpts) { const bo = this.botOpts; jobs = jobs.map(j => Object.assign({}, j, { bot: Object.assign({}, bo, j.bot) })); }
    const p = this.chain.then(() => this._run(jobs, onResult)); this.chain = p.catch(() => { }); return p; }
  _run(jobs, onResult) {
    return new Promise((resolve, reject) => {
      if (this._workerError) { reject(this._workerError); return; }
      const out = {}; const todo = []; let inflight = 0, finished = false;
      const cleanup = () => { if (this._onWorkerFail === fail) this._onWorkerFail = null; };
      const done = () => { if (finished) return; finished = true; cleanup(); resolve(out); };
      const fail = (err) => { if (finished) return; finished = true; cleanup(); reject(err instanceof Error ? err : new Error(String(err))); };
      this._onWorkerFail = fail;
      for (const job of jobs) {
        const k = NodePool.key(job); const hit = this.cache.get(k);
        if (hit) {
          this.hits++;
          const r = Object.assign({ id: job.id, leadsA: {}, picksA: {} }, hit);
          out[job.id] = r;
          if (onResult) { try { onResult(r); } catch (e) { fail(e); return; } }
        } else todo.push({ job, k });
      }
      let next = 0;
      const pump = () => {
        if (finished) return;
        if (this.over || Date.now() > this.deadline) { this.over = true; if (inflight === 0) fail(new Error('time-limit')); return; }
        if (next >= todo.length && inflight === 0) { done(); return; }
        for (const w of this.workers) {
          if (w._busy || next >= todo.length) continue;
          const item = todo[next++]; w._busy = true; inflight++;
          const handler = (m) => {
            if (m.id !== item.job.id) return; w.off('message', handler); w._busy = false; inflight--;
            if (m.error) { fail(new Error(m.error)); return; }
            const res = m.res; out[item.job.id] = res; this.meter.add(res.n); this.playedGames += res.n;
            this.cache.set(item.k, { a: res.a, b: res.b, t: res.t, n: res.n, turns: res.turns, leadsA: res.leadsA, picksA: res.picksA, summaries: res.summaries || undefined });
            if (onResult) { try { onResult(res); } catch (e) { fail(e); return; } }
            pump();
          };
          w.on('message', handler); w.postMessage({ job: item.job });
        }
        if (next >= todo.length && inflight === 0) done();
      };
      pump();
    });
  }
  async close() { this._closing = true; this._onWorkerFail = null; await Promise.all(this.workers.map(w => w.terminate())); }
}

// Loads the engine, the app's scripts, the rules and the meta field, exactly as the page does. Returns everything a runner needs.
function loadGame() {
  const ctx = newContext(MAIN_SCRIPTS);
  const { Core, DexDB, PoolKit: PK, EnginePatch } = ctx; global.PoolKit = PK;
  const legal0 = JSON.parse(fs.readFileSync(path.join(SITE, 'data', 'legal.json'), 'utf8'));
  const meta0 = JSON.parse(fs.readFileSync(path.join(SITE, 'data', 'meta.json'), 'utf8'));
  const ap = DexDB.applyAll(legal0, meta0, []);
  Core.setLegal(ap.legal); Core.setPatched(ap.patched); ap.engine.forEach(e => EnginePatch.apply(e));
  return { ctx, ap, meta: ap.meta };
}

module.exports = { SITE, WORKER_SCRIPTS, MAIN_SCRIPTS, newContext, NodePool, loadGame, opt, flag, pct, fmtDur, die, isMainThread };
