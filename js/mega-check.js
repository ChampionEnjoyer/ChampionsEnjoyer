// Mega check: is Mega Evolving the better choice for a Pokémon on this team, or would another item do more?
// For one Pokémon at a time: screen a short list of items in quick games, then replay the current set and the two best
// alternatives on fresh, paired games against the whole meta field (weighted by how often each team is used).
// The Pokémon is forced into the four brought in every game, so the gap is about the item, not about being left at home.
// A whole-team run also compares the team with every Mega taken off it.
(function () {
  'use strict';

  // g per opponent: sg = screening games, cg = confirming games (per item, per opposing team)
  const BUDGETS = {
    tiny: { label: 'Tiny', sg: 2, cg: 8, hidden: true, note: 'for testing' },
    quick: { label: 'Quick', sg: 4, cg: 32, note: 'big gaps only, about 7 points or more' },
    standard: { label: 'Standard', sg: 6, cg: 80, note: 'gaps of about 5 points or more' },
    thorough: { label: 'Thorough', sg: 12, cg: 160, note: 'gaps of about 3 points or more' },
  };
  const CHUNK = 8, MAX_ITEMS = 8, MAX_STONES = 2;
  const BERRY = { Fire: 'Occa Berry', Water: 'Passho Berry', Electric: 'Wacan Berry', Grass: 'Rindo Berry', Ice: 'Yache Berry', Fighting: 'Chople Berry', Poison: 'Kebia Berry', Ground: 'Shuca Berry', Flying: 'Coba Berry', Psychic: 'Payapa Berry', Bug: 'Tanga Berry', Rock: 'Charti Berry', Ghost: 'Kasib Berry', Dragon: 'Haban Berry', Dark: 'Colbur Berry', Steel: 'Babiri Berry', Fairy: 'Roseli Berry', Normal: 'Chilan Berry' };
  const EXTRA_ITEMS = ['Lum Berry', 'Safety Goggles', 'Covert Cloak', 'Mental Herb', 'Rocky Helmet', 'Expert Belt', 'Weakness Policy', 'Wide Lens'];

  const parseStat = (arr) => (arr || []).map(x => String(x).replace(/\s+\d+(\.\d+)?%?$/, '')).filter(Boolean);
  const fieldWeights = (field) => { const w = field.map(t => Math.pow(t.uses || 1, 0.75)); const s = w.reduce((a, b) => a + b, 0) || 1; return w.map(x => x / s); };
  const pts = (x) => (x >= 0 ? '+' : '\u2212') + Math.abs(x * 100).toFixed(1);
  const pct1 = (x) => (x * 100).toFixed(1) + '%';

  // items the meta runs on this species, from its own usage row and from its Mega rows ("Heatran" and "Heatran-Mega")
  function usageItems(meta, species) {
    const ss = (meta && meta.setStats) || {}; const out = [];
    Object.keys(ss).filter(k => k === species || k.indexOf(species + '-Mega') === 0).sort((a, b) => (a === species ? 0 : 1) - (b === species ? 0 : 1))
      .forEach(k => parseStat(ss[k] && ss[k].items).forEach(v => { if (out.indexOf(v) < 0) out.push(v); }));
    return out;
  }
  function weakBerries(sp) {
    const types = sp.t || []; const out = [];
    Object.keys(BERRY).forEach(t => { const m = Core.typeMult(types, t, '', ''); if (m >= 2) out.push([m, BERRY[t]]); });
    return out.sort((a, b) => b[0] - a[0]).slice(0, 2).map(x => x[1]);
  }
  // the item can go on this Pokémon: the team stays legal and the set does not gain a new flaw
  function viable(team, i, item) {
    const t = Core.clone(team); t[i].item = item;
    if (Core.validate(t).length) return false;
    if (globalThis.SetGuard) { const before = SetGuard.validateSet(team[i]).issues.length; if (SetGuard.validateSet(t[i]).issues.length > before) return false; }
    return true;
  }
  // { items: other items worth testing, stones: this species' other Mega Stones }
  function candidates(team, i, meta) {
    const set = team[i], sp = Core.specInfo(set.species); const out = { items: [], stones: [] };
    if (!sp) return out;
    const info = new Map(Core.LEGAL.items.map(x => [x.n, x]));
    const taken = new Set(team.filter((_, q) => q !== i).map(s => s.item).filter(Boolean));
    const D = Core.dex(); let phys = 0, spec = 0;
    (set.moves || []).filter(Boolean).forEach(m => { const x = D.moves.get(m); if (x && x.exists && x.basePower) { if (x.category === 'Physical') phys++; else if (x.category === 'Special') spec++; } });
    const want = []; const add = (n) => { if (n && want.indexOf(n) < 0) want.push(n); };
    usageItems(meta, set.species).forEach(add);
    const lib = Object.values((meta && meta.library) || {}).find(l => l && l.species === set.species); if (lib) add(lib.item);
    add('Sitrus Berry');
    if (phys > spec) add('Choice Band'); else if (spec > phys) add('Choice Specs');
    ['Choice Scarf', 'Focus Sash', 'Life Orb', 'Leftovers', 'Assault Vest'].forEach(add);
    weakBerries(sp).forEach(add);
    EXTRA_ITEMS.forEach(add);
    for (const n of want) {
      if (out.items.length >= MAX_ITEMS) break;
      const it = info.get(n); if (!it || it.mega || n === set.item || taken.has(n) || !viable(team, i, n)) continue;
      out.items.push(n);
    }
    (sp.mg || []).forEach(m => { if (out.stones.length < MAX_STONES && m.stone !== set.item && info.has(m.stone) && !taken.has(m.stone) && viable(team, i, m.stone)) out.stones.push(m.stone); });
    return out;
  }

  // what the item turns the Pokémon into, for the write-up
  function nameOf(set, item) {
    const sp = Core.specInfo(set.species); const mg = sp && (sp.mg || []).find(m => m.stone === item);
    if (!mg) return item || 'no item';
    const f = mg.forme || set.species; const m = /^(.*)-Mega(?:-([XYZ]))?$/.exec(f);
    return m ? 'Mega ' + m[1] + (m[2] ? ' ' + m[2] : '') : f;
  }

  // win rate against the field, weighted by usage, with its standard error
  function summarize(byOpp, W) {
    let wr = 0, v = 0, n = 0;
    byOpp.forEach((r, j) => {
      const m = Math.max(1, r.n); const p = (r.a + 0.5 * r.t) / m; const ps = (r.a + 0.5 * r.t + 1) / (r.n + 2);
      wr += W[j] * p; v += W[j] * W[j] * ps * (1 - ps) / m; n += r.n;
    });
    return { wr, se: Math.sqrt(v), n };
  }
  // alt minus base. The games share seeds, which only makes this error bar a little wider than it needs to be.
  function compare(alt, base) {
    const diff = alt.wr - base.wr; const se = Math.sqrt(alt.se * alt.se + base.se * base.se);
    return { diff, se, z: se > 0 ? diff / se : 0, lo: diff - 1.96 * se, hi: diff + 1.96 * se };
  }

  // verdict for one Pokémon: the current set against its best alternatives
  function judge(set, base, alts) {
    const baseName = nameOf(set, set.item); const baseIsMega = !!Core.megaOf(set);
    const Z = alts.length > 1 ? 2.24 : 1.96; // two alternatives are tested, so the bar is a little higher
    let best = alts[0]; alts.forEach(a => { if (a.cmp.diff > best.cmp.diff) best = a; });
    const range = (c) => `95% range ${pts(c.lo)} to ${pts(c.hi)}`;
    const anyMega = alts.some(a => a.mega);
    let verdict, headline;
    if (best.cmp.diff - Z * best.cmp.se > 0) {
      verdict = 'alt-better';
      headline = `${best.label} beats ${baseName} by ${pts(best.cmp.diff).replace('+', '')} points (${range(best.cmp)}).` + (baseIsMega ? ' On this team the Mega is the weaker choice.' : '');
    } else if (best.cmp.diff + Z * best.cmp.se < 0) {
      verdict = 'base-better';
      headline = `${baseName} beats every option tested` + (!baseIsMega && anyMega ? ', including going Mega' : '') + `. The closest, ${best.label}, scores ${pts(best.cmp.diff)} points against it (${range(best.cmp)}).`;
    } else {
      verdict = 'unclear';
      headline = `No clear gap. ${best.label} scores ${pts(best.cmp.diff)} points against ${baseName} (${range(best.cmp)}). Treat them as equal on this team, or run a deeper check.`;
    }
    return { verdict, headline, best: best.item };
  }

  // Runs the check. team: array of sets. opts: { field, pool, meta, budget, only (slot, or null for every Mega holder),
  // teamRow (default true on a whole-team run), seed, onProgress(p) }. Rejects with Error('cancelled') if the pool is cancelled.
  async function run(team, opts) {
    opts = opts || {};
    const field = opts.field || [], pool = opts.pool, meta = opts.meta || {};
    if (!pool || !field.length) throw new Error('There is no field of teams to play against.');
    const b = BUDGETS[opts.budget] || BUDGETS.standard;
    const W = fieldWeights(field), F = field.length;
    const seedBase = opts.seed || 52000;
    const capable = (i) => { const sp = Core.specInfo(team[i].species); return !!(sp && sp.mg && sp.mg.length); };
    let slots;
    if (opts.only != null) { if (!team[opts.only] || !capable(opts.only)) throw new Error('That Pokémon cannot Mega Evolve.'); slots = [opts.only]; }
    else slots = team.map((_, i) => i).filter(i => Core.megaOf(team[i]));
    if (!slots.length) throw new Error('No Pokémon on this team holds a Mega Stone. Use the button on a Pokémon that can Mega Evolve.');
    const wantTeamRow = opts.only == null && opts.teamRow !== false;

    // plan: candidates for each slot and the exact number of games
    const plan = slots.map(i => {
      const c = candidates(team, i, meta); const all = c.items.length + c.stones.length;
      const baseIsMega = !!Core.megaOf(team[i]);
      const nAlts = baseIsMega ? Math.min(2, all) : (c.stones.length ? 1 : 0) + (c.items.length ? 1 : 0);
      return { i, c, nAlts };
    }).filter(p => p.c.items.length + p.c.stones.length > 0);
    if (!plan.length) throw new Error('No legal items to compare against were found for this team.');
    const holderPlan = plan.filter(p => Core.megaOf(team[p.i]) && p.c.items.length);
    let total = plan.reduce((a, p) => a + (p.c.items.length + p.c.stones.length) * F * b.sg + (1 + p.nAlts) * F * b.cg, 0);
    if (wantTeamRow && holderPlan.length) total += 2 * F * b.cg;
    const state = { done: 0, total, t0: Date.now(), stage: 'Starting' };
    const report = () => {
      if (!opts.onProgress) return;
      const gps = pool.lastGps();
      opts.onProgress({ stage: state.stage, doneGames: state.done, totalGames: state.total, gps, eta: PoolKit.etaRange(Math.max(0, state.total - state.done), gps, pool.meter.games > 40), elapsed: (Date.now() - state.t0) / 1000 });
    };
    pool.beginRun(); report();

    // plays every arm against every opponent (same seeds for every arm); returns one summary per arm
    async function play(arms, g, base, must, tag, stage) {
      state.stage = stage; report();
      const jobs = [], where = new Map();
      arms.forEach((arm, ai) => field.forEach((f, j) => {
        for (let c = 0, left = g; left > 0; c++) {
          const n = Math.min(CHUNK, left); left -= n;
          const id = `${tag}|${ai}|${j}|${c}`;
          jobs.push({ id, A: arm.team, B: f.team, n, seed: base + j * 1000 + c * 16, mustA: must || null });
          where.set(id, [ai, j]);
        }
      }));
      const res = await pool.run(jobs, (r) => { state.done += r.n; report(); });
      const by = arms.map(() => field.map(() => ({ a: 0, b: 0, t: 0, n: 0 })));
      for (const id in res) { const w = where.get(id); if (!w) continue; const r = res[id], cell = by[w[0]][w[1]]; cell.a += r.a; cell.b += r.b; cell.t += r.t; cell.n += r.n; }
      return by.map(rows => summarize(rows, W));
    }
    const withItem = (item, i) => { const t = Core.clone(team); t[i].item = item; return t; };

    const rows = [], ranked = {};
    for (const p of plan) {
      const i = p.i, set = team[i], name = set.species;
      const must = [Core.speciesId(set)];
      const slotBase = seedBase + i * 2000000;
      // 1. screen every candidate in quick games
      const cand = p.c.items.concat(p.c.stones);
      const screen = await play(cand.map(it => ({ key: it, team: withItem(it, i) })), b.sg, slotBase, must, 's' + i, `Screening items for ${name}`);
      const scr = {}; cand.forEach((it, k) => { scr[it] = screen[k].wr; });
      const byScreen = (arr) => arr.slice().sort((x, y) => scr[y] - scr[x]);
      ranked[i] = byScreen(p.c.items);
      // 2. confirm: the current set and the best alternatives, on fresh games
      const baseIsMega = !!Core.megaOf(set);
      let altItems;
      if (baseIsMega) altItems = byScreen(cand).slice(0, 2);
      else altItems = [byScreen(p.c.stones)[0], byScreen(p.c.items)[0]].filter(Boolean);
      const arms = [{ key: set.item || '', team: Core.clone(team) }].concat(altItems.map(it => ({ key: it, team: withItem(it, i) })));
      const conf = await play(arms, b.cg, slotBase + 1000000, must, 'c' + i, `Comparing items for ${name}`);
      const alts = altItems.map((it, k) => ({ item: it, label: nameOf(set, it), mega: (Core.specInfo(set.species).mg || []).some(m => m.stone === it), screen: scr[it], wr: conf[k + 1].wr, se: conf[k + 1].se, n: conf[k + 1].n, cmp: compare(conf[k + 1], conf[0]) }));
      const j = judge(set, conf[0], alts);
      rows.push({
        slot: i, species: set.species, current: set.item || '', currentLabel: nameOf(set, set.item), holdsStone: baseIsMega,
        base: { wr: conf[0].wr, se: conf[0].se, n: conf[0].n },
        alts: alts.map(a => ({ item: a.item, label: a.label, mega: a.mega, screen: a.screen, wr: a.wr, se: a.se, n: a.n, diff: a.cmp.diff, lo: a.cmp.lo, hi: a.cmp.hi, z: a.cmp.z })),
        tried: byScreen(cand).map(it => ({ item: it, screen: scr[it] })),
        verdict: j.verdict, headline: j.headline, bestItem: j.best,
      });
    }

    // 3. whole team: every Mega holder gets its best non-Mega item, the team plays as it normally would
    let teamResult = null;
    if (wantTeamRow && holderPlan.length) {
      const free = Core.clone(team); const taken = new Set(free.map(s => s.item).filter(Boolean)); const changed = [];
      holderPlan.forEach(p => {
        const pick = (ranked[p.i] || []).find(it => !taken.has(it) && viable(free, p.i, it));
        if (pick) { taken.delete(free[p.i].item); taken.add(pick); free[p.i].item = pick; changed.push({ slot: p.i, species: free[p.i].species, item: pick }); }
      });
      if (changed.length && !Core.validate(free).length) {
        const both = await play([{ key: 'team', team: Core.clone(team) }, { key: 'free', team: free }], b.cg, seedBase + 15000000, null, 't', 'Comparing the team with and without its Megas');
        const cmp = compare(both[1], both[0]); const Z = 1.96;
        let verdict, headline;
        if (cmp.diff - Z * cmp.se > 0) { verdict = 'free-better'; headline = `Without any Mega the team is ahead: ${pts(cmp.diff)} points (95% range ${pts(cmp.lo)} to ${pts(cmp.hi)}). The Megas are costing wins on this team.`; }
        else if (cmp.diff + Z * cmp.se < 0) { verdict = 'mega-better'; headline = `The Megas help: the team is ${pts(-cmp.diff)} points better with them (95% range ${pts(-cmp.hi)} to ${pts(-cmp.lo)}).`; }
        else { verdict = 'unclear'; headline = `No clear gap between the team with and without its Megas: ${pts(cmp.diff)} points for the Mega-free version (95% range ${pts(cmp.lo)} to ${pts(cmp.hi)}).`; }
        teamResult = { changed, base: { wr: both[0].wr, se: both[0].se, n: both[0].n }, free: { wr: both[1].wr, se: both[1].se, n: both[1].n }, diff: cmp.diff, lo: cmp.lo, hi: cmp.hi, z: cmp.z, verdict, headline };
      }
    }
    state.done = state.total; state.stage = 'Done'; report();
    return { v: 1, at: Date.now(), seconds: (Date.now() - state.t0) / 1000, budget: BUDGETS[opts.budget] ? opts.budget : 'standard', games: state.total, fieldSize: F, rows, team: teamResult };
  }

  // combine a new run into the saved result of the same team (the slots just checked replace the old rows)
  function merge(prev, res, sig) {
    const keep = prev && prev.sig === sig ? prev : { rows: [], team: null, games: 0 };
    const rows = (keep.rows || []).filter(r => !res.rows.some(x => x.slot === r.slot)).concat(res.rows).sort((a, b) => a.slot - b.slot);
    return { v: 1, sig, at: res.at, budget: res.budget, games: (keep.games || 0) + res.games, fieldSize: res.fieldSize, rows, team: res.team || keep.team || null };
  }

  // rough size of a run for the button labels (the real count is exact once the items are chosen)
  function estimateGames(budget, nSlots, fieldSize, teamRow) {
    const b = BUDGETS[budget] || BUDGETS.standard; const F = fieldSize || 25;
    return nSlots * ((MAX_ITEMS + 1) * F * b.sg + 3 * F * b.cg) + (teamRow ? 2 * F * b.cg : 0);
  }

  globalThis.MegaCheck = { BUDGETS, run, merge, candidates, estimateGames, nameOf, summarize, compare, pts, pct1 };
})();
