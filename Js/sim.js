// Match runner used inside Web Workers (and in Node tests). Needs PSEngine (engine.js) and Bot (bot.js).
(function () {
  'use strict';
  const { Battle } = globalThis.PSEngine;
  const FORMAT = 'gen9championsvgc2026regmd';

  function mulberry(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  const clone = (x) => JSON.parse(JSON.stringify(x));

  // Plays one game. opts.must = [mustA, mustB] (arrays of species ids that must be brought), opts.leadSyn.
  function playGame(teamA, teamB, seed, opts) {
    opts = opts || {};
    const b = new Battle({ formatid: FORMAT, seed: [seed & 0xffff, (seed >> 16) & 0xffff, 7, 11], p1: { name: 'A', team: clone(teamA) }, p2: { name: 'B', team: clone(teamB) }, send() {} });
    const rngs = [mulberry(seed * 2 + 1), mulberry(seed * 2 + 2)];
    const o = Object.assign({ noise: 0.04, previewNoise: 0.1 }, opts);
    let guard = 0;
    const info = { picks: [[], []], leads: [[], []] };
    while (!b.ended && guard++ < 250) {
      const ch = ['', ''];
      const need = [!!b.sides[0].requestState, !!b.sides[1].requestState];
      for (let i = 0; i < 2; i++) {
        const s = b.sides[i];
        if (!need[i]) continue;
        const req = s.activeRequest;
        const oo = Object.assign({}, o, { noise: req && req.teamPreview ? o.previewNoise : o.noise, must: o.must && o.must[i], leadSynergy: o.leadSyn && o.leadSyn[i] });
        ch[i] = globalThis.Bot.decide(b, s, rngs[i], oo);
      }
      for (let i = 0; i < 2; i++) {
        if (!need[i] || !ch[i]) continue;
        let ok = b.choose('p' + (i + 1), ch[i]);
        if (!ok) { b.sides[i].clearChoice(); ok = b.choose('p' + (i + 1), 'default'); if (!ok) b.sides[i].autoChoose(); }
      }
      if (b.turn === 1 && !info.picks[0].length) {
        for (let i = 0; i < 2; i++) {
          info.picks[i] = b.sides[i].pokemon.map(p => p.species.id);
          info.leads[i] = b.sides[i].active.map(p => p.species.id);
        }
      }
    }
    let winner = b.ended ? (b.winner === 'A' ? 'A' : b.winner === 'B' ? 'B' : 'T') : 'T';
    if (!b.ended) {
      const hpf = (s) => s.pokemon.reduce((x, p) => x + (p.fainted ? 0 : p.hp / p.maxhp), 0);
      const x = hpf(b.sides[0]), y = hpf(b.sides[1]);
      winner = x > y ? 'A' : y > x ? 'B' : 'T';
    }
    return { winner, turns: b.turn, picks: info.picks, leads: info.leads, log: opts.keepLog ? b.log.slice() : undefined };
  }

  // One job = n games of team A vs team B. Sides alternate between games to cancel any p1/p2 asymmetry.
  // job: { id, A, B, n, seed, mustA, mustB }
  function runMatch(job) {
    const res = { id: job.id, a: 0, b: 0, t: 0, turns: 0, n: job.n, leadsA: {}, picksA: {} };
    for (let g = 0; g < job.n; g++) {
      const flip = g & 1;
      const go = {};
      if (job.mustA || job.mustB) go.must = flip ? [job.mustB || null, job.mustA || null] : [job.mustA || null, job.mustB || null];
      const r = flip ? playGame(job.B, job.A, job.seed + g, go) : playGame(job.A, job.B, job.seed + g, go);
      const aw = flip ? 'B' : 'A';
      if (r.winner === 'T') res.t++; else if (r.winner === aw) res.a++; else res.b++;
      res.turns += r.turns;
      const la = flip ? r.leads[1] : r.leads[0];
      const pa = flip ? r.picks[1] : r.picks[0];
      const k = la.slice().sort().join('|');
      res.leadsA[k] = (res.leadsA[k] || 0) + 1;
      for (const s of pa) res.picksA[s] = (res.picksA[s] || 0) + 1;
    }
    return res;
  }

  globalThis.Sim = { playGame, runMatch, FORMAT };
})();
