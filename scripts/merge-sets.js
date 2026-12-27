#!/usr/bin/env node
// Combines the slices of one set-library run into a single data/set-library.json.
// Each slice (scripts/build-sets.js) writes slice-N.json with the Pokémon it tested. This script reads last time's library, replaces the
// entries that were re-tested, checks every set is legal, and writes the new file (one Pokémon per line, so a Git diff is readable).
// A slice that failed or timed out simply leaves its Pokémon as they were: nothing is overwritten with empty or partial data.
//
//   node scripts/merge-sets.js --parts parts --prev data/set-library.json --out sets-final [--of 10] [--tag "weekly"]
'use strict';
const fs = require('fs'), path = require('path');
const { SITE, loadGame, opt, die, isMainThread } = require('./node-pool');

const FORMAT = 'gen9championsvgc2026regmd';
const STAT_KEYS = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];

function findParts(dir) {
  const out = [];
  (function walk(d) {
    let list = []; try { list = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const f of list) { const p = path.join(d, f.name); if (f.isDirectory()) walk(p); else if (/^slice-\d+\.json$/.test(f.name)) out.push(p); }
  })(dir);
  return out.sort();
}
// the library file: top-level fields on their own lines, then one Pokémon per line
function render(lib) {
  const names = Object.keys(lib.entries).sort();
  const head = JSON.stringify({ version: lib.version, updated: lib.updated, format: lib.format, note: lib.note, pokemon: names.length, totalGames: lib.totalGames }).slice(0, -1);
  return head + ',\n"entries":{\n' + names.map(n => JSON.stringify(n) + ':' + JSON.stringify(lib.entries[n])).join(',\n') + '\n}}\n';
}

