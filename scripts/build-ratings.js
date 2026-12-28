#!/usr/bin/env node
// Plays the games the ratings job learns from. It builds many different teams of six, each containing a Pokémon it wants to learn about,
// and plays every team against two fixed groups of opponents: strong "top" teams from data/meta.json, and a broad off-meta mix.
// It records only who was on each team and how many games it won against each group. scripts/merge-ratings.js turns those records into
// a rating for every Pokémon and a synergy for pairs (see scripts/ratings-lib.js).
//
// Where the teams come from (every Pokémon takes a turn as the "anchor", least-seen first, so every Pokémon gets a fair share):
//   random: the anchor plus five others, drawn at random with a lean toward Pokémon the meta uses
//   fill:   the anchor and one random partner, completed by Fill (the teammates the team builder would pick)
//   meta:   a top team with one or two of its members replaced by the anchor and a random partner
// Each Pokémon plays with the best set found so far by the set library (data/set-library.json), or Fill's default set when it has none.
//
// What this can and cannot say: a rating describes how a Pokémon does in the teams sampled here, against the simulated opponents.
// It is a guide for picking teammates, not proof against real players.
//
//   node scripts/build-ratings.js --slice 0 --of 8 [--deadline-min 150] [--out ratings-out] [--library data/set-library.json]
//        [--prev data/ratings.json] [--field-top 8] [--field-off 8] [--games 2] [--max-teams N] [--batch 12] [--threads N] [--seed N] [--smoke]
// Every option can also come from an environment variable (SLICE, SLICES, DEADLINE_MIN, INPUT_FIELD_TOP, ...).
'use strict';
const fs = require('fs'), path = require('path'), os = require('os');
const { SITE, NodePool, loadGame, opt, flag, fmtDur, die, isMainThread } = require('./node-pool');
const { mulberry, STD_GAMES } = require('./ratings-lib');

const FALLBACK_ITEMS = ['Sitrus Berry', 'Leftovers', 'Lum Berry', 'Focus Sash', 'Mental Herb', 'Safety Goggles', 'Covert Cloak', 'Shuca Berry', 'Occa Berry', 'Yache Berry', 'Wide Lens', 'Scope Lens'];
const MODES = ['random', 'fill', 'meta'];
const expand = (c) => ({ name: '', species: c.species, item: c.item || '', ability: c.ability || '', gender: '', nature: c.nature || '', evs: Object.assign({ hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, c.evs || {}), ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }, level: 50, moves: (c.moves || []).slice() });
const intOpt = (name, env, dflt, lo, hi) => { const v = parseInt(opt(name, env, String(dflt)), 10); return Math.max(lo, Math.min(hi, Number.isFinite(v) ? v : dflt)); };

