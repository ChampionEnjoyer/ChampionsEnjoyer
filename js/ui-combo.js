// Type-or-tap pickers for Pokémon, items and moves: a sheet with a search box that narrows as you spell,
// type chips that filter the list in and out, and the most-used choices first.
(function () {
  'use strict';
  const { A, esc, $ } = UI;

  const norm = (x) => String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const squash = (x) => norm(x).replace(/ /g, '');
  const CATS = ['Physical', 'Special', 'Status'];
  const moveCache = new Map();
  function moveInfo(n) {
    if (!moveCache.has(n)) {
      let r = { type: '', cat: '', bp: 0, acc: 0 };
      try { const m = Core.dex().moves.get(n); r = { type: m.type, cat: m.category, bp: m.basePower || 0, acc: m.accuracy === true ? 0 : (m.accuracy || 0) }; } catch (e) { /* unknown move */ }
      moveCache.set(n, r);
    }
    return moveCache.get(n);
  }

  // what a Pokémon usually runs, from the meta snapshot (merges its Mega forms)
  UI.usageOf = (species, key) => {
    const ss = (A.meta && A.meta.setStats) || {}; const out = new Map();
    Object.keys(ss).filter(k => k === species || k.indexOf(species + '-Mega') === 0).forEach(k => (ss[k][key] || []).forEach(x => {
      const m = String(x).match(/^(.*?)\s+(\d+(?:\.\d+)?)%?$/); if (m && !out.has(m[1])) out.set(m[1], +m[2]);
    }));
    return Array.from(out).sort((a, b) => b[1] - a[1]);
  };
  // a Mega Stone only works on its own Pokémon, so only that one is offered
  let itemNames = null;
  UI.itemsFor = (sp) => {
    itemNames = itemNames || Core.LEGAL.items.map(i => i.n).sort((a, b) => a.localeCompare(b));
    const stones = new Set((sp && sp.mg || []).map(m => m.stone)); const mega = new Set(Core.LEGAL.items.filter(i => i.mega).map(i => i.n));
    return itemNames.filter(n => !mega.has(n) || stones.has(n));
  };

  // ---- the field shown in a set card
  UI.comboField = (id, label, kind, i, k, value, extra) => {
    const shown = value ? esc(value) : `<span class="ph">${kind === 'move' ? 'Choose a move' : kind === 'item' ? 'No item' : 'Choose a Pokémon'}</span>`;
    const mt = kind === 'move' && value ? moveInfo(value).type : '';
    const chip = mt ? `<i class="tbar t-${esc(mt)}" title="${esc(mt)}" aria-hidden="true"></i>` : '';
    return `<div class="f"><span>${esc(label)}</span><button type="button" class="combo" id="${id}" data-act="combo-open" data-kind="${kind}" data-i="${i}" data-k="${k == null ? '' : k}" aria-haspopup="dialog" aria-label="${esc(label)}: ${esc(value ? value + (mt ? ', ' + mt + ' type' : '') : 'empty')}. Tap to change">${chip}<span class="cv">${shown}</span><i class="chev" aria-hidden="true"></i></button>${extra || ''}</div>`;
  };

  // ---- build the options for one field
  function build(kind, i, k) {
    const t = Store.get(A.route.id); if (!t) return null; const s = t.sets[i] || null;
    if (!s && !(kind === 'species' && i === t.sets.length)) return null; // the picker for the next empty slot has no set yet
    const sp = s ? Core.specInfo(s.species) : null;
    if (kind === 'species') {
      const usage = A.meta.usage || {};
      const opts = Core.LEGAL.species.map(x => {
        const on = t.sets.some((y, q) => q !== i && y.species === x.n);
        return { v: x.n, types: x.t, megas: (x.mg || []).map(m => ({ forme: m.forme, types: m.types })), note: on ? 'Already on your team' : '', disabled: on, tag: x.mg && x.mg.length ? 'Mega' : '', pct: usage[x.n] || 0, base: x.b };
      });
      const common = Object.keys(usage).sort((a, b) => usage[b] - usage[a]).slice(0, 14).map(n => [n, usage[n]]);
      return { kind, title: 'Choose a Pokémon', sub: `for slot ${i + 1}`, cur: s ? s.species : '', opts, common, blank: null, pick: (v) => UI.changes.species({ value: v, dataset: { i: String(i) } }) };
    }
    if (kind === 'item') {
      const heldBy = new Map(t.sets.filter((_, q) => q !== i && _.item).map(y => [y.item, y.species]));
      const mega = new Set(Core.LEGAL.items.filter(x => x.mega).map(x => x.n));
      const opts = UI.itemsFor(sp).map(n => ({ v: n, note: heldBy.has(n) ? 'Held by ' + heldBy.get(n) : '', disabled: heldBy.has(n), tag: mega.has(n) ? 'Mega Stone' : '' }));
      return { kind, title: 'Choose an item', sub: 'for ' + s.species, cur: s.item || '', opts, common: UI.usageOf(s.species, 'items'), blank: 'No item (the simulator fills it in before testing)', pick: (v) => UI.changes.field({ value: v, dataset: { i: String(i), f: 'item' } }) };
    }
    const have = new Set((s.moves || []).filter((m, q) => q !== k && m));
    const opts = (sp ? sp.m : []).slice().sort((a, b) => a.localeCompare(b)).map(n => { const m = moveInfo(n); return { v: n, mv: m, note: have.has(n) ? 'Already on this Pokémon' : '', disabled: have.has(n) }; });
    return { kind: 'move', title: 'Choose a move', sub: `${k + 1} of 4 for ${s.species}`, cur: (s.moves || [])[k] || '', opts, common: UI.usageOf(s.species, 'moves'), blank: 'Leave empty (the simulator fills it in before testing)', pick: (v) => UI.changes.move({ value: v, dataset: { i: String(i), k: String(k) } }) };
  }

  // ---- ranking: prefix, then word prefix, then anywhere, then letters in order
  function score(q, name) {
    const n = norm(name); const sq = squash(name); const qq = norm(q); const qs = squash(q); if (!qq) return 0;
    if (n.indexOf(qq) === 0) return 1;
    if (n.split(' ').some(w => w.indexOf(qq) === 0)) return 2;
    if (n.indexOf(qq) >= 0) return 3;
    if (sq.indexOf(qs) >= 0) return 4;
    if (qs.length >= 3) { let p = 0; for (const c of sq) { if (c === qs[p]) p++; if (p === qs.length) return 5; } }
    return 0;
  }

  let S = null; // the open sheet
  function filtered() {
    const o = S.o; const q = S.q.trim(); const usage = new Map(o.common.map((x, ix) => [x[0], ix]));
    let rows = o.opts.map(x => ({ x, sc: q ? score(q, x.v) : 1 })).filter(r => r.sc > 0);
    if (S.types.size) rows = rows.filter(r => {
      if (o.kind === 'species') {
        const want = Array.from(S.types); const ok = (have) => S.mode === 'all' ? want.every(t => have.includes(t)) : want.some(t => have.includes(t));
        if (ok(r.x.types || [])) { r.via = ''; return true; }
        const m = (r.x.megas || []).find(g => ok(g.types || [])); if (m) { r.via = 'Mega ' + m.forme + ' is ' + m.types.join('/'); return true; } return false;
      }
      return S.types.has(r.x.mv.type);
    });
    if (S.cats.size && o.kind === 'move') rows = rows.filter(r => S.cats.has(r.x.mv.cat));
    rows.sort((a, b) => (a.x.disabled - b.x.disabled) || (a.sc - b.sc) || ((usage.has(a.x.v) ? usage.get(a.x.v) : 999) - (usage.has(b.x.v) ? usage.get(b.x.v) : 999)) || a.x.v.localeCompare(b.x.v));
    return rows.map(r => r.via ? Object.assign({}, r.x, { via: r.via }) : r.x);
  }
  function rowHtml(x) {
    const o = S.o; let left = '', right = '';
    if (o.kind === 'species') { left = Sprites.mon(x.v, { size: 30, types: x.types, base: x.base }); right = UI.typeChips(x.types || []) + (x.tag ? ' <span class="tag">' + x.tag + '</span>' : '') + (x.pct ? ` <span class="mono small muted">${x.pct}%</span>` : ''); }
    else if (o.kind === 'item') { left = Sprites.item(x.v, { size: 26 }); right = x.tag ? `<span class="tag gold">${esc(x.tag)}</span>` : ''; }
    else { right = `<span class="tchip t-${esc(x.mv.type)}">${esc(x.mv.type)}</span> <span class="mono small muted">${esc({ Physical: 'Phys', Special: 'Spec', Status: 'Status' }[x.mv.cat] || '')}${x.mv.bp ? ' · ' + x.mv.bp : ''}</span>`; }
    const use = o.common.find(c => c[0] === x.v);
    return `<button type="button" class="cb-row${x.v === o.cur ? ' on' : ''}${x.disabled ? ' dis' : ''}" role="option" aria-selected="${x.v === o.cur}" data-cb="pick" data-v="${esc(x.v)}" ${x.disabled ? 'disabled' : ''}>${left}<span class="cb-main"><b>${esc(x.v)}</b>${x.note ? `<span class="small muted">${esc(x.note)}</span>` : x.via ? `<span class="small muted">${esc(x.via)}</span>` : (use && o.kind !== 'species' ? `<span class="small muted">${Math.round(use[1])}% of its sets</span>` : '')}</span><span class="cb-meta">${right}</span></button>`;
  }
  function chipsHtml() {
    const o = S.o; if (o.kind === 'item') return '';
    let h = Core.TYPES.map(t => `<button type="button" class="cb-chip${S.types.has(t) ? ' on' : ''}" data-cb="type" data-t="${t}" aria-pressed="${S.types.has(t)}"><span class="tchip t-${t}">${t}</span></button>`).join('');
    if (o.kind === 'move') h += '<span class="cb-sep"></span>' + CATS.map(c => `<button type="button" class="cb-chip cat${S.cats.has(c) ? ' on' : ''}" data-cb="cat" data-t="${c}" aria-pressed="${S.cats.has(c)}">${c}</button>`).join('');
    if (o.kind === 'species' && S.types.size > 1) h += `<span class="cb-sep"></span><button type="button" class="cb-chip cat on" data-cb="mode" title="Switch between both types and either type">${S.mode === 'all' ? 'Has all selected types' : 'Has any selected type'}</button>`;
    if (S.types.size || S.cats.size) h += '<button type="button" class="cb-chip cat" data-cb="clear">Clear filters</button>';
    return h;
  }
  function paint(keepChips) {
    const o = S.o; const rows = filtered(); const filt = S.q.trim() || S.types.size || S.cats.size;
    if (!keepChips) $('cb-chips').innerHTML = chipsHtml();
    const usable = rows.filter(r => !r.disabled).length;
    $('cb-count').textContent = filt ? `${usable} match${usable === 1 ? '' : 'es'}${rows.length > usable ? ' · ' + (rows.length - usable) + ' greyed out (already used)' : ''}` : `${o.opts.length} to choose from`;
    let h = '';
    if (!filt) {
      if (o.blank) h += `<button type="button" class="cb-row blank${o.cur ? '' : ' on'}" data-cb="pick" data-v=""><span class="cb-main"><b>${esc(o.blank)}</b></span></button>`;
      const set = new Set(o.opts.map(x => x.v)); const top = o.common.filter(c => set.has(c[0])).slice(0, 12).map(c => rows.find(x => x.v === c[0])).filter(Boolean);
      if (top.length) h += `<div class="cb-grp">${o.kind === 'species' ? 'Most used in the field' : 'Most used on this Pokémon'}</div>` + top.map(rowHtml).join('') + '<div class="cb-grp">All legal, A to Z</div>';
      h += rows.slice().sort((a, b) => a.v.localeCompare(b.v)).map(rowHtml).join('');
    } else h += rows.length ? rows.map(rowHtml).join('') : '<div class="cb-none">Nothing matches. Try fewer letters or clear a filter.</div>';
    $('cb-list').innerHTML = h;
    $('cb-list').scrollTop = 0;
  }
  function close() {
    if (!S) return; const host = $('dialog-host'); if (S.vvOff) S.vvOff(); host.innerHTML = '';
    try { document.body.style.overflow = S.bodyOverflow || ''; } catch (e) { /* ignore */ }
    const back = S.opener; S = null; if (back && back.focus) { try { back.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
  }
  function open(kind, i, k, opener) {
    const o = build(kind, i, k); if (!o) return;
    S = { o, q: '', types: new Set(), cats: new Set(), mode: 'all', opener, bodyOverflow: document.body.style.overflow };
    const host = $('dialog-host');
    host.innerHTML = `<div class="cb-bg" id="cb-bg"><div class="cb" id="cb" role="dialog" aria-modal="true" aria-label="${esc(o.title)}"><div class="cb-head"><div><b>${esc(o.title)}</b><div class="small muted">${esc(o.sub)}</div></div><button type="button" class="btn small" data-cb="close">Close</button></div>
<input type="search" id="cb-q" class="cb-q" placeholder="${o.kind === 'species' ? 'Type a name, or tap a type below' : o.kind === 'move' ? 'Type a move, or tap a type below' : 'Type an item name'}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done" aria-label="Search">
<div class="cb-chips" id="cb-chips"></div><div class="cb-count small muted" id="cb-count" aria-live="polite"></div><div class="cb-list" id="cb-list" role="listbox"></div></div></div>`;
    try { document.body.style.overflow = 'hidden'; } catch (e) { /* ignore */ }
    const bg = $('cb-bg'), sheet = $('cb');
    bg.addEventListener('click', (ev) => {
      if (ev.target === bg) { close(); return; }
      const el = ev.target.closest('[data-cb]'); if (!el || !S) return; const a = el.dataset.cb;
      if (a === 'close') close();
      else if (a === 'pick') { const v = el.dataset.v; const pick = S.o.pick; close(); pick(v); }
      else if (a === 'type') { const t = el.dataset.t; if (S.types.has(t)) S.types.delete(t); else S.types.add(t); paint(); }
      else if (a === 'cat') { const t = el.dataset.t; if (S.cats.has(t)) S.cats.delete(t); else S.cats.add(t); paint(); }
      else if (a === 'mode') { S.mode = S.mode === 'all' ? 'any' : 'all'; paint(); }
      else if (a === 'clear') { S.types.clear(); S.cats.clear(); paint(); }
    });
    $('cb-q').addEventListener('input', (ev) => { S.q = ev.target.value; paint(true); });
    bg.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') { ev.preventDefault(); close(); }
      else if (ev.key === 'Enter' && ev.target.id === 'cb-q') { ev.preventDefault(); const first = filtered().find(x => !x.disabled); if (first) { const pick = S.o.pick; close(); pick(first.v); } }
    });
    // keep the sheet above the on-screen keyboard
    try {
      const vv = window.visualViewport;
      if (vv) { const fit = () => { sheet.style.maxHeight = Math.max(280, vv.height - 8) + 'px'; bg.style.top = vv.offsetTop + 'px'; bg.style.bottom = 'auto'; bg.style.height = vv.height + 'px'; }; vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); fit(); S.vvOff = () => { vv.removeEventListener('resize', fit); vv.removeEventListener('scroll', fit); }; }
    } catch (e) { /* ignore */ }
    paint();
    // a keyboard would cover half the list on a phone, so only open it by itself where there is a real pointer
    try { if (window.matchMedia && window.matchMedia('(pointer: fine)').matches) $('cb-q').focus(); } catch (e) { /* ignore */ }
  }
  Object.assign(UI.actions, { 'combo-open': (el) => open(el.dataset.kind, +el.dataset.i, el.dataset.k === '' ? null : +el.dataset.k, el) });
  UI.closeCombo = close;
})();
