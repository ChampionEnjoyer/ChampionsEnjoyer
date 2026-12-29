#!/usr/bin/env node
// Headless runner for long Evolve / Tournament searches, meant for a GitHub Actions job (it also runs on any machine with Node 18+).
// It loads the app's own browser scripts (engine, bot, sim, core, evolve, tournament) in Node VM contexts and plays the games on
// worker threads, so the numbers come from exactly the same code as the website. No app file is modified.
//
//   node scripts/run-evolve.js [--input evolve-input.txt] [--mode evolve|tournament|sweep|full] [--budget standard]
//        [--star "Virizion"] [--keep "Greninja:item, Incineroar"] [--share 35] [--allow-swap true|false] [--field N] [--threads N]
//        (full = a sweep, then an evolve pass on its result, then one final check against your original team)
//        [--deadline-min 110] [--out evolve-out] [--seed N] [--sweep-width all|N] [--smoke]
// Every option can also come from an environment variable (INPUT_MODE, INPUT_BUDGET, INPUT_STAR, INPUT_SHARE,
// INPUT_ALLOW_SWAP, INPUT_FIELD, INPUT_SEED, INPUT_KEEP), which is how the workflow passes the manual inputs safely.
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const { SITE, newContext, NodePool, opt, flag, pct, fmtDur, die, isMainThread, MAIN_SCRIPTS } = require('./node-pool');
const EVOLVE_DEPTHS = ['quick', 'standard', 'thorough'], SWEEP_DEPTHS = ['quick', 'standard', 'thorough'], TOURNAMENT_DEPTHS = ['sprint', 'focused', 'rigorous'];

