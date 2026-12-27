#!/usr/bin/env node
// Headless runner for long Evolve / Tournament searches, meant for a GitHub Actions job (it also runs on any machine with Node 18+).
// It loads the app's own browser scripts (engine, bot, sim, core, evolve, tournament) in Node VM contexts and plays the games on
// worker threads, so the numbers come from exactly the same code as the website. No app file is modified.
//
//   node scripts/run-evolve.js [--input evolve-input.txt] [--mode evolve|tournament] [--budget standard]
//        [--star "Virizion"] [--share 35] [--allow-swap true|false] [--field N] [--threads N]
//        [--deadline-min 110] [--out evolve-out] [--seed N] [--smoke]
// Every option can also come from an environment variable (INPUT_MODE, INPUT_BUDGET, INPUT_STAR, INPUT_SHARE,
// INPUT_ALLOW_SWAP, INPUT_FIELD, INPUT_SEED), which is how the workflow passes the manual inputs safely.
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm'), os = require('os'), crypto = require('crypto');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const SITE = path.resolve(__dirname, '..');              // repository root: holds js/ and data/
const WORKER_SCRIPTS = ['engine.js', 'enginepatch.js', 'bot.js', 'sim.js'];
const MAIN_SCRIPTS = ['engine.js', 'enginepatch.js', 'bot.js', 'sim.js', 'core.js', 'db.js', 'pool.js', 'evolve-config.js', 'set-guard.js', 'fill.js', 'eval-stats.js', 'evaluate.js', 'evolve.js', 'tournament.js'];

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
  static key(job) { return crypto.createHash('sha1').update(JSON.stringify([job.A, job.B, job.n, job.seed, job.mustA || null, job.mustB || null, job.track ? 1 : 0])).digest('base64').slice(0, 14); }
  run(jobs, onResult) { const p = this.chain.then(() => this._run(jobs, onResult)); this.chain = p.catch(() => { }); return p; }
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

