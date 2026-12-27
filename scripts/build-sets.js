#!/usr/bin/env node
// Builds the set library: for every legal Pokémon, finds the moves, item, ability and Stat Point spread that win the most games.
// It is meant for a GitHub Actions job (see .github/workflows/sets.yml, which splits the Pokémon into slices that run side by side),
// but it also runs on any machine with Node 18+.
//
// How one Pokémon is tested: it is placed in a team of six (teammates chosen by Fill on even passes, taken from a top team on odd
// passes), the five teammates are frozen, and the Pokémon is brought to every game. The sweep (js/sweep.js) then tries every legal
// item, every ability, every legal move in every move slot and a grid of spreads, in stages: every option gets a short look, the
// better ones get more games, and only the best three reach a fresh test against the whole field. A change is kept only if it wins
// that fresh test (z of at least 2.33 and 2 points or more) and then still wins a separate validation on new games.
// Each week's run starts from last week's best set, so the library keeps improving, and it covers the Pokémon tested least often first.
//
// What it can and cannot claim: a set is "best" against the opponents the simulated AI plays, in the teams used for testing.
// It is not proof against real players, and a set that held its place was not beaten by anything this run tried; it is not proven optimal.
//
//   node scripts/build-sets.js --slice 0 --of 10 [--budget quick|standard] [--deadline-min 170] [--prev data/set-library.json]
//        [--out sets-out] [--field 10] [--threads N] [--seed N] [--only "Absol,Kingambit"] [--max-species N] [--smoke]
// Every option can also come from an environment variable (SLICE, SLICES, INPUT_BUDGET, DEADLINE_MIN, INPUT_ONLY, ...).
'use strict';
const fs = require('fs'), path = require('path'), os = require('os');
const { SITE, NodePool, loadGame, opt, flag, pct, fmtDur, die, isMainThread } = require('./node-pool');

const BUDGETS = ['quick', 'standard'];   // quick: half-size looks and up to two rounds per Pokémon (a second round only if the first found a change); standard: full-size looks and up to three rounds
const SLOT = 0;                           // the Pokémon under test is always slot 0 of its context team
const FALLBACK_ITEMS = ['Sitrus Berry', 'Leftovers', 'Lum Berry', 'Focus Sash', 'Mental Herb', 'Safety Goggles', 'Covert Cloak'];

function mulberry(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const STAT_KEYS = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];
// the shape stored in the library: only what a set needs, evs always with all six stats
const compact = (s) => ({ species: s.species, item: s.item || '', ability: s.ability || '', nature: s.nature || '', evs: Object.fromEntries(STAT_KEYS.map(k => [k, (s.evs && s.evs[k]) || 0])), moves: (s.moves || []).slice() });
const expand = (c) => ({ name: '', species: c.species, item: c.item || '', ability: c.ability || '', gender: '', nature: c.nature || '', evs: Object.assign({ hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, c.evs || {}), ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }, level: 50, moves: (c.moves || []).slice() });

