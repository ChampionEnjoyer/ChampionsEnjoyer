// Shared descriptions, STAB (base vs battle/Mega form), type matchups, meta matchups, and linkifier.
(function () {
  'use strict';
  const { A, esc, $ } = UI;
  const toId = (s) => (globalThis.Core && Core.toId ? Core.toId(s) : String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''));

  const CONV = { aerilate: 'Flying', pixilate: 'Fairy', refrigerate: 'Ice', galvanize: 'Electric', dragonize: 'Dragon', normalize: 'Normal' };
  const CONV_BOOST = { aerilate: 1.2, pixilate: 1.2, refrigerate: 1.2, galvanize: 1.2, dragonize: 1.2, normalize: 1.2 };
  const FIXED_DMG_IDS = new Set(['superfang', 'ruination', 'naturesmadness', 'endeavor', 'finalgambit', 'fissure', 'sheercold', 'guillotine', 'horndrill', 'counter', 'mirrorcoat', 'metalburst', 'seismictoss', 'nightshade', 'psywave', 'sonicboom', 'dragonrage']);
  const TARGET_LABEL = {
    normal: 'Single target', any: 'Any single target', randomNormal: 'Random foe',
    allAdjacentFoes: 'Spread (both foes)', allAdjacent: 'Spread (all others)',
    self: 'Self', adjacentAlly: 'One ally', adjacentAllyOrSelf: 'Self or ally',
    allySide: 'Your side', allyTeam: 'Your team', allies: 'All allies',
    foeSide: 'Foe side', all: 'Entire field', scripted: 'Attacker last hit',
  };
  const AB_DEF_NOTE = {
    levitate: 'Immune: Ground', flashfire: 'Immune: Fire (+50% Fire on hit)', wellbakedbody: 'Immune: Fire (+2 Def)',
    waterabsorb: 'Immune: Water (heals 25%)', stormdrain: 'Immune: Water (redirects, +1 SpA)',
    dryskin: 'Immune: Water (heals) · 1.25× Fire', voltabsorb: 'Immune: Electric (heals 25%)',
    lightningrod: 'Immune: Electric (redirects, +1 SpA)', motordrive: 'Immune: Electric (+1 Spe)',
    sapsipper: 'Immune: Grass (+1 Atk)', eartheater: 'Immune: Ground (heals 25%)',
    thickfat: '½× Fire & Ice', heatproof: '½× Fire', waterbubble: '½× Fire (2× Water moves)',
    fluffy: '2× Fire (½× contact)', purifyingsalt: '½× Ghost (no status)',
  };

  // Context registry so buttons only pass short keys instead of serialized JSON sets
  const ctxMap = new Map();
  const ctxKeys = new Map();
  let ctxSeq = 0;
  function regCtx(set) {
    if (!set || !set.species) return '';
    const sig = [set.species, set.item || '', set.ability || '', (set.moves || []).join(',')].join('|');
    if (ctxKeys.has(sig)) return ctxKeys.get(sig);
    if (ctxMap.size > 400) { ctxMap.clear(); ctxKeys.clear(); }
    const k = 'c' + (++ctxSeq);
    ctxMap.set(k, { species: set.species, item: set.item || '', ability: set.ability || '', moves: (set.moves || []).slice() });
    ctxKeys.set(sig, k);
    return k;
  }
  const getCtx = (k) => (k ? ctxMap.get(k) || null : null);

  // Navigation stack for stepping back across popups
  const navStack = [];
  const origClose = UI.closeDialog;
  UI.closeDialog = () => { navStack.length = 0; return origClose(); };

  // Dex getters
  const dex = () => { try { return Core.dex(); } catch (e) { return null; } };
  const txEntry = (bucket, nameOrId) => {
    const map = globalThis.DEX_TEXT && globalThis.DEX_TEXT[bucket];
    return map ? (map[toId(nameOrId)] || null) : null;
  };
  function moveObj(name) {
    if (!name) return null;
    const d = dex(); if (!d) return null;
    try {
      const m = d.moves.get(name);
      if (!m || !m.exists) return null;
      if (m.shortDesc || m.desc) return m;
      const tx = txEntry('moves', m.id || name);
      return tx ? Object.assign({}, m, { shortDesc: tx.s || tx.d || '', desc: tx.d || tx.s || '' }) : m;
    } catch (e) { return null; }
  }
  function itemObj(name) {
    if (!name) return null;
    const d = dex();
    let it = null;
    if (d) { try { const x = d.items.get(name); if (x && x.exists) it = x; } catch (e) { /* ignore */ } }
    const dbi = A.db && A.db.itemByName ? A.db.itemByName.get(name) : null;
    if (!it && !dbi) return null;
    const id = (it && it.id) || toId(name);
    const tx = txEntry('items', id);
    return {
      exists: true,
      name: (it && it.name) || (dbi && dbi.n) || name,
      id,
      shortDesc: (it && it.shortDesc) || (tx && (tx.s || tx.d)) || (dbi && dbi.desc) || (it && it.desc) || '',
      desc: (it && it.desc) || (tx && tx.d) || (dbi && dbi.fullDesc) || '',
      megaStone: !!(it && it.megaStone) || !!(dbi && dbi.mega),
      fling: it && it.fling ? it.fling : null,
    };
  }
  function abilityObj(name) {
    if (!name) return null;
    const d = dex(); if (!d) return null;
    try {
      const a = d.abilities.get(name);
      if (!a || !a.exists) return null;
      if (a.shortDesc || a.desc) return a;
      const tx = txEntry('abilities', a.id || name);
      return tx ? Object.assign({}, a, { shortDesc: tx.s || tx.d || '', desc: tx.d || tx.s || '' }) : a;
    } catch (e) { return null; }
  }

  // Move effective type under ability conversions (-ate, Dragonize, Liquid Voice, Normalize)
  function effTypeFor(m, abilityName) {
    if (!m) return { type: '', original: '', converted: false, via: '', boost: 1 };
    const orig = m.type;
    const ab = toId(abilityName);
    if (m.category !== 'Status' && orig === 'Normal' && CONV[ab]) {
      return { type: CONV[ab], original: orig, converted: true, via: abilityName, boost: CONV_BOOST[ab] || 1 };
    }
    if (m.category !== 'Status' && ab === 'liquidvoice' && m.flags && m.flags.sound && orig !== 'Water') {
      return { type: 'Water', original: orig, converted: true, via: abilityName, boost: 1 };
    }
    if (m.category !== 'Status' && ab === 'normalize' && orig !== 'Normal') {
      return { type: 'Normal', original: orig, converted: true, via: abilityName, boost: 1.2 };
    }
    return { type: orig, original: orig, converted: false, via: '', boost: 1 };
  }

  // Type effectiveness helpers (handles Freeze-Dry, Flying Press, Thousand Arrows)
  function singleTypeMult(m, effType, defType) {
    if (m && m.id === 'freezedry' && defType === 'Water') return 2;
    if (m && m.id === 'thousandarrows' && defType === 'Flying') return 1;
    let mult = Core.typeMult([defType], effType, '', '');
    if (m && m.id === 'flyingpress') mult *= Core.typeMult([defType], 'Flying', '', '');
    return mult;
  }
  function vsDefMult(m, effType, defTypes, defAbility, defItem) {
    let mult = 1;
    if (m && (m.id === 'freezedry' || m.id === 'thousandarrows' || m.id === 'flyingpress')) {
      for (const dt of defTypes) mult *= singleTypeMult(m, effType, dt);
      const abItem = Core.typeMult([], effType, defAbility, defItem);
      if (abItem === 0) return 0;
      mult *= abItem;
      if (m.id === 'flyingpress') {
        const abItemF = Core.typeMult([], 'Flying', defAbility, defItem);
        if (abItemF === 0) return 0;
      }
      return mult;
    }
    return Core.typeMult(defTypes, effType, defAbility, defItem);
  }
  function typeChart(m, effType) {
    const strong = [], resist = [], immune = [];
    for (const dt of Core.TYPES) {
      const mult = singleTypeMult(m, effType, dt);
      if (mult === 0) immune.push(dt);
      else if (mult >= 2) strong.push(dt);
      else if (mult < 1) resist.push(dt);
    }
    return { strong, resist, immune };
  }
  function statusImmunities(m, effType) {
    if (!m || m.category !== 'Status') return [];
    const out = [];
    if (m.flags && m.flags.powder) out.push('Grass-types, Overcoat & Safety Goggles are immune (powder move).');
    if (m.id === 'thunderwave' || (effType === 'Electric' && m.status === 'par')) out.push('Ground-types are immune to Electric status moves.');
    if (m.id === 'willowisp') out.push('Fire-types cannot be burned.');
    if (m.status === 'psn' || m.status === 'tox') out.push('Poison- and Steel-types cannot be poisoned (unless Corrosion).');
    if (m.id === 'leechseed') out.push('Grass-types are immune to Leech Seed.');
    if (m.target && !['self', 'allySide', 'allyTeam', 'allies', 'adjacentAlly', 'adjacentAllyOrSelf', 'all', 'foeSide'].includes(m.target)) {
      out.push('If used with Prankster, Dark-types are immune.');
    }
    if (m.flags && m.flags.sound) out.push('Soundproof is immune; bypasses Substitute.');
    return out;
  }

  // STAB check for both base form and battle (Mega) form
  function stabInfo(m, setOrSpecies) {
    if (!m || !setOrSpecies) return null;
    const isSet = typeof setOrSpecies === 'object' && setOrSpecies.species;
    const spName = isSet ? setOrSpecies.species : (typeof setOrSpecies === 'string' ? setOrSpecies : '');
    if (!spName) return null;
    const sp = Core.specInfo(spName);
    if (!sp) return null;

    const isFixed = !!(m.damage) || FIXED_DMG_IDS.has(m.id);
    const canStab = m.category !== 'Status' && !isFixed;

    if (!isSet) {
      const baseType = m.type;
      const baseStab = canStab && (sp.t || []).includes(baseType);
      const megaNotes = [];
      (sp.mg || []).forEach(mg => {
        const eff = effTypeFor(m, (mg.abilities || [])[0] || '');
        const mgStab = canStab && (mg.types || []).includes(eff.type);
        if (mgStab && !baseStab) megaNotes.push(`gains STAB as ${mg.forme}`);
        else if (!mgStab && baseStab) megaNotes.push(`loses STAB as ${mg.forme}`);
      });
      return {
        canStab, hasBase: baseStab, hasBattle: baseStab,
        baseMult: baseStab ? 1.5 : 1, battleMult: baseStab ? 1.5 : 1,
        baseName: sp.n, battleName: sp.n, baseTypes: sp.t || [], battleTypes: sp.t || [],
        isMega: false, eff: { type: baseType, original: baseType, converted: false, via: '', boost: 1 },
        baseEff: { type: baseType, original: baseType, converted: false, via: '', boost: 1 },
        badge: baseStab ? 'STAB' : '', badgeCls: baseStab ? 'info-stab' : '',
        detail: !canStab ? (m.category === 'Status' ? 'Status move (no STAB).' : 'Fixed/variable damage move (does not receive STAB).')
          : (baseStab ? `1.5× STAB on ${sp.n} (${(sp.t || []).join('/')})` : `Not STAB on ${sp.n} (${(sp.t || []).join('/')})`) + (megaNotes.length ? ` · ${megaNotes.join('; ')}` : '') + '.',
      };
    }

    const base = Core.battleForm(setOrSpecies, false);
    const battle = Core.battleForm(setOrSpecies, true);
    const baseEff = effTypeFor(m, base.ability);
    const battleEff = effTypeFor(m, battle.ability);
    const hasBase = canStab && (base.types || []).includes(baseEff.type);
    const hasBattle = canStab && (battle.types || []).includes(battleEff.type);
    const baseMult = hasBase ? (toId(base.ability) === 'adaptability' ? 2 : 1.5) : 1;
    const battleMult = hasBattle ? (toId(battle.ability) === 'adaptability' ? 2 : 1.5) : 1;

    let badge = '', badgeCls = '', detail = '';
    if (!canStab) {
      detail = m.category === 'Status' ? 'Status move (no STAB).' : 'Fixed damage move (does not receive STAB).';
    } else if (battle.mega) {
      if (hasBase && hasBattle) {
        badge = battleMult === 2 ? '2× STAB' : 'STAB';
        badgeCls = 'info-stab';
        detail = baseMult !== battleMult
          ? `${baseMult}× STAB on ${base.name} (${base.types.join('/')}) → ${battleMult}× STAB as ${battle.name} (${battle.types.join('/')})`
          : `${battleMult}× STAB on both ${base.name} (${base.types.join('/')}) and ${battle.name} (${battle.types.join('/')})`;
      } else if (!hasBase && hasBattle) {
        badge = 'Mega STAB';
        badgeCls = 'info-stab info-stab-gain';
        detail = `No STAB on ${base.name} (${base.types.join('/')}) → gains ${battleMult}× STAB as ${battle.name} (${battle.types.join('/')})`;
      } else if (hasBase && !hasBattle) {
        badge = 'Base STAB';
        badgeCls = 'info-stab info-stab-lose';
        detail = `${baseMult}× STAB on ${base.name} (${base.types.join('/')}) → loses STAB as ${battle.name} (${battle.types.join('/')})`;
      } else {
        detail = `Not STAB on ${base.name} (${base.types.join('/')}) or ${battle.name} (${battle.types.join('/')})`;
      }
    } else {
      if (hasBase) {
        badge = baseMult === 2 ? '2× STAB' : 'STAB';
        badgeCls = 'info-stab';
        detail = `${baseMult}× STAB on ${base.name} (${base.types.join('/')})${baseMult === 2 ? ' via Adaptability' : ''}`;
      } else {
        detail = `Not STAB on ${base.name} (${base.types.join('/')})`;
      }
    }
    return {
      canStab, hasBase, hasBattle, baseMult, battleMult,
      baseName: base.name, battleName: battle.name,
      baseTypes: base.types || [], battleTypes: battle.types || [],
      isMega: !!battle.mega, eff: battleEff, baseEff, badge, badgeCls, detail,
    };
  }

  // Meta matchup counts & top Pokémon (cached per meta reference + length + move + effective type)
  let metaCache = { metaRef: null, len: 0, map: new Map() };
  function metaMatchups(m, effType) {
    if (!m || m.category === 'Status' || !A.meta || !Array.isArray(A.meta.teams) || !A.meta.teams.length) return null;
    if (metaCache.metaRef !== A.meta || metaCache.len !== A.meta.teams.length) {
      metaCache = { metaRef: A.meta, len: A.meta.teams.length, map: new Map() };
    }
    const key = m.id + '|' + effType;
    if (metaCache.map.has(key)) return metaCache.map.get(key);

    const teams = A.meta.teams;
    let teamsWeak = 0, teamsResist = 0, teamsImmune = 0;
    const mons = new Map();
    for (const t of teams) {
      let tw = false, tr = false, ti = false;
      const w = +t.uses || 1;
      for (const s of (t.team || [])) {
        const f = Core.battleForm(s, true);
        const mult = vsDefMult(m, effType, f.types || [], f.ability, f.mega ? '' : s.item);
        if (mult >= 2) tw = true;
        else if (mult === 0) ti = true;
        else if (mult < 1) tr = true;
        const mk = f.name + '|' + mult;
        const prev = mons.get(mk);
        if (prev) prev.uses += w;
        else mons.set(mk, { name: f.name, species: s.species, mult, uses: w });
      }
      if (tw) teamsWeak++;
      if (tr) teamsResist++;
      if (ti) teamsImmune++;
    }
    const dedupe = (pred) => {
      const seen = new Map();
      for (const x of mons.values()) {
        if (!pred(x.mult)) continue;
        const cur = seen.get(x.species);
        if (!cur || x.uses > cur.uses || x.mult > cur.mult) seen.set(x.species, x);
      }
      return [...seen.values()].sort((a, b) => b.uses - a.uses).slice(0, 6);
    };
    const res = {
      totalTeams: teams.length, teamsWeak, teamsResist, teamsImmune,
      weak: dedupe(v => v >= 2),
      resist: dedupe(v => v > 0 && v < 1),
      immune: dedupe(v => v === 0),
    };
    metaCache.map.set(key, res);
    return res;
  }

  function moveFlagsList(m) {
    const out = [];
    if (!m) return out;
    const f = m.flags || {};
    if (f.contact) out.push('Contact');
    if (f.protect) out.push('Blocked by Protect');
    else if (m.target !== 'self' && m.target !== 'allySide' && m.target !== 'allyTeam') out.push('Ignores Protect');
    if (f.bypasssub) out.push('Bypasses Substitute');
    if (f.sound) out.push('Sound');
    if (f.punch) out.push('Punch');
    if (f.slicing) out.push('Slicing');
    if (f.bite) out.push('Biting');
    if (f.pulse) out.push('Pulse/Aura');
    if (f.bullet) out.push('Ball/Bomb');
    if (f.wind) out.push('Wind');
    if (f.powder) out.push('Powder');
    if (f.charge) out.push('2-turn charge');
    if (f.recharge) out.push('Recharge turn');
    if (f.heal) out.push('Healing');
    if (m.multihit) out.push(Array.isArray(m.multihit) ? `Multi-hit (${m.multihit[0]}–${m.multihit[1]}×)` : `Hits ${m.multihit}×`);
    if (m.recoil) out.push(`Recoil ${Math.round(m.recoil[0] / m.recoil[1] * 100)}%`);
    if (m.drain) out.push(`Drains ${Math.round(m.drain[0] / m.drain[1] * 100)}%`);
    if (m.willCrit) out.push('Always crits');
    else if (m.critRatio && m.critRatio > 1) out.push('High crit ratio');
    if (m.priority) out.push(`Priority ${m.priority > 0 ? '+' : ''}${m.priority}`);
    return out;
  }

  const fmtBP = (m) => m.category === 'Status' ? '—' : (m.basePower > 0 ? `${m.basePower} BP` : 'Var BP');
  const fmtAcc = (m) => m.accuracy === true ? '—' : `${m.accuracy}%`;
  const catShort = (c) => c === 'Physical' ? 'Phys' : c === 'Special' ? 'Spec' : 'Stat';
  const multLabel = (x) => x === 0 ? '0×' : x === 0.25 ? '¼×' : x === 0.5 ? '½×' : x + '×';

  // Reusable info button (never nested inside another button!)
  function icoBtn(kind, name, set, extra) {
    if (!name) return '';
    const ck = set ? regCtx(set) : '';
    return `<button type="button" class="info-ico${extra ? ' ' + extra : ''}" data-act="info-open" data-kind="${esc(kind)}" data-n="${esc(name)}"${ck ? ` data-ctx="${esc(ck)}"` : ''} aria-label="Details for ${esc(name)}" title="Details & full rules">i</button>`;
  }

  // Inline snippets for Team -> Sets and Evolve set inspector
  function formNote(set) {
    if (!set || !set.species) return '';
    const mg = Core.megaOf(set); if (!mg) return '';
    return `<div class="info-inline info-mega-note"><span class="info-tag accent">Mega ${esc(mg.forme)}</span> <span class="small muted">${esc(mg.types.join('/'))} · ${esc(mg.abilities[0])}</span></div>`;
  }
  function itemInline(set) {
    if (!set || !set.item) return '';
    const it = itemObj(set.item); if (!it) return '';
    const mg = Core.megaOf(set);
    const desc = it.shortDesc || (mg ? `Lets ${set.species} Mega Evolve into ${mg.forme}.` : '');
    return `<div class="info-inline"><div class="info-meta">${mg ? `<span class="info-tag gold">Mega Stone</span>` : ''}<span class="info-desc grow">${esc(desc)}</span>${icoBtn('item', it.name, set)}</div></div>`;
  }
  function abilityInline(set) {
    if (!set || !set.ability) return '';
    const ab = abilityObj(set.ability); if (!ab) return '';
    const defNote = AB_DEF_NOTE[toId(ab.name)];
    const mg = Core.megaOf(set);
    let h = `<div class="info-inline"><div class="info-meta">${defNote ? `<span class="info-tag cyan">${esc(defNote)}</span>` : ''}<span class="info-desc grow">${esc(ab.shortDesc || ab.desc || '')}</span>${icoBtn('ability', ab.name, set)}</div>`;
    if (mg && mg.abilities && mg.abilities[0] && mg.abilities[0] !== set.ability) {
      const mab = abilityObj(mg.abilities[0]);
      if (mab) {
        const mDef = AB_DEF_NOTE[toId(mab.name)];
        h += `<div class="info-meta" style="margin-top:3px"><span class="info-tag gold">Mega</span><b class="small">${esc(mab.name)}</b>${mDef ? `<span class="info-tag cyan">${esc(mDef)}</span>` : ''}<span class="info-desc grow">${esc(mab.shortDesc || mab.desc || '')}</span>${icoBtn('ability', mab.name, set)}</div>`;
      }
    }
    return h + '</div>';
  }
  function moveInline(set, moveName) {
    if (!moveName) return '';
    const m = moveObj(moveName); if (!m) return '';
    const st = stabInfo(m, set);
    const eff = st ? st.eff : { type: m.type, converted: false, via: '' };
    const isSpread = m.target === 'allAdjacentFoes' || m.target === 'allAdjacent';
    const parts = [
      `<span class="tchip t-${esc(eff.type)}">${esc(eff.type)}</span>`,
      `<span class="info-tag">${catShort(m.category)}</span>`,
    ];
    if (m.category !== 'Status') parts.push(`<span class="info-tag mono">${fmtBP(m)}</span>`);
    if (m.accuracy !== true) parts.push(`<span class="info-tag mono">${m.accuracy}%</span>`);
    if (m.priority) parts.push(`<span class="info-tag mono">${m.priority > 0 ? '+' : ''}${m.priority}</span>`);
    if (isSpread) parts.push(`<span class="info-tag">Spread</span>`);
    if (st && st.badge) parts.push(`<span class="${st.badgeCls}">${esc(st.badge)}</span>`);
    if (eff.converted) parts.push(`<span class="info-tag gold">${esc(eff.original)}→${esc(eff.type)}</span>`);

    let effLine = '';
    if (m.category !== 'Status') {
      const ch = typeChart(m, eff.type);
      const bits = [];
      if (ch.strong.length) bits.push(`<span class="ie-good"><b>2×</b> ${esc(ch.strong.join(', '))}</span>`);
      if (ch.resist.length) bits.push(`<span class="ie-bad"><b>½×</b> ${esc(ch.resist.join(', '))}</span>`);
      if (ch.immune.length) bits.push(`<span class="ie-zero"><b>0×</b> ${esc(ch.immune.join(', '))}</span>`);
      const mm = metaMatchups(m, eff.type);
      if (mm) bits.push(`<span class="ie-meta">Meta: ${mm.teamsWeak}W / ${mm.teamsResist}R${mm.teamsImmune ? ' / ' + mm.teamsImmune + 'I' : ''}</span>`);
      if (bits.length) effLine = `<div class="info-eff">${bits.join(' ')}</div>`;
    } else {
      const simm = statusImmunities(m, eff.type);
      if (simm.length) effLine = `<div class="info-eff"><span class="ie-zero">${esc(simm[0])}</span></div>`;
    }
    return `<div class="info-inline"><div class="info-meta">${parts.join('')}<span class="grow"></span>${icoBtn('move', m.name, set)}</div>${(m.shortDesc || m.desc) ? `<div class="info-desc">${esc(m.shortDesc || m.desc)}</div>` : ''}${effLine}</div>`;
  }

  // Used inside ui-lab.js damage bar
  function labMoveBadge(moveName, attacker, defender) {
    const m = moveObj(moveName); if (!m) return '';
    const st = stabInfo(m, attacker);
    const eff = st ? st.eff : { type: m.type };
    let multHtml = '';
    if (defender && defender.species) {
      const df = Core.battleForm(defender, true);
      const mult = vsDefMult(m, eff.type, df.types || [], df.ability, df.mega ? '' : defender.item);
      const cls = mult >= 2 ? 'ie-good' : mult === 0 ? 'ie-zero' : mult < 1 ? 'ie-bad' : 'muted';
      multHtml = `<span class="info-tag mono ${cls}">${multLabel(mult)}</span>`;
    }
    return `<div class="info-lab-row"><span class="tchip t-${esc(eff.type)}">${esc(eff.type)}</span>${st && st.badge ? `<span class="${st.badgeCls}">${esc(st.badge)}</span>` : ''}${multHtml}${icoBtn('move', m.name, attacker, 'info-ico-xs')}</div>`;
  }

  // Item full-rules snippet (for ui-db.js openItem as well)
  function itemFullHtml(name) {
    const it = itemObj(name); if (!it) return '';
    const extras = [];
    if (it.desc && it.desc !== it.shortDesc) extras.push(`<p class="small">${esc(it.desc)}</p>`);
    if (it.fling && it.fling.basePower) extras.push(`<div class="small muted">Fling power: <b class="mono">${it.fling.basePower}</b>${it.fling.status ? ` (inflicts ${esc(it.fling.status)})` : ''}.</div>`);
    if (!extras.length) return '';
    return `<details class="info-full"><summary>Full rules & details</summary><div class="info-full-body">${extras.join('')}</div></details>`;
  }

  // Shared dialog renderer
  function open(kind, name, opts) {
    opts = opts || {};
    if (!opts.fromDialog && !opts.backFn) navStack.length = 0;
    if (opts.backFn) navStack.push({ label: opts.backLabel || 'Back', fn: opts.backFn });
    else if (opts.fromDialog && A._lastInfoOpen) navStack.push(A._lastInfoOpen);

    const back = navStack.length ? navStack[navStack.length - 1] : null;
    const backBtn = back ? `<button type="button" class="btn small info-back" data-act="info-back">← ${esc(back.label)}</button>` : '';
    let body = '';
    const curSnapshot = { label: name, fn: () => open(kind, name, { set: opts.set, species: opts.species, fromPop: true }) };
    A._lastInfoOpen = curSnapshot;

    if (kind === 'move') {
      const m = moveObj(name);
      if (!m) { UI.toast('Move details not found for ' + name); return; }
      const st = stabInfo(m, opts.set || opts.species || null);
      const eff = st ? st.eff : { type: m.type, original: m.type, converted: false, via: '', boost: 1 };
      const altItem = itemObj(m.name);
      const ch = m.category !== 'Status' ? typeChart(m, eff.type) : null;
      const mm = m.category !== 'Status' ? metaMatchups(m, eff.type) : null;
      const simm = statusImmunities(m, eff.type);
      const flags = moveFlagsList(m);
      const hasMoreDesc = m.desc && m.desc !== m.shortDesc;

      const chipRow = (list, cls, mult) => list.length
        ? `<div class="info-type-row"><span class="info-type-lbl ${cls}">${mult}</span><div class="row tight">${list.map(t => `<span class="tchip t-${esc(t)}">${esc(t)}</span>`).join('')}</div></div>`
        : '';
      const monRow = (list, lbl, cls) => list.length
        ? `<div class="info-meta-sub"><span class="small ${cls}"><b>${lbl}:</b></span> <span class="row tight">${list.map(x => `<button type="button" class="chip-btn info-mon-chip" data-act="info-species" data-n="${esc(x.species)}">${esc(x.species)}${x.mult >= 4 ? ' 4×' : x.mult === 0.25 ? ' ¼×' : ''}</button>`).join('')}</span></div>`
        : '';

      body = `<div class="stack">
        ${backBtn}
        <div class="row spread" style="align-items:flex-start"><div class="grow"><h2 style="font-size:28px;margin:0">${esc(m.name)}</h2><div class="row tight" style="margin-top:4px"><span class="tchip t-${esc(eff.type)}">${esc(eff.type)}</span><span class="tag">${esc(m.category)}</span>${eff.converted ? `<span class="tag gold">${esc(eff.original)} → ${esc(eff.type)} via ${esc(eff.via)}${eff.boost > 1 ? ' (+20%)' : ''}</span>` : ''}${st && st.badge ? `<span class="${st.badgeCls}">${esc(st.badge)}</span>` : ''}</div></div>${altItem ? `<button type="button" class="btn small" data-act="info-open" data-kind="item" data-n="${esc(altItem.name)}" data-from-dlg="1">Item version →</button>` : ''}</div>
        <div class="info-stats">
          <div><span>Power</span><b class="mono">${m.category === 'Status' ? '—' : (m.basePower || 'Var')}</b></div>
          <div><span>Accuracy</span><b class="mono">${fmtAcc(m)}</b></div>
          <div><span>PP</span><b class="mono">${m.pp || '—'}</b></div>
          <div><span>Target</span><b>${esc(TARGET_LABEL[m.target] || m.target || 'Single')}</b></div>
          ${m.priority ? `<div><span>Priority</span><b class="mono">${m.priority > 0 ? '+' : ''}${m.priority}</b></div>` : ''}
        </div>
        ${st ? `<div class="card flat info-box"><div class="small muted">STAB CHECK</div><div class="small" style="margin-top:2px">${esc(st.detail)}</div></div>` : ''}
        <div><div class="small muted">EFFECT</div><p style="margin:3px 0 0">${esc(m.shortDesc || m.desc || 'No description available.')}</p></div>
        ${ch ? `<div class="card flat info-box"><div class="small muted" style="margin-bottom:5px">SINGLE-TYPE MATCHUPS${m.id === 'freezedry' ? ' (Freeze-Dry hits Water 2×)' : m.id === 'flyingpress' ? ' (Fighting + Flying)' : m.id === 'thousandarrows' ? ' (hits Flying 1×)' : ''}</div>${chipRow(ch.strong, 'ie-good', 'Strong vs (2×)')}${chipRow(ch.resist, 'ie-bad', 'Resisted (½×)')}${chipRow(ch.immune, 'ie-zero', 'No effect (0×)')}${!ch.strong.length && !ch.resist.length && !ch.immune.length ? '<div class="small muted">Neutral against all single types.</div>' : ''}</div>` : ''}
        ${mm ? `<div class="card flat info-box"><div class="small muted">VS CURRENT META (${mm.totalTeams} TOP TEAMS)</div><div class="row tight" style="margin:5px 0"><span class="pill good">${mm.teamsWeak} teams have a weak mon</span><span class="pill bad">${mm.teamsResist} have a resist</span>${mm.teamsImmune ? `<span class="pill">${mm.teamsImmune} have an immunity</span>` : ''}</div>${monRow(mm.weak, 'Weak', 'ie-good')}${monRow(mm.resist, 'Resists', 'ie-bad')}${monRow(mm.immune, 'Immune', 'ie-zero')}</div>` : ''}
        ${simm.length ? `<div class="card flat info-box"><div class="small muted">IMMUNITIES & NOTES</div><ul class="small" style="margin:4px 0 0 16px;padding:0">${simm.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
        ${(hasMoreDesc || flags.length) ? `<details class="info-full"><summary>Full rules & mechanics</summary><div class="info-full-body">${hasMoreDesc ? `<p class="small">${esc(m.desc)}</p>` : ''}${flags.length ? `<div class="row tight" style="margin-top:6px">${flags.map(f => `<span class="tag">${esc(f)}</span>`).join('')}</div>` : ''}</div></details>` : ''}
        <div class="row"><button type="button" class="btn" data-act="dlg-close">Close</button></div>
      </div>`;
    } else if (kind === 'item') {
      const it = itemObj(name);
      if (!it) { UI.toast('Item details not found for ' + name); return; }
      const dbi = A.db && A.db.itemByName ? A.db.itemByName.get(it.name) : null;
      const altMove = moveObj(it.name);
      const users = dbi && dbi.users ? dbi.users : [];
      body = `<div class="stack">
        ${backBtn}
        <div class="row" style="flex-wrap:nowrap">${globalThis.Sprites ? Sprites.item(it.name, { size: 56 }) : ''}<div class="grow"><h2 style="font-size:28px;margin:0">${esc(it.name)}</h2><div class="row tight" style="margin-top:4px"><span class="tag">Item</span>${it.megaStone ? '<span class="tag gold">Mega Stone</span>' : ''}${dbi && dbi.megaOf ? `<span class="tag accent">For ${esc(dbi.megaOf)}</span>` : ''}</div></div>${altMove ? `<button type="button" class="btn small" data-act="info-open" data-kind="move" data-n="${esc(altMove.name)}" data-from-dlg="1">Move version →</button>` : ''}</div>
        <div><div class="small muted">EFFECT</div><p style="margin:3px 0 0">${esc(it.shortDesc || (dbi && dbi.megaOf ? `Lets ${dbi.megaOf} Mega Evolve.` : 'No description available.'))}</p></div>
        ${itemFullHtml(it.name)}
        ${users.length ? `<div><div class="small muted" style="margin-bottom:4px">COMMON USERS</div><div class="row tight">${users.map(u => `<button type="button" class="chip-btn info-mon-chip" data-act="info-species" data-n="${esc(u.n)}">${esc(u.n)}${u.p ? ' ' + u.p + '%' : ''}</button>`).join('')}</div></div>` : ''}
        <div class="row"><button type="button" class="btn" data-act="dlg-close">Close</button></div>
      </div>`;
    } else if (kind === 'ability') {
      const ab = abilityObj(name);
      if (!ab) { UI.toast('Ability details not found for ' + name); return; }
      const dba = A.db && A.db.abilityByName ? A.db.abilityByName.get(ab.name) : null;
      const defNote = AB_DEF_NOTE[toId(ab.name)];
      const hasMoreDesc = ab.desc && ab.desc !== ab.shortDesc;
      const users = dba && dba.users ? dba.users.slice(0, 12) : [];
      body = `<div class="stack">
        ${backBtn}
        <div><h2 style="font-size:28px;margin:0">${esc(ab.name)}</h2><div class="row tight" style="margin-top:4px"><span class="tag cyan">Ability</span>${defNote ? `<span class="tag gold">${esc(defNote)}</span>` : ''}</div></div>
        <div><div class="small muted">EFFECT</div><p style="margin:3px 0 0">${esc(ab.shortDesc || ab.desc || 'No description available.')}</p></div>
        ${hasMoreDesc ? `<details class="info-full"><summary>Full rules & details</summary><div class="info-full-body"><p class="small">${esc(ab.desc)}</p></div></details>` : ''}
        ${users.length ? `<div><div class="small muted" style="margin-bottom:4px">POKÉMON WITH THIS ABILITY</div><div class="row tight">${users.map(u => `<button type="button" class="chip-btn info-mon-chip" data-act="info-species" data-n="${esc(u.n)}">${esc(u.n)}${u.mega ? ' (Mega)' : ''}</button>`).join('')}</div></div>` : ''}
        <div class="row"><button type="button" class="btn" data-act="dlg-close">Close</button></div>
      </div>`;
    }
    UI.dialog(body, (h) => { if (globalThis.Sprites) Sprites.enhance(h); });
  }

  // Safe regex linkifier for Evolve change descriptions and Replay event logs
  let linkCache = { dbRef: null, re: null, lookup: null };
  function ensureLinkifier() {
    if (linkCache.dbRef === A.db && linkCache.re) return linkCache;
    const lookup = new Map();
    const names = [];
    const add = (kind, n) => {
      if (!n || n.length < 3) return;
      if (lookup.has(n)) return; // priority order: moves, abilities, items
      lookup.set(n, kind);
      names.push(n);
    };
    const db = A.db;
    if (db) {
      (db.moves || []).forEach(x => add('move', x.n));
      (db.abilities || []).forEach(x => add('ability', x.n));
      (db.items || []).forEach(x => add('item', x.n));
    }
    names.sort((a, b) => b.length - a.length);
    const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = names.length ? new RegExp('(?<![A-Za-z0-9-])(' + names.map(escRe).join('|') + ')(?![A-Za-z0-9-])', 'g') : null;
    linkCache = { dbRef: db, re, lookup };
    return linkCache;
  }
  function linkify(text) {
    const raw = String(text == null ? '' : text);
    if (!raw) return '';
    const { re, lookup } = ensureLinkifier();
    if (!re) return esc(raw);
    re.lastIndex = 0;
    let out = '', last = 0, m;
    while ((m = re.exec(raw)) !== null) {
      if (m.index > last) out += esc(raw.slice(last, m.index));
      const word = m[1];
      const kind = lookup.get(word);
      out += `<button type="button" class="info-lnk" data-act="info-open" data-kind="${kind}" data-n="${esc(word)}" title="View ${kind} details">${esc(word)}</button>`;
      last = m.index + word.length;
    }
    if (last < raw.length) out += esc(raw.slice(last));
    return out;
  }

  Object.assign(UI.actions, {
    'info-open': (el, ev) => {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      const set = getCtx(el.dataset.ctx);
      open(el.dataset.kind, el.dataset.n, { set, fromDialog: el.dataset.fromDlg === '1' });
    },
    'info-back': (el, ev) => {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      const prev = navStack.pop();
      if (prev && prev.fn) prev.fn();
      else UI.closeDialog();
    },
    'info-species': (el, ev) => {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      if (UI.dbOpenSpecies) {
        if (A._lastInfoOpen) navStack.push(A._lastInfoOpen);
        UI.dbOpenSpecies(el.dataset.n, { fromInfo: true });
      }
    },
  });

  UI.Info = {
    regCtx, moveObj, itemObj, abilityObj, effTypeFor, typeChart, stabInfo, metaMatchups,
    icoBtn, formNote, itemInline, abilityInline, moveInline, labMoveBadge, itemFullHtml,
    open, linkify, navStack,
  };
})();
