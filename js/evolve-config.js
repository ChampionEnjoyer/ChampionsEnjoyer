// js/evolve-config.js
(function (root) {
  'use strict';

  const DEFAULT_CONFIG = {
    star: { species: [], minBringRate: 0.5 },
    allowed: { species: true, move: true, item: true, ability: true, spread: true, nature: true },
    locks: {}, // Example: { 0: { species: true, item: true, moves: ['Protect'] } }
    maxMegaStones: 3,
    phases: [
      { id: 'coarse',  label: 'Core & partners',   maxChanges: 3, allow: ['species', 'move', 'item', 'ability', 'spread', 'nature'], bulkBias: 0.55 },
      { id: 'polish',  label: 'Moves & items',     maxChanges: 2, allow: ['move', 'item', 'ability', 'spread', 'nature'],            bulkBias: 0.65 },
      { id: 'spreads', label: 'Spreads & natures', maxChanges: 2, allow: ['spread', 'nature'],                                       bulkBias: 0.75 },
    ],
    zAccept: 1.645,
    tieMargin: 0.005,
  };

  function isFieldLocked(cfg, slotIdx, field, moveName) {
    const L = (cfg.locks && cfg.locks[slotIdx]) || {};
    if (field === 'move' && Array.isArray(L.moves)) {
      return L.moves.some(m => String(m).toLowerCase() === String(moveName).toLowerCase());
    }
    return !!L[field];
  }

  function allowedOpsForPhase(cfg, phase) {
    return (phase.allow || []).filter(op => cfg.allowed[op] !== false);
  }

  const STATS = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];
  function validSpreads(evs) {
    let sum = 0;
    for (const k of STATS) {
      const v = Number(evs && evs[k]) || 0;
      if (v < 0 || v > 32) return false;
      sum += v;
    }
    return sum <= 66;
  }

  function mutateSpreadChampions(evs, bulkBias = 0.65, rng = Math.random) {
    const out = {};
    STATS.forEach(k => { out[k] = Number(evs && evs[k]) || 0; });
    const step = rng() < 0.5 ? 2 : 4;
    const bulkStats = ['hp', 'def', 'spd'];
    const offStats = ['atk', 'spa', 'spe'];
    const dst = rng() < bulkBias
      ? bulkStats[Math.floor(rng() * bulkStats.length)]
      : offStats[Math.floor(rng() * offStats.length)];
    const donors = STATS.filter(k => k !== dst && out[k] >= step);
    if (!donors.length || out[dst] + step > 32) return null;
    const src = donors[Math.floor(rng() * donors.length)];
    out[src] -= step;
    out[dst] += step;
    return validSpreads(out) ? out : null;
  }

  function pickMutationCount(phase, rng = Math.random) {
    if (phase.maxChanges <= 1) return 1;
    const r = rng();
    if (phase.maxChanges === 2) return r < 0.72 ? 1 : 2;
    return r < 0.55 ? 1 : r < 0.85 ? 2 : 3;
  }

  root.EvolveConfig = {
    DEFAULT_CONFIG,
    isFieldLocked,
    allowedOpsForPhase,
    validSpreads,
    mutateSpreadChampions,
    pickMutationCount,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
