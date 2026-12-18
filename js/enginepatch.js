// Runtime patches for the battle engine's data (Pokémon stats, types, abilities, movepools, new Pokémon, Mega Stones).
// Loaded in the page and in every simulation worker, so a database patch changes the simulation too, not only the display.
(function () {
  'use strict';
  const P = globalThis.PSEngine; if (!P) return;
  const toID = P.toID || ((s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''));
  const applied = [];
  const hash = (s) => { let h = 7; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return Math.abs(h) % 9000; };
  const ABK = ['0', '1', 'H'];

  function abilityMap(list, cur) { const o = {}; (list || []).slice(0, 3).forEach((a, i) => { o[ABK[i]] = a; }); return Object.keys(o).length ? o : (cur || { 0: 'No Ability' }); }

  // patch: { species: { Name: { types, abilities, base:{hp,atk,def,spa,spd,spe}, moves:[...], megas:[{stone, forme, types, abilities, base}] } }, items: { Name: { desc } } }
  function apply(patch) {
    if (!patch) return 0;
    const d = P.Dex.mod('champions'); let n = 0;
    const dropSpecies = (id) => { try { d.species.speciesCache.delete(id); } catch (e) { /* ignore */ } try { d.species.allCache = null; } catch (e) { /* ignore */ } };
    for (const name of Object.keys(patch.species || {})) {
      const e = patch.species[name]; const id = toID(name); const cur = d.data.Pokedex[id];
      const base = cur || { num: 90000 + hash(name), name, heightm: 1, weightkg: 50, eggGroups: ['Undiscovered'], color: 'Gray', types: ['Normal'], baseStats: { hp: 80, atk: 80, def: 80, spa: 80, spd: 80, spe: 80 }, abilities: { 0: 'No Ability' } };
      const next = Object.assign({}, base);
      if (e.types) next.types = e.types.slice();
      if (e.base) next.baseStats = Object.assign({}, base.baseStats, e.base);
      if (e.abilities) next.abilities = abilityMap(e.abilities, base.abilities);
      if (e.megas && e.megas.length) next.otherFormes = (base.otherFormes || []).concat(e.megas.map(m => m.forme)).filter((v, i, a) => a.indexOf(v) === i);
      d.data.Pokedex[id] = next; dropSpecies(id);
      if (!d.data.FormatsData[id]) d.data.FormatsData[id] = { tier: 'Illegal' };
      if (e.moves) { const ls = {}; e.moves.forEach(m => { ls[toID(m)] = ['9M']; }); d.data.Learnsets[id] = { learnset: ls }; try { d.species.learnsetCache.delete(id); } catch (x) { /* ignore */ } }
      for (const m of (e.megas || [])) {
        const mid = toID(m.forme); const mc = Object.assign({}, d.data.Pokedex[mid] || next);
        Object.assign(mc, { name: m.forme, baseSpecies: name, forme: m.forme.replace(name + '-', ''), requiredItem: m.stone, types: (m.types || next.types).slice(), baseStats: Object.assign({}, next.baseStats, m.base || {}), abilities: abilityMap(m.abilities, next.abilities) });
        d.data.Pokedex[mid] = mc; dropSpecies(mid);
        d.data.FormatsData[mid] = d.data.FormatsData[mid] || { isNonstandard: 'Past' };
        const sid = toID(m.stone);
        d.data.Items[sid] = Object.assign({ name: m.stone, spritenum: 0, num: 90000 + hash(m.stone), gen: 9 }, d.data.Items[sid] || {}, { megaStone: Object.assign({}, (d.data.Items[sid] && d.data.Items[sid].megaStone) || {}, { [name]: m.forme }), itemUser: [name], onTakeItem(item, source) { if (item.megaStone && item.megaStone[source.baseSpecies.baseSpecies]) return false; return true; } });
        try { d.items.itemCache.delete(sid); } catch (x) { /* ignore */ }
      }
      n++;
    }
    for (const name of Object.keys(patch.items || {})) {
      const id = toID(name); const e = patch.items[name];
      if (!d.data.Items[id]) { d.data.Items[id] = { name, spritenum: 0, num: 91000 + hash(name), gen: 9, shortDesc: e.desc || '' }; try { d.items.itemCache.delete(id); } catch (x) { /* ignore */ } n++; }
    }
    applied.push(patch);
    return n;
  }
  globalThis.EnginePatch = { apply, applied, toID };
})();
