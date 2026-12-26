// Telemetry lab: damage matrix (real engine rolls) and speed tiers under Tailwind, Trick Room, Unburden and weather abilities.
(function () {
  'use strict';
  const { A, esc, $ } = UI;
  const L = A.lab = { team: '', view: 'damage', weather: 'none', terrain: 'none', tw: false, twOpp: false, tr: false, unburden: false, n: 10, cache: {} };
  L.sweeps = {};
  L.bulk = {};
  const calcMovePct = (atk, moveName, def) => {
    const ctx = Dmg.setup(atk, def, { weather: L.weather, terrain: L.terrain });
    const m = Dmg.move(ctx, moveName);
    if (!m || m.status || m.immune) return { min: 0, max: 0 };
    return { min: m.min, max: m.max };
  };
  const pct = (x) => Math.round(x * 100);

  function threats() {
    const pinned = (Store.prefs.pinned || []).filter(n => A.db.byName.has(n));
    const top = A.db.species.filter(s => s.usage > 0 && s.sim).sort((a, b) => b.usage - a.usage).map(s => s.n);
    const names = []; pinned.concat(top).forEach(n => { if (!names.includes(n)) names.push(n); });
    return names.slice(0, Math.max(L.n, pinned.length)).map(n => ({ n, set: Core.autoSet(n, A.meta.library), pinned: pinned.includes(n) })).filter(x => x.set);
  }
  function curTeam() {
    const teams = Store.list(); if (!teams.length) return null;
    return Store.get(L.team) || teams[0];
  }

  // ---------- damage ----------
  function computeDamage(t, th) {
    const key = [UI.teamSig(t.sets), th.map(x => x.n).join(','), L.weather, L.terrain, (Store.prefs.patches || []).length].join('|');
    if (L.cache.key === key) return L.cache.val;
    const rows = t.sets.map(me => th.map(x => ({ out: Dmg.matchup(me, x.set, { weather: L.weather, terrain: L.terrain }), inn: Dmg.matchup(x.set, me, { weather: L.weather, terrain: L.terrain }) })));
    L.cache = { key, val: rows }; return rows;
  }
  function dmgBar(m, attacker, defender) {
    if (!m) return '<div class="dmg"><i class="ko-n" style="width:0"></i><em><span>No damaging move</span></em></div>';
    const w = Math.min(100, Math.round(m.max * 100));
    const badge = UI.Info ? UI.Info.labMoveBadge(m.name, attacker, defender) : '';
    return `<div class="dmg" title="${esc(m.name)} ${(m.min * 100).toFixed(1)} to ${(m.max * 100).toFixed(1)}% of max HP"><i class="ko-${Dmg.koClass(m)}" style="width:${w}%"></i><em><span>${esc(m.name)}</span><span>${(m.min * 100).toFixed(0)}–${(m.max * 100).toFixed(0)}%</span></em></div><div class="info-lab-sub"><span class="small muted">${esc(Dmg.koText(m))}${m.spread ? ' · spread' : ''}</span>${badge}</div>`;
  }
  function damageHtml(t) {
    const th = threats(); const rows = computeDamage(t, th);
    let h = '<div class="muted small">Each bar is the best damaging move at all 16 damage rolls, as a share of the target\'s full HP. Red can knock out in one hit, gold likely in two, cyan in three. Spread moves are shown as they hit two targets. Items like Focus Sash and berries are not counted. Threat sets are the most common set from the usage data. Tap <b>i</b> on any move for effects, STAB, type chart and full rules.</div>';
    h += t.sets.map((me, i) => {
      const r = rows[i]; const ohko = r.filter(x => x.out.best && x.out.best.ohko >= 1).length; const ohkoMaybe = r.filter(x => x.out.best && x.out.best.ohko > 0).length; const hit = r.filter(x => x.inn.best && x.inn.best.ohko > 0).length;
      const form = Core.battleForm(me, false);
      return `<details class="card drawer-card" ${i === 0 ? 'open' : ''} style="padding:10px 12px"><summary style="cursor:pointer;display:flex;gap:10px;align-items:center;list-style:none">${Sprites.mon(me.species, { size: 40, types: form.types })}<span class="grow"><b style="font-family:var(--display);font-size:20px;letter-spacing:.04em;text-transform:uppercase">${esc(me.species)}</b><span class="small muted" style="display:block">Can OHKO ${ohkoMaybe} of ${th.length} threats (${ohko} for sure) · ${hit} of them can OHKO it</span></span></summary>
<div class="row tight" style="margin-top:8px"><button class="btn small" data-act="lab-sweep" data-i="${i}">Sweep top 70 meta</button></div>
${L.sweeps[me.species + '|' + L.weather + '|' + L.terrain] || ''}
<div style="margin-top:8px">${th.map((x, j) => `<div class="mrow"><div class="who">${Sprites.mon(x.n, { size: 26, types: (A.db.byName.get(x.n) || { t: [] }).t })}<span>${esc(x.n)}${x.pinned ? ' ★' : ''}</span></div><div class="pair"><div><div class="lbl">${esc(me.species)} hits</div>${dmgBar(r[j].out.best, me, x.set)}</div><div><div class="lbl">It hits back</div>${dmgBar(r[j].inn.best, x.set, me)}${r[j].inn.best && r[j].inn.best.ohko > 0 ? `<button class="btn small" style="margin-top:4px" data-act="lab-bulk" data-i="${i}" data-j="${j}">Min bulk to live</button><div class="small muted">${L.bulk[t.id + '|' + me.species + '|' + x.n + '|' + L.weather + '|' + L.terrain] || ''}</div>` : ''}</div></div></div>`).join('')}</div></details>`;
    }).join('');
    return h;
  }

  // ---------- speed ----------
  function speedHtml(t) {
    const th = threats();
    const scn = { weather: L.weather, terrain: L.terrain, unburden: L.unburden };
    const mine = t.sets.map(s => { const r = Dmg.speedOf(s, scn); return { n: s.species, spe: L.tw ? r.spe * 2 : r.spe, notes: r.notes.concat(L.tw ? ['Tailwind'] : []), mine: true }; });
    const them = th.map(x => { const r = Dmg.speedOf(x.set, scn); return { n: x.n, spe: L.twOpp ? r.spe * 2 : r.spe, notes: r.notes.concat(L.twOpp ? ['Tailwind'] : []), mine: false }; });
    const all = mine.concat(them).sort((a, b) => L.tr ? a.spe - b.spe : b.spe - a.spe);
    const mx = Math.max(...all.map(x => x.spe), 1);
    const order = L.tr ? 'Trick Room is up: the slowest move first.' : 'Fastest moves first.';
    let h = `<div class="muted small">${order} Under Tailwind the side's Speed doubles. Weather, terrain and Unburden are applied to the Pokémon whose abilities react to them. Choice Scarf is included. Priority moves ignore all of this.</div>`;
    h += '<div class="card flat" style="margin-top:8px">' + all.map(x => `<div class="speed-row ${x.mine ? 'mine' : 'them'}"><span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${esc(x.n)}">${esc(x.n)}</span><span class="trk" title="${esc(x.notes.join(', '))}"><i style="width:${(x.spe / mx * 100).toFixed(1)}%"></i></span><span class="mono">${x.spe}</span></div>`).join('') + '</div>';
    const notes = all.filter(x => x.notes.some(n => !/ready$|off$/.test(n) && n !== 'Tailwind'));
    if (notes.length) h += `<div class="small muted" style="margin-top:6px">Modifiers: ${notes.map(x => `${esc(x.n)} (${esc(x.notes.filter(n => n !== 'Tailwind').join(', '))})`).join('; ')}.</div>`;
    // who your team outspeeds
    h += '<div class="card flat" style="margin-top:8px"><b>Your team vs the threats</b>' + mine.map(m => { const faster = them.filter(x => L.tr ? m.spe < x.spe : m.spe > x.spe).length; const tied = them.filter(x => x.spe === m.spe).length; return `<div class="row spread small" style="padding:3px 0"><span>${esc(m.n)}</span><span class="mono">goes first against ${faster} of ${them.length}${tied ? ` (${tied} tied)` : ''}</span></div>`; }).join('') + '</div>';
    return h;
  }

  UI.views.lab = () => {
    const teams = Store.list();
    if (!teams.length) return `<div class="stack"><h2>Telemetry lab</h2><div class="card"><p>Build or import a team first. The lab runs the damage and speed numbers for a saved team.</p><button class="btn primary" data-act="lab-home">Go to my teams</button></div></div>`;
    const t = curTeam(); L.team = t.id;
    const opt = (id, label, opts, val) => `<label class="f" style="flex:1;min-width:120px"><span>${label}</span><select id="${id}" data-chg="lab-f" data-k="${id.replace('lab-', '')}">${opts.map(o => `<option value="${o[0]}"${val === o[0] ? ' selected' : ''}>${o[1]}</option>`).join('')}</select></label>`;
    let body = '';
    { try { body = L.view === 'damage' ? damageHtml(t) : speedHtml(t); } catch (e) { console.error(e); body = `<div class="card err">The lab could not calculate this team: ${esc(e.message || e)}. Check that every Pokémon has legal moves on the Sets tab.</div>`; } }
    const pins = (Store.prefs.pinned || []);
    return `<div class="stack">
<div class="row spread"><h2>Telemetry lab</h2><span class="pill gold">${esc(A.db.label)}</span></div>
<div class="card flat stack">
 <div class="row"><label class="f" style="flex:2;min-width:180px"><span>Team</span><select id="lab-team" data-chg="lab-f" data-k="team">${teams.map(x => `<option value="${esc(x.id)}"${x.id === t.id ? ' selected' : ''}>${esc(x.name || 'Untitled team')}</option>`).join('')}</select></label>
 <label class="f" style="width:110px"><span>Threats</span><select id="lab-n" data-chg="lab-f" data-k="n">${[8, 10, 12, 16].map(n => `<option${L.n === n ? ' selected' : ''}>${n}</option>`).join('')}</select></label></div>
 <div class="row">${opt('lab-weather', 'Weather', [['none', 'None'], ['sun', 'Sun'], ['rain', 'Rain'], ['sand', 'Sand'], ['snow', 'Snow']], L.weather)}${opt('lab-terrain', 'Terrain', [['none', 'None'], ['electric', 'Electric'], ['grassy', 'Grassy'], ['psychic', 'Psychic'], ['misty', 'Misty']], L.terrain)}</div>
 ${L.view === 'speed' ? `<div class="row tight"><button class="chip-btn" aria-pressed="${L.tw}" data-act="lab-tog" data-k="tw">Your Tailwind</button><button class="chip-btn" aria-pressed="${L.twOpp}" data-act="lab-tog" data-k="twOpp">Their Tailwind</button><button class="chip-btn" aria-pressed="${L.tr}" data-act="lab-tog" data-k="tr">Trick Room</button><button class="chip-btn" aria-pressed="${L.unburden}" data-act="lab-tog" data-k="unburden">Unburden active</button></div>` : ''}
 <div class="view-toggle" role="group" aria-label="View"><button class="chip-btn" aria-pressed="${L.view === 'damage'}" data-act="lab-view" data-k="damage">Damage</button><button class="chip-btn" aria-pressed="${L.view === 'speed'}" data-act="lab-view" data-k="speed">Speed</button></div>
 ${pins.length ? `<div class="small muted">Pinned threats: ${pins.map(esc).join(', ')}. Pin more from the Database.</div>` : '<div class="small muted">Tip: pin a Pokémon from the Database to add it to the threat list.</div>'}
</div>
<div id="lab-body" class="stack">${body}</div>
</div>`;
  };

  Object.assign(UI.changes, {
    'lab-f': (el) => { const k = el.dataset.k; L[k] = k === 'n' ? +el.value : el.value; UI.rerender(true); },
  });
  Object.assign(UI.actions, {
    'lab-view': (el) => { L.view = el.dataset.k; UI.rerender(true); },
    'lab-tog': (el) => { L[el.dataset.k] = !L[el.dataset.k]; UI.rerender(true); },
    'lab-home': () => { location.hash = ''; },
    'lab-sweep': (el) => {
      if (typeof CalcMeta === 'undefined') return;
      const t = curTeam(); if (!t) return;
      const me = t.sets[+el.dataset.i];
      const key = me.species + '|' + L.weather + '|' + L.terrain;
      const parts = (me.moves || []).filter(Boolean).map(mv => {
        const sw = CalcMeta.sweepMeta(me, mv, A.meta.teams, calcMovePct, 70);
        const b = sw.buckets;
        return `<div class="small" style="margin-top:4px"><b>${esc(mv)}:</b> OHKO ${b.ohko.length} · Roll ${b.roll.length} · 2HKO ${b.two.length} · 3HKO ${b.three.length} · 4+ ${b.fourPlus.length} · Imm ${b.immune.length} <span class="muted">(${sw.ms} ms)</span></div>`;
      }).join('');
      L.sweeps[key] = `<div class="card flat" style="margin-top:6px;padding:8px 10px">${parts || '<span class="small muted">No moves</span>'}</div>`;
      UI.rerender(true);
    },
    'lab-bulk': (el) => {
      if (typeof CalcMeta === 'undefined') return;
      const t = curTeam(); if (!t) return;
      const i = +el.dataset.i, j = +el.dataset.j;
      const me = t.sets[i], th = threats()[j];
      if (!me || !th) return;
      const inn = Dmg.matchup(th.set, me, { weather: L.weather, terrain: L.terrain }).best;
      if (!inn) return;
      const stat = inn.cat === 'Physical' ? 'def' : 'spd';
      const label = stat === 'def' ? 'Def' : 'SpD';
      const res = CalcMeta.minBulkToSurvive(th.set, inn.name, me, stat, calcMovePct);
      const newTotal = Core.spTotal(me) + res.extraPoints;
      const key = t.id + '|' + me.species + '|' + th.n + '|' + L.weather + '|' + L.terrain;
      L.bulk[key] = res.survives
        ? `Lives ${esc(inn.name)} at ${res.targetPoints} ${label} (+${res.extraPoints}${newTotal > 66 ? `, trim ${newTotal - 66} from another stat` : ''})`
        : `Still KO'd at 32 ${label} (check HP too)`;
      UI.rerender(true);
    },
  });
})();
