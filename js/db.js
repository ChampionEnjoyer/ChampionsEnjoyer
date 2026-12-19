// CHAMPIONS_DEX_DB: one version-stamped database built from the legal data, the meta snapshot and any patches the user added.
// It powers search, the inspector, role and speed-tier tags, and the patch console.
(function () {
  'use strict';
  const STATS = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const parseStat = (arr) => (arr || []).map(x => { const m = /^(.*?)\s+(\d+(?:\.\d+)?)%?$/.exec(String(x)); return m ? { n: m[1], p: +m[2] } : { n: String(x), p: 0 }; }).filter(x => x.n);
  const speedStat = (base, sp, mult) => Math.floor((base + 20 + (sp == null ? 32 : sp)) * (mult || 1));

  const TIERS = [{ k: 'ultra', label: 'Ultra-fast', min: 120 }, { k: 'fast', label: 'Fast', min: 100 }, { k: 'mid', label: 'Mid', min: 80 }, { k: 'slow', label: 'Slow', min: 55 }, { k: 'trick', label: 'Trick Room', min: 0 }];
  const speedTier = (b) => TIERS.find(t => b >= t.min);
  const usageTier = (u) => u >= 25 ? 'S' : u >= 10 ? 'A' : u >= 4 ? 'B' : u >= 1 ? 'C' : 'D';

  const MOVE_ROLES = { 'Tailwind': 'Tailwind', 'Trick Room': 'Trick Room', 'Fake Out': 'Fake Out', 'Follow Me': 'Redirection', 'Rage Powder': 'Redirection', 'Helping Hand': 'Support', 'Icy Wind': 'Speed control', 'Electroweb': 'Speed control', 'Snarl': 'Offense control', 'Wide Guard': 'Guard', 'Quick Guard': 'Guard', 'Parting Shot': 'Pivot', 'U-turn': 'Pivot', 'Volt Switch': 'Pivot', 'Flip Turn': 'Pivot', 'Spore': 'Status', 'Sleep Powder': 'Status', 'Thunder Wave': 'Status', 'Will-O-Wisp': 'Status', 'Taunt': 'Disruption', 'Encore': 'Disruption', 'Haze': 'Disruption', 'Light Screen': 'Screens', 'Reflect': 'Screens', 'Aurora Veil': 'Screens', 'Coaching': 'Support', 'Decorate': 'Support' };
  const ABILITY_ROLES = { 'Intimidate': 'Intimidate', 'Drizzle': 'Weather', 'Drought': 'Weather', 'Sand Stream': 'Weather', 'Snow Warning': 'Weather', 'Grassy Surge': 'Terrain', 'Electric Surge': 'Terrain', 'Psychic Surge': 'Terrain', 'Misty Surge': 'Terrain', 'Prankster': 'Prankster', 'Unburden': 'Speed boost', 'Protosynthesis': 'Booster', 'Quark Drive': 'Booster' };

  function rolesFor(sp, moves, abilities) {
    const r = new Set();
    moves.forEach(m => { if (MOVE_ROLES[m]) r.add(MOVE_ROLES[m]); });
    abilities.forEach(a => { if (ABILITY_ROLES[a]) r.add(ABILITY_ROLES[a]); });
    const [hp, atk, def, spa, spd, spe] = sp.b;
    r.add(atk >= spa + 10 ? 'Physical attacker' : spa >= atk + 10 ? 'Special attacker' : 'Mixed attacker');
    if (hp + def + spd >= 270) r.add('Bulky');
    if (spe >= 110) r.add('Fast attacker');
    return [...r];
  }

  // ---------- build ----------
  function build(legal, meta, patches) {
    const usage = meta.usage || {};
    const sets = meta.setStats || {};
    const lib = {}; Object.keys(meta.library || {}).forEach(k => { lib[meta.library[k].species] = meta.library[k]; });
    const itemUse = {}; // item -> [{n, p}]
    const moveUse = {}; // move -> [{n, p}]
    const moveNames = new Set();
    const abilityUsers = {}; // ability -> [{n, u, mega}]
    const species = legal.species.map(s => {
      const ss = sets[s.n]; const mv = parseStat(ss && ss.moves); const it = parseStat(ss && ss.items);
      const libSet = lib[s.n];
      const moves = mv.map(x => x.n).concat(libSet ? libSet.moves : []);
      const abilities = s.a.concat(s.mg.flatMap(m => m.abilities || []));
      const u = +usage[s.n] || 0;
      it.forEach(x => { (itemUse[x.n] = itemUse[x.n] || []).push({ n: s.n, p: x.p }); });
      if (libSet && libSet.item) (itemUse[libSet.item] = itemUse[libSet.item] || []).push({ n: s.n, p: 0 });
      mv.forEach(x => { (moveUse[x.n] = moveUse[x.n] || []).push({ n: s.n, p: x.p }); });
      (s.m || []).forEach(mn => moveNames.add(mn));
      moves.forEach(mn => moveNames.add(mn));
      (s.a || []).forEach(an => { (abilityUsers[an] = abilityUsers[an] || []).push({ n: s.n, u, mega: false }); });
      (s.mg || []).forEach(mg => (mg.abilities || []).forEach(an => {
        const list = (abilityUsers[an] = abilityUsers[an] || []);
        if (!list.some(x => x.n === s.n)) list.push({ n: s.n, u, mega: true });
      }));
      const spd = s.b[5];
      return {
        n: s.n, t: s.t, a: s.a, b: s.b, m: s.m, mg: s.mg, usage: u, tier: usageTier(u), roles: rolesFor(s, moves, abilities), speed: { base: spd, tier: speedTier(spd), max: speedStat(spd, 32, 1), plus: speedStat(spd, 32, 1.1), min: speedStat(spd, 0, 0.9) },
        bst: s.b.reduce((a, b) => a + b, 0), topMoves: mv.slice(0, 5), topItems: it.slice(0, 4), library: libSet || null, patched: !!s.patched, sim: s.sim !== false,
      };
    });
    const items = legal.items.map(i => {
      let d = '', fd = ''; try { const ix = Core.dex().items.get(i.n); d = ix.shortDesc || ''; fd = ix.desc || ''; } catch (e) { /* ignore */ }
      if ((!d || !fd) && globalThis.DEX_TEXT && globalThis.DEX_TEXT.items) {
        const tx = globalThis.DEX_TEXT.items[String(i.n || '').toLowerCase().replace(/[^a-z0-9]/g, '')];
        if (tx) { d = d || tx.s || tx.d || ''; fd = fd || tx.d || tx.s || ''; }
      }
      if (!d && i.desc) d = i.desc;
      const users = (itemUse[i.n] || []).sort((a, b) => b.p - a.p);
      const mega = species.find(s => s.mg.some(m => m.stone === i.n));
      return { n: i.n, mega: !!i.mega, desc: d, fullDesc: fd, users: users.slice(0, 6), megaOf: mega ? mega.n : null, uses: users.reduce((a, b) => a + (b.p || 0), 0) };
    });
    const mvList = [];
    for (const mn of moveNames) {
      let mx = null; try { mx = Core.dex().moves.get(mn); } catch (e) { mx = null; }
      if (!mx || !mx.exists) continue;
      const users = (moveUse[mx.name] || []).sort((a, b) => b.p - a.p);
      const mtx = (globalThis.DEX_TEXT && globalThis.DEX_TEXT.moves)
        ? globalThis.DEX_TEXT.moves[mx.id || String(mx.name || '').toLowerCase().replace(/[^a-z0-9]/g, '')]
        : null;
      mvList.push({
        n: mx.name, type: mx.type, cat: mx.category, bp: mx.basePower || 0,
        acc: mx.accuracy === true ? 0 : (mx.accuracy || 0), accTrue: mx.accuracy === true,
        pp: mx.pp || 0, pri: mx.priority || 0, target: mx.target || '',
        shortDesc: mx.shortDesc || mx.desc || (mtx && (mtx.s || mtx.d)) || '',
        desc: mx.desc || (mtx && (mtx.d || mtx.s)) || '',
        users: users.slice(0, 6), uses: users.reduce((a, b) => a + (b.p || 0), 0),
      });
    }
    const abList = [];
    for (const an of Object.keys(abilityUsers)) {
      let ax = null; try { ax = Core.dex().abilities.get(an); } catch (e) { ax = null; }
      if (!ax || !ax.exists) continue;
      const users = abilityUsers[an].slice().sort((a, b) => b.u - a.u || a.n.localeCompare(b.n));
      abList.push({
        n: ax.name, shortDesc: ax.shortDesc || ax.desc || '', desc: ax.desc || '',
        users, uses: users.reduce((a, b) => a + (b.u || 0), 0),
      });
    }
    abList.sort((a, b) => b.uses - a.uses || a.n.localeCompare(b.n));
    const patchList = patches || [];
    return {
      reg: 'Reg M-D', schema: 1, data: meta.version, patches: patchList.length,
      label: `Reg M-D · data ${meta.version}${patchList.length ? ' · ' + patchList.length + ' patch' + (patchList.length > 1 ? 'es' : '') : ''}`,
      species, items, moves: mvList, abilities: abList,
      byName: new Map(species.map(s => [s.n, s])), itemByName: new Map(items.map(i => [i.n, i])),
      moveByName: new Map(mvList.map(m => [m.n, m])), abilityByName: new Map(abList.map(a => [a.n, a])),
      roles: [...new Set(species.flatMap(s => s.roles))].sort(), tiers: ['S', 'A', 'B', 'C', 'D'], speedTiers: TIERS,
    };
  }

  // ---------- search ----------
  // q: free text, every word must match a name, type, ability, item, role or speed tier. f: {kind, type, role, tier, speed, cat}
  function search(db, q, f) {
    f = f || {}; const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
    const kind = f.kind || 'pokemon';
    if (kind === 'item') {
      return db.items.filter(i => words.every(w => i.n.toLowerCase().includes(w) || i.desc.toLowerCase().includes(w) || (i.fullDesc || '').toLowerCase().includes(w) || i.users.some(u => u.n.toLowerCase().includes(w)) || (w === 'mega' && i.mega))).sort((a, b) => b.uses - a.uses || a.n.localeCompare(b.n));
    }
    if (kind === 'move') {
      return (db.moves || []).filter(m => {
        if (f.type && m.type !== f.type) return false;
        if (f.cat && m.cat !== f.cat) return false;
        return words.every(w => m.n.toLowerCase().includes(w) || m.type.toLowerCase().startsWith(w) || m.cat.toLowerCase().startsWith(w) || m.shortDesc.toLowerCase().includes(w) || m.desc.toLowerCase().includes(w) || m.users.some(u => u.n.toLowerCase().includes(w)));
      }).sort((a, b) => b.uses - a.uses || b.bp - a.bp || a.n.localeCompare(b.n));
    }
    if (kind === 'ability') {
      return (db.abilities || []).filter(a => words.every(w => a.n.toLowerCase().includes(w) || a.shortDesc.toLowerCase().includes(w) || a.desc.toLowerCase().includes(w) || a.users.some(u => u.n.toLowerCase().includes(w)))).sort((a, b) => b.uses - a.uses || a.n.localeCompare(b.n));
    }
    return db.species.filter(s => {
      if (f.type && !s.t.includes(f.type) && !s.mg.some(m => (m.types || []).includes(f.type))) return false;
      if (f.role && !s.roles.includes(f.role)) return false;
      if (f.tier && s.tier !== f.tier) return false;
      if (f.speed && s.speed.tier.k !== f.speed) return false;
      return words.every(w => s.n.toLowerCase().includes(w) || s.t.some(t => t.toLowerCase().startsWith(w)) || s.a.some(a => a.toLowerCase().includes(w)) || s.roles.some(r => r.toLowerCase().includes(w)) || s.topItems.some(i => i.n.toLowerCase().includes(w)) || s.speed.tier.label.toLowerCase().includes(w) || s.speed.tier.k === w || (w.length === 1 && s.tier.toLowerCase() === w) || s.mg.some(m => m.forme.toLowerCase().includes(w)));
    }).sort((a, b) => b.usage - a.usage || a.n.localeCompare(b.n));
  }

  // ---------- patches ----------
  const full = (o, v) => { const r = {}; STATS.forEach(k => { r[k] = o && o[k] != null ? +o[k] : v; }); return r; };
  function normalizeSet(raw) {
    return { name: raw.name || '', species: raw.species, item: raw.item || '', ability: raw.ability || '', gender: raw.gender || '', nature: raw.nature || 'Hardy', level: 50, moves: (raw.moves || []).slice(0, 4), evs: full(raw.evs, 0), ivs: full(raw.ivs, 31) };
  }
  // text: JSON patch, or Showdown sets. mode (for sets): 'library' adds them to the set library, 'team' adds a six-Pokémon team to the opponent field.
  function parsePatch(text, mode, known) {
    text = String(text || '').trim(); const errors = [];
    if (!text) return { errors: ['Paste a JSON patch or Showdown sets first.'] };
    if (text[0] === '{') {
      let p; try { p = JSON.parse(text); } catch (e) { return { errors: ['That is not valid JSON: ' + e.message] }; }
      const allowed = ['version', 'note', 'species', 'items', 'usage', 'library', 'teams', 'name'];
      Object.keys(p).forEach(k => { if (!allowed.includes(k)) errors.push('Unknown field "' + k + '". Allowed: ' + allowed.join(', ') + '.'); });
      for (const [n, e] of Object.entries(p.species || {})) {
        if (e.base) for (const k of Object.keys(e.base)) if (!STATS.includes(k) || !(+e.base[k] > 0 && +e.base[k] <= 255)) errors.push(`${n}: base stat "${k}" must be one of ${STATS.join(', ')} and between 1 and 255.`);
        if (e.types && (!Array.isArray(e.types) || e.types.length < 1 || e.types.length > 2 || e.types.some(t => !Core.TYPES.includes(t)))) errors.push(`${n}: types must be one or two real types.`);
        if (e.abilities && !Array.isArray(e.abilities)) errors.push(`${n}: abilities must be a list.`);
        if (e.moves && !Array.isArray(e.moves)) errors.push(`${n}: moves must be a list.`);
        const isNew = !(known && known.has(n));
        if (isNew && !(e.types && e.base && e.abilities && e.moves)) errors.push(`${n} is new, so it needs types, base (all six stats), abilities and moves.`);
        if (isNew && e.base) STATS.forEach(k => { if (e.base[k] == null) errors.push(`${n}: new Pokémon need all six base stats (missing ${k}).`); });
      }
      for (const [lab, s] of Object.entries(p.library || {})) if (!s || !s.species || !Array.isArray(s.moves)) errors.push(`Library entry "${lab}" needs a species and moves.`);
      if (errors.length) return { errors };
      const patch = { id: 'p' + Date.now().toString(36), kind: 'json', name: p.name || p.version || 'Database patch', version: p.version || '', note: p.note || '', species: p.species || {}, items: p.items || {}, usage: p.usage || {}, library: {}, teams: [], at: Date.now() };
      for (const [lab, s] of Object.entries(p.library || {})) patch.library[lab] = normalizeSet(s);
      for (const t of (p.teams || [])) { const sets = (globalThis.PSEngine.Teams.import(String(t)) || []).map(normalizeSet); if (sets.length >= 4) patch.teams.push({ uses: 40, names: sets.map(s => s.species), team: sets }); else errors.push('A pasted team in "teams" needs at least four Pokémon.'); }
      return errors.length ? { errors } : { patch };
    }
    let sets; try { sets = (globalThis.PSEngine.Teams.import(text) || []).map(normalizeSet); } catch (e) { sets = []; }
    if (!sets.length) return { errors: ['No Pokémon found. Paste Showdown export text or a JSON patch.'] };
    const bad = sets.filter(s => !(known && known.has(s.species))).map(s => s.species);
    if (bad.length) return { errors: ['Not in the database yet: ' + [...new Set(bad)].join(', ') + '. Add them with a JSON patch first.'] };
    const patch = { id: 'p' + Date.now().toString(36), kind: 'sets', name: mode === 'team' ? 'Opponent team' : 'Set library', species: {}, items: {}, usage: {}, library: {}, teams: [], at: Date.now() };
    if (mode === 'team') {
      if (sets.length < 4) return { errors: ['An opponent team needs at least four Pokémon.'] };
      const prob = Core.validate(sets.slice(0, 6)); if (prob.length) return { errors: prob.slice(0, 5) };
      patch.teams.push({ uses: 40, names: sets.slice(0, 6).map(s => s.species), team: sets.slice(0, 6) });
    } else sets.forEach(s => { patch.library[s.species + (s.item ? ' (' + s.item + ')' : '')] = s; });
    return { patch };
  }
  function describe(p) {
    const out = [];
    const sp = Object.keys(p.species || {}); if (sp.length) out.push(sp.length + ' Pokémon changed or added');
    const it = Object.keys(p.items || {}); if (it.length) out.push(it.length + ' item' + (it.length > 1 ? 's' : ''));
    const us = Object.keys(p.usage || {}); if (us.length) out.push(us.length + ' usage figure' + (us.length > 1 ? 's' : ''));
    const lb = Object.keys(p.library || {}); if (lb.length) out.push(lb.length + ' set' + (lb.length > 1 ? 's' : ''));
    if ((p.teams || []).length) out.push(p.teams.length + ' opponent team' + (p.teams.length > 1 ? 's' : ''));
    return out.join(', ') || 'no changes';
  }
  // Apply one patch to the in-memory legal data and meta. Returns the part the battle engine needs.
  function applyPatch(legal, meta, p) {
    const eng = { species: {}, items: {} };
    for (const [n, e] of Object.entries(p.species || {})) {
      let s = legal.species.find(x => x.n === n);
      if (!s) { s = { n, t: e.types.slice(), a: e.abilities.slice(), b: STATS.map(k => +e.base[k]), m: (e.moves || []).slice(), mg: [], patched: true, sim: true }; legal.species.push(s); }
      else {
        s.patched = true;
        if (e.types) s.t = e.types.slice(); if (e.abilities) s.a = e.abilities.slice();
        if (e.base) s.b = STATS.map((k, i) => e.base[k] != null ? +e.base[k] : s.b[i]);
        if (e.moves) s.m = e.moves.slice();
      }
      for (const m of (e.megas || [])) {
        s.mg = s.mg.filter(x => x.forme !== m.forme);
        s.mg.push({ stone: m.stone, forme: m.forme, types: (m.types || s.t).slice(), abilities: (m.abilities || s.a).slice(), b: STATS.map((k, i) => m.base && m.base[k] != null ? +m.base[k] : s.b[i]) });
        if (!legal.items.some(i => i.n === m.stone)) legal.items.push({ n: m.stone, mega: true });
      }
      eng.species[n] = e;
    }
    for (const [n, e] of Object.entries(p.items || {})) { if (!legal.items.some(i => i.n === n)) legal.items.push({ n, mega: false, desc: e.desc || '' }); eng.items[n] = e; }
    meta.usage = meta.usage || {}; Object.assign(meta.usage, p.usage || {});
    meta.library = meta.library || {}; Object.assign(meta.library, clone(p.library || {}));
    meta.teams = meta.teams || []; (p.teams || []).forEach(t => meta.teams.push(clone(t)));
    return eng;
  }
  // Rebuild legal and meta from pristine copies plus every patch. Returns {legal, meta, engine: [engine parts], patched: [species names]}
  function applyAll(legal0, meta0, patches) {
    const legal = clone(legal0), meta = clone(meta0); const engine = []; const patched = new Set();
    (patches || []).forEach(p => { engine.push(applyPatch(legal, meta, p)); Object.keys(p.species || {}).forEach(n => patched.add(n)); });
    return { legal, meta, engine, patched: [...patched] };
  }

  globalThis.DexDB = { build, search, parsePatch, describe, applyAll, applyPatch, speedStat, speedTier, usageTier, TIERS, STATS, normalizeSet };
})();
