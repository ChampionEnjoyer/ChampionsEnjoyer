#!/usr/bin/env node
// Self-play learner for the opponent AI, meant for a GitHub Actions job (it also runs on any machine with Node 18+).
//
// What it does: the opponent AI (js/bot.js) has 24 tuning numbers (how much a KO is worth, how much Tailwind is worth, how the
// four Pokémon are chosen at team preview, and so on). This script searches for better numbers by playing the AI against itself.
// Each round it makes variants of the current best numbers, plays every variant against the current best on the real engine,
// and keeps a variant only if it wins on FRESH games it was not picked on (z of at least 2, about a 2% chance of a lucky pass;
// the final check below catches the rest). Winners are also checked on teams held out of the search, and on whether the AI still plays
// Fake Out, Tailwind, Trick Room and Follow Me about as often as before (so it does not "win" by dropping the moves players use).
//
// What it can and cannot claim: a learned AI is better at beating the old AI. That is not proof it plays more like a human.
// Nothing here uses human data. It never edits the app by itself: it writes a proposed data/bot-params.json for you to merge.
//
//   node scripts/learn-bot.js [--budget standard|quick|tiny] [--deadline-min 330] [--threads N] [--seed N] [--out learn-out]
//        [--params data/bot-params.json] [--gens N] [--field N] [--accept-z 2] [--smoke]
// Every option can also come from an environment variable (INPUT_BUDGET, INPUT_SEED, DEADLINE_MIN, INPUT_GENS, ...).
'use strict';
const fs = require('fs'), path = require('path'), os = require('os');
const { SITE, NodePool, loadGame, opt, flag, pct, fmtDur, die, isMainThread } = require('./node-pool');

// games per stage. A "pair" is two teams meeting twice with the AIs swapped, 4 games each way = 8 games.
const BUDGETS = {
  tiny:     { lambda: 4,  s1: 16,  s2: 32,  confTrain: 32,  confHold: 16,  final: 48,   styleGames: 10,  nStage2: 2, gate: -9 },
  quick:    { lambda: 8,  s1: 96,  s2: 240, confTrain: 800, confHold: 400, final: 1200, styleGames: 100,  nStage2: 4, gate: 0.8 },
  standard: { lambda: 12, s1: 160, s2: 480, confTrain: 1600, confHold: 800, final: 3000, styleGames: 200, nStage2: 5, gate: 0.8 },
};
const GAMES_PER_PAIR = 8;
const STYLE_MOVES = { fakeout: 'Fake Out', tailwind: 'Tailwind', trickroom: 'Trick Room', followme: 'Follow Me', ragepowder: 'Rage Powder', helpinghand: 'Helping Hand', protect: 'Protect' };
const STYLE_GUARDED = ['fakeout', 'tailwind', 'trickroom', 'followme', 'ragepowder', 'helpinghand']; // Protect is reported, not guarded

function mulberry(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const gauss = (rng) => Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());
const zOf = (w, n) => n > 0 ? (w / n - 0.5) / (0.5 / Math.sqrt(n)) : 0;
const r4 = (x) => Math.round(x * 10000) / 10000;

