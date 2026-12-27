// Exhaustive sweep: every legal Pokémon in every slot you are willing to change, every legal item, every ability of each Pokémon,
// each judged by games against the field. A few thousand options cannot all be played for long, so the work is staged:
// every option gets a short look, the better-looking ones get more games, and only a handful reach a fresh, full-field test.
// A change is kept only if it passes that last test on games nothing was picked on, with a stricter bar than Evolve uses
// (many options were tried, so a lucky one is likely). Runs on the headless runner (GitHub Actions); it is not loaded by the page.
// cfg.sweepKinds picks what is tried: 'mon' (swap the Pokémon), 'item', 'ability' (the default three), and also 'move' (every legal move in every
// move slot) and 'spread' (nature and Stat Point spreads). The set-library job uses item, ability, move and spread on one Pokémon.
(function () {
  'use strict';
  const KO_SHRINK = 50;   // posterior-mean shrinkage: a candidate's average gain is divided by (slots + 50), so a lucky short look does not outrank a longer one
  const E1_GAMES = 24, E2_GAMES = 96, E1_Z = 2.33, E2_Z = 2.0, MIN_GAIN = 0.02;
  // scale = how many games each stage gets relative to the standard plan; rounds = the most rounds one run may take
  const DEPTHS = {
    tiny:     { scale: 0.25, rounds: 1, e1: 4, e2: 8, val: 4 },
    quick:    { scale: 0.5,  rounds: 1, e1: E1_GAMES, e2: E2_GAMES, val: 16 },
    standard: { scale: 1,    rounds: 3, e1: E1_GAMES, e2: E2_GAMES, val: 24 },
    thorough: { scale: 1.5,  rounds: 6, e1: E1_GAMES, e2: E2_GAMES, val: 24 },
  };
  const parseStat = (arr) => (arr || []).map(x => String(x).replace(/\s+\d+(\.\d+)?%?$/, '')).filter(Boolean);
  const GENERIC_ITEMS = ['Sitrus Berry', 'Leftovers', 'Life Orb', 'Focus Sash', 'Assault Vest', 'Choice Scarf', 'Choice Band', 'Choice Specs', 'Lum Berry', 'Mental Herb', 'Rocky Helmet', 'Wide Lens', 'Expert Belt', 'Weakness Policy', 'Safety Goggles', 'Covert Cloak', 'Clear Amulet', 'Booster Energy'];
  const SUPPORT_MOVES = ['Protect', 'Fake Out', 'Follow Me', 'Rage Powder', 'Tailwind', 'Helping Hand', 'Icy Wind', 'Snarl', 'Parting Shot', 'Wide Guard', 'Quick Guard', 'Trick Room', 'Taunt', 'Encore', 'Haze', 'Will-O-Wisp', 'Thunder Wave', 'Spore', 'Light Screen', 'Reflect', 'Aurora Veil', 'U-turn', 'Volt Switch', 'Flip Turn', 'Spikes', 'Toxic', 'Sunny Day', 'Rain Dance', 'Sandstorm', 'Snowscape', 'Electric Terrain', 'Psychic Terrain', 'Grassy Terrain', 'Misty Terrain', 'Coaching', 'Decorate', 'Life Dew', 'Pollen Puff', 'Heal Pulse', 'Recover', 'Roost'];
  function mulberry(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  const sig = (team) => team.map(s => [s.species, s.item, s.ability, s.nature, Core.STATS.map(k => s.evs[k] || 0).join('.'), s.moves.slice().sort().join(',')].join('/')).join('#');

  function statsFor(meta, species, key) {
    const ss = (meta && meta.setStats) || {}; const out = [];
    Object.keys(ss).filter(k => k === species || k.indexOf(species + '-Mega') === 0).forEach(k => parseStat(ss[k] && ss[k][key]).forEach(v => { if (out.indexOf(v) < 0) out.push(v); }));
    return out;
  }
  function megaCount(sets) {
    let n = 0; const dex = Core.dex();
    for (const s of sets || []) { if (!s || !s.item) continue; const it = dex.items.get(s.item); if (it && it.exists && it.megaStone) n++; }
    return n;
  }
  function maxMegas() { const c = globalThis.EvolveConfig && globalThis.EvolveConfig.DEFAULT_CONFIG; return c && typeof c.maxMegaStones === 'number' ? c.maxMegaStones : 3; }
  // same rule Evolve uses: a change may not add a set flaw, and may not pile up Mega Stones
  function guardOk(base, cand, slot, kind) {
    if (globalThis.SetGuard && cand[slot]) {
      const next = SetGuard.validateSet(cand[slot]).issues.length;
      if (kind === 'mon') { if (next > 0) return false; }
      else { const prev = base[slot] ? SetGuard.validateSet(base[slot]).issues.length : 0; if (next > 0 && next >= prev) return false; }
    }
    if (kind === 'item' || kind === 'mon') { const nm = megaCount(cand); if (nm > maxMegas() && nm > megaCount(base)) return false; }
    return true;
  }

  // every one-change option for the team: [{kind, desc, team, slot, tier}]. tier 1 = a likely option (gets a longer first look).
  function enumerate(team, cfg, meta, width, tried) {
    const out = []; const L = Core.LEGAL; const dex = Core.dex();
    const kinds = new Set(cfg.sweepKinds || ['mon', 'item', 'ability']);
    const itemNames = L.items.map(i => i.n); const megaFlag = new Set(L.items.filter(i => i.mega).map(i => i.n));
    const add = (o) => { const s = sig(o.team); if (tried.has(s)) return; o.sig = s; out.push(o); };
    team.forEach((s, i) => {
      const sp = Core.specInfo(s.species); if (!sp) return;
      const lock = cfg.lock && cfg.lock[i] || {}, allow = cfg.allow && cfg.allow[i] || {};
      // 1. every legal Pokémon in this slot, each with the set Fill builds for it (top-team set when there is one)
      if (kinds.has('mon') && cfg.allowSwap !== false && !(cfg.keep && cfg.keep[i]) && globalThis.Fill) {
        let sugg = []; try { sugg = Fill.suggest(team, meta, { n: 1e6, pool: 'any', slot: i }); } catch (e) { sugg = []; }
        const baseOfCur = dex.species.get(s.species).baseSpecies;
        let rank = 0; const seenSp = new Set();
        for (const c of sugg) {
          if (dex.species.get(c.species).baseSpecies === baseOfCur || seenSp.has(c.species)) continue; seenSp.add(c.species);
          rank++; if (width && rank > width) break;
          const t = Core.clone(team); t[i] = Core.clone(c.set);
          if (Core.validate(Core.clone(t)).length || !guardOk(team, t, i, 'mon')) continue;
          add({ kind: 'mon', desc: `Swap ${s.species} → ${c.species}`, team: t, slot: i, tier: rank <= 40 ? 1 : 2 });
        }
      }
      // 2. every legal item (Item Clause respected; Mega Stones only for the Pokémon they belong to)
      if (kinds.has('item') && !lock.item && allow.item !== false) {
        const used = new Set(team.filter((_, q) => q !== i).map(x => x.item));
        const own = new Set(sp.mg.map(m => m.stone));
        const likely = new Set([...statsFor(meta, s.species, 'items'), ...GENERIC_ITEMS, ...own]);
        const ordered = itemNames.filter(n => likely.has(n)).concat(itemNames.filter(n => !likely.has(n)));
        let k = 0;
        for (const it of ordered) {
          if (!it || it === s.item || used.has(it)) continue;
          if (megaFlag.has(it) && !own.has(it)) continue;
          k++; if (width && k > width) break;
          const t = Core.clone(team); t[i].item = it;
          if (Core.validate(Core.clone(t)).length || !guardOk(team, t, i, 'item')) continue;
          add({ kind: 'item', desc: `${s.species}: ${s.item || 'no item'} → ${it}`, team: t, slot: i, tier: likely.has(it) ? 1 : 2 });
        }
      }
      // 3. every ability this Pokémon can have
      if (kinds.has('ability') && !lock.ability && allow.ability !== false) {
        for (const ab of sp.a) {
          if (ab === s.ability) continue;
          const t = Core.clone(team); t[i].ability = ab;
          if (Core.validate(Core.clone(t)).length || !guardOk(team, t, i, 'ability')) continue;
          add({ kind: 'ability', desc: `${s.species}: ability → ${ab}`, team: t, slot: i, tier: 1 });
        }
      }
      // 4. every legal move in every move slot that is not locked (tier 1: a move top teams use, a team-support move, or a strong attack)
      if (kinds.has('move') && allow.moves !== false) {
        const likelyMv = new Set([...statsFor(meta, s.species, 'moves'), ...SUPPORT_MOVES]);
        for (let k = 0; k < s.moves.length; k++) {
          if (lock.moves && lock.moves[k]) continue;
          for (const mv of sp.m) {
            if (s.moves.includes(mv)) continue;
            const info = dex.moves.get(mv); if (!info || !info.exists) continue;
            const t = Core.clone(team); t[i].moves[k] = mv;
            if (Core.validate(Core.clone(t)).length || !guardOk(team, t, i, 'move')) continue;
            add({ kind: 'move', desc: `${s.species}: ${s.moves[k]} → ${mv}`, team: t, slot: i, tier: likelyMv.has(mv) || (info.category !== 'Status' && info.basePower >= 70) ? 1 : 2 });
          }
        }
      }
      // 5. spreads: the Evolve presets, two Trick Room presets, and moving 8 or 16 Stat Points from one stat to another
      if (kinds.has('spread') && !lock.sp && !lock.nature && allow.spread !== false) {
        const seenSp = new Set(); const push = (label, nature, evs, tier) => {
          const key = nature + '/' + Core.STATS.map(q => evs[q] || 0).join('.'); if (seenSp.has(key)) return; seenSp.add(key);
          if (nature === s.nature && Core.STATS.every(q => (s.evs[q] || 0) === (evs[q] || 0))) return;
          const t = Core.clone(team); t[i].nature = nature; t[i].evs = Object.assign({}, evs);
          if (Core.validate(Core.clone(t)).length || !guardOk(team, t, i, 'spread')) return;
          add({ kind: 'spread', desc: `${s.species}: spread → ${label}`, team: t, slot: i, tier });
        };
        const label = (n, e) => `${Core.STATS.filter(q => e[q]).map(q => e[q] + ' ' + Core.STAT_LABEL[q]).join('/')} (${n})`;
        const phys = sp.b[1] >= sp.b[3]; const off = phys ? 'atk' : 'spa'; const defn = phys ? 'def' : 'spd';
        const zero = { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };
        const pre = globalThis.Evolve && Evolve.presets ? Evolve.presets(sp) : [];
        pre.forEach(p => push(label(p.nature, p.evs), p.nature, p.evs, 1));
        push(label(phys ? 'Brave' : 'Quiet', Object.assign({}, zero, { hp: 32, [off]: 32, [defn]: 2 })), phys ? 'Brave' : 'Quiet', Object.assign({}, zero, { hp: 32, [off]: 32, [defn]: 2 }), 1);
        push(label(phys ? 'Brave' : 'Quiet', Object.assign({}, zero, { hp: 18, [off]: 32, [defn]: 16 })), phys ? 'Brave' : 'Quiet', Object.assign({}, zero, { hp: 18, [off]: 32, [defn]: 16 }), 2);
        for (const a of Core.STATS) for (const b of Core.STATS) {
          if (a === b) continue;
          for (const d of [8, 16]) {
            if ((s.evs[a] || 0) < d || (s.evs[b] || 0) + d > 32) continue;
            const e = Object.assign({}, zero, s.evs); e[a] = (s.evs[a] || 0) - d; e[b] = (s.evs[b] || 0) + d;
            push(label(s.nature, e), s.nature, e, 2);
          }
        }
      }
    });
    return out;
  }

  // win rate of each team on each (opponent, seed) slot: g games per slot, both seats
  async function playSlots(pool, teams, slots, field, g, starId, tag, onRes) {
    const jobs = [];
    teams.forEach((t, ti) => slots.forEach((sl, k) => jobs.push({ id: `${tag}|${ti}|${k}`, A: t, B: field[sl.j].team, n: g, seed: sl.seed, mustA: starId ? [starId] : null })));
    const res = await pool.run(jobs, onRes);
    if (pool.cache && pool.cache.clear) pool.cache.clear();
    return teams.map((_, ti) => slots.map((_, k) => Core.winrate(res[`${tag}|${ti}|${k}`])));
  }
  function pickSlots(W, m, rng, seedBase) {
    const tot = W.reduce((a, b) => a + b, 0); const out = [];
    for (let k = 0; k < m; k++) { let r = rng() * tot, j = 0; for (; j < W.length - 1; j++) { r -= W[j]; if (r <= 0) break; } out.push({ j, seed: seedBase + k * 211 + j }); }
    return out;
  }
  const wmean = (vals, W) => { let s = 0, ws = 0; vals.forEach((v, j) => { s += W[j] * v; ws += W[j]; }); return s / ws; };
  // incumbent against a candidate on the whole field, same seeds, g games per opponent
  async function fullField(pool, inc, cand, field, W, g, seed, starId, tag, onRes) {
    const slots = field.map((_, j) => ({ j, seed: seed + j * 1000 }));
    const r = await playSlots(pool, [inc, cand], slots, field, g, starId, tag, onRes);
    const diff = wmean(r[1].map((v, k) => v - r[0][k]), W);
    const sh = (p) => (p * g + 0.5) / (g + 1); let vv = 0;
    slots.forEach((sl, k) => { const pc = sh(r[1][k]), pi = sh(r[0][k]); vv += W[sl.j] * W[sl.j] * (pc * (1 - pc) + pi * (1 - pi)) / g; });
    const wsum = W.reduce((a, b) => a + b, 0); const se = Math.sqrt(vv) / wsum + 1e-9;
    return { diff, se, z: diff / se, games: g * field.length * 2, incWR: wmean(r[0], W), candWR: wmean(r[1], W) };
  }

  // cfg: {keep[], lock[], allow[], allowSwap, starIndex, budget, seed, sweepWidth}; ctx: {pool, field, meta, onProgress, onCheckpoint, msLeft}
  async function run(team0, cfg, ctx) {
    const { pool, field, meta } = ctx;
    const D0 = DEPTHS[cfg.budget] || DEPTHS.standard; const D = cfg.sweepRounds ? Object.assign({}, D0, { rounds: cfg.sweepRounds }) : D0; const scale = D.scale;
    const W = Evaluate.fieldWeights(field);
    const starId = cfg.starIndex != null && cfg.starIndex >= 0 ? Core.speciesId(team0[cfg.starIndex]) : null;
    const starSpecies = cfg.starIndex != null && cfg.starIndex >= 0 && team0[cfg.starIndex] ? [team0[cfg.starIndex].species] : [];
    const width = cfg.sweepWidth && cfg.sweepWidth > 0 ? cfg.sweepWidth : 0;
    const seedBase = cfg.seed || 77000; const rng = mulberry(seedBase);
    const z1 = cfg.sweepZ1 != null ? cfg.sweepZ1 : E1_Z, z2 = cfg.sweepZ2 != null ? cfg.sweepZ2 : E2_Z;   // overridable for tests only
    const S = (x, lo) => Math.max(lo == null ? 1 : lo, Math.round(x * scale));
    let inc = Core.clone(team0); const accepted = []; const tried = new Set([sig(team0)]); const triedLog = []; const rounds = [];
    let spent = 0, gen = 0; const t0 = Date.now(); pool.beginRun();
    const onRes = (r) => { spent += r.n; report('screen'); };
    let planned = 0, stageName = 'prepare';
    const report = (stage) => {
      stageName = stage || stageName;
      if (!ctx.onProgress) return;
      const gps = pool.lastGps();
      ctx.onProgress({ stage: stageName, gen, epochs: D.rounds, spent, totalGames: Math.max(planned, spent), gps, eta: null, elapsed: (Date.now() - t0) / 1000, accepted, tried: tried.size, incumbent: inc });
    };
    const field0 = field;
    let lastRoundMs = 0;

    while (gen < D.rounds) {
      const options = enumerate(inc, cfg, meta, width, tried);
      if (!options.length) break;
      const N = options.length;
      const roundGames = planGames(N, D, field0.length);
      planned = Math.round(spent + roundGames * (1 + 0.3 * (D.rounds - gen - 1)));   // later rounds only happen after a change is kept
      if (ctx.msLeft) {
        const gps = Math.max(4, pool.lastGps() || 8);
        const need = (lastRoundMs || roundGames / gps * 1000) * 1.1 + (D.val * field0.length * 2 / gps) * 1000 * 1.4 + 20000;
        if (ctx.msLeft() < need) { rounds.push({ round: gen + 1, options: N, skipped: 'not enough time left for a full round' }); break; }
      }
      gen++; const tr = Date.now(); const g0 = spent;
      const counts = { mon: 0, item: 0, ability: 0, move: 0, spread: 0 }; options.forEach(o => { counts[o.kind] = (counts[o.kind] || 0) + 1; });
      const info = { round: gen, options: N, counts, stages: [] };
      const st = options.map(o => ({ o, sum: 0, n: 0, tb: rng() * 1e-6 }));  // tb: random tie-break, so options that look identical are not ranked by their slot order
      const post = (x) => x.sum / (x.n + KO_SHRINK) + x.tb;
      // one stage: play `cs` (candidate records) and the incumbent on the same m fresh slots, add each candidate's gain to its record
      const stage = async (name, cs, m, g) => {
        if (!cs.length || m <= 0) return;
        report(name);
        const slots = pickSlots(W, m, rng, seedBase + gen * 1000003 + st.length * 7919 + info.stages.length * 104729);
        const teams = [inc].concat(cs.map(x => x.o.team));
        const r = await playSlots(pool, teams, slots, field, g, starId, `r${gen}${name}${info.stages.length}`, onRes);
        cs.forEach((x, ci) => { for (let k = 0; k < m; k++) { x.sum += r[ci + 1][k] - r[0][k]; x.n++; } });
        info.stages.push({ name, candidates: cs.length, slots: m, gamesEach: m * g });
      };
      const rank = (arr) => arr.slice().sort((a, b) => post(b) - post(a));
      // A: every option, a short look (the likely ones a longer one)
      await stage('A', st, S(2), 2);
      const likely = st.filter(x => x.o.tier === 1);
      await stage('A2', likely, S(4), 2);
      let live = rank(st).slice(0, Math.max(Math.min(N, 40), Math.ceil(N * 0.25)));
      // B, C, D: fewer options, more games, new opponents each time
      await stage('B', live, S(6), 2);
      live = rank(live).slice(0, Math.max(Math.min(live.length, 20), Math.ceil(live.length * 0.2)));
      await stage('C', live, S(10), 2);
      live = rank(live).slice(0, Math.min(live.length, 12));
      await stage('D', live, S(24), 2);
      live = rank(live);
      // finalists: the best option of each (slot, kind) group first, so three near-identical items do not crowd out everything else
      const finalists = []; const seenGroup = new Set();
      for (const x of live) { const gk = x.o.slot + '|' + x.o.kind; if (seenGroup.has(gk)) continue; seenGroup.add(gk); finalists.push(x); if (finalists.length >= 3) break; }
      for (const x of live) { if (finalists.length >= 3) break; if (!finalists.includes(x)) finalists.push(x); }
      info.top = live.slice(0, 10).map(x => ({ kind: x.o.kind, desc: x.o.desc, gain: x.sum / Math.max(1, x.n), looks: x.n }));
      // E: fresh games on the whole field, never used to pick anything
      const e1 = []; let taken = null;
      for (let fi = 0; fi < finalists.length; fi++) {
        report('final test');
        const fc = await fullField(pool, inc, finalists[fi].o.team, field, W, D.e1, seedBase + gen * 1000003 + 500000 + fi * 50000, starId, `r${gen}E1-${fi}`, onRes);
        e1.push({ f: finalists[fi], fc });
      }
      e1.sort((a, b) => b.fc.z - a.fc.z);
      for (const x of e1) {
        const rec = { kind: x.f.o.kind, desc: x.f.o.desc, diff: x.fc.diff, z: x.fc.z, games: x.fc.games };
        info.finalists = (info.finalists || []).concat([rec]);
        if (!taken && x.fc.diff >= MIN_GAIN && x.fc.z >= z1) { taken = { x, fc: x.fc, step: 'one test' }; rec.verdict = 'kept'; }
        else rec.verdict = 'not clear enough';
      }
      // a promising finalist that fell short gets one longer test on yet more fresh games
      if (!taken && e1.length && e1[0].fc.diff >= MIN_GAIN && e1[0].fc.z >= 1.0) {
        const x = e1[0]; report('longer test');
        const fc = await fullField(pool, inc, x.f.o.team, field, W, D.e2, seedBase + gen * 1000003 + 900000, starId, `r${gen}E2`, onRes);
        const rec = info.finalists.find(r => r.desc === x.f.o.desc); rec.longer = { diff: fc.diff, z: fc.z, games: fc.games };
        if (fc.diff >= MIN_GAIN && fc.z >= z2) { taken = { x, fc, step: 'longer test' }; rec.verdict = 'kept'; } else rec.verdict = 'not clear enough, even on the longer test';
      }
      for (const f of finalists) { tried.add(f.o.sig); triedLog.push({ desc: f.o.desc, kind: f.o.kind, round: gen }); }
      if (taken) {
        const f = taken.x.f;
        inc = Core.clone(f.o.team);
        accepted.push({ gen, phase: 'sweep', desc: f.o.desc, kind: f.o.kind, diff: taken.fc.diff, z: taken.fc.z, fresh: { games: taken.fc.games, diff: taken.fc.diff, z: taken.fc.z }, confirmDiff: f.sum / Math.max(1, f.n), wide: f.o.kind === 'mon' });
        tried.add(sig(inc));
      }
      info.accepted = taken ? taken.x.f.o.desc : null; info.games = spent - g0; info.seconds = Math.round((Date.now() - tr) / 1000);
      rounds.push(info); lastRoundMs = Date.now() - tr;
      if (ctx.onCheckpoint) ctx.onCheckpoint({ gen, inc, tried: triedLog.slice(-200), spent, accepted });
      report('round done');
      if (!taken) break;      // nothing cleared the bar: another round against the same team would test the same options again
    }
    // final validation: fresh seeds, original against the swept team, every opponent
    // (the set-library job skips this when nothing changed, and asks for a longer one when something did)
    let validation;
    if (cfg.sweepSkipIdleValidation && sig(inc) === sig(team0)) validation = { origWR: 0, evoWR: 0, diff: 0, se: 0, z: 0, gamesPerSide: 0, skipped: true };
    else {
      report('validate');
      const slots = field.map((_, j) => ({ j, seed: seedBase + 9000000 + j * 1000 }));
      const VG = cfg.sweepVal || D.val;
      const vr = await playSlots(pool, [team0, inc], slots, field, VG, starId, 'val', onRes);
      const a = vr[0], b = vr[1]; const diff = wmean(b.map((v, k) => v - a[k]), W);
      let v = 0; slots.forEach((sl, k) => { v += W[sl.j] * W[sl.j] * (a[k] * (1 - a[k]) + b[k] * (1 - b[k])) / VG; });
      const wsum = W.reduce((x, y) => x + y, 0); const se = Math.sqrt(v) / wsum;
      validation = { origWR: wmean(a, W), evoWR: wmean(b, W), diff, se, z: diff / (se || 1), gamesPerSide: field.length * VG };
    }
    return {
      evolved: inc, original: team0, changed: sig(inc) !== sig(team0), accepted, tried: triedLog.slice(-60), gens: gen, games: spent, seconds: (Date.now() - t0) / 1000,
      validation,
      finalSummary: null, starSpecies, promoteCheck: null, phaseLog: [], sweep: { rounds, width: width || 'all', depth: cfg.budget },
    };
  }

  // games one round plays, given how many options there are (the longer test is counted at half, as it only runs for a promising finalist)
  function planGames(N, D, fieldN) {
    const S = (x) => Math.max(1, Math.round(x * D.scale));
    const nLikely = Math.min(N, 260);
    const live1 = Math.max(Math.min(N, 40), Math.ceil(N * 0.25)), live2 = Math.max(Math.min(live1, 20), Math.ceil(live1 * 0.2)), live3 = Math.min(live2, 12);
    return Math.round(N * S(2) * 2 + nLikely * S(4) * 2 + live1 * S(6) * 2 + live2 * S(10) * 2 + live3 * S(24) * 2 + 3 * D.e1 * fieldN * 2 + 0.5 * D.e2 * fieldN * 2);
  }
  // rough size of the first round plus the final check, for the run's opening line
  function estimateGames(depth, fieldN, nOptions) {
    const D = DEPTHS[depth] || DEPTHS.standard;
    return planGames(nOptions || 1800, D, fieldN) + fieldN * D.val * 2;
  }

  globalThis.Sweep = { run, enumerate, estimateGames, DEPTHS, E1_Z, E2_Z, MIN_GAIN };
})();
