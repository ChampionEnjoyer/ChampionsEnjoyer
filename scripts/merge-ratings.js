#!/usr/bin/env node
// Turns the slices of one ratings run (scripts/build-ratings.js) into data/ratings.json: a rating for every Pokémon and a synergy for pairs,
// against two kinds of opponent shown separately ("top" = strong meta teams, "off" = a broad off-meta mix).
// Last week's file is the starting point: its values pull this week's fit toward them, with a weight that grows with how much evidence they held,
// so the file keeps learning without storing every game. A slice that failed or timed out just contributes nothing; nothing is overwritten with partial data.
//
//   node scripts/merge-ratings.js --parts parts --prev data/ratings.json --out ratings-final [--of 8] [--min-teams 300]
'use strict';
const fs = require('fs'), path = require('path');
const { SITE, loadGame, opt, die, isMainThread } = require('./node-pool');
const { fitOutcome, reliability, DEFAULTS, STD_GAMES } = require('./ratings-lib');

const FORMAT = 'gen9championsvgc2026regmd';
const MAX_PAIRS_STORED = 8000, PAIR_Z_STORE = 1.5, PAIR_MIN_TEAMS = 10;
const r4 = (x) => Math.round(x * 10000) / 10000;
const pts = (x) => (x >= 0 ? '+' : '') + (x * 100).toFixed(1);

function findParts(dir) {
  const out = [];
  (function walk(d) {
    let list = []; try { list = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const f of list) { const p = path.join(d, f.name); if (f.isDirectory()) walk(p); else if (/^slice-\d+\.json$/.test(f.name)) out.push(p); }
  })(dir);
  return out.sort();
}
// one Pokémon per line, then one pair per line, so a Git diff stays readable
function render(lib) {
  const sn = Object.keys(lib.species).sort(), pk = Object.keys(lib.pairs).sort();
  const head = JSON.stringify({ version: lib.version, updated: lib.updated, format: lib.format, note: lib.note, units: lib.units, pokemon: sn.length, pairsStored: pk.length,
    teams: lib.teams, totalTeams: lib.totalTeams, games: lib.games, totalGames: lib.totalGames, fit: lib.fit }).slice(0, -1);
  return head + ',\n"species":{\n' + sn.map(n => JSON.stringify(n) + ':' + JSON.stringify(lib.species[n])).join(',\n') + '\n},\n"pairs":{\n' + pk.map(k => JSON.stringify(k) + ':' + JSON.stringify(lib.pairs[k])).join(',\n') + '\n}}\n';
}

