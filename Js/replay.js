// Parses a Pokémon Showdown battle log into a turn-by-turn analysis: HP lead per turn, knock-outs, damage by Pokémon and a few
// review flags. The flags are heuristics read from the log itself (blocked attacks, immunities, resisted hits, failed moves).
(function () {
  'use strict';

  // Accepts raw protocol text, replay JSON ({log}) or a saved replay page. Keeps the public line when the log has |split| pairs.
  function clean(text) {
    text = String(text || '').trim();
    if (text[0] === '{') { try { const j = JSON.parse(text); if (j && typeof j.log === 'string') text = j.log; } catch (e) { /* not JSON */ } }
    const m = /<script[^>]*class="battle-log-data"[^>]*>([\s\S]*?)<\/script>/.exec(text); if (m) text = m[1];
    const raw = text.split(/\r?\n/); const out = [];
    for (let i = 0; i < raw.length; i++) {
      const l = raw[i];
      if (l.startsWith('|split|')) { if (raw[i + 2] !== undefined) out.push(raw[i + 2]); i += 2; continue; }
      if (l.startsWith('|')) out.push(l);
    }
    return out;
  }

  const ident = (s) => { const m = /^(p[1-4])([a-c])?: (.*)$/.exec(s || ''); return m ? { side: m[1] === 'p3' ? 'p1' : m[1] === 'p4' ? 'p2' : m[1], name: m[3], key: m[1] + ':' + m[3] } : null; };
  const hpRatio = (s) => { if (!s) return null; if (/fnt/.test(s)) return 0; const m = /^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)/.exec(s); return m ? (+m[2] ? +m[1] / +m[2] : 0) : null; };
  const PROTECT = /^move: (Protect|Detect|Spiky Shield|King's Shield|Baneful Bunker|Silk Trap|Burning Bulwark|Obstruct|Max Guard|Wide Guard|Quick Guard)$/;

  function parse(text) {
    const lines = clean(text);
    if (!lines.length || !lines.some(l => /^\|(switch|move|turn)\|/.test(l))) return { error: 'This does not look like a Showdown battle log. It needs lines such as |switch|, |move| and |turn|.' };
    const players = { p1: 'Player 1', p2: 'Player 2' }, size = { p1: 4, p2: 4 };
    const mons = {}, order = []; let turn = 0, last = null, lastDmg = null, winner = null, tier = '';
    const events = [], flagsBy = { p1: [], p2: [] }, points = [{ turn: 0, v: 0 }]; const tally = { p1: { kos: 0, blocked: 0, miss: 0, immune: 0, resisted: 0 }, p2: { kos: 0, blocked: 0, miss: 0, immune: 0, resisted: 0 } };
    const seen = { p1: new Set(), p2: new Set() };
    const mon = (id, species) => {
      if (!id) return null; let m = mons[id.key];
      if (!m) { m = mons[id.key] = { key: id.key, side: id.side, name: id.name, species: species || id.name, hp: 1, fainted: false, dealt: 0, kos: 0, moves: 0 }; order.push(m); }
      else if (species) m.species = species;
      return m;
    };
    const disp = (m) => m ? m.species : '?';
    const lead = () => {
      const f = (s) => { const mm = order.filter(x => x.side === s); return mm.reduce((a, x) => a + x.hp, 0) + Math.max(0, size[s] - mm.length); };
      const n = Math.max(size.p1, size.p2); return Math.max(-1, Math.min(1, (f('p1') - f('p2')) / n));
    };
    const flag = (side, text, kind) => { const e = { turn, kind: kind || 'flag', side, text }; events.push(e); if (side && kind !== 'info') flagsBy[side].push(e); };

    for (const line of lines) {
      const p = line.split('|'); const cmd = p[1];
      switch (cmd) {
        case 'player': if (p[2] && p[3]) players[p[2]] = p[3]; break;
        case 'tier': tier = p[2] || ''; break;
        case 'teamsize': if (p[2] && +p[3]) size[p[2]] = +p[3]; break;
        case 'switch': case 'drag': { const id = ident(p[2]); const m = mon(id, (p[3] || '').split(',')[0]); if (m) { const r = hpRatio(p[4]); if (r != null) m.hp = r; seen[m.side].add(m.key); } break; }
        case 'detailschange': case '-formechange': { const m = mon(ident(p[2])); if (m && p[3]) m.species = p[3].split(',')[0]; break; }
        case '-mega': { const m = mon(ident(p[2])); if (m) { if (p[3]) m.species = p[3]; events.push({ turn, kind: 'info', side: m.side, text: `${p[3] || disp(m)} Mega Evolved` }); } break; }
        case 'turn': { points.push({ turn: turn, v: lead() }); turn = +p[2] || turn + 1; if (points[points.length - 1].turn === 0 && turn === 1) points[0].v = 0; break; }
        case 'move': {
          const a = ident(p[2]); const m = mon(a); const tg = ident(p[4]);
          if (m) m.moves++; last = { side: a ? a.side : null, actor: m, move: p[3], target: tg ? mon(tg) : null, res: false, eff: '' }; lastDmg = null; break;
        }
        case '-supereffective': if (last) last.eff = 'se'; break;
        case '-resisted': if (last) { last.res = true; if (last.side) tally[last.side].resisted++; } break;
        case '-crit': if (last) last.crit = true; break;
        case '-miss': { if (last && last.side) { tally[last.side].miss++; } break; }
        case '-immune': {
          const t = mon(ident(p[2])); const why = (p[3] || '').match(/ability: (.*)$/);
          if (last && last.actor && last.side) { tally[last.side].immune++; flag(last.side, `${disp(last.actor)}'s ${last.move} had no effect on ${disp(t)}${why ? ' (' + why[1] + ')' : ''}. That turn's action did nothing.`); }
          break;
        }
        case '-fail': { const m = mon(ident(p[2])); if (m && last && last.actor === m) flag(m.side, `${disp(m)}'s ${last.move} failed.`); break; }
        case '-activate': {
          if (PROTECT.test(p[3] || '') && last && last.actor && last.side) {
            const prot = mon(ident(p[2])); if (prot && prot.side !== last.side) { tally[last.side].blocked++; flag(last.side, `${disp(last.actor)}'s ${last.move} was blocked by ${disp(prot)}'s ${(p[3] || '').replace('move: ', '')}.`); }
          }
          break;
        }
        case '-damage': {
          const t = mon(ident(p[2])); if (!t) break; const r = hpRatio(p[3]); const delta = r == null ? 0 : Math.max(0, t.hp - r); const from = (p.slice(4).find(x => x.startsWith('[from]')) || '').replace('[from] ', '');
          if (r != null) t.hp = r;
          if (!from && last && last.actor && delta > 0) {
            last.actor.dealt += delta; lastDmg = { target: t, by: last.actor, move: last.move, delta };
            if (last.res && delta < 0.2 && last.side && last.actor.side !== t.side) flag(last.side, `${disp(last.actor)}'s ${last.move} was resisted by ${disp(t)} and did only ${Math.round(delta * 100)}%.`);
          } else lastDmg = { target: t, by: null, from: from || 'damage', delta };
          break;
        }
        case '-heal': case '-sethp': { const t = mon(ident(p[2])); const r = hpRatio(p[3]); if (t && r != null) t.hp = r; break; }
        case 'faint': {
          const t = mon(ident(p[2])); if (!t) break; t.hp = 0; t.fainted = true; let text;
          if (lastDmg && lastDmg.target === t && lastDmg.by) { lastDmg.by.kos++; tally[lastDmg.by.side].kos++; text = `${disp(t)} fainted to ${disp(lastDmg.by)}'s ${lastDmg.move}.`; }
          else if (lastDmg && lastDmg.target === t) text = `${disp(t)} fainted to ${String(lastDmg.from).replace(/^(item|ability|move): /, '')}.`;
          else text = `${disp(t)} fainted.`;
          events.push({ turn, kind: 'ko', side: t.side, text }); break;
        }
        case '-weather': if (p[2] && p[2] !== 'none' && !(p[3] || '').includes('[upkeep]')) events.push({ turn, kind: 'info', side: null, text: `Weather: ${p[2]}${(p[3] || '').startsWith('[from]') ? ' (' + p[3].replace('[from] ', '').replace(/^ability: /, '') + ')' : ''}` }); break;
        case '-fieldstart': events.push({ turn, kind: 'info', side: null, text: `${(p[2] || '').replace('move: ', '')} started` }); break;
        case '-sidestart': { if (/Tailwind|Reflect|Light Screen|Aurora Veil/.test(p[3] || '')) { const sd = (p[2] || '').slice(0, 2); events.push({ turn, kind: 'info', side: sd, text: `${(p[3] || '').replace('move: ', '')} set up for ${players[sd] || sd}` }); } break; }
        case 'win': winner = p[2]; break;
        default: break;
      }
    }
    points.push({ turn: Math.max(turn, points[points.length - 1].turn + 1) , v: winner ? (winner === players.p1 ? 1 : winner === players.p2 ? -1 : lead()) : lead() });
    // keep each turn's last point
    const byTurn = new Map(); points.forEach(pt => byTurn.set(pt.turn, pt)); const pts = [...byTurn.values()].sort((a, b) => a.turn - b.turn);
    let swing = null; for (let i = 1; i < pts.length; i++) { const d = pts[i].v - pts[i - 1].v; if (!swing || Math.abs(d) > Math.abs(swing.d)) swing = { d, turn: pts[i].turn }; }
    if (swing) { const evs = events.filter(e => e.turn === swing.turn - 1 || e.turn === swing.turn).filter(e => e.kind === 'ko'); swing.events = evs.map(e => e.text); }
    const winSide = winner === players.p1 ? 'p1' : winner === players.p2 ? 'p2' : null;
    return { players, tier, turns: turn, winner, winSide, points: pts, events: events.filter(e => e.turn >= 0), flags: flagsBy, tally, swing, mons: order.map(m => ({ side: m.side, species: m.species, dealt: m.dealt, kos: m.kos, fainted: m.fainted, moves: m.moves })), size };
  }

  globalThis.Replay = { parse, clean };
})();
