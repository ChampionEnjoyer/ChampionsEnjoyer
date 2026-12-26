// js/set-guard.js
(function (root) {
  'use strict';

  const toId = s => (root.Core && root.Core.toId ? root.Core.toId(s) : String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''));

  const RESIST_BERRIES = {
    babiriberry:  { type: 'Steel',    requiresSE: true },
    chartiberry:  { type: 'Rock',     requiresSE: true },
    chilanberry:  { type: 'Normal',   requiresSE: false },
    chopleberry:  { type: 'Fighting', requiresSE: true },
    cobaberry:    { type: 'Flying',   requiresSE: true },
    colburberry:  { type: 'Dark',     requiresSE: true },
    habanberry:   { type: 'Dragon',   requiresSE: true },
    kasibberry:   { type: 'Ghost',    requiresSE: true },
    kebiaberry:   { type: 'Poison',   requiresSE: true },
    occaberry:    { type: 'Fire',     requiresSE: true },
    passhoberry:  { type: 'Water',    requiresSE: true },
    payapaberry:  { type: 'Psychic',  requiresSE: true },
    rindoberry:   { type: 'Grass',    requiresSE: true },
    roseliberry:  { type: 'Fairy',    requiresSE: true },
    shucaberry:   { type: 'Ground',   requiresSE: true },
    tangaberry:   { type: 'Bug',      requiresSE: true },
    wacanberry:   { type: 'Electric', requiresSE: true },
    yacheberry:   { type: 'Ice',      requiresSE: true },
  };

  function validateSet(set) {
    const issues = [];
    const dex = root.Core && root.Core.dex ? root.Core.dex() : null;
    if (!dex || !set || !set.species) return { ok: true, issues };

    const sp = dex.species.get(set.species);
    if (!sp || !sp.exists) return { ok: false, issues: ['Unknown species'] };

    const itemId = toId(set.item);
    const moves = (set.moves || []).map(m => dex.moves.get(m)).filter(m => m && m.exists);
    const physMoves = moves.filter(m => m.category === 'Physical');
    const specMoves = moves.filter(m => m.category === 'Special');
    const statMoves = moves.filter(m => m.category === 'Status');

    // 1. Dead resist berry
    const berry = RESIST_BERRIES[itemId];
    if (berry && root.Core && root.Core.typeMult) {
      // The berry reacts to the type chart only (an ability that halves damage, like Thick Fat, does not stop it from firing).
      // An ability that makes the holder immune to the type (like Flash Fire) still makes the berry dead.
      const chart = root.Core.typeMult(sp.types || [], berry.type, '', '');
      const immune = root.Core.typeMult(sp.types || [], berry.type, set.ability || '', '') === 0;
      const mult = immune ? 0 : chart;
      if (berry.requiresSE && (mult <= 1)) issues.push(`Dead berry: ${set.item} (${berry.type} hits for ${mult}×)`);
      if (!berry.requiresSE && mult === 0) issues.push(`Dead berry: ${set.item} (immune to ${berry.type})`);
    }

    // 2. Assault Vest + Status moves
    if (itemId === 'assaultvest' && statMoves.length > 0) {
      issues.push('Assault Vest with Status move(s)');
    }

    // 3. Choice Band / Specs with no matching attacks
    if (itemId === 'choiceband' && physMoves.length === 0) issues.push('Choice Band with no Physical moves');
    if (itemId === 'choicespecs' && specMoves.length === 0) issues.push('Choice Specs with no Special moves');

    // 4. Wasted offensive stat points
    const evs = set.evs || {};
    if ((Number(evs.spa) || 0) > 0 && specMoves.length === 0) issues.push('Wasted SpA points (no Special moves)');
    if ((Number(evs.atk) || 0) > 0 && physMoves.length === 0) issues.push('Wasted Atk points (no Physical moves)');

    // 5. Mega Stone check using Showdown's object-map format (items.ts)
    if (itemId) {
      const it = dex.items.get(set.item);
      if (it && it.exists && it.megaStone && typeof it.megaStone === 'object') {
        const allowed = Object.keys(it.megaStone).map(toId);
        if (!allowed.includes(toId(sp.name))) {
          issues.push(`Mega Stone ${it.name} does not match ${sp.name}`);
        }
      }
    }

    // 6. Conflicting nature (keep separate as soft warning if utility moves like Snarl/Burning Jealousy are intentional)
    const nat = dex.natures.get(set.nature || 'Serious');
    // Moves that do not use the user's own Atk or SpA (Foul Play, Body Press, fixed damage, one-hit KOs) do not count here.
    const scalesOwnStat = (m) => !m.overrideOffensiveStat && !m.overrideOffensivePokemon && !m.damage && !m.damageCallback && !m.ohko;
    const atkScaling = physMoves.filter(scalesOwnStat), spaScaling = specMoves.filter(scalesOwnStat);
    if (nat && nat.minus === 'spa' && spaScaling.length > 0 && atkScaling.length <= 1) {
      issues.push(`Nature ${nat.name} lowers SpA on a Special attacker`);
    }
    if (nat && nat.minus === 'atk' && atkScaling.length > 0 && spaScaling.length === 0) {
      issues.push(`Nature ${nat.name} lowers Atk on a Physical-only set`);
    }

    return { ok: issues.length === 0, issues };
  }

  function validateTeam(sets, cfg) {
    const errors = [];
    const maxMegas = (cfg && typeof cfg.maxMegaStones === 'number') ? cfg.maxMegaStones : 3;
    const dex = root.Core && root.Core.dex ? root.Core.dex() : null;
    let megaCount = 0;

    for (const s of sets || []) {
      const r = validateSet(s);
      if (!r.ok) errors.push(...r.issues.map(msg => `${s.species}: ${msg}`));
      if (dex && s.item) {
        const it = dex.items.get(s.item);
        if (it && it.exists && it.megaStone) megaCount++;
      }
    }
    if (megaCount > maxMegas) errors.push(`Too many Mega Stones (${megaCount} > ${maxMegas})`);
    return { ok: errors.length === 0, errors };
  }

  root.SetGuard = { RESIST_BERRIES, validateSet, validateTeam };
})(typeof globalThis !== 'undefined' ? globalThis : window);
