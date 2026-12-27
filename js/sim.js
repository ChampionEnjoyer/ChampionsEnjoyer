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

  function baseOfPokemon(p) {
    if (p && p.set && p.set.species) return p.set.species;
    if (p && p.baseSpecies && p.baseSpecies.name) return p.baseSpecies.name;
    return p && p.species ? p.species.name : '';
  }

  function resolveBase(details, sideNames) {
    const raw = String(details || '').split(',')[0].trim();
    if (sideNames.includes(raw)) return raw;
    const stripped = raw.replace(/-Mega(?:-[XYZ])?$/, '');
    if (sideNames.includes(stripped)) return stripped;
    const match = sideNames
      .slice()
      .sort((a, b) => b.length - a.length)
      .find(n => raw.startsWith(n + '-'));
    return match || raw;
  }

  function countKosFromLog(log, sideNames) {
    const kos = { p1: Object.create(null), p2: Object.create(null) };
    const slotToBase = Object.create(null);
    const lastHitBy = Object.create(null);
    let curAtkSlot = '';

    for (let i = 0; i < (log || []).length; i++) {
      const line = log[i];
      if (!line || line[0] !== '|') continue;
      const parts = line.split('|');
      const cmd = parts[1];

      if (cmd === 'turn' || cmd === 'upkeep') {
        curAtkSlot = '';
      } else if (cmd === 'switch' || cmd === 'drag' || cmd === 'replace') {
        const slot = (parts[2] || '').slice(0, 3);
        const side = slot.slice(0, 2);
        if (side === 'p1' || side === 'p2') {
          slotToBase[slot] = resolveBase(parts[3], sideNames[side]);
          delete lastHitBy[slot];
        }
      } else if (cmd === 'move') {
        const atk = (parts[2] || '').slice(0, 3);
        const tgt = (parts[4] || '').slice(0, 3);
        curAtkSlot = (atk.startsWith('p1') || atk.startsWith('p2')) ? atk : '';
        if (curAtkSlot && (tgt.startsWith('p1') || tgt.startsWith('p2')) && tgt.slice(0, 2) !== curAtkSlot.slice(0, 2)) {
          lastHitBy[tgt] = curAtkSlot;
        }
      } else if (cmd === '-damage') {
        const tgt = (parts[2] || '').slice(0, 3);
        const isIndirect = parts.slice(4).some(x => x.startsWith('[from]'));
        if (!isIndirect && curAtkSlot && (tgt.startsWith('p1') || tgt.startsWith('p2')) && tgt.slice(0, 2) !== curAtkSlot.slice(0, 2)) {
          lastHitBy[tgt] = curAtkSlot;
        }
      } else if (cmd === 'faint') {
        const tgt = (parts[2] || '').slice(0, 3);
        const atk = lastHitBy[tgt];
        if (atk && tgt.slice(0, 2) !== atk.slice(0, 2)) {
          const atkSide = atk.slice(0, 2);
          const atkSp = slotToBase[atk];
          if (atkSp && kos[atkSide]) kos[atkSide][atkSp] = (kos[atkSide][atkSp] || 0) + 1;
        }
      }
    }
    return kos;
  }

  // Plays one game. opts.must = [mustA, mustB] (arrays of species ids that must be brought), opts.leadSyn, opts.track.
  function playGame(teamA, teamB, seed, opts) {
    opts = opts || {};
    const b = new Battle({ formatid: FORMAT, seed: [seed & 0xffff, (seed >> 16) & 0xffff, 7, 11], p1: { name: 'A', team: clone(teamA) }, p2: { name: 'B', team: clone(teamB) }, send() {} });
    const rngs = [mulberry(seed * 2 + 1), mulberry(seed * 2 + 2)];
    const o = Object.assign({ noise: 0.04, previewNoise: 0.1 }, opts);
    let guard = 0;
    const info = { picks: [[], []], leads: [[], []], leadNames: [[], []] };
    while (!b.ended && guard++ < 250) {
      const ch = ['', ''];
      const need = [!!b.sides[0].requestState, !!b.sides[1].requestState];
      for (let i = 0; i < 2; i++) {
        const s = b.sides[i];
        if (!need[i]) continue;
        const req = s.activeRequest;
        // opts.bot = play-style options for both sides; opts.sideBot[i] overrides them for one side (e.g. a mistake-prone opponent)
        const sb = Object.assign({}, o.bot, o.sideBot && o.sideBot[i]);
        const nz = req && req.teamPreview ? (sb.previewNoise != null ? sb.previewNoise : o.previewNoise) : (sb.noise != null ? sb.noise : o.noise);
        const oo = Object.assign({}, o, sb, { noise: nz, must: o.must && o.must[i], leadSynergy: o.leadSyn && o.leadSyn[i] });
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
          if (opts.track) info.leadNames[i] = b.sides[i].active.map(baseOfPokemon);
        }
      }
    }
    let winner = b.ended ? (b.winner === 'A' ? 'A' : b.winner === 'B' ? 'B' : 'T') : 'T';
    if (!b.ended) {
      const hpf = (s) => s.pokemon.reduce((x, p) => x + (p.fainted ? 0 : p.hp / p.maxhp), 0);
      const x = hpf(b.sides[0]), y = hpf(b.sides[1]);
      winner = x > y ? 'A' : y > x ? 'B' : 'T';
    }
    let track = undefined;
    if (opts.track) {
      const names = {
        p1: (teamA || []).map(s => s.species),
        p2: (teamB || []).map(s => s.species),
      };
      const kos = countKosFromLog(b.log, names);
      const side0Brought = b.sides[0].pokemon.map(baseOfPokemon);
      const side1Brought = b.sides[1].pokemon.map(baseOfPokemon);
      track = {
        A: {
          won: winner === 'A',
          brought: side0Brought,
          leads: info.leadNames[0],
          kosBySpecies: kos.p1,
          aliveAtEnd: b.sides[0].pokemon.filter(p => !p.fainted).map(baseOfPokemon),
          oppTeam: side1Brought,
        },
        B: {
          won: winner === 'B',
          brought: side1Brought,
          leads: info.leadNames[1],
          kosBySpecies: kos.p2,
          aliveAtEnd: b.sides[1].pokemon.filter(p => !p.fainted).map(baseOfPokemon),
          oppTeam: side0Brought,
        },
      };
    }
    return { winner, turns: b.turn, picks: info.picks, leads: info.leads, track, log: opts.keepLog ? b.log.slice() : undefined };
  }

  // One job = n games of team A vs team B. Sides alternate between games to cancel any p1/p2 asymmetry.
  // job: { id, A, B, n, seed, mustA, mustB, track, bot (play style for both sides), botA, botB (per team) }
  function runMatch(job) {
    const res = { id: job.id, a: 0, b: 0, t: 0, turns: 0, n: job.n, leadsA: {}, picksA: {} };
    if (job.track) res.summaries = [];
    for (let g = 0; g < job.n; g++) {
      const flip = g & 1;
      const go = {};
      if (job.track) go.track = true;
      if (job.mustA || job.mustB) go.must = flip ? [job.mustB || null, job.mustA || null] : [job.mustA || null, job.mustB || null];
      if (job.bot) go.bot = job.bot;
      if (job.botA || job.botB) go.sideBot = flip ? [job.botB || null, job.botA || null] : [job.botA || null, job.botB || null];
      const r = flip ? playGame(job.B, job.A, job.seed + g, go) : playGame(job.A, job.B, job.seed + g, go);
      const aw = flip ? 'B' : 'A';
      if (r.winner === 'T') res.t++; else if (r.winner === aw) res.a++; else res.b++;
      res.turns += r.turns;
      const la = flip ? r.leads[1] : r.leads[0];
      const pa = flip ? r.picks[1] : r.picks[0];
      const k = la.slice().sort().join('|');
      res.leadsA[k] = (res.leadsA[k] || 0) + 1;
      for (const s of pa) res.picksA[s] = (res.picksA[s] || 0) + 1;
      if (job.track && r.track) res.summaries.push(flip ? r.track.B : r.track.A);
    }
    return res;
  }

  globalThis.Sim = { playGame, runMatch, FORMAT };
})();