// ------------------------------------------------------------------ main
async function main() {
  const T0 = Date.now();
  const smoke = flag('smoke') || process.env.RUNNER_SMOKE === '1';           // allows the tiny test depths
  const inputFile = path.resolve(opt('input', 'INPUT_FILE', path.join(SITE, 'evolve-input.txt')));
  const outDir = path.resolve(opt('out', 'OUT_DIR', path.join(SITE, 'evolve-out')));
  const budget = String(opt('budget', 'INPUT_BUDGET', 'standard')).toLowerCase();
  let mode = String(opt('mode', 'INPUT_MODE', '')).toLowerCase();
  const starName = String(opt('star', 'INPUT_STAR', '')).trim();
  // Pokémon that must stay on the team (their items, abilities and moves may still be tuned): a comma-separated list; the star is always kept
  const keepNames = String(opt('keep', 'INPUT_KEEP', '')).replace(/[\r\n]/g, ' ').slice(0, 300).split(',').map(x => x.trim()).filter(Boolean);
  const shareIn = String(opt('share', 'INPUT_SHARE', '35')).replace('%', '').trim();
  const allowSwap = !/^(false|0|no|off)$/i.test(String(opt('allow-swap', 'INPUT_ALLOW_SWAP', 'true')).trim());
  // with swaps on, any legal Pokémon may be tried (each swap must also pass a fresh-games test); --allow-swap-any false limits it to the top-team library
  const allowSwapAny = allowSwap && !/^(false|0|no|off)$/i.test(String(opt('allow-swap-any', 'INPUT_ALLOW_SWAP_ANY', 'true')).trim());
  // sweep mode: try every legal Pokémon ("all") or only the N best-fitting per slot
  const rawWidth = String(opt('sweep-width', 'INPUT_SWEEP_WIDTH', 'all')).trim().toLowerCase();
  const sweepWidth = rawWidth === '' || rawWidth === 'all' ? 0 : parseInt(rawWidth, 10);
  if (rawWidth !== '' && rawWidth !== 'all' && (!/^\d+$/.test(rawWidth) || !(sweepWidth >= 5))) die(`sweep width must be "all" or a whole number of at least 5, got "${rawWidth}".`);
  const rawField = String(opt('field', 'INPUT_FIELD', '')).trim();
  const fieldN = rawField === '' ? 0 : parseInt(rawField, 10);
  if (rawField !== '' && (!/^\d+$/.test(rawField) || !Number.isInteger(fieldN) || fieldN < 2)) die(`field must be a whole number of at least 2 (or blank for all teams), got "${rawField}".`);
  const deadlineMin = Math.min(process.env.GITHUB_ACTIONS ? 345 : 1e9, Math.max(0.05, +opt('deadline-min', 'DEADLINE_MIN', 110) || 110));   // GitHub stops a job at 360 minutes: finish and save before that
  // No seed given: pick a fresh one so every run explores differently. It is saved in the result, so a run can be repeated with --seed.
  const seedRaw = String(opt('seed', 'INPUT_SEED', '')).trim();
  const seed = seedRaw === '' ? 1000 + crypto.randomInt(0, 100000000) : parseInt(seedRaw, 10);
  const threads = Math.max(1, Math.min(8, parseInt(opt('threads', 'THREADS', String(os.availableParallelism ? os.availableParallelism() : os.cpus().length)), 10) || 1));

  // 1. settings
  const tourDepth = TOURNAMENT_DEPTHS.includes(budget) || (smoke && budget === 'tiny' && mode === 'tournament');
  if (!mode) mode = TOURNAMENT_DEPTHS.includes(budget) ? 'tournament' : 'evolve';
  if (!['evolve', 'tournament', 'sweep', 'full'].includes(mode)) die(`mode must be "evolve", "tournament", "sweep" or "full", got "${mode}".`);
  const okDepths = mode === 'tournament' ? TOURNAMENT_DEPTHS : (mode === 'sweep' || mode === 'full') ? SWEEP_DEPTHS : EVOLVE_DEPTHS;
  if (!okDepths.includes(budget) && !(smoke && budget === 'tiny')) die(`budget "${budget}" does not fit mode "${mode}". For ${mode} use one of: ${okDepths.join(', ')}.`);
  void tourDepth;
  const sharePct = parseFloat(shareIn); if (!(sharePct >= 10 && sharePct <= 100)) die(`minimum share must be a number from 10 to 100 (percent), got "${shareIn}".`);
  if (!Number.isInteger(seed) || seed < 1) die('seed must be a positive whole number.');

  // 2. engine, rules and meta field (same steps the page and the queue runner take)
  const ctx = newContext(MAIN_SCRIPTS);
  const { Core, DexDB, PoolKit: PK, Evolve, Tournament, Sweep, EnginePatch } = ctx; global.PoolKit = PK;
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
  const lock = sets.map(() => ({ item: false, ability: false, nature: false, sp: false, moves: [false, false, false, false] }));
  const lockNotes = [];
  // A keep entry is a Pokémon name, optionally followed by ":item", ":ability", ":moves", ":spread" (Stat Points and nature) or ":set" (all of these),
  // which also freezes that part of the Pokémon. Write the same name twice to freeze several parts.
  const LOCK_PARTS = ['item', 'ability', 'moves', 'spread', 'set'];
  for (const entry of keepNames) {
    const bits = entry.split(':'); const nm = bits[0].trim(); const part = (bits[1] || '').trim().toLowerCase();
    if (bits.length > 2 || (bits.length === 2 && !LOCK_PARTS.includes(part))) die(`"${entry}" in the keep list is not understood. After a name you may add :item, :ability, :moves, :spread or :set (for example Greninja:item).`);
    const id = Core.toId(nm); if (!id) die(`"${entry}" in the keep list is not a valid species name.`);
    let k = sets.findIndex(s => Core.toId(s.species) === id); if (k < 0) k = sets.findIndex(s => Core.toId(s.species).startsWith(id));
    if (k < 0) die(`"${nm}" in the keep list is not on the team (${sets.map(s => s.species).join(', ')}).`);
    keep[k] = true;
    if (part === 'item' || part === 'set') lock[k].item = true;
    if (part === 'ability' || part === 'set') lock[k].ability = true;
    if (part === 'moves' || part === 'set') lock[k].moves = [true, true, true, true];
    if (part === 'spread' || part === 'set') { lock[k].sp = true; lock[k].nature = true; }
    if (part) lockNotes.push(`${sets[k].species}: ${part === 'set' ? 'whole set frozen' : part + ' frozen'}`);
  }
  const cfg = {
    autoApply: false, keep, lock,
    allow: sets.map(() => ({ item: true, moves: true, ability: true, spread: true })),
    allowSwap, allowSwapAny, starIndex, share: sharePct / 100, budget, mode, seed, sweepWidth,
  };
  const field = meta.teams;
  const evolveGames = (Evolve.BUDGET_GAMES && Evolve.BUDGET_GAMES[budget]) || 16000;
  const sweepGames = (mode === 'sweep' || mode === 'full') ? Sweep.estimateGames(budget, field.length, Sweep.enumerate(sets, cfg, meta, sweepWidth, new Set()).length) : 0;
  const estGames = mode === 'tournament' ? Tournament.estimateGames(budget, field.length).total : mode === 'sweep' ? sweepGames : mode === 'full' ? sweepGames + evolveGames : evolveGames;
  const original = Core.exportTeam(sets);
  console.log(`Team: ${sets.map(s => s.species).join(', ')}`);
  if (filled.changes.length) console.log('Filled from the meta: ' + filled.changes.join('; '));
  const keptNames = sets.filter((_, i) => keep[i]).map(s => s.species);
  console.log(`Mode ${mode}, depth ${budget}, star ${starIndex >= 0 ? sets[starIndex].species : 'none'}, kept ${keptNames.length ? keptNames.join(', ') : 'none'}${lockNotes.length ? ' (' + lockNotes.join('; ') + ')' : ''}, min share ${sharePct}%, swaps ${allowSwap ? (allowSwapAny ? 'allowed, any legal Pokémon' : 'allowed, top-team Pokémon only') : 'off'}, field ${field.length} teams, ${threads} threads`);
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
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const full = { phase: 'sweep', sweep: null, polish: null };   // where a "full" run has got to (read after a time-limit stop)
  // "full": a sweep (every legal Pokémon, item and ability), then an evolve pass on its result (moves, Stat Points, natures and a few more swaps),
  // then one final check of the end result against the ORIGINAL team on games nothing was chosen on. The sweep may use all of the time except a
  // reserve that is kept for the evolve pass and the final check.
  const runFull = async () => {
    const totalMs = deadlineMin * 60000;
    const reserveMs = Math.min(0.4 * totalMs, Math.max(30 * 60000, 0.25 * totalMs));
    const phased = (name) => (p) => onProgress(Object.assign({}, p, { stage: name + ' · ' + (p.stage || '') }));
    console.log(`Step 1 of 2: sweep. It may use all but the last ${fmtDur(reserveMs / 1000)} of the time limit; step 2 and the final check use the rest.`);
    const sw = await Sweep.run(clone(sets), Object.assign({}, cfg, { mode: 'sweep' }), { pool, field, meta, resume: null, onProgress: phased('sweep'), onCheckpoint, msLeft: () => pool.deadline - reserveMs - Date.now() });
    full.sweep = sw; full.phase = 'polish';
    checkpoint = { inc: clone(sw.evolved), accepted: sw.accepted || [], gen: sw.gens };
    if (pool.cache.size) pool.cache.clear();
    const skippedRound = sw.sweep && sw.sweep.rounds.some(r => r.skipped);
    console.log(`Step 1 done: ${sw.changed ? (sw.accepted || []).length + ' change(s) kept' : skippedRound ? 'not enough time for a full round, so nothing was tried' : 'nothing cleared the bar'}. Step 2 of 2: polishing moves, Stat Points and natures on the result.`);
    const ev = await Evolve.evolveTeam(clone(sw.evolved), Object.assign({}, cfg, { mode: 'evolve', seed: seed + 5000000 }), { pool, field, meta, resume: null, onProgress: phased('polish'), onCheckpoint, msLeft: () => pool.deadline - Date.now() });
    full.polish = ev; full.phase = 'final';
    const finalTeam = ev.evolved;
    const changed = Core.exportTeam(finalTeam) !== original;
    let validation = null;
    if (changed) {
      // final check against the ORIGINAL team: fresh seeds nothing was chosen on, every opponent, the star forced into the picks like the sweep's own check
      if (pool.cache.size) pool.cache.clear();
      console.log('Final check: the end result against your original team on fresh games.');
      const W = ctx.Evaluate.fieldWeights(field);
      const starId = starIndex >= 0 ? Core.speciesId(sets[starIndex]) : null;
      const VG = (Sweep.DEPTHS[budget] || Sweep.DEPTHS.standard).val;
      const slots = field.map((_, j) => ({ j, seed: seed + 17000000 + j * 1000 }));
      const jobs = [];
      [sets, finalTeam].forEach((t, ti) => slots.forEach((sl, k) => jobs.push({ id: `fin|${ti}|${k}`, A: t, B: field[sl.j].team, n: VG, seed: sl.seed, mustA: starId ? [starId] : null })));
      const res = await pool.run(jobs, () => {});
      if (pool.cache.size) pool.cache.clear();
      const rates = [0, 1].map(ti => slots.map((_, k) => Core.winrate(res[`fin|${ti}|${k}`])));
      const wmean = (vals) => { let a = 0, b = 0; vals.forEach((x, j) => { a += W[j] * x; b += W[j]; }); return a / b; };
      const a = rates[0], b = rates[1], diff = wmean(b.map((x, k) => x - a[k]));
      let vv = 0; slots.forEach((sl, k) => { vv += W[sl.j] * W[sl.j] * (a[k] * (1 - a[k]) + b[k] * (1 - b[k])) / VG; });
      const se = Math.sqrt(vv) / W.reduce((x, y) => x + y, 0);
      validation = { origWR: wmean(a), evoWR: wmean(b), diff, se, z: diff / (se || 1), gamesPerSide: field.length * VG };
    }
    const tag = (arr, step) => (arr || []).map(x => Object.assign({ step }, x));
    return {
      evolved: finalTeam, original: sets, changed, accepted: tag(sw.accepted, 'sweep').concat(tag(ev.accepted, 'polish')), tried: ev.tried, gens: (sw.gens || 0) + (ev.gens || 0),
      validation, finalSummary: ev.finalSummary, starSpecies: ev.starSpecies, promoteCheck: ev.promoteCheck, phaseLog: ev.phaseLog, sweep: sw.sweep, offMeta: null, h2hVsOriginal: null, board: null, history: null,
      steps: { sweep: { changed: sw.changed, validation: sw.validation, seconds: Math.round(sw.seconds || 0) }, polish: { changed: ev.changed, validation: ev.validation, seconds: Math.round(ev.seconds || 0) } },
    };
  };
  try {
    if (mode === 'full') out = await runFull();
    else {
      const fn = mode === 'tournament' ? Tournament.runTournament : mode === 'sweep' ? Sweep.run : Evolve.evolveTeam;
      out = await fn(clone(sets), cfg, { pool, field, meta, resume: null, onProgress, onCheckpoint, msLeft: () => pool.deadline - Date.now() });
    }
  } catch (e) {
    if (pool.over || (e && e.message === 'time-limit')) stopped = true; else failure = String(e && e.stack || e);
  }
  const elapsed = (Date.now() - T0) / 1000; const games = pool.playedGames;
  await pool.close();
  if (failure) die('the run failed:\n' + failure);

  // 6. results
  const partial = stopped && mode === 'full' && full.polish ? full.polish.evolved : stopped && checkpoint && checkpoint.inc ? checkpoint.inc : null;
  const evolvedSets = out ? out.evolved : (partial || sets);
  const evolvedText = Core.exportTeam(evolvedSets);
  const v = out && out.validation ? out.validation : null;
  const accepted = out ? (out.accepted || []) : ((checkpoint && checkpoint.accepted) || []);
  const result = {
    status: out ? 'done' : (partial ? 'time-limit-partial' : 'time-limit-nothing'),
    settings: { mode, budget, star: starIndex >= 0 ? sets[starIndex].species : null, keep: keptNames, frozen: lockNotes, minShare: sharePct, allowSwap, fieldTeams: field.length, threads, seed, deadlineMin, sweepWidth: (mode === 'sweep' || mode === 'full') ? (sweepWidth || 'all') : undefined },
    filledFromMeta: filled.changes, games, elapsedSeconds: Math.round(elapsed), gamesPerSecond: Math.round(games / Math.max(1, elapsed) * 10) / 10,
    changed: out ? out.changed : !!partial && Core.exportTeam(partial) !== original,
    validation: v, accepted, originalSets: sets, evolvedSets, offMeta: out && out.offMeta || null, h2hVsOriginal: out && out.h2hVsOriginal || null,
    board: out && out.board || null, history: out && out.history || null, tried: out && out.tried || null, rounds: out ? out.gens : (checkpoint ? (checkpoint.gen != null ? checkpoint.gen : checkpoint.epoch) : null),
    finalSummary: out && out.finalSummary || null, starSpecies: out && out.starSpecies || [], promoteCheck: out && out.promoteCheck || null, phaseLog: out && out.phaseLog || null, sweep: out && out.sweep || (mode === 'full' && full.sweep && full.sweep.sweep) || null,
    steps: out && out.steps || null, stoppedIn: mode === 'full' && stopped ? full.phase : undefined,
  };
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(result, null, 1));
  fs.writeFileSync(path.join(outDir, 'original-team.txt'), original + '\n');
  fs.writeFileSync(path.join(outDir, 'evolved-team.txt'), evolvedText + '\n');

  const L = [];
  L.push(`# Champions team lab: ${mode === 'tournament' ? 'tournament' : mode === 'sweep' ? 'sweep' : mode === 'full' ? 'full (sweep, then polish)' : 'evolve'} run`);
  if (result.status === 'done') L.push(result.changed ? '**Finished.** The search found changes that beat the original.' : '**Finished.** No change beat the original team, so the evolved team is the same as the original.');
  else if (result.status === 'time-limit-partial') L.push(`**Stopped at the ${deadlineMin}-minute limit${mode === 'full' ? ' during ' + (result.stoppedIn === 'sweep' ? 'step 1 (the sweep), so moves and Stat Points were not polished' : result.stoppedIn === 'polish' ? 'step 2 (the polish)' : 'the final check') : ''}.** Below is the best team found so far. It has NOT been checked against the original on unseen games, so treat it as a candidate only.`);
  else L.push(`**Stopped at the ${deadlineMin}-minute limit before the first round finished.** Try a shallower depth, a smaller field, or more time.`);
  L.push('', '## Settings', '', '| Setting | Value |', '|---|---|',
    `| Mode | ${mode === 'full' ? 'full (sweep, then polish moves, Stat Points and natures)' : mode} |`, `| Depth | ${budget} |`, `| Star Pokémon | ${result.settings.star || 'none'} |`, `| Kept on the team | ${keptNames.length ? keptNames.join(', ') : 'none'}${lockNotes.length ? ' (' + lockNotes.join('; ') + ')' : ''} |`, `| Minimum share of games for the star | ${sharePct}% |`,
    `| Swapping Pokémon allowed | ${allowSwap ? 'yes' : 'no'} |`, `| Teams played against | ${field.length} |`, `| Seed | ${seed} |`,
    `| Games played | ${games.toLocaleString('en-US')} (planned about ${estGames.toLocaleString('en-US')}) |`, `| Time | ${fmtDur(elapsed)} on ${threads} threads (${result.gamesPerSecond} games/s) |`);
  if (filled.changes.length) L.push('', `Blank items and moves filled from the meta before the run: ${filled.changes.join('; ')}.`);
  if (v) {
    const ci = 1.96 * (v.se || 0);
    L.push('', '## Win rates against the field (fresh games not used in the search)', '', '| Team | Win rate |', '|---|---|', `| Original | ${pct(v.origWR)} |`, `| Evolved | ${pct(v.evoWR)} |`,
      `| Difference | ${v.diff >= 0 ? '+' : ''}${(v.diff * 100).toFixed(1)} points (95% range ${((v.diff - ci) * 100).toFixed(1)} to ${((v.diff + ci) * 100).toFixed(1)}), z = ${(+v.z).toFixed(2)}, ${(v.gamesPerSide || 0).toLocaleString('en-US')} games per side |`);
    L.push('', 'These win rates come from games the built-in opponent AI plays on both sides, with your star picked in every game. They are usually lower than the plan-based numbers on the website, so compare the two rows with each other and not with other numbers.');
    L.push('', 'The AI understands damage, Disguise, Intimidate, Fake Out, Tailwind, Trick Room, screens, redirection, speed drops, most status moves, Substitute, Counter and Mirror Coat, Destiny Bond, Perish Song, weather and terrain, hazards, recoil and self-KO moves. It still does not judge Baton Pass, Revival Blessing, Healing Wish, After You, Quash, Ally Switch or the rooms and Gravity, so a set built around those is probably under-rated here. Check such a set by hand before trusting a low number.');
    L.push('', v.z >= 1.96 ? 'The improvement is statistically clear (z of 1.96 or more).' : v.z >= 1 ? 'The improvement is promising but not yet statistically clear. A deeper run or a re-run with another seed would settle it.' : 'No clear improvement was measured. Keep the original unless you prefer the changes for other reasons.');
  }
  if (result.h2hVsOriginal) L.push('', `Head to head, evolved vs original: ${pct(result.h2hVsOriginal.rate)} over ${result.h2hVsOriginal.n.toLocaleString('en-US')} games.`);
  if (result.offMeta && result.offMeta.orig != null && result.offMeta.evo != null) L.push('', `Against unusual (off-meta) teams: original ${pct(result.offMeta.orig)}, evolved ${pct(result.offMeta.evo)}.`);
  if (mode === 'full' && result.steps) {
    const st = result.steps, f1 = (x) => (x >= 0 ? '+' : '') + (x * 100).toFixed(1);
    const line = (name, x) => x.validation && !x.validation.skipped && x.changed ? `${name}: ${pct(x.validation.origWR)} to ${pct(x.validation.evoWR)} (${f1(x.validation.diff)} points, z ${(+x.validation.z).toFixed(2)})` : `${name}: no change kept`;
    L.push('', '## The two steps', '', '- ' + line('Step 1, sweep (Pokémon, items, abilities), measured against your original', st.sweep), '- ' + line('Step 2, polish (moves, Stat Points, natures, a few swaps), measured against the step 1 team', st.polish),
      '', 'The win rates in the main table above are for the end result against your original team, on games nothing was chosen on. Each step also kept a change only if it cleared its own test.', '');
  }
  if ((mode === 'sweep' || mode === 'full') && result.sweep) {
    L.push('', mode === 'full' ? '## What step 1 (the sweep) tried' : '## What the sweep tried', '', `Pokémon tried per slot: ${result.sweep.width === 'all' ? 'every legal Pokémon' : 'the best ' + result.sweep.width + ' fits'}. Items: every legal item for each Pokémon. Abilities: every ability each Pokémon can have.`, '');
    for (const r of result.sweep.rounds) {
      if (r.skipped) { L.push(`- Round ${r.round}: not run (${r.skipped}).`); continue; }
      L.push(`### Round ${r.round}`, '', `${r.options.toLocaleString('en-US')} options tried (${r.counts.mon.toLocaleString('en-US')} Pokémon swaps, ${r.counts.item.toLocaleString('en-US')} items, ${r.counts.ability} abilities), ${r.games.toLocaleString('en-US')} games, ${fmtDur(r.seconds)}. ${r.accepted ? 'Kept: **' + r.accepted + '**.' : 'Nothing cleared the bar.'}`, '');
      if (r.top && r.top.length) { L.push('Best-looking options after the screening rounds (average gain per matchup, over how many looks):', '', '| Option | Gain | Looks |', '|---|---|---|'); r.top.forEach(t => L.push(`| ${t.desc} | ${t.gain >= 0 ? '+' : ''}${(t.gain * 100).toFixed(1)} points | ${t.looks} |`)); L.push(''); }
      if (r.finalists && r.finalists.length) { L.push('Fresh, full-field test of the finalists:', '', '| Option | Gain | z | Result |', '|---|---|---|---|'); r.finalists.forEach(f => L.push(`| ${f.desc} | ${f.diff >= 0 ? '+' : ''}${(f.diff * 100).toFixed(1)} points | ${f.z.toFixed(2)} | ${f.verdict}${f.longer ? ' (longer test: ' + (f.longer.diff >= 0 ? '+' : '') + (f.longer.diff * 100).toFixed(1) + ' points, z ' + f.longer.z.toFixed(2) + ')' : ''} |`)); L.push(''); }
    }
    L.push('How to read this: with thousands of options each judged on a few games, the screening is noisy. It reliably finds large gains and can miss small ones. A change is kept only if it wins on fresh games with a stricter bar than a normal Evolve step (z of 2.33), so a kept change is unlikely to be luck, but a missing change does not prove no better option exists.');
  }
  L.push('', '## Accepted changes', '');
  if (accepted.length) accepted.forEach(a => L.push(`- ${a.step ? '[' + (a.step === 'sweep' ? 'sweep' : 'polish') + '] ' : ''}${a.desc}${a.z != null ? ` (z ${(+a.z).toFixed(1)})` : ''}`)); else L.push('None.');
  L.push('', '## Original team (Showdown export)', '', '```', original, '```', '', '## Evolved team (Showdown export)', '', '```', evolvedText, '```', '');
  fs.writeFileSync(path.join(outDir, 'summary.md'), L.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) { try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, L.join('\n') + '\n'); } catch (e) { console.error('could not write the step summary: ' + e.message); } }
  console.log(`\nDone: ${result.status}. ${games.toLocaleString('en-US')} games in ${fmtDur(elapsed)}. Files in ${outDir}`);
  console.log('RUN_RESULT ' + JSON.stringify({ status: result.status, changed: result.changed, games, seconds: Math.round(elapsed), origWR: v && v.origWR, evoWR: v && v.evoWR, z: v && v.z }));
  process.exit(0);
}

// start last, so every const and class above is defined before main() runs
if (isMainThread) main().catch((e) => { console.error('RUN_FAILED', e && e.stack || e); process.exit(1); });