async function main() {
  const T0 = Date.now();
  const smoke = flag('smoke') || process.env.RUNNER_SMOKE === '1';
  const slices = intOpt('of', 'SLICES', 1, 1, 50);
  const slice = parseInt(opt('slice', 'SLICE', '0'), 10);
  if (!Number.isInteger(slice) || slice < 0 || slice >= slices) die(`slice must be a whole number from 0 to ${slices - 1}.`);
  const deadlineMin = Math.min(process.env.GITHUB_ACTIONS ? 345 : 1e9, Math.max(0.2, +opt('deadline-min', 'DEADLINE_MIN', 150) || 150));
  const seedRaw = String(opt('seed', 'INPUT_SEED', '')).trim();
  const seed = seedRaw === '' ? 1000 + Math.floor(Math.random() * 800000000) : parseInt(seedRaw, 10);
  if (!Number.isInteger(seed) || seed < 1) die('seed must be a positive whole number.');
  const threads = Math.max(1, Math.min(8, parseInt(opt('threads', 'THREADS', String(os.availableParallelism ? os.availableParallelism() : os.cpus().length)), 10) || 1));
  const topN = intOpt('field-top', 'INPUT_FIELD_TOP', smoke ? 3 : 8, 2, 25);
  const offN = intOpt('field-off', 'INPUT_FIELD_OFF', smoke ? 3 : 8, 2, 30);
  const gpo = intOpt('games', 'INPUT_GAMES', 2, 2, 8);               // games against each opponent (even, so each side is played equally)
  const maxTeams = intOpt('max-teams', 'INPUT_MAX_TEAMS', smoke ? 30 : 0, 0, 1e9);
  const batch = intOpt('batch', 'BATCH', smoke ? 6 : 12, 1, 200);
  const outDir = path.resolve(opt('out', 'OUT_DIR', path.join(SITE, 'ratings-out')));
  const libFile = path.resolve(opt('library', 'LIBRARY_FILE', path.join(SITE, 'data', 'set-library.json')));
  const prevFile = path.resolve(opt('prev', 'PREV_FILE', path.join(SITE, 'data', 'ratings.json')));
  const paramsFile = path.resolve(opt('params', 'PARAMS_FILE', path.join(SITE, 'data', 'bot-params.json')));
  const rng = mulberry(seed + slice * 7919);
  const gamesPerTeam = (topN + offN) * gpo;

  // 1. the game, last week's results, the opponent AI's numbers
  const { ctx, ap, meta } = loadGame();
  const { Core, Fill } = ctx;
  let lib = { entries: {} }; try { const j = JSON.parse(fs.readFileSync(libFile, 'utf8')); if (j && j.entries && typeof j.entries === 'object') lib = j; } catch (e) { /* none yet */ }
  let prev = { species: {} }; try { const j = JSON.parse(fs.readFileSync(prevFile, 'utf8')); if (j && j.species && typeof j.species === 'object') prev = j; } catch (e) { /* first run */ }
  let botParams = {}; try { const j = JSON.parse(fs.readFileSync(paramsFile, 'utf8')); if (j && j.params && Object.keys(j.params).length) botParams = j.params; } catch (e) { /* hand-set AI */ }

  const baseOf = (n) => { try { return Core.dex().species.get(n).baseSpecies || n; } catch (e) { return n; } };
  const validSet = (set) => { try { return !!set && !Core.validate([Core.clone(set)]).filter(p => !/at least \d+ Pok/.test(p) && !/team is empty/i.test(p)).length && !(ctx.SetGuard && ctx.SetGuard.validateSet(set).issues.length); } catch (e) { return false; } };
  const teamProblems = (team) => Core.validate(Core.clone(team)).filter(p => !/at least \d+ Pok/.test(p) || team.length >= 4);
  const setCache = new Map(); let fromLibrary = 0;
  function setOf(name) {
    if (!setCache.has(name)) {
      let s = null; const e = lib.entries[name];
      if (e && e.set) { const x = expand(e.set); if (validSet(x)) s = x; }
      if (s) fromLibrary++; else { try { s = Fill.buildSet(name, meta, []); } catch (err) { s = null; } if (s && !validSet(s)) s = null; }
      setCache.set(name, s);
    }
    const s = setCache.get(name); return s ? Core.clone(s) : null;
  }
  // a team may not repeat an item: the first holder keeps it, a later one gets a free fallback
  function dedupeItems(sets) {
    const taken = new Set(); const items = new Set(Core.LEGAL.items.map(i => i.n));
    return sets.map(s => {
      if (!s.item || !taken.has(s.item)) { if (s.item) taken.add(s.item); return s; }
      const out = Core.clone(s); out.item = FALLBACK_ITEMS.find(i => items.has(i) && !taken.has(i)) || ''; if (out.item) taken.add(out.item); return out;
    });
  }

  // 2. the Pokémon to learn about, in a global order, and how often each has been seen so far
  const usable = (name) => { try { return !!Core.specInfo(name) && !!Fill.buildSet(name, meta, []); } catch (e) { return false; } };
  const names = Core.LEGAL.species.map(s => s.n).filter(usable).sort();
  const idxOf = new Map(names.map((n, i) => [n, i]));
  const seen = (n) => (prev.species[n] && +prev.species[n].n) || 0;
  const order = names.map(n => ({ n, k: seen(n) + rng() * 0.99 })).sort((a, b) => a.k - b.k).map(x => x.n);    // least seen first, random among equals
  const weights = names.map(n => 0.15 + Math.sqrt(Math.max(0, Fill.usageFor(meta, n))));
  const wTotal = weights.reduce((a, b) => a + b, 0);
  const wpick = () => { let x = rng() * wTotal; for (let i = 0; i < names.length; i++) { x -= weights[i]; if (x <= 0) return names[i]; } return names[names.length - 1]; };

  // 3. the two groups of opponents (fixed for this slice; a different draw in every slice)
  const topField = (() => {
    const pool = meta.teams.map(t => ({ t, w: Math.pow(Math.max(1, t.uses || 1), 0.75) })); const out = [];
    while (out.length < Math.min(topN, pool.length)) { let tot = 0; pool.forEach(p => { tot += p.w; }); let x = rng() * tot, k = 0; for (; k < pool.length - 1; k++) { x -= pool[k].w; if (x <= 0) break; } out.push(pool.splice(k, 1)[0].t); }
    return out.map(t => ({ names: t.team.map(s => s.species), team: t.team }));
  })();
  const offField = (() => {     // three Pokémon the meta barely uses, completed by Fill: unusual but playable teams
    let pool = names.filter(n => Fill.usageFor(meta, n) < 3); if (pool.length < 12) pool = names.slice();
    const out = []; let tries = 0;
    while (out.length < offN && tries++ < offN * 60) {
      const core = []; const bases = new Set(); let g = 0;
      while (core.length < 3 && g++ < 40) { const n = pool[Math.floor(rng() * pool.length)]; if (bases.has(baseOf(n))) continue; const s = setOf(n); if (!s) continue; bases.add(baseOf(n)); core.push(s); }
      if (core.length < 3) continue;
      let team = null; try { team = Fill.complete(dedupeItems(core), meta, 6).sets; } catch (e) { team = null; }
      if (!team || team.length < 6) continue;
      team = dedupeItems(team); if (teamProblems(team).length) continue;
      out.push({ names: team.map(s => s.species), team });
    }
    return out;
  })();
  if (topField.length < 2 || offField.length < 2) die(`could not build the opponent groups (top ${topField.length}, off-meta ${offField.length}).`);

  // 4. one team around an anchor
  function teamFor(anchor, mode) {
    const aSet = setOf(anchor); if (!aSet) return null;
    const bases = new Set([baseOf(anchor)]);
    const take = (n) => { if (bases.has(baseOf(n))) return null; const s = setOf(n); if (!s) return null; bases.add(baseOf(n)); return s; };
    let sets = [aSet];
    if (mode === 'random') { let g = 0; while (sets.length < 6 && g++ < 80) { const s = take(wpick()); if (s) sets.push(s); } }
    else if (mode === 'fill') {
      let mate = null, g = 0; while (!mate && g++ < 40) mate = take(wpick()); if (!mate) return null;
      try { sets = Fill.complete(dedupeItems([aSet, mate]), meta, 6).sets; } catch (e) { return null; }
    } else {
      const src = meta.teams[Math.floor(rng() * meta.teams.length)].team.map(s => Core.clone(s));
      const mates = src.filter(s => baseOf(s.species) !== baseOf(anchor));
      for (let i = mates.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [mates[i], mates[j]] = [mates[j], mates[i]]; }
      const dropN = rng() < 0.5 ? 1 : 2; const kept = mates.slice(0, 6 - dropN);
      kept.forEach(s => bases.add(baseOf(s.species))); sets = [aSet].concat(kept);
      let g = 0; while (sets.length < 6 && g++ < 60) { const s = take(wpick()); if (s) sets.push(s); }
    }
    if (sets.length !== 6) return null;
    sets = dedupeItems(sets);
    if (sets.some(s => !idxOf.has(s.species))) return null;
    if (new Set(sets.map(s => s.species)).size !== 6) return null;
    if (teamProblems(sets).length) return null;
    return sets;
  }

  console.log(`Slice ${slice + 1} of ${slices}: ${names.length} legal Pokémon, ${topField.length} top opponents + ${offField.length} off-meta opponents, ${gpo} games each (${gamesPerTeam} per team), ${threads} threads, time limit ${deadlineMin} min, seed ${seed}.`);
  console.log('Top opponents:     ' + topField.map(f => f.names.slice(0, 3).join('/')).join(' | '));
  console.log('Off-meta opponents: ' + offField.map(f => f.names.slice(0, 3).join('/')).join(' | '));
  console.log(botParams && Object.keys(botParams).length ? 'Opponent AI: learned settings.' : 'Opponent AI: hand-set settings.');

  const pool = new NodePool(ap.engine, threads, T0 + deadlineMin * 60000);
  if (Object.keys(botParams).length) pool.botOpts = { params: botParams };
  await pool.init();

  // 5. play, in batches, until the time (or the team count) runs out
  const obs = [];                                    // [six species indices, wins vs top, games vs top, wins vs off-meta, games vs off-meta]
  const anchorCount = {}; let t = 0, skippedTeams = 0, stoppedForTime = false, totalMs = 0, batches = 0, lastLog = Date.now(), lastSave = Date.now();
  fs.mkdirSync(outDir, { recursive: true });
  const partPath = path.join(outDir, `slice-${slice}.json`);
  const savePart = (final) => {
    const body = { kind: 'ratings-slice', slice, of: slices, seed, complete: !!final, species: names, gamesPerOpponent: gpo, stdGames: STD_GAMES,
      field: { top: topField.map(f => f.names), off: offField.map(f => f.names) }, botParams: Object.keys(botParams).length ? 'learned' : 'hand-set', setsFromLibrary: fromLibrary,
      teams: obs.length, games: pool.playedGames, seconds: Math.round((Date.now() - T0) / 1000), obs };
    fs.writeFileSync(partPath + '.tmp', JSON.stringify(body)); fs.renameSync(partPath + '.tmp', partPath);
  };
  let jobSeq = 0;
  while (true) {
    if (maxTeams && obs.length >= maxTeams) break;
    const left = pool.deadline - Date.now(); const avg = batches ? totalMs / batches : 20000;
    if (left < Math.max(avg * 1.3, 15000)) { stoppedForTime = true; console.log('Stopping: not enough time left for another batch.'); break; }
    const teams = []; let g = 0;
    while (teams.length < batch && g++ < batch * 8) {
      const anchor = order[t % order.length]; let mode = MODES[t % MODES.length]; t++;
      let sets = null;
      for (let a = 0; a < 3 && !sets; a++) { sets = teamFor(anchor, mode); if (!sets) mode = MODES[(MODES.indexOf(mode) + 1) % MODES.length]; }
      if (!sets) { skippedTeams++; continue; }
      anchorCount[anchor] = (anchorCount[anchor] || 0) + 1;
      teams.push({ sets, idx: sets.map(s => idxOf.get(s.species)), wT: 0, nT: 0, wO: 0, nO: 0 });
    }
    if (!teams.length) { console.log('Could not build any team in this batch.'); break; }
    const jobs = [];
    teams.forEach((tm, i) => {
      topField.forEach((f, j) => jobs.push({ id: `${i}|T|${j}`, A: tm.sets, B: f.team, n: gpo, seed: seed + slice * 1000003 + (jobSeq++) * 17 }));
      offField.forEach((f, j) => jobs.push({ id: `${i}|O|${j}`, A: tm.sets, B: f.team, n: gpo, seed: seed + slice * 1000003 + (jobSeq++) * 17 }));
    });
    const t1 = Date.now();
    try {
      await pool.run(jobs, (res) => {
        const [i, kind] = String(res.id).split('|'); const tm = teams[+i]; const w = res.a + 0.5 * res.t;
        if (kind === 'T') { tm.wT += w; tm.nT += res.n; } else { tm.wO += w; tm.nO += res.n; }
      });
    } catch (e) { if (pool.over || (e && e.message === 'time-limit')) { stoppedForTime = true; console.log('Stopped by the time limit; the unfinished batch is dropped.'); break; } throw e; }
    for (const tm of teams) obs.push(tm.idx.concat([tm.wT, tm.nT, tm.wO, tm.nO]));
    totalMs += Date.now() - t1; batches++;
    if (pool.cache && pool.cache.clear) pool.cache.clear();
    const now = Date.now();
    if (now - lastLog > 60000) { lastLog = now; console.log(`[${fmtDur((now - T0) / 1000)}] ${obs.length.toLocaleString('en-US')} teams · ${pool.playedGames.toLocaleString('en-US')} games · ${(pool.playedGames / Math.max(1, (now - T0) / 1000)).toFixed(1)} games/s`); }
    if (now - lastSave > 300000) { lastSave = now; savePart(false); }
  }
  savePart(true);
  const elapsed = (Date.now() - T0) / 1000; const games = pool.playedGames; await pool.close();

  // 6. summary
  const perSpecies = new Array(names.length).fill(0); obs.forEach(r => { for (let i = 0; i < 6; i++) perSpecies[r[i]]++; });
  const minSeen = perSpecies.length ? Math.min.apply(null, perSpecies) : 0, maxSeen = perSpecies.length ? Math.max.apply(null, perSpecies) : 0;
  const L = [`### Ratings, slice ${slice + 1} of ${slices}`, '',
    `Played ${obs.length.toLocaleString('en-US')} teams (${games.toLocaleString('en-US')} games) in ${fmtDur(elapsed)} on ${threads} threads (${(games / Math.max(1, elapsed)).toFixed(1)} games/s)${stoppedForTime ? ', stopped when the time limit came close' : ''}. `
    + `Each Pokémon appeared on ${minSeen} to ${maxSeen} of these teams. ${fromLibrary} of the Pokémon used a set from the set library; the rest used Fill's default set.`, ''];
  fs.writeFileSync(path.join(outDir, 'slice-summary.md'), L.join('\n') + '\n');
  if (process.env.GITHUB_STEP_SUMMARY) { try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, L.join('\n') + '\n'); } catch (e) { console.error('could not write the step summary: ' + e.message); } }
  console.log(`\nDone. ${obs.length} teams, ${games.toLocaleString('en-US')} games in ${fmtDur(elapsed)}. Files in ${outDir}`);
  console.log('RATINGS_RESULT ' + JSON.stringify({ slice, teams: obs.length, games, seconds: Math.round(elapsed), skippedTeams, stoppedForTime, minSeen, maxSeen }));
  process.exit(0);
}

if (isMainThread) main().catch((e) => { console.error('RATINGS_FAILED', e && e.stack || e); process.exit(1); });