// ------------------------------------------------------------------ main
async function main() {
  const T0 = Date.now();
  const smoke = flag('smoke') || process.env.RUNNER_SMOKE === '1';           // allows the tiny test depths
  const inputFile = path.resolve(opt('input', 'INPUT_FILE', path.join(SITE, 'evolve-input.txt')));
  const outDir = path.resolve(opt('out', 'OUT_DIR', path.join(SITE, 'evolve-out')));
  const budget = String(opt('budget', 'INPUT_BUDGET', 'standard')).toLowerCase();
  let mode = String(opt('mode', 'INPUT_MODE', '')).toLowerCase();
  const starName = String(opt('star', 'INPUT_STAR', '')).trim();
  const shareIn = String(opt('share', 'INPUT_SHARE', '35')).replace('%', '').trim();
  const allowSwap = !/^(false|0|no|off)$/i.test(String(opt('allow-swap', 'INPUT_ALLOW_SWAP', 'true')).trim());
  // with swaps on, any legal Pokémon may be tried (each swap must also pass a fresh-games test); --allow-swap-any false limits it to the top-team library
  const allowSwapAny = allowSwap && !/^(false|0|no|off)$/i.test(String(opt('allow-swap-any', 'INPUT_ALLOW_SWAP_ANY', 'true')).trim());
  const rawField = String(opt('field', 'INPUT_FIELD', '')).trim();
  const fieldN = rawField === '' ? 0 : parseInt(rawField, 10);
  if (rawField !== '' && (!/^\d+$/.test(rawField) || !Number.isInteger(fieldN) || fieldN < 2)) die(`field must be a whole number of at least 2 (or blank for all teams), got "${rawField}".`);
  const deadlineMin = Math.max(0.05, +opt('deadline-min', 'DEADLINE_MIN', 110));
  // No seed given: pick a fresh one so every run explores differently. It is saved in the result, so a run can be repeated with --seed.
  const seedRaw = String(opt('seed', 'INPUT_SEED', '')).trim();
  const seed = seedRaw === '' ? 1000 + crypto.randomInt(0, 100000000) : parseInt(seedRaw, 10);
  const threads = Math.max(1, Math.min(8, parseInt(opt('threads', 'THREADS', String(os.availableParallelism ? os.availableParallelism() : os.cpus().length)), 10) || 1));

  // 1. settings
  const tourDepth = TOURNAMENT_DEPTHS.includes(budget) || (smoke && budget === 'tiny' && mode === 'tournament');
  if (!mode) mode = TOURNAMENT_DEPTHS.includes(budget) ? 'tournament' : 'evolve';
  if (!['evolve', 'tournament'].includes(mode)) die(`mode must be "evolve" or "tournament", got "${mode}".`);
  const okDepths = mode === 'tournament' ? TOURNAMENT_DEPTHS : EVOLVE_DEPTHS;
  if (!okDepths.includes(budget) && !(smoke && budget === 'tiny')) die(`budget "${budget}" does not fit mode "${mode}". For ${mode} use one of: ${okDepths.join(', ')}.`);
  void tourDepth;
  const sharePct = parseFloat(shareIn); if (!(sharePct >= 10 && sharePct <= 100)) die(`minimum share must be a number from 10 to 100 (percent), got "${shareIn}".`);
  if (!Number.isInteger(seed) || seed < 1) die('seed must be a positive whole number.');

  // 2. engine, rules and meta field (same steps the page and the queue runner take)
  const ctx = newContext(MAIN_SCRIPTS);
  const { Core, DexDB, PoolKit: PK, Evolve, Tournament, EnginePatch } = ctx; global.PoolKit = PK;
  const legal0 = JSON.parse(fs.readFileSync(path.join(SITE, 'data', 'legal.json'), 'utf8'));
  const meta0 = JSON.parse(fs.readFileSync(path.join(SITE, 'data', 'meta.json'), 'utf8'));
  const ap = DexDB.applyAll(legal0, meta0, []);
  const meta = ap.meta; Core.setLegal(ap.legal); Core.setPatched(ap.patched); ap.engine.forEach(e => EnginePatch.apply(e));
  if (fieldN > 0) meta.teams = meta.teams.slice(0, fieldN);
  if (!meta.teams || meta.teams.length < 2) die('data/meta.json has no field of teams to play against.');

  // 3. the team: import, fill blanks from the meta, check legality
  let text = ''; try { text = fs.readFileSync(inputFile, 'utf8'); } catch (e) { die(`cannot read the team file ${inputFile}`); }
  if (!text.trim()) die('the team file is empty. Paste a team in Pokémon Showdown format into evolve-input.txt.');
  let sets = Core.importTeam(text);
  if (sets.length < 4 || sets.length > 6) die(`the team file holds ${sets.length} Pokémon; it needs four to six.`);
  const filled = Core.fillBlanks(sets, meta); sets = filled.sets;
  const problems = Core.validate(JSON.parse(JSON.stringify(sets)));
  if (problems.length) die('the team is not legal in this format:\n  - ' + problems.join('\n  - '));
  let starIndex = -1;
  if (starName) {
    const targetId = Core.toId(starName);
    if (!targetId) die(`the star Pokémon "${starName}" is not a valid species name.`);
    starIndex = sets.findIndex(s => Core.toId(s.species) === targetId);
    if (starIndex < 0) starIndex = sets.findIndex(s => Core.toId(s.species).startsWith(targetId));
    if (starIndex < 0) die(`the star Pokémon "${starName}" is not on the team (${sets.map(s => s.species).join(', ')}).`);
  }

  // 4. the cfg object, in the shape js/ui-evolve.js builds at "wiz-start"
  const keep = sets.map(() => false); if (starIndex >= 0) keep[starIndex] = true;
  const cfg = {
    autoApply: false, keep,
    lock: sets.map(() => ({ item: false, ability: false, nature: false, sp: false, moves: [false, false, false, false] })),
    allow: sets.map(() => ({ item: true, moves: true, ability: true, spread: true })),
    allowSwap, allowSwapAny, starIndex, share: sharePct / 100, budget, mode, seed,
  };
  const field = meta.teams;
  const estGames = mode === 'tournament' ? Tournament.estimateGames(budget, field.length).total : ((Evolve.BUDGET_GAMES && Evolve.BUDGET_GAMES[budget]) || 16000);
  const original = Core.exportTeam(sets);
  console.log(`Team: ${sets.map(s => s.species).join(', ')}`);
  if (filled.changes.length) console.log('Filled from the meta: ' + filled.changes.join('; '));
  console.log(`Mode ${mode}, depth ${budget}, star ${starIndex >= 0 ? sets[starIndex].species : 'none'}, min share ${sharePct}%, swaps ${allowSwap ? (allowSwapAny ? 'allowed, any legal Pokémon' : 'allowed, top-team Pokémon only') : 'off'}, field ${field.length} teams, ${threads} threads`);
  console.log(`About ${estGames.toLocaleString('en-US')} games planned. Time limit ${deadlineMin} min.`);

  // 5. run
  const pool = new NodePool(ap.engine, threads, T0 + deadlineMin * 60000);
  await pool.init();
  let lastLog = 0, progress = null, checkpoint = null;
  const onProgress = (p) => {
    progress = p; const now = Date.now(); if (now - lastLog < 20000) return; lastLog = now;
    const eta = p.eta ? ` · about ${fmtDur(p.eta.mid)} left` : '';
    console.log(`[${fmtDur((now - T0) / 1000)}] ${p.stage || ''} · round ${p.gen != null ? p.gen : '-'}${p.epochs ? '/' + p.epochs : ''} · ${(p.spent || 0).toLocaleString('en-US')} of ${(p.totalGames || 0).toLocaleString('en-US')} games · ${Math.round(p.gps || 0)} games/s${eta}`);
  };
  const onCheckpoint = (st) => { checkpoint = JSON.parse(JSON.stringify(st)); if (pool.cache.size) pool.cache.clear(); };
  let out = null, stopped = false, failure = '';
  try {
    const fn = mode === 'tournament' ? Tournament.runTournament : Evolve.evolveTeam;
    out = await fn(JSON.parse(JSON.stringify(sets)), cfg, { pool, field, meta, resume: null, onProgress, onCheckpoint });
  } catch (e) {
    if (pool.over || (e && e.message === 'time-limit')) stopped = true; else failure = String(e && e.stack || e);
  }
  const elapsed = (Date.now() - T0) / 1000; const games = pool.playedGames;
  await pool.close();
  if (failure) die('the run failed:\n' + failure);

  // 6. results
  const partial = stopped && checkpoint && checkpoint.inc ? checkpoint.inc : null;
  const evolvedSets = out ? out.evolved : (partial || sets);
  const evolvedText = Core.exportTeam(evolvedSets);
  const v = out && out.validation ? out.validation : null;
  const accepted = out ? (out.accepted || []) : ((checkpoint && checkpoint.accepted) || []);
  const result = {
    status: out ? 'done' : (partial ? 'time-limit-partial' : 'time-limit-nothing'),
    settings: { mode, budget, star: starIndex >= 0 ? sets[starIndex].species : null, minShare: sharePct, allowSwap, fieldTeams: field.length, threads, seed, deadlineMin },
    filledFromMeta: filled.changes, games, elapsedSeconds: Math.round(elapsed), gamesPerSecond: Math.round(games / Math.max(1, elapsed) * 10) / 10,
    changed: out ? out.changed : !!partial && Core.exportTeam(partial) !== original,
    validation: v, accepted, originalSets: sets, evolvedSets, offMeta: out && out.offMeta || null, h2hVsOriginal: out && out.h2hVsOriginal || null,
    board: out && out.board || null, history: out && out.history || null, tried: out && out.tried || null, rounds: out ? out.gens : (checkpoint ? (checkpoint.gen != null ? checkpoint.gen : checkpoint.epoch) : null),
    finalSummary: out && out.finalSummary || null, starSpecies: out && out.starSpecies || [], promoteCheck: out && out.promoteCheck || null, phaseLog: out && out.phaseLog || null,
  };
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(result, null, 1));
  fs.writeFileSync(path.join(outDir, 'original-team.txt'), original + '\n');
  fs.writeFileSync(path.join(outDir, 'evolved-team.txt'), evolvedText + '\n');

  const L = [];
  L.push(`# Champions team lab: ${mode === 'tournament' ? 'tournament' : 'evolve'} run`);
  if (result.status === 'done') L.push(result.changed ? '**Finished.** The search found changes that beat the original.' : '**Finished.** No change beat the original team, so the evolved team is the same as the original.');
  else if (result.status === 'time-limit-partial') L.push(`**Stopped at the ${deadlineMin}-minute limit.** Below is the best team found so far. It has NOT been checked against the original on unseen games, so treat it as a candidate only.`);
  else L.push(`**Stopped at the ${deadlineMin}-minute limit before the first round finished.** Try a shallower depth, a smaller field, or more time.`);
  L.push('', '## Settings', '', '| Setting | Value |', '|---|---|',
    `| Mode | ${mode} |`, `| Depth | ${budget} |`, `| Star Pokémon | ${result.settings.star || 'none'} |`, `| Minimum share of games for the star | ${sharePct}% |`,
    `| Swapping Pokémon allowed | ${allowSwap ? 'yes' : 'no'} |`, `| Teams played against | ${field.length} |`, `| Seed | ${seed} |`,
    `| Games played | ${games.toLocaleString('en-US')} (planned about ${estGames.toLocaleString('en-US')}) |`, `| Time | ${fmtDur(elapsed)} on ${threads} threads (${result.gamesPerSecond} games/s) |`);
  if (filled.changes.length) L.push('', `Blank items and moves filled from the meta before the run: ${filled.changes.join('; ')}.`);
  if (v) {
    const ci = 1.96 * (v.se || 0);
    L.push('', '## Win rates against the field (fresh games not used in the search)', '', '| Team | Win rate |', '|---|---|', `| Original | ${pct(v.origWR)} |`, `| Evolved | ${pct(v.evoWR)} |`,
      `| Difference | ${v.diff >= 0 ? '+' : ''}${(v.diff * 100).toFixed(1)} points (95% range ${((v.diff - ci) * 100).toFixed(1)} to ${((v.diff + ci) * 100).toFixed(1)}), z = ${(+v.z).toFixed(2)}, ${(v.gamesPerSide || 0).toLocaleString('en-US')} games per side |`);
    L.push('', v.z >= 1.96 ? 'The improvement is statistically clear (z of 1.96 or more).' : v.z >= 1 ? 'The improvement is promising but not yet statistically clear. A deeper run or a re-run with another seed would settle it.' : 'No clear improvement was measured. Keep the original unless you prefer the changes for other reasons.');
  }
  if (result.h2hVsOriginal) L.push('', `Head to head, evolved vs original: ${pct(result.h2hVsOriginal.rate)} over ${result.h2hVsOriginal.n.toLocaleString('en-US')} games.`);
  if (result.offMeta && result.offMeta.orig != null && result.offMeta.evo != null) L.push('', `Against unusual (off-meta) teams: original ${pct(result.offMeta.orig)}, evolved ${pct(result.offMeta.evo)}.`);
  L.push('', '## Accepted changes', '');
  if (accepted.length) accepted.forEach(a => L.push(`- ${a.desc}${a.z != null ? ` (z ${(+a.z).toFixed(1)})` : ''}`)); else L.push('None.');
  L.push('', '## Original team (Showdown export)', '', '```', original, '```', '', '## Evolved team (Showdown export)', '', '```', evolvedText, '```', '');
  fs.writeFileSync(path.join(outDir, 'summary.md'), L.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) { try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, L.join('\n') + '\n'); } catch (e) { console.error('could not write the step summary: ' + e.message); } }
  console.log(`\nDone: ${result.status}. ${games.toLocaleString('en-US')} games in ${fmtDur(elapsed)}. Files in ${outDir}`);
  console.log('RUN_RESULT ' + JSON.stringify({ status: result.status, changed: result.changed, games, seconds: Math.round(elapsed), origWR: v && v.origWR, evoWR: v && v.evoWR, z: v && v.z }));
  process.exit(0);
}

// start last, so every const and class above is defined before main() runs
if (isMainThread) main().catch((e) => { console.error('RUN_FAILED', e && e.stack || e); process.exit(1); });