async function main() {
  const T0 = Date.now();
  const smoke = flag('smoke') || process.env.RUNNER_SMOKE === '1';
  const budget = String(opt('budget', 'INPUT_BUDGET', 'quick')).toLowerCase();
  if (!BUDGETS.includes(budget) && !(smoke && budget === 'tiny')) die(`budget must be quick or standard, got "${budget}".`);
  const slices = Math.max(1, parseInt(opt('of', 'SLICES', '1'), 10) || 1);
  const slice = parseInt(opt('slice', 'SLICE', '0'), 10);
  if (!Number.isInteger(slice) || slice < 0 || slice >= slices) die(`slice must be a whole number from 0 to ${slices - 1}.`);
  const deadlineMin = Math.min(process.env.GITHUB_ACTIONS ? 345 : 1e9, Math.max(0.2, +opt('deadline-min', 'DEADLINE_MIN', 170) || 170));
  const seedRaw = String(opt('seed', 'INPUT_SEED', '')).trim();
  const seed = seedRaw === '' ? 1000 + Math.floor(Math.random() * 800000000) : parseInt(seedRaw, 10);
  if (!Number.isInteger(seed) || seed < 1) die('seed must be a positive whole number.');
  const threads = Math.max(1, Math.min(8, parseInt(opt('threads', 'THREADS', String(os.availableParallelism ? os.availableParallelism() : os.cpus().length)), 10) || 1));
  const fieldN = Math.max(2, parseInt(opt('field', 'INPUT_FIELD', '10'), 10) || 10);
  const only = String(opt('only', 'INPUT_ONLY', '')).split(',').map(x => x.trim()).filter(Boolean);
  const maxSpecies = parseInt(opt('max-species', 'INPUT_MAX_SPECIES', '0'), 10) || 0;
  // Protect and Detect stay in every set unless you pass --free-protect true: players nearly always carry one, and the simulated AI's use of it is
  // the least human part of its play, so a search that dropped it could be exploiting the AI rather than finding a better set
  const freeProtect = /^(true|1|yes|on)$/i.test(String(opt('free-protect', 'INPUT_FREE_PROTECT', 'false')).trim());
  const outDir = path.resolve(opt('out', 'OUT_DIR', path.join(SITE, 'sets-out')));
  const prevFile = path.resolve(opt('prev', 'PREV_FILE', path.join(SITE, 'data', 'set-library.json')));
  const paramsFile = path.resolve(opt('params', 'PARAMS_FILE', path.join(SITE, 'data', 'bot-params.json')));
  const rng = mulberry(seed);

  // 1. the game, the previous library, the opponent AI's numbers
  const { ctx, ap, meta } = loadGame();
  const { Core, Sweep, Fill } = ctx;
  let prev = { entries: {} }; try { const j = JSON.parse(fs.readFileSync(prevFile, 'utf8')); if (j && j.entries && typeof j.entries === 'object') prev = j; } catch (e) { /* none yet */ }
  let botParams = {}; try { const j = JSON.parse(fs.readFileSync(paramsFile, 'utf8')); if (j && j.params && Object.keys(j.params).length) botParams = j.params; } catch (e) { /* hand-set AI */ }
  const field = (() => {   // a different spread of the top teams in every slice, so the whole library is not tuned against the same few
    const all = meta.teams.slice(); for (let i = all.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [all[i], all[j]] = [all[j], all[i]]; }
    return all.slice(0, Math.min(fieldN, all.length));
  })();
  if (field.length < 2) die('data/meta.json has no field of teams to play against.');

  // 2. which Pokémon this slice covers: the least-tested first, then the most used; every slice computes the same order from the same file
  const usable = (name) => { try { return !!Core.specInfo(name) && !!Fill.buildSet(name, meta, []); } catch (e) { return false; } };
  let names = Core.LEGAL.species.map(s => s.n).filter(usable);
  if (only.length) { const want = new Set(only.map(Core.toId)); names = names.filter(n => want.has(Core.toId(n))); if (!names.length) die(`none of --only "${only.join(', ')}" is a legal Pokémon here.`); }
  const passesOf = (n) => (prev.entries[n] && prev.entries[n].passes) || 0;
  names.sort((a, b) => passesOf(a) - passesOf(b) || Fill.usageFor(meta, b) - Fill.usageFor(meta, a) || (a < b ? -1 : 1));
  let mine = names.filter((_, i) => i % slices === slice);
  if (maxSpecies > 0) mine = mine.slice(0, maxSpecies);
  console.log(`Slice ${slice + 1} of ${slices}: ${mine.length} of ${names.length} legal Pokémon. Depth ${budget}, field ${field.length} teams, ${threads} threads, time limit ${deadlineMin} min, seed ${seed}.`);
  console.log(botParams && Object.keys(botParams).length ? 'Opponent AI: learned settings.' : 'Opponent AI: hand-set settings.');

  const pool = new NodePool(ap.engine, threads, T0 + deadlineMin * 60000);
  if (Object.keys(botParams).length) pool.botOpts = { params: botParams };
  await pool.init();

  // 3. helpers
  const validSet = (set) => { try { return !!set && !Core.validate([Core.clone(set)]).filter(p => !/at least \d+ Pok/.test(p) && !/team is empty/i.test(p)).length && !(ctx.SetGuard && ctx.SetGuard.validateSet(set).issues.length); } catch (e) { return false; } };
  const teamProblems = (team) => Core.validate(Core.clone(team)).filter(p => !/at least \d+ Pok/.test(p) || team.length >= 4);
  const freeItem = (set, rest) => {
    const taken = new Set(rest.map(s => s.item).filter(Boolean)); if (!set.item || !taken.has(set.item)) return set;
    const items = new Set(Core.LEGAL.items.map(i => i.n)); const out = Core.clone(set);
    out.item = FALLBACK_ITEMS.find(i => items.has(i) && !taken.has(i)) || ''; return out;
  };
  const baseOf = (n) => { try { return Core.dex().species.get(n).baseSpecies || n; } catch (e) { return n; } };
  // the team the Pokémon is tested in. Even passes: the teammates Fill would pick. Odd passes: five Pokémon from a top team.
  function contextFor(name, base, pass, k) {
    const tries = [];
    if (pass % 2 === 0) tries.push('fill'); else tries.push('meta', 'fill');
    for (const how of tries) {
      let team = null;
      try {
        if (how === 'fill') { team = Fill.complete([Core.clone(base)], meta, 6).sets; }
        else {
          const src = meta.teams[Math.floor(mulberry(seed + k * 131 + 7)() * meta.teams.length)].team;
          const mates = src.filter(s => baseOf(s.species) !== baseOf(name)).map(s => Core.clone(s));
          const drop = Math.floor(mulberry(seed + k * 977 + 3)() * mates.length);
          const rest = mates.filter((_, i) => mates.length > 5 ? i !== drop : true).slice(0, 5);
          team = [Core.clone(base)].concat(rest);
        }
      } catch (e) { team = null; }
      if (!team || team.length < 6) continue;
      team[0] = freeItem(team[0], team.slice(1));
      if (!teamProblems(team).length) return { team, how };
    }
    return null;
  }

  // 4. one Pokémon at a time, until the time is nearly up
  const entries = {}, skipped = [], log = [];
  let games0 = 0, totalMs = 0, done = 0, stoppedForTime = false;
  const partPath = path.join(outDir, `slice-${slice}.json`);
  fs.mkdirSync(outDir, { recursive: true });
  const savePart = (final) => {
    const body = { slice, of: slices, budget, seed, field: field.length, threads, botParams: Object.keys(botParams).length ? 'learned' : 'hand-set', complete: !!final, tested: Object.keys(entries).length, entries, skipped, log,
      games: pool.playedGames, seconds: Math.round((Date.now() - T0) / 1000) };
    fs.writeFileSync(partPath + '.tmp', JSON.stringify(body)); fs.renameSync(partPath + '.tmp', partPath);
  };
  const minMs = (budget === 'tiny' ? 0.3 : budget === 'standard' ? 12 : 4) * 60000;
  for (let k = 0; k < mine.length; k++) {
    const name = mine[k];
    const left = pool.deadline - Date.now();
    const avg = done ? totalMs / done : minMs;
    if (left < Math.max(avg * 1.35, minMs * 0.5)) { stoppedForTime = true; console.log(`Stopping with ${mine.length - k} Pokémon not tested: not enough time left for another full one.`); break; }
    const t1 = Date.now(); const g1 = pool.playedGames;
    const old = prev.entries[name]; const pass = old && old.passes || 0;
    let base = old && validSet(old.set) ? expand(old.set) : null;
    if (!base) { try { base = Fill.buildSet(name, meta, []); } catch (e) { base = null; } }
    if (!base || !validSet(base)) { skipped.push({ species: name, why: 'no legal starting set' }); continue; }
    const c = contextFor(name, base, pass, k);
    if (!c) { skipped.push({ species: name, why: 'could not build a legal team around it' }); console.log(`${name}: skipped, no legal team around it.`); continue; }
    const team = c.team;
    const cfg = {
      autoApply: false, keep: team.map(() => true), allowSwap: false, allowSwapAny: false, starIndex: SLOT, share: 0.3, budget, mode: 'sweep', seed: seed + k * 7919,
      lock: team.map((s, i) => ({ item: false, ability: false, nature: false, sp: false, moves: s.moves.map(m => i === SLOT && !freeProtect && /^(Protect|Detect)$/.test(m)) })),
      allow: team.map((_, i) => i === SLOT ? { item: true, moves: true, ability: true, spread: true } : { item: false, moves: false, ability: false, spread: false }),
      sweepKinds: ['item', 'ability', 'move', 'spread'], sweepRounds: budget === 'standard' ? 3 : 2, sweepWidth: 0, sweepVal: budget === 'tiny' ? 8 : 48, sweepSkipIdleValidation: true,
    };
    let out = null;
    try { out = await Sweep.run(Core.clone(team), cfg, { pool, field, meta, msLeft: () => pool.deadline - Date.now() }); }
    catch (e) { if (pool.over || (e && e.message === 'time-limit')) { stoppedForTime = true; console.log(`${name}: stopped by the time limit, nothing saved for it.`); break; } throw e; }
    const v = out.validation || {}; const gain = v.diff || 0;
    const improved = !!(out.changed && gain > 0 && (v.z || 0) >= 1.0 && validSet(out.evolved[SLOT]));
    const set = improved ? out.evolved[SLOT] : base;
    const changes = improved ? (out.accepted || []).map(a => a.desc) : [];
    entries[name] = {
      set: compact(set), passes: pass + 1, status: improved ? 'improved' : 'held',
      changes, gain: improved ? Math.round(gain * 10000) / 10000 : 0, z: improved ? Math.round((v.z || 0) * 100) / 100 : 0,
      games: ((old && old.games) || 0) + (pool.playedGames - g1), context: team.slice(1).map(s => s.species), date: new Date().toISOString().slice(0, 10),
      lastChange: improved ? new Date().toISOString().slice(0, 10) : (old && old.lastChange) || null,
    };
    const ms = Date.now() - t1; totalMs += ms; done++;
    const r0 = out.sweep && out.sweep.rounds && out.sweep.rounds[0]; const close = r0 && r0.finalists && r0.finalists.slice().sort((a, b) => b.z - a.z)[0];
    const why = improved ? '' : out.changed ? ` (a change won the search but failed validation: ${(gain * 100).toFixed(1)} points, z ${(v.z || 0).toFixed(2)})` : close ? ` (closest: ${close.desc}, ${(close.diff * 100).toFixed(1)} points, z ${close.z.toFixed(2)})` : r0 && r0.skipped ? ' (' + r0.skipped + ')' : '';
    const line = `${name}: ${improved ? 'improved (' + changes.join('; ') + `, +${(gain * 100).toFixed(1)} points, z ${(v.z || 0).toFixed(2)})` : 'no change cleared the bar' + why} · ${(pool.playedGames - g1).toLocaleString('en-US')} games · ${fmtDur(ms / 1000)}`;
    console.log(`[${fmtDur((Date.now() - T0) / 1000)}] ${k + 1}/${mine.length} ${line}`);
    log.push(line);
    if (done % 3 === 0) savePart(false);
    if (pool.cache && pool.cache.clear) pool.cache.clear();
  }
  savePart(true);
  const elapsed = (Date.now() - T0) / 1000; const games = pool.playedGames; await pool.close();

  // 5. summary
  const improvedList = Object.keys(entries).filter(n => entries[n].status === 'improved');
  const L = [];
  L.push(`### Set library, slice ${slice + 1} of ${slices}`, '', `Tested ${Object.keys(entries).length} of ${mine.length} Pokémon in this slice${stoppedForTime ? ' (stopped when the time limit came close; the rest go first next time)' : ''}. `
    + `${improvedList.length} got a better set. ${games.toLocaleString('en-US')} games in ${fmtDur(elapsed)} on ${threads} threads (${(games / Math.max(1, elapsed)).toFixed(1)} games/s).`, '');
  if (improvedList.length) {
    L.push('| Pokémon | Change | Win-rate gain | z |', '|---|---|---|---|');
    for (const n of improvedList) L.push(`| ${n} | ${entries[n].changes.join('; ')} | +${(entries[n].gain * 100).toFixed(1)} points | ${entries[n].z.toFixed(2)} |`);
    L.push('');
  }
  if (skipped.length) L.push(`Skipped: ${skipped.map(s => s.species + ' (' + s.why + ')').join(', ')}.`, '');
  fs.writeFileSync(path.join(outDir, 'slice-summary.md'), L.join('\n') + '\n');
  if (process.env.GITHUB_STEP_SUMMARY) { try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, L.join('\n') + '\n'); } catch (e) { console.error('could not write the step summary: ' + e.message); } }
  console.log(`\nDone. ${Object.keys(entries).length} Pokémon tested, ${improvedList.length} improved, ${games.toLocaleString('en-US')} games in ${fmtDur(elapsed)}. Files in ${outDir}`);
  console.log('SETS_RESULT ' + JSON.stringify({ slice, tested: Object.keys(entries).length, improved: improvedList.length, skipped: skipped.length, games, seconds: Math.round(elapsed), stoppedForTime }));
  void games0; void pct;
  process.exit(0);
}

if (isMainThread) main().catch((e) => { console.error('SETS_FAILED', e && e.stack || e); process.exit(1); });