async function main() {
  const partsDir = path.resolve(opt('parts', 'PARTS_DIR', 'parts'));
  const prevFile = path.resolve(opt('prev', 'PREV_FILE', path.join(SITE, 'data', 'ratings.json')));
  const outDir = path.resolve(opt('out', 'OUT_DIR', 'ratings-final'));
  const expected = parseInt(opt('of', 'SLICES', '0'), 10) || 0;
  const minTeams = Math.max(1, parseInt(opt('min-teams', 'MIN_TEAMS', '300'), 10) || 300);
  const { ctx } = loadGame(); const { Core } = ctx;
  const legalNames = new Set(Core.LEGAL.species.map(s => s.n));

  let prev = { version: 0, species: {}, pairs: {} }; try { const j = JSON.parse(fs.readFileSync(prevFile, 'utf8')); if (j && j.species) prev = Object.assign({ pairs: {} }, j); } catch (e) { /* first run */ }

  // 1. read the slices
  const files = findParts(partsDir); const parts = []; const bad = []; const seenSlices = []; let incomplete = 0, games = 0, seconds = 0, badRows = 0, libSets = 0;
  for (const f of files) {
    let part = null; try { part = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { bad.push(path.basename(f)); continue; }
    if (!part || part.kind !== 'ratings-slice' || !Array.isArray(part.species) || !Array.isArray(part.obs)) { bad.push(path.basename(f)); continue; }
    parts.push(part); seenSlices.push(part.slice); games += part.games || 0; seconds += part.seconds || 0; libSets = Math.max(libSets, part.setsFromLibrary || 0); if (!part.complete) incomplete++;
  }
  const names = Array.from(new Set([].concat(...parts.map(p => p.species)).filter(n => legalNames.has(n)))).sort();
  const S = names.length; const gi = new Map(names.map((n, i) => [n, i]));
  const obsTop = [], obsOff = []; let teams = 0; const perSpecies = new Array(S).fill(0);
  parts.forEach((part, pi) => {
    const map = part.species.map(n => gi.has(n) ? gi.get(n) : -1);
    for (const r of part.obs) {
      const ok = Array.isArray(r) && r.length === 10 && r.slice(0, 6).every(x => Number.isInteger(x) && x >= 0 && x < map.length && map[x] >= 0) && new Set(r.slice(0, 6)).size === 6
        && r.slice(6).every(x => Number.isFinite(x) && x >= 0) && r[6] <= r[7] && r[8] <= r[9] && r[7] <= 400 && r[9] <= 400;
      if (!ok) { badRows++; continue; }
      const sp = r.slice(0, 6).map(x => map[x]); teams++; sp.forEach(s => perSpecies[s]++);
      if (r[7] > 0) obsTop.push({ sp, sl: pi, y: r[6] / r[7], w: r[7] / STD_GAMES });
      if (r[9] > 0) obsOff.push({ sp, sl: pi, y: r[8] / r[9], w: r[9] / STD_GAMES });
    }
  });
  const missing = []; if (expected) for (let i = 0; i < expected; i++) if (!seenSlices.includes(i)) missing.push(i);

  // 2. last week's values as the starting point
  const prior = (key) => {
    const sp = new Float64Array(S), spN = new Float64Array(S), pairs = new Map();
    names.forEach((n, i) => { const e = prev.species[n]; if (e && Number.isFinite(e[key])) { sp[i] = e[key]; spN[i] = +e.n || 0; } });
    for (const k of Object.keys(prev.pairs || {})) { const [a, b] = k.split('|'); if (!gi.has(a) || !gi.has(b)) continue; const v = prev.pairs[k]; const x = gi.get(a), y = gi.get(b); pairs.set(Math.min(x, y) * S + Math.max(x, y), { b: +v[key === 'top' ? 0 : 1] || 0, n: +v[2] || 0 }); }
    return { sp, spN, pairs };
  };

  const problems = [];
  if (teams < minTeams) problems.push(`only ${teams} usable teams were played (at least ${minTeams} are needed)`);
  let fitTop = null, fitOff = null, relTop = null, relOff = null;
  if (!problems.length) {
    fitTop = fitOutcome(obsTop, S, { prior: prior('top') }); fitOff = fitOutcome(obsOff, S, { prior: prior('off') });
    if (!fitTop.ok || !fitOff.ok) problems.push('the fit could not run');
    else { relTop = reliability(obsTop, S, 11); relOff = reliability(obsOff, S, 13); }
  }

  // 3. assemble the new file
  const date = new Date().toISOString().slice(0, 10); const pw = DEFAULTS.priorWeight, cap = DEFAULTS.priorCap;
  const species = {}; for (const n of Object.keys(prev.species)) if (legalNames.has(n)) species[n] = prev.species[n];     // anything not re-rated this time keeps its old rating
  const pairs = {}; let fittedPairKeys = new Set();
  const mkTable = [];
  if (!problems.length) {
    names.forEach((n, i) => {
      if (!perSpecies[i]) return;
      const old = prev.species[n]; const nEff = pw * Math.min(cap, old ? +old.n || 0 : 0) + perSpecies[i];
      const top = fitTop.rating[i], off = fitOff.rating[i], se = Math.sqrt(fitTop.se[i] ** 2 + fitOff.se[i] ** 2) / 2;
      species[n] = { top: r4(top), off: r4(off), all: r4((top + off) / 2), se: r4(se), n: Math.round(nEff) };
      mkTable.push({ n, top, off, all: (top + off) / 2, se, teams: perSpecies[i] });
    });
    const off = new Map(fitOff.pairs.map(p => [p.a * S + p.b, p]));
    const cand = [];
    for (const p of fitTop.pairs) {
      const k = p.a * S + p.b; const q = off.get(k); if (!q) continue; fittedPairKeys.add(k);
      const avg = (p.syn + q.syn) / 2, se = Math.sqrt(p.se ** 2 + q.se ** 2) / 2;
      cand.push({ a: p.a, b: p.b, top: p.syn, off: q.syn, avg, z: Math.abs(avg) / se, n: p.n });
    }
    // pairs that were in last week's file but were not fitted this time (too few games) stay as they were
    for (const k of Object.keys(prev.pairs || {})) { const [a, b] = k.split('|'); if (!legalNames.has(a) || !legalNames.has(b)) continue; if (!gi.has(a) || !gi.has(b) || !fittedPairKeys.has(Math.min(gi.get(a), gi.get(b)) * S + Math.max(gi.get(a), gi.get(b)))) pairs[k] = prev.pairs[k]; }
    cand.filter(c => c.n >= PAIR_MIN_TEAMS && c.z >= PAIR_Z_STORE).sort((x, y) => y.z - x.z).slice(0, MAX_PAIRS_STORED).forEach(c => {
      const A = names[c.a], B = names[c.b]; const key = A < B ? A + '|' + B : B + '|' + A; const old = prev.pairs && prev.pairs[key];
      pairs[key] = [r4(c.top), r4(c.off), Math.round(pw * Math.min(cap, old ? +old[2] || 0 : 0) + c.n)];
    });
    mkTable.pairs = cand;
  }
  const lib = { version: (prev.version || 0) + (problems.length ? 0 : 1), updated: problems.length ? (prev.updated || null) : date, format: FORMAT,
    note: 'How well each Pokémon does on a team of six (win-rate points above an average Pokémon, holding the teammates roughly equal) and how well pairs work together, found by the weekly "Build the ratings" job. "top" = against strong meta teams, "off" = against a broad off-meta mix. Best against the simulated opponents, not proven against real players. Pair values are tentative. Delete this file to start over.',
    units: 'fractions of a win rate: 0.021 means +2.1 percentage points. Pair entries are [top, off, evidence].',
    teams, totalTeams: (prev.totalTeams || 0) + (problems.length ? 0 : teams), games, totalGames: (prev.totalGames || 0) + (problems.length ? 0 : games),
    fit: problems.length ? (prev.fit || null) : { sigma: r4((fitTop.sigma + fitOff.sigma) / 2), reliabilityTop: relTop.full == null ? null : r4(relTop.full), reliabilityOff: relOff.full == null ? null : r4(relOff.full), iterations: [fitTop.iterations, fitOff.iterations] },
    species, pairs };

  fs.mkdirSync(outDir, { recursive: true });
  const text = render(lib);
  try { JSON.parse(text); } catch (e) { problems.push('the new file is not valid JSON'); }
  if (!problems.length) fs.writeFileSync(path.join(outDir, 'ratings.json'), text);

  // 4. the summary people read
  const L = ['# Ratings and pairings', '', problems.length ? `**Nothing to save:** ${problems.join('; ')}.` : `**Ratings version ${lib.version}**: ${Object.keys(species).length} Pokémon rated, ${Object.keys(pairs).length} pairs stored.`, '',
    '| | |', '|---|---|', `| Slices read | ${seenSlices.length}${expected ? ' of ' + expected : ''} |`, `| Slices that stopped early | ${incomplete} |`, `| Teams played this run | ${teams.toLocaleString('en-US')} |`,
    `| Games this run | ${games.toLocaleString('en-US')} |`, `| Teams, all runs | ${lib.totalTeams.toLocaleString('en-US')} |`, `| Games, all runs | ${lib.totalGames.toLocaleString('en-US')} |`];
  if (!problems.length) {
    const fewest = Math.min.apply(null, perSpecies.filter(x => x > 0)), most = Math.max.apply(null, perSpecies);
    L.push(`| Teams per Pokémon this run | ${fewest} to ${most} |`, `| Sets from the set library | ${libSets} Pokémon (the rest used Fill's default set) |`);
    const rel = (x) => x == null ? 'not enough data to tell' : (x * 100).toFixed(0) + '%';
    L.push('', '## Can these ratings be trusted?', '', `Reliability is how well two halves of the games agree about the ratings: **top teams ${rel(relTop.full)}, off-meta ${rel(relOff.full)}**.`,
      relTop.full == null ? 'Too few games to judge yet. Treat every rating as a rough first look.' : relTop.full >= 0.7 ? 'Above about 70% the ranking is mostly signal. Small gaps between neighbours are still noise.' : 'Below about 70% the ranking is still partly luck: use big gaps, not small ones, and let more weekly runs build it up.');
    const withEnough = mkTable.filter(r => r.teams >= 30).sort((a, b) => b.all - a.all);
    const row = (r) => `| ${r.n} | ${pts(r.top)} | ${pts(r.off)} | ${pts(r.all)} | ±${(r.se * 100).toFixed(1)} | ${r.teams} |`;
    if (withEnough.length >= 10) {
      L.push('', '## Highest rated', '', '| Pokémon | vs top teams | vs off-meta | Overall | Margin | Teams |', '|---|---|---|---|---|---|'); withEnough.slice(0, 15).forEach(r => L.push(row(r)));
      L.push('', '## Lowest rated', '', '| Pokémon | vs top teams | vs off-meta | Overall | Margin | Teams |', '|---|---|---|---|---|---|'); withEnough.slice(-10).reverse().forEach(r => L.push(row(r)));
    }
    const top = mkTable.pairs.filter(c => c.n >= PAIR_MIN_TEAMS && c.z >= 2).sort((a, b) => b.z - a.z).slice(0, 10);
    if (!top.length) L.push('', '## Pairs', '', 'No pair has reached z 2 yet. That is normal early on: pairs need far more games than single ratings.');
    if (top.length) { L.push('', '## Strongest pairs (tentative)', '', '| Pair | Synergy | z | Teams |', '|---|---|---|---|'); top.forEach(c => L.push(`| ${names[c.a]} + ${names[c.b]} | ${pts(c.avg)} points | ${c.z.toFixed(1)} | ${c.n} |`)); }
    L.push('', `Of ${mkTable.pairs.length.toLocaleString('en-US')} pairs fitted, about ${Math.round(mkTable.pairs.length * 0.0013).toLocaleString('en-US')} would reach z 3 by luck alone, so only pairs well above that are worth believing.`);
  }
  if (missing.length) L.push('', `**Slices with no result:** ${missing.join(', ')}. They add nothing this time; the other slices still count.`);
  if (bad.length) L.push('', `Unreadable files: ${bad.join(', ')}.`);
  if (badRows) L.push('', `${badRows} unusable records were skipped.`);
  L.push('', '## How to read this', '',
    '- A rating is in win-rate points: +2.0 means a team with this Pokémon wins about 2 points more often than a team with an average Pokémon in that place, the teammates being about equal. Every Pokémon plays with its best known set, so a rating is for that set.',
    '- It is measured against the simulated opponents in the teams this job built. It is a guide for choosing teammates and swaps, not proof against real players.',
    '- The "margin" is a rough one-standard-error figure; treat gaps smaller than twice the margin as ties.', '- Nothing in the app changes until you merge the `ratings` branch.');
  fs.writeFileSync(path.join(outDir, 'summary.md'), L.join('\n') + '\n');
  fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify({ ok: !problems.length, problems, version: lib.version, teams, games, seconds, pokemon: Object.keys(species).length, pairs: Object.keys(pairs).length, missing, reliabilityTop: relTop && relTop.full, reliabilityOff: relOff && relOff.full }, null, 1));
  if (process.env.GITHUB_STEP_SUMMARY) { try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, L.join('\n') + '\n'); } catch (e) { console.error('could not write the step summary: ' + e.message); } }
  console.log(problems.length ? 'NOT SAVED: ' + problems.join('; ') : `Saved version ${lib.version}: ${Object.keys(species).length} Pokémon, ${Object.keys(pairs).length} pairs, ${teams} teams.`);
  console.log('MERGE_RESULT ' + JSON.stringify({ ok: !problems.length, teams, missing: missing.length }));
  process.exit(0);
}

if (isMainThread) main().catch((e) => { console.error('MERGE_FAILED', e && e.stack || e); process.exit(1); });