async function main() {
  const T0 = Date.now();
  const smoke = flag('smoke') || process.env.RUNNER_SMOKE === '1';
  const budgetName = String(opt('budget', 'INPUT_BUDGET', 'standard')).toLowerCase();
  if (!BUDGETS[budgetName]) die(`budget must be standard, quick or tiny, got "${budgetName}".`);
  if (budgetName === 'tiny' && !smoke) die('the tiny budget is for tests only; add --smoke if you really want it.');
  const B = Object.assign({}, BUDGETS[budgetName]);
  if (process.argv.includes('--gate')) B.gate = +opt('gate', 'INPUT_GATE', String(B.gate));   // test hook: z a variant needs on its second look to be tested further
  const deadlineMin = Math.min(process.env.GITHUB_ACTIONS ? 345 : 1e9, Math.max(0.2, +opt('deadline-min', 'DEADLINE_MIN', 330) || 330));   // GitHub stops a job at 360 minutes: finish and save before that
  const seedRaw = String(opt('seed', 'INPUT_SEED', '')).trim();
  const seed = seedRaw === '' ? 1000 + Math.floor(Math.random() * 800000000) : parseInt(seedRaw, 10);
  if (!Number.isInteger(seed) || seed < 1) die('seed must be a positive whole number.');
  const threads = Math.max(1, Math.min(8, parseInt(opt('threads', 'THREADS', String(os.availableParallelism ? os.availableParallelism() : os.cpus().length)), 10) || 1));
  const maxGens = Math.max(1, parseInt(opt('gens', 'INPUT_GENS', '100000'), 10) || 100000);
  const acceptZ = +opt('accept-z', 'INPUT_ACCEPT_Z', '2');
  const fieldN = parseInt(opt('field', 'INPUT_FIELD', '0'), 10) || 0;
  const outDir = path.resolve(opt('out', 'OUT_DIR', path.join(SITE, 'learn-out')));
  const paramsFile = path.resolve(opt('params', 'PARAMS_FILE', path.join(SITE, 'data', 'bot-params.json')));
  const rng = mulberry(seed);

  // 1. the game, the AI's parameter table, and the starting numbers
  const { ctx, ap, meta } = loadGame();
  const Bot = ctx.Bot, Core = ctx.Core;
  const DEF = Bot.PARAM_DEFAULTS, RANGE = Bot.PARAM_RANGE, KEYS = Object.keys(DEF), D = KEYS.length;
  let prevFile = null; try { prevFile = JSON.parse(fs.readFileSync(paramsFile, 'utf8')); } catch (e) { prevFile = null; }
  const start = Bot.resolveParams(prevFile && prevFile.params);
  for (const k of KEYS) start[k] = r4(start[k]);
  const startVersion = prevFile && Number.isInteger(prevFile.version) ? prevFile.version : 0;
  let teams = meta.teams.map(t => t.team);
  if (fieldN >= 2) teams = teams.slice(0, fieldN);
  if (teams.length < 2) die('the meta field needs at least two teams.');
  // hold a third of the teams out of the search; they only judge winners (split differs with every seed)
  const order = teams.map((_, i) => i).sort(() => rng() - 0.5);
  const nHold = teams.length >= 6 ? Math.max(2, Math.round(teams.length / 3)) : 0;
  const holdTeams = nHold ? order.slice(0, nHold).map(i => teams[i]) : teams;
  const trainTeams = nHold ? order.slice(nHold).map(i => teams[i]) : teams;
  console.log(`Learning the opponent AI. Budget ${budgetName}, ${D} numbers, ${teams.length} teams (${trainTeams.length} to search on, ${holdTeams.length} held out), seed ${seed}, ${threads} threads, time limit ${deadlineMin} min.`);
  console.log(`Starting from ${prevFile && Object.keys(prevFile.params || {}).length ? 'learned numbers, version ' + startVersion : 'the hand-set numbers'}.`);

  // 2. helpers
  const toU = (p) => KEYS.map(k => (p[k] - RANGE[k][0]) / (RANGE[k][1] - RANGE[k][0]));
  const fromU = (u) => { const p = {}; KEYS.forEach((k, i) => { const x = Math.max(0, Math.min(1, u[i])); p[k] = r4(RANGE[k][0] + x * (RANGE[k][1] - RANGE[k][0])); }); return p; };
  const samePar = (a, b) => KEYS.every(k => a[k] === b[k]);
  const samplePairs = (set, k) => { const out = []; for (let i = 0; i < k; i++) { const a = Math.floor(rng() * set.length); let b = Math.floor(rng() * (set.length - 1)); if (b >= a) b++; out.push([set[a], set[b]]); } return out; };
  let seedCounter = 0; const nextSeed = () => seed + 100000 * (++seedCounter);
  const pairsFor = (games) => Math.max(1, Math.ceil(games / GAMES_PER_PAIR));

  const pool = new NodePool(ap.engine, threads, T0 + deadlineMin * 60000);
  await pool.init();

  // plays each candidate against `inc` on the same pairs and seeds (common random numbers), both ways round
  async function duelMany(cands, inc, pairs, seedBase, tag) {
    const jobs = [];
    cands.forEach((c, ci) => pairs.forEach((pr, pi) => {
      const sd = seedBase + pi * 16;
      jobs.push({ id: `${tag}:${ci}:${pi}:a`, A: pr[0], B: pr[1], n: 4, seed: sd, botA: { params: c }, botB: { params: inc } });
      jobs.push({ id: `${tag}:${ci}:${pi}:b`, A: pr[0], B: pr[1], n: 4, seed: sd, botA: { params: inc }, botB: { params: c } });
    }));
    const out = await pool.run(jobs);
    pool.cache.clear();
    const res = cands.map(() => ({ w: 0, n: 0 }));
    for (const j of jobs) {
      const r = out[j.id]; const ci = +j.id.split(':')[1]; const asA = j.id.endsWith(':a');
      res[ci].w += (asA ? r.a : r.b) + 0.5 * r.t; res[ci].n += r.n;
    }
    return res.map(x => Object.assign(x, { p: x.n ? x.w / x.n : 0.5, z: zOf(x.w, x.n) }));
  }

  // how often the AI uses support moves, per game in which a Pokémon it brought has the move
  function styleRates(params, games, seedBase) {
    const rs = mulberry(seedBase); const avail = {}, used = {}; for (const k in STYLE_MOVES) { avail[k] = 0; used[k] = 0; }
    // the rarer support moves would hardly show up in random pairings: half the games start from a team that carries one of them
    const RARE = ['trickroom', 'followme', 'ragepowder', 'helpinghand'];
    const carriers = RARE.map(k => teams.map((t, i) => t.some(x => (x.moves || []).some(m => Core.toId(m) === k)) ? i : -1).filter(i => i >= 0)).filter(arr => arr.length);
    for (let g = 0; g < games; g++) {
      let a = Math.floor(rs() * teams.length);
      if (carriers.length && g % 2 === 0) { const arr = carriers[(g / 2) % carriers.length]; a = arr[Math.floor(rs() * arr.length)]; }
      let b = Math.floor(rs() * (teams.length - 1)); if (b >= a) b++;
      const tA = teams[a], tB = teams[b];
      const r = ctx.Sim.playGame(tA, tB, seedBase + g, { keepLog: true, bot: { params } });
      [tA, tB].forEach((team, si) => {
        const brought = new Set(r.picks[si]); const have = new Set();
        for (const s of team) if (brought.has(Core.toId(s.species))) for (const m of s.moves || []) have.add(Core.toId(m));
        const usedHere = new Set(); const pre = '|move|p' + (si + 1);
        for (const line of r.log) if (line.startsWith(pre)) usedHere.add(Core.toId(line.split('|')[3] || ''));
        for (const k in STYLE_MOVES) if (have.has(k)) { avail[k]++; if (usedHere.has(k)) used[k]++; }
      });
    }
    const out = {}; for (const k in STYLE_MOVES) out[k] = { avail: avail[k], used: used[k], rate: avail[k] ? used[k] / avail[k] : null };
    return out;
  }
  // a champion may not stop playing the support moves players use: its rate must stay above 60% of the hand-set AI's
  function styleVerdict(base, cand) {
    const rows = []; let ok = true;
    for (const k in STYLE_MOVES) {
      const b = base[k], c = cand[k]; let verdict = 'not enough games';
      if (b.rate != null && c.rate != null && b.avail >= 15 && c.avail >= 15) {
        verdict = 'ok';
        // dropped = under 60% of the hand-set rate AND a drop too big to be sampling noise (about 1.6 standard errors)
        const se = Math.sqrt(b.rate * (1 - b.rate) / b.avail + c.rate * (1 - c.rate) / c.avail) || 1e-9;
        if (STYLE_GUARDED.includes(k) && b.rate >= 0.15 && c.rate < 0.6 * b.rate && (b.rate - c.rate) / se > 1.645) { verdict = 'DROPPED'; ok = false; }
      }
      rows.push({ move: STYLE_MOVES[k], base: b.rate, cand: c.rate, baseN: b.avail, candN: c.avail, verdict });
    }
    return { ok, rows };
  }

  // 3. search
  const handSet = Bot.resolveParams(null); for (const k of KEYS) handSet[k] = r4(handSet[k]);
  let inc = Object.assign({}, start);
  let sigma = 0.1;
  const gensLog = []; const accepted = [];
  let stopped = false, failure = '', gen = 0, lastGenMs = 0;
  const gamesPerGen = B.lambda * pairsFor(B.s1) * GAMES_PER_PAIR + B.nStage2 * pairsFor(B.s2) * GAMES_PER_PAIR + B.confTrain + B.confHold;
  const styleBaseSeed = seed + 7777;
  let baseStyle = null;
  const finalGames = B.final;
  const pace = () => Math.max(4, pool.meter.gps() || 8);

  try {
    baseStyle = styleRates(handSet, B.styleGames, styleBaseSeed);
    while (gen < maxGens) {
      // stop starting rounds when a full round plus the final checks would not fit
      const remainMs = T0 + deadlineMin * 60000 - Date.now();
      const estGen = lastGenMs || (gamesPerGen / pace() * 1000);
      const estFinal = (finalGames * 2 / pace()) * 1000 * 1.3 + 30000;
      if (remainMs < estGen * 1.15 + estFinal) break;
      gen++; const tg = Date.now(); const g0 = pool.playedGames;
      const u0 = toU(inc);

      // stage 1: lambda variants (mirrored pairs), each tried on a few games
      const deltas = [];
      for (let k = 0; k < B.lambda / 2; k++) {
        const d = new Array(D).fill(0); let any = false;
        for (let i = 0; i < D; i++) if (rng() < 0.4) { d[i] = sigma * gauss(rng); any = true; }
        if (!any) d[Math.floor(rng() * D)] = sigma * gauss(rng);
        deltas.push(d, d.map(x => -x));
      }
      const cands = deltas.map(d => fromU(u0.map((x, i) => x + d[i])));
      const eff = cands.map(c => { const u = toU(c); return u.map((x, i) => x - u0[i]); });  // the step actually taken after rounding and range limits
      const keepIdx = cands.map((c, i) => i).filter(i => !samePar(cands[i], inc));
      const s1 = await duelMany(keepIdx.map(i => cands[i]), inc, samplePairs(trainTeams, pairsFor(B.s1)), nextSeed(), `g${gen}s1`);
      const s1p = new Array(cands.length).fill(0.5); keepIdx.forEach((i, j) => { s1p[i] = s1[j].p; });
      const ranked = keepIdx.slice().sort((x, y) => s1p[y] - s1p[x]);

      // stage 2: the best singles, their weighted average, and a step along the mirrored-pair gradient, each on fresh games
      const stage2 = [];
      const pushC = (label, par) => { if (!samePar(par, inc) && !stage2.some(s => samePar(s.par, par))) stage2.push({ label, par }); };
      const nSingle = Math.max(1, B.nStage2 - 2);
      for (const i of ranked.slice(0, nSingle)) pushC('variant ' + (i + 1), cands[i]);
      const top = ranked.slice(0, Math.min(4, ranked.length)); const wsum = top.reduce((s, _, j) => s + (top.length - j), 0) || 1;
      if (top.length >= 2) { const u = u0.slice(); top.forEach((i, j) => { const w = (top.length - j) / wsum; for (let q = 0; q < D; q++) u[q] += w * eff[i][q]; }); pushC('blend of the best', fromU(u)); }
      { const gvec = new Array(D).fill(0); for (let k = 0; k + 1 < cands.length; k += 2) { const diff = s1p[k] - s1p[k + 1]; for (let q = 0; q < D; q++) gvec[q] += diff * eff[k][q]; }
        const mx = Math.max(...gvec.map(Math.abs)); if (mx > 0) pushC('gradient step', fromU(u0.map((x, q) => x + 1.5 * sigma * gvec[q] / mx))); }
      let s2 = [], best = null;
      if (stage2.length) {
        s2 = await duelMany(stage2.map(s => s.par), inc, samplePairs(trainTeams, pairsFor(B.s2)), nextSeed(), `g${gen}s2`);
        let bi = 0; s2.forEach((r, i) => { if (r.p > s2[bi].p) bi = i; });
        best = { label: stage2[bi].label, par: stage2[bi].par, s2: s2[bi] };
      }
      const rec = { gen, sigma: r4(sigma), s1best: ranked.length ? s1p[ranked[0]] : null, s2best: best ? best.s2.p : null, s2label: best ? best.label : null, confirm: null, accepted: false, note: '' };

      // stage 3: a fresh test of the winner, on search teams and on held-out teams
      if (best && best.s2.z >= B.gate) {
        const cT = await duelMany([best.par], inc, samplePairs(trainTeams, pairsFor(B.confTrain)), nextSeed(), `g${gen}c1`);
        const cH = await duelMany([best.par], inc, samplePairs(holdTeams, pairsFor(B.confHold)), nextSeed(), `g${gen}c2`);
        const w = cT[0].w + cH[0].w, n = cT[0].n + cH[0].n;
        rec.confirm = { p: w / n, z: zOf(w, n), n, holdP: cH[0].p, trainP: cT[0].p };
        if (rec.confirm.z >= acceptZ && cH[0].p >= 0.5) {
          const sv = styleVerdict(baseStyle, styleRates(best.par, B.styleGames, styleBaseSeed));
          if (sv.ok) { inc = best.par; accepted.push({ gen, label: best.label, p: rec.confirm.p, z: rec.confirm.z, n, holdP: cH[0].p }); rec.accepted = true; rec.note = 'accepted'; sigma = Math.min(0.25, sigma * 1.2); }
          else rec.note = 'refused: stopped playing ' + sv.rows.filter(r => r.verdict === 'DROPPED').map(r => r.move).join(', ');
        } else rec.note = rec.confirm.z >= acceptZ ? 'refused: lost on held-out teams' : 'not clear enough on fresh games';
      } else rec.note = best ? 'no variant stood out' : 'no usable variants';
      if (!rec.accepted) sigma = Math.max(0.03, sigma * 0.9);
      rec.games = pool.playedGames - g0; rec.seconds = Math.round((Date.now() - tg) / 1000); lastGenMs = Date.now() - tg;
      gensLog.push(rec);
      console.log(`[${fmtDur((Date.now() - T0) / 1000)}] round ${gen}: step ${rec.sigma} · best variant ${rec.s2best != null ? pct(rec.s2best) : '-'} on ${B.s2} fresh games${rec.confirm ? ' · test ' + pct(rec.confirm.p) + ' (z ' + rec.confirm.z.toFixed(2) + ')' : ''} · ${rec.note} · ${rec.games.toLocaleString('en-US')} games, ${rec.seconds} s`);
      if (accepted.length) writeCheckpoint();
    }
  } catch (e) {
    if (pool.over || (e && e.message === 'time-limit')) stopped = true; else failure = String(e && e.stack || e);
  }
  function writeCheckpoint() { try { fs.mkdirSync(outDir, { recursive: true }); fs.writeFileSync(path.join(outDir, 'checkpoint.json'), JSON.stringify({ seed, gen, params: inc, accepted }, null, 1)); } catch (e) { /* ignore */ } }

  // 4. final checks on fresh games against the numbers we started from and against the hand-set numbers
  let finalStart = null, finalHand = null, finalStyle = null, updated = false, why = '';
  const changedFromStart = !samePar(inc, start);
  if (!failure && !stopped && changedFromStart) {
    try {
      const allPairs = () => samplePairs(teams, pairsFor(finalGames));
      const fs0 = await duelMany([inc], start, allPairs(), nextSeed(), 'final-start'); finalStart = fs0[0];
      if (samePar(start, handSet)) finalHand = finalStart;
      else { const fh = await duelMany([inc], handSet, allPairs(), nextSeed(), 'final-hand'); finalHand = fh[0]; }
      finalStyle = styleVerdict(baseStyle, styleRates(inc, B.styleGames, styleBaseSeed));
      if (finalStart.z >= 1.28 && finalHand.p >= 0.5 && finalStyle.ok) { updated = true; why = 'The learned numbers beat the starting numbers on fresh games, and did not fall behind the hand-set AI.'; }
      else why = `Not saved: the last check did not hold up (vs the starting numbers z ${finalStart.z.toFixed(2)}, vs hand-set ${pct(finalHand.p)}${finalStyle.ok ? '' : ', and a support move was dropped'}).`;
    } catch (e) {
      if (pool.over || (e && e.message === 'time-limit')) { stopped = true; why = 'Not saved: time ran out before the final check could finish.'; } else failure = String(e && e.stack || e);
    }
  } else if (!failure && !changedFromStart) why = stopped ? 'Stopped at the time limit with no confirmed improvement.' : 'No variant beat the current numbers clearly enough, so nothing was changed.';
  else if (stopped) why = 'Not saved: time ran out before the final check could finish.';
  const elapsed = (Date.now() - T0) / 1000, games = pool.playedGames;
  await pool.close();
  if (failure) die('the run failed:\n' + failure);

  // 5. outputs
  fs.mkdirSync(outDir, { recursive: true });
  const newVersion = updated ? startVersion + 1 : startVersion;
  const history = (prevFile && Array.isArray(prevFile.history) ? prevFile.history : []).slice(-19);
  if (updated) history.push({ version: newVersion, date: new Date().toISOString().slice(0, 10), rounds: gen, accepted: accepted.length, games, vsPrevious: { p: r4(finalStart.p), n: finalStart.n }, vsHandSet: { p: r4(finalHand.p), n: finalHand.n } });
  const file = {
    version: newVersion, updated: updated ? new Date().toISOString() : (prevFile && prevFile.updated) || null,
    note: "The opponent AI's tuning numbers, found by self-play (scripts/learn-bot.js). They make the AI better at beating the older AI; that is not proof it plays more like a person. Empty 'params' means the hand-set defaults in js/bot.js.",
    params: updated ? inc : (prevFile && prevFile.params) || {}, history,
  };
  const result = { status: failure ? 'failed' : stopped ? 'time-limit' : 'done', updated, why, seed, budget: budgetName, rounds: gen, accepted, games, elapsedSeconds: Math.round(elapsed), startVersion, newVersion,
    vsPrevious: finalStart && { p: finalStart.p, z: finalStart.z, n: finalStart.n }, vsHandSet: finalHand && { p: finalHand.p, z: finalHand.z, n: finalHand.n }, rounds_log: gensLog, style: finalStyle && finalStyle.rows, params: inc, start, handSet };
  fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(result, null, 1));
  if (updated) fs.writeFileSync(path.join(outDir, 'bot-params.json'), JSON.stringify(file, null, 2) + '\n');

  const L = [];
  L.push('# Opponent AI: self-play learning run', '');
  L.push(updated ? `**New numbers found (version ${newVersion}).** They are saved in \`bot-params.json\` in this run's files. Nothing in the app has changed until you merge them.`
    : `**No change.** ${why}`);
  L.push('', '## Settings', '', '| Setting | Value |', '|---|---|', `| Depth | ${budgetName} |`, `| Teams | ${teams.length} (${trainTeams.length} searched on, ${holdTeams.length} held out) |`, `| Seed | ${seed} |`,
    `| Rounds | ${gen} |`, `| Games played | ${games.toLocaleString('en-US')} |`, `| Time | ${fmtDur(elapsed)} on ${threads} threads |`, `| Accept bar | z of at least ${acceptZ} on fresh games, plus no loss on held-out teams |`);
  if (finalStart) {
    L.push('', '## Final check on fresh games', '', '| Match-up | Learned numbers win | Games | z |', '|---|---|---|---|',
      `| against the numbers this run started from | ${pct(finalStart.p)} | ${finalStart.n.toLocaleString('en-US')} | ${finalStart.z.toFixed(2)} |`,
      `| against the hand-set AI | ${pct(finalHand.p)} | ${finalHand.n.toLocaleString('en-US')} | ${finalHand.z.toFixed(2)} |`);
  }
  if (accepted.length) {
    L.push('', '## Numbers that changed', '', '| Number | Hand-set | Before | Now |', '|---|---|---|---|');
    for (const k of KEYS) if (Math.abs(inc[k] - start[k]) > 1e-9) L.push(`| ${k} | ${r4(handSet[k])} | ${start[k]} | ${inc[k]} |`);
  }
  if (finalStyle) {
    L.push('', '## Does it still play support moves?', '', 'Share of games, among games where a Pokémon it brought has the move, in which the move was used at least once.', '', '| Move | Hand-set AI | Learned AI | Verdict |', '|---|---|---|---|');
    for (const r of finalStyle.rows) L.push(`| ${r.move} | ${r.base == null ? '-' : pct(r.base, 0)} (${r.baseN}) | ${r.cand == null ? '-' : pct(r.cand, 0)} (${r.candN}) | ${r.verdict} |`);
  }
  L.push('', '## Rounds', '', '| Round | Step | Best variant (fresh) | Test | Result |', '|---|---|---|---|---|');
  for (const r of gensLog) L.push(`| ${r.gen} | ${r.sigma} | ${r.s2best != null ? pct(r.s2best) : '-'} | ${r.confirm ? pct(r.confirm.p) + ' (z ' + r.confirm.z.toFixed(2) + ')' : '-'} | ${r.note} |`);
  L.push('', '## What this does and does not show', '',
    '- The learned AI beats the older AI on games it was not tuned on. That is all it shows.',
    '- It plays against itself, not people, so it can get better at exploiting the old AI without getting more human. The support-move table is a guard against the obvious way that goes wrong.',
    '- After you merge new numbers, win rates in Evolve and the Counter test can move, because the opponents play differently.');
  fs.writeFileSync(path.join(outDir, 'summary.md'), L.join('\n') + '\n');
  if (process.env.GITHUB_STEP_SUMMARY) { try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, L.join('\n') + '\n'); } catch (e) { console.error('could not write the step summary: ' + e.message); } }
  console.log(`\nDone: ${result.status}${updated ? ', new numbers saved' : ', no change'}. ${games.toLocaleString('en-US')} games in ${fmtDur(elapsed)}. Files in ${outDir}`);
  console.log('LEARN_RESULT ' + JSON.stringify({ status: result.status, updated, rounds: gen, accepted: accepted.length, games, seconds: Math.round(elapsed), vsPrevious: finalStart && finalStart.p, vsHandSet: finalHand && finalHand.p }));
  process.exit(0);
}

if (isMainThread) main().catch((e) => { console.error('LEARN_FAILED', e && e.stack || e); process.exit(1); });