async function main() {
  const partsDir = path.resolve(opt('parts', 'PARTS_DIR', 'parts'));
  const prevFile = path.resolve(opt('prev', 'PREV_FILE', path.join(SITE, 'data', 'set-library.json')));
  const outDir = path.resolve(opt('out', 'OUT_DIR', 'sets-final'));
  const expected = parseInt(opt('of', 'SLICES', '0'), 10) || 0;
  const { ctx } = loadGame(); const { Core } = ctx;

  let prev = { version: 0, entries: {} }; try { const j = JSON.parse(fs.readFileSync(prevFile, 'utf8')); if (j && j.entries) prev = j; } catch (e) { /* first run */ }
  const validSet = (c) => {
    try {
      if (!c || !c.species || !Array.isArray(c.moves) || c.moves.length < 1) return false;
      const set = { name: '', species: c.species, item: c.item || '', ability: c.ability || '', gender: '', nature: c.nature || '', evs: Object.assign({ hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, c.evs || {}), ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }, level: 50, moves: c.moves.slice() };
      if (Core.validate([Core.clone(set)]).filter(p => !/at least \d+ Pok/.test(p) && !/team is empty/i.test(p)).length) return false;
      if (ctx.SetGuard && ctx.SetGuard.validateSet(set).issues.length) return false;
      return STAT_KEYS.every(k => Number.isInteger((c.evs || {})[k] || 0));
    } catch (e) { return false; }
  };

  // the library carries over, minus anything the current rules no longer allow
  const entries = {}; const dropped = [];
  for (const n of Object.keys(prev.entries)) { if (validSet(prev.entries[n].set)) entries[n] = prev.entries[n]; else dropped.push(n); }

  const files = findParts(partsDir); const seen = []; const bad = []; const replaced = []; const rejected = []; let games = 0, seconds = 0, incomplete = 0;
  for (const f of files) {
    let part = null; try { part = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { bad.push(path.basename(f)); continue; }
    seen.push(part.slice); games += part.games || 0; seconds += part.seconds || 0; if (!part.complete) incomplete++;
    for (const n of Object.keys(part.entries || {})) {
      const e = part.entries[n];
      if (!validSet(e.set)) { rejected.push(n); continue; }
      const old = entries[n]; entries[n] = e; replaced.push({ n, status: e.status, changes: e.changes, gain: e.gain, z: e.z, hadBefore: !!old, changedSet: !old || JSON.stringify(old.set) !== JSON.stringify(e.set) });
    }
  }
  const missing = []; if (expected) for (let i = 0; i < expected; i++) if (!seen.includes(i)) missing.push(i);
  const date = new Date().toISOString().slice(0, 10);
  const lib = { version: (prev.version || 0) + (replaced.length ? 1 : 0), updated: replaced.length ? date : (prev.updated || null), format: FORMAT,
    note: 'Best tested set for each legal Pokémon (moves, item, ability, spread), found by the weekly "Build the set library" job. Best against the simulated opponents, not proven against real players. Delete this file to start over.',
    totalGames: (prev.totalGames || 0) + games, entries };

  fs.mkdirSync(outDir, { recursive: true });
  // sanity checks before anything is offered for saving
  const problems = [];
  if (!replaced.length) problems.push('no slice produced a usable entry');
  if (Object.keys(entries).length < Object.keys(prev.entries).length - dropped.length) problems.push('the new library has fewer Pokémon than the old one');
  const text = render(lib);
  try { JSON.parse(text); } catch (e) { problems.push('the new file is not valid JSON'); }
  if (!problems.length) fs.writeFileSync(path.join(outDir, 'set-library.json'), text);

  const improved = replaced.filter(r => r.status === 'improved');
  const total = Core.LEGAL.species.length;
  const L = [];
  L.push('# Set library', '', problems.length ? `**Nothing to save:** ${problems.join('; ')}.` : `**Library version ${lib.version}** with ${Object.keys(entries).length} Pokémon (of ${total} legal).`, '',
    '| | |', '|---|---|', `| Slices read | ${seen.length}${expected ? ' of ' + expected : ''} |`, `| Slices that stopped early | ${incomplete} |`, `| Pokémon tested this run | ${replaced.length} |`, `| Got a better set | ${improved.length} |`,
    `| Held their set | ${replaced.length - improved.length} |`, `| Games this run | ${games.toLocaleString('en-US')} |`, `| Games, all runs | ${lib.totalGames.toLocaleString('en-US')} |`);
  if (missing.length) L.push('', `**Slices with no result:** ${missing.join(', ')}. Their Pokémon keep last time's sets and are tested first next time.`);
  if (bad.length) L.push('', `Unreadable files: ${bad.join(', ')}.`);
  if (rejected.length) L.push('', `Rejected as illegal: ${rejected.join(', ')}.`);
  if (dropped.length) L.push('', `Removed because the current rules no longer allow their set: ${dropped.join(', ')}.`);
  if (improved.length) { L.push('', '## New sets', '', '| Pokémon | Change | Gain | z |', '|---|---|---|---|'); improved.sort((a, b) => b.gain - a.gain).forEach(r => L.push(`| ${r.n} | ${(r.changes || []).join('; ')} | +${(r.gain * 100).toFixed(1)} points | ${r.z.toFixed(2)} |`)); }
  L.push('', '## How to read this', '', '- "Gain" is the win rate of the new set over the old set, in a test team built around that Pokémon, on games nothing was picked on. It is not comparable between Pokémon.',
    '- "Held" means nothing this run tried cleared the bar. It is not proof the set is the best possible.', '- Nothing in the app changes until you merge the `knowledge` branch.');
  fs.writeFileSync(path.join(outDir, 'summary.md'), L.join('\n') + '\n');
  fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify({ ok: !problems.length, problems, version: lib.version, pokemon: Object.keys(entries).length, tested: replaced.length, improved: improved.length, games, seconds, missing, rejected, dropped }, null, 1));
  if (process.env.GITHUB_STEP_SUMMARY) { try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, L.join('\n') + '\n'); } catch (e) { console.error('could not write the step summary: ' + e.message); } }
  console.log(problems.length ? 'NOT SAVED: ' + problems.join('; ') : `Saved version ${lib.version}: ${Object.keys(entries).length} Pokémon, ${replaced.length} tested, ${improved.length} improved.`);
  console.log('MERGE_RESULT ' + JSON.stringify({ ok: !problems.length, tested: replaced.length, improved: improved.length, missing: missing.length }));
  process.exit(0);
}

if (isMainThread) main().catch((e) => { console.error('MERGE_FAILED', e && e.stack || e); process.exit(1); });
