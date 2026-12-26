// Core team logic: import/export, legality, type analysis, pick plan, matchup rationale.
// Pure functions; needs PSEngine (engine.js) loaded. Shared by the page and the Node tests.
(function () {
  'use strict';
  const FMT = 'gen9championsvgc2026regmd';
  const STATS = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];
  const STAT_LABEL = { hp: 'HP', atk: 'Atk', def: 'Def', spa: 'SpA', spd: 'SpD', spe: 'Spe' };
  const toId = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const clone = (x) => JSON.parse(JSON.stringify(x));
  let _dex = null, _val = null;
  const dex = () => _dex || (_dex = PSEngine.Dex.forFormat(PSEngine.Dex.formats.get(FMT)));
  const validator = () => _val || (_val = PSEngine.TeamValidator.get(FMT));

  // ---- team text ----
  function exportSet(s) {
    const ev = STATS.filter(k => s.evs && s.evs[k]).map(k => `${s.evs[k]} ${STAT_LABEL[k]}`).join(' / ');
    const nick = s.name && s.name !== s.species ? `${s.name} (${s.species})` : s.species;
    return `${nick}${s.item ? ' @ ' + s.item : ''}\nAbility: ${s.ability}\nLevel: ${s.level || 50}\n${ev ? 'EVs: ' + ev + '\n' : ''}${s.nature ? s.nature + ' Nature\n' : ''}${(s.moves || []).map(m => '- ' + m).join('\n')}`;
  }
  const exportTeam = (sets) => sets.map(exportSet).join('\n\n');
  function importTeam(text) {
    const sets = PSEngine.Teams.import(String(text || '').trim()) || [];
    return sets.map(s => {
      const o = { name: '', species: s.species, item: s.item || '', ability: s.ability || '', nature: s.nature || 'Hardy', gender: '', level: 50, moves: (s.moves || []).slice(0, 4), evs: Object.assign({ hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, s.evs || {}), ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 } };
      return o;
    });
  }
  // species added or changed by a database patch: the engine's own validator does not know them, so its complaints about them are dropped
  const PATCHED = new Set();
  function setPatched(names) { PATCHED.clear(); (names || []).forEach(n => PATCHED.add(n)); }
  // true when `text` names the species `name` as a whole name (so "Ursaluna" does not also match "Ursaluna-Bloodmoon")
  function mentionsSpecies(text, name) {
    const isNamePart = (c) => !!c && /[A-Za-z0-9-]/.test(c);
    for (let from = 0; ;) {
      const i = text.indexOf(name, from); if (i < 0) return false;
      if (!isNamePart(text[i - 1]) && !isNamePart(text[i + name.length])) return true;
      from = i + 1;
    }
  }
  function validate(sets) {
    if (!sets || !sets.length) return ['The team is empty.'];
    try {
      let out = validator().validateTeam(clone(sets)) || [];
      if (PATCHED.size) out = out.filter(p => ![...PATCHED].some(n => mentionsSpecies(p, n)));
      return out;
    } catch (e) { return ['Could not validate: ' + (e && e.message || e)]; }
  }
  const spTotal = (s) => STATS.reduce((t, k) => t + ((s.evs && s.evs[k]) || 0), 0);

  // ---- species helpers ----
  let LEGAL = null, SPEC = null;
  function setLegal(legal) { LEGAL = legal; SPEC = new Map(legal.species.map(s => [s.n, s])); }
  const specInfo = (name) => SPEC && SPEC.get(name);
  const megaOf = (set) => {
    const sp = specInfo(set.species); if (!sp) return null;
    return sp.mg.find(m => m.stone === set.item) || null;
  };
  // effective battle types/abilities for a set (Mega form when it holds its stone)
  function battleForm(set, useMega) {
    const sp = specInfo(set.species) || dexSpecies(set.species);
    const mg = useMega === false ? null : megaOf(set);
    if (mg) return { name: mg.forme, types: mg.types, ability: mg.abilities[0], mega: true };
    return { name: sp.n || sp.name, types: sp.t || sp.types, ability: set.ability, mega: false };
  }
  function dexSpecies(name) { const s = dex().species.get(name); return { name: s.name, types: s.types }; }

  // ---- type chart ----
  const TYPES = ['Normal', 'Fire', 'Water', 'Electric', 'Grass', 'Ice', 'Fighting', 'Poison', 'Ground', 'Flying', 'Psychic', 'Bug', 'Rock', 'Ghost', 'Dragon', 'Dark', 'Steel', 'Fairy'];
  // abilities that change how an attacking type lands (multiplier on that type), common in doubles
  const ABILITY_TYPE = {
    levitate: { Ground: 0 }, flashfire: { Fire: 0 }, wellbakedbody: { Fire: 0 }, waterabsorb: { Water: 0 }, stormdrain: { Water: 0 }, dryskin: { Water: 0, Fire: 1.25 },
    voltabsorb: { Electric: 0 }, lightningrod: { Electric: 0 }, motordrive: { Electric: 0 }, sapsipper: { Grass: 0 }, eartheater: { Ground: 0 },
    thickfat: { Fire: 0.5, Ice: 0.5 }, heatproof: { Fire: 0.5 }, waterbubble: { Fire: 0.5 }, fluffy: { Fire: 2 }, purifyingsalt: { Ghost: 0.5 },
    windrider: {}, 'wonderguard': {},
  };
  const ITEM_TYPE = { airballoon: { Ground: 0 } };
  function typeMult(defTypes, atkType, ability, item) {
    const d = dex();
    let m = 1;
    for (const t of defTypes) {
      const code = d.types.get(t).damageTaken[atkType];
      m *= code === 1 ? 2 : code === 2 ? 0.5 : code === 3 ? 0 : 1;
    }
    const ab = ABILITY_TYPE[toId(ability)]; if (ab && ab[atkType] !== undefined) m = ab[atkType] === 0 ? 0 : m * ab[atkType];
    const it = ITEM_TYPE[toId(item)]; if (it && it[atkType] !== undefined && m > 0) m = 0;
    return m;
  }
  function defenseTable(sets, useMega) {
    return sets.map(s => {
      const f = battleForm(s, useMega);
      return { species: s.species, form: f.name, mega: f.mega, types: f.types, ability: f.ability, row: TYPES.map(t => typeMult(f.types, t, f.ability, f.mega ? '' : s.item)) };
    });
  }
  // offense: best multiplier any damaging move of the team has against each defending type (single typed defender)
  function moveTypes(set) {
    const out = [];
    for (const mn of set.moves || []) {
      const m = dex().moves.get(mn);
      if (!m.exists || m.category === 'Status') continue;
      let t = m.type;
      const f = battleForm(set);
      const ab = toId(f.ability);
      if (t === 'Normal') { const conv = { aerilate: 'Flying', pixilate: 'Fairy', refrigerate: 'Ice', galvanize: 'Electric', dragonize: 'Dragon' }[ab]; if (conv) t = conv; }
      out.push({ move: m.name, type: t, bp: m.basePower, spread: m.target === 'allAdjacentFoes' });
    }
    return out;
  }
  function offenseTable(sets) {
    const rows = sets.map(s => ({ species: s.species, moves: moveTypes(s) }));
    const table = TYPES.map(def => {
      let best = 0, count = 0; const by = [];
      rows.forEach(r => {
        let b = 0;
        for (const m of r.moves) { const mult = typeMult([def], m.type, '', ''); if (mult > b) b = mult; }
        by.push(b);
        if (b >= 2) count++;
        if (b > best) best = b;
      });
      return { type: def, best, count, by };
    });
    return { rows, table };
  }
  function typeAnalysis(sets, meta) {
    const def = defenseTable(sets, true);
    const summary = TYPES.map((t, i) => {
      let weak = 0, resist = 0, immune = 0, sum = 0;
      def.forEach(r => { const m = r.row[i]; if (m >= 2) weak++; else if (m === 0) immune++; else if (m < 1) resist++; sum += m; });
      return { type: t, weak, resist, immune, avg: sum / def.length };
    });
    const off = offenseTable(sets);
    const gaps = off.table.filter(x => x.count === 0).map(x => x.type);
    const shared = summary.filter(s => s.weak >= 3 && s.resist + s.immune <= 1).map(s => s.type);
    let exposure = null;
    if (meta && meta.teams) exposure = metaExposure(def, meta);
    return { def, summary, off, gaps, shared, exposure };
  }
  // how often the real field attacks with each type (weighted by team usage), and how this team takes it
  function metaExposure(def, meta) {
    const freq = {}; let tot = 0;
    const wsum = meta.teams.reduce((a, t) => a + Math.pow(t.uses, 0.75), 0);
    for (const t of meta.teams) {
      const w = Math.pow(t.uses, 0.75) / wsum;
      const seen = new Set();
      for (const s of t.team) for (const m of moveTypes(s)) { if (m.bp >= 40 || m.bp === 0) seen.add(m.type); }
      // a team "has" a type if any mon carries a damaging move of it; weight each type by how many mons carry one
      const cnt = {};
      for (const s of t.team) { const ty = new Set(moveTypes(s).filter(m => m.bp >= 40).map(m => m.type)); ty.forEach(x => { cnt[x] = (cnt[x] || 0) + 1; }); }
      for (const x in cnt) { freq[x] = (freq[x] || 0) + w * cnt[x]; tot += w * cnt[x]; }
    }
    const rows = TYPES.map((t, i) => {
      const avg = def.reduce((a, r) => a + r.row[i], 0) / def.length;
      const worst = def.filter(r => r.row[i] >= 2).map(r => r.species);
      return { type: t, share: tot ? (freq[t] || 0) / tot : 0, avg, worst };
    }).sort((a, b) => b.share - a.share);
    // exposure score: share-weighted average damage multiplier (1.0 = neutral; lower is better)
    const score = rows.reduce((a, r) => a + r.share * r.avg, 0);
    return { rows, score };
  }

  // ---- picks & plan ----
  function combos4(n) {
    const out = [];
    for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) for (let c = b + 1; c < n; c++) for (let d = c + 1; d < n; d++) out.push([a, b, c, d]);
    return out;
  }
  const speciesId = (s) => dex().species.get(s.species).id;
  const winrate = (r) => (r.a + 0.5 * r.t) / Math.max(1, r.n);
  const shrink = (r) => (r.a + 0.5 * r.t + 1) / (r.n + 2);

  // V[p][j] = shrunk win rate of pick p against field team j; W[j] = weights summing to 1.
  // star: team index of the star Pokémon or -1; share: minimum star share (0..1).
  function planFromMatrix(V, W, picks, star, share) {
    const J = W.length;
    const hasStar = (p) => star >= 0 && picks[p].includes(star);
    const rows = [];
    let baseShare = 0, value = 0;
    for (let j = 0; j < J; j++) {
      let best = 0, bestStar = -1, second = -1;
      for (let p = 0; p < picks.length; p++) { if (V[p][j] == null) continue; if (V[best][j] == null || V[p][j] > V[best][j]) best = p; }
      const order = picks.map((_, p) => p).filter(p => V[p][j] != null).sort((a, b) => V[b][j] - V[a][j]);
      best = order[0]; second = order[1] != null ? order[1] : -1;
      for (const p of order) if (hasStar(p)) { bestStar = p; break; }
      rows.push({ j, best, second, bestStar, mix: 0, cost: bestStar >= 0 ? V[best][j] - V[bestStar][j] : Infinity });
      if (hasStar(best)) baseShare += W[j];
      value += W[j] * V[best][j];
    }
    let achieved = baseShare;
    if (star >= 0 && baseShare < share) {
      // fractional knapsack: flip the opponents where bringing the star is cheapest per unit of share
      const cand = rows.filter(r => !hasStar(r.best) && r.bestStar >= 0).sort((a, b) => a.cost - b.cost);
      for (const r of cand) {
        if (achieved >= share - 1e-12) break;
        const need = share - achieved;
        const frac = Math.min(1, need / W[r.j]);
        r.mix = frac; achieved += frac * W[r.j];
        value -= frac * W[r.j] * r.cost;
      }
    }
    return { rows, value, starShare: achieved, feasible: star < 0 || achieved >= share - 1e-9 };
  }

  // Per-mon average marginal contribution across the matrix (does the team do better when this mon is brought?)
  function marginals(V, W, picks, n) {
    const out = [];
    for (let m = 0; m < n; m++) {
      let inV = 0, inW = 0, outV = 0, outW = 0;
      picks.forEach((p, pi) => { const has = p.includes(m); for (let j = 0; j < W.length; j++) { if (V[pi][j] == null) continue; if (has) { inV += W[j] * V[pi][j]; inW += W[j]; } else { outV += W[j] * V[pi][j]; outW += W[j]; } } });
      out.push(inW && outW ? inV / inW - outV / outW : 0);
    }
    return out;
  }


  // ---- generic sets and off-meta teams ----
  function mulberryC(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  // A reasonable default set for any legal species: the meta-library set if there is one, else best STAB moves plus Protect.
  function autoSet(name, library) {
    for (const k of Object.keys(library || {})) { const s = library[k]; if (s.species === name) return clone(s); }
    const sp = specInfo(name); if (!sp) return null;
    const phys = sp.b[1] >= sp.b[3]; const off = phys ? 'atk' : 'spa';
    const moves = sp.m.map(m => [m, dex().moves.get(m)]).filter(x => x[1].exists && x[1].category !== 'Status').map(x => [x[0], x[1].basePower * (sp.t.includes(x[1].type) ? 1.5 : 1)]).sort((a, b) => b[1] - a[1]).slice(0, 3).map(x => x[0]);
    if (sp.m.includes('Protect')) moves.push('Protect'); else moves.push(sp.m.find(m => !moves.includes(m)) || moves[0]);
    return { name: '', species: name, item: '', ability: sp.a[0], nature: phys ? 'Jolly' : 'Timid', gender: '', level: 50, moves: moves.slice(0, 4), evs: { hp: 2, atk: 0, def: 0, spa: 0, spd: 0, spe: 32, [off]: 32 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 } };
  }
  // n random legal six-Pokémon teams that avoid the usual meta core: mostly random legal species with generic sets.
  function offMetaField(n, seed, library, usage) {
    const rng = mulberryC(seed || 9001); const out = [];
    const topList = Array.isArray(usage) ? usage : Object.entries(usage || {}).sort((a, b) => b[1] - a[1]);
    const top = new Set(topList.slice(0, 12).map(u => u[0]));
    const pool = LEGAL.species.filter(s => !top.has(s.n) && s.m.length > 6);
    const items = LEGAL.items.filter(i => !i.mega).map(i => i.n);
    let guard = 0;
    while (out.length < n && guard++ < n * 40) {
      const names = new Set(); const chosen = [];
      while (chosen.length < 6) { const s = pool[Math.floor(rng() * pool.length)]; const base = dex().species.get(s.n).baseSpecies; if (names.has(base)) continue; names.add(base); chosen.push(s.n); }
      const used = new Set(); const team = [];
      for (const nm of chosen) {
        const set = autoSet(nm, null); if (!set) continue;
        for (let t = 0; t < 12; t++) { const it = items[Math.floor(rng() * items.length)]; if (!used.has(it)) { set.item = it; used.add(it); break; } }
        team.push(set);
      }
      if (team.length === 6 && !validate(team).length) out.push({ uses: 1, names: team.map(s => s.species), team });
    }
    return out;
  }


  // fill an empty item or empty move slots from what the meta runs, so a team is complete before it is tested
  function fillBlanks(sets, meta) {
    const out = clone(sets); const changes = []; const L = LEGAL; if (!L) return { sets: out, changes };
    const legalItems = new Set(L.items.map(i => i.n)); const megaItems = new Set(L.items.filter(i => i.mega).map(i => i.n));
    const parse = (arr) => (arr || []).map(x => { const m = String(x).match(/^(.*?)\s+\d+(?:\.\d+)?%?$/); return (m ? m[1] : String(x)).trim(); }).filter(Boolean);
    const stat = (sp, key) => { const ss = (meta && meta.setStats) || {}; const r = []; Object.keys(ss).filter(k => k === sp || k.indexOf(sp + '-Mega') === 0).forEach(k => parse(ss[k][key]).forEach(v => { if (r.indexOf(v) < 0) r.push(v); })); return r; };
    const libOf = (sp) => { const lib = (meta && meta.library) || {}; const k = Object.keys(lib).find(x => lib[x].species === sp); return k ? lib[k] : null; };
    out.forEach((s, i) => {
      const info = SPEC && SPEC.get(s.species); if (!info) return;
      const lib = libOf(s.species);
      if (!s.item) {
        const taken = new Set(out.filter((_, q) => q !== i).map(x => x.item).filter(Boolean)); const own = new Set(info.mg.map(m => m.stone));
        const cand = stat(s.species, 'items').concat(lib && lib.item ? [lib.item] : [], ['Sitrus Berry', 'Leftovers', 'Lum Berry', 'Focus Sash']);
        const pick = cand.find(it => it && legalItems.has(it) && !taken.has(it) && (!megaItems.has(it) || own.has(it)));
        if (pick) { s.item = pick; changes.push(`${s.species} got ${pick}`); }
      }
      const mv = [0, 1, 2, 3].map(k => (s.moves && s.moves[k]) || '');
      if (mv.some(m => !m)) {
        const legal = new Set(info.m); const D = dex();
        // with no meta data for this Pokémon, rank by usefulness: accurate same-type attacks first, nothing that needs a recharge or drops its own stats
        const worth = (m) => {
          try {
            const x = D.moves.get(m); if (x.category === 'Status' || !x.basePower) return 0;
            if (x.flags && (x.flags.recharge || x.flags.charge)) return 0; if (x.selfdestruct || x.mindBlownRecoil || (x.self && x.self.boosts)) return 0;
            const acc = x.accuracy === true ? 1 : (x.accuracy || 100) / 100; if (acc < 0.85) return 0;
            return x.basePower * acc * ((info.t || []).includes(x.type) ? 1.5 : 1) * (x.target === 'allAdjacentFoes' || x.target === 'allAdjacent' ? 1.1 : 1);
          } catch (e) { return 0; }
        };
        const pool = stat(s.species, 'moves').concat(lib && lib.moves ? lib.moves : [], ['Protect'], info.m.slice().filter(m => worth(m) > 0).sort((a, b) => worth(b) - worth(a)));
        const added = [];
        for (let k = 0; k < 4; k++) if (!mv[k]) { const pick = pool.find(m => legal.has(m) && !mv.includes(m)); if (pick) { mv[k] = pick; added.push(pick); } }
        if (added.length) { s.moves = mv.filter(Boolean); changes.push(`${s.species} got ${added.join(', ')}`); }
      }
    });
    return { sets: out, changes };
  }

  globalThis.Core = {
    FMT, STATS, STAT_LABEL, TYPES, toId, clone, dex, exportSet, exportTeam, importTeam, validate, spTotal,
    setLegal, specInfo, megaOf, battleForm, typeMult, defenseTable, offenseTable, typeAnalysis, moveTypes, metaExposure,
    combos4, speciesId, winrate, shrink, planFromMatrix, marginals, autoSet, offMetaField, setPatched, fillBlanks,
    get LEGAL() { return LEGAL; },
  };
})();
