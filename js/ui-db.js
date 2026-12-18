// Database screen: omnibox search with filters, Pokémon, item, move and ability inspector, add or swap into a team, and the patch console.
(function () {
  'use strict';
  const { A, esc, $ } = UI;
  const Q = A.dbq = { q: '', kind: 'pokemon', type: '', role: '', tier: '', speed: '', cat: '', limit: 48 };
  const STAT_LABEL = ['HP', 'ATK', 'DEF', 'SPA', 'SPD', 'SPE'];
  const typeChips = (t) => (t || []).map(x => `<span class="tchip t-${esc(x)}">${esc(x)}</span>`).join(' ');
  const catShort = (c) => c === 'Physical' ? 'Phys' : c === 'Special' ? 'Spec' : 'Stat';

  function statLines(b) {
    return b.map((v, i) => `<div class="stat-line"><span>${STAT_LABEL[i]}</span><span class="bar"><i style="width:${Math.min(100, v / 180 * 100).toFixed(0)}%;${i === 5 ? 'background:var(--cyan)' : i === 1 || i === 3 ? 'background:var(--hot)' : ''}"></i></span><span>${v}</span></div>`).join('');
  }
  const tierBadge = (t) => `<span class="tier ${t}" title="Usage tier ${t}">${t}</span>`;

  function speciesCard(s) {
    const spd = s.speed;
    return `<button class="dbcard" data-act="db-open" data-n="${esc(s.n)}">${Sprites.mon(s.n, { size: 52, types: s.t, base: s.b })}<span><b>${esc(s.n)}</b><span class="row tight" style="margin:2px 0">${typeChips(s.t)}${s.patched ? ' <span class="tag gold">patched</span>' : ''}</span><span class="small muted">${esc(spd.tier.label)} · ${spd.base} base Spe${s.usage ? ' · ' + s.usage.toFixed(1) + '% use' : ''}</span></span></button>`;
  }
  function itemCard(i) {
    return `<button class="dbcard" data-act="db-open-item" data-n="${esc(i.n)}">${Sprites.item(i.n, { size: 44 })}<span><b>${esc(i.n)}</b><span class="small muted">${i.megaOf ? 'Mega Stone for ' + esc(i.megaOf) : esc((i.desc || '').slice(0, 80))}</span></span></button>`;
  }
  function moveCard(m) {
    const bp = m.cat === 'Status' ? '' : (m.bp ? m.bp + ' BP' : 'Var BP');
    const acc = m.accTrue ? '' : (m.acc ? m.acc + '%' : '');
    return `<button class="dbcard" data-act="db-open-move" data-n="${esc(m.n)}"><span class="info-db-badge"><span class="tchip t-${esc(m.type)}">${esc(m.type)}</span></span><span><b>${esc(m.n)}</b><span class="row tight" style="margin:2px 0"><span class="info-tag">${catShort(m.cat)}</span>${bp ? `<span class="info-tag mono">${bp}</span>` : ''}${acc ? `<span class="info-tag mono">${acc}</span>` : ''}</span><span class="small muted">${esc((m.shortDesc || '').slice(0, 85))}</span></span></button>`;
  }
  function abilityCard(a) {
    return `<button class="dbcard" data-act="db-open-ability" data-n="${esc(a.n)}"><span class="info-db-badge"><span class="tag cyan">Abil</span></span><span><b>${esc(a.n)}</b><span class="small muted" style="display:block">${a.users.length} legal Pokémon</span><span class="small muted">${esc((a.shortDesc || '').slice(0, 85))}</span></span></button>`;
  }

  function countLabel(n) {
    if (Q.kind === 'item') return `${n} ${n === 1 ? 'item' : 'items'}`;
    if (Q.kind === 'move') return `${n} ${n === 1 ? 'move' : 'moves'}`;
    if (Q.kind === 'ability') return `${n} ${n === 1 ? 'ability' : 'abilities'}`;
    return `${n} Pokémon`;
  }
  function results() {
    const list = DexDB.search(A.db, Q.q, Q);
    const shown = list.slice(0, Q.limit);
    const fn = Q.kind === 'item' ? itemCard : Q.kind === 'move' ? moveCard : Q.kind === 'ability' ? abilityCard : speciesCard;
    const html = shown.map(fn).join('') || '<div class="muted">Nothing matches. Try fewer words, or clear a filter.</div>';
    return { count: list.length, html: html + (list.length > shown.length ? `<button class="btn" data-act="db-more">Show ${Math.min(48, list.length - shown.length)} more</button>` : '') };
  }
  UI.dbRefresh = () => { const r = results(); const g = $('db-grid'); if (g) { g.innerHTML = r.html; Sprites.enhance(g); } const c = $('db-count'); if (c) c.textContent = countLabel(r.count); };

  UI.views.db = () => {
    const db = A.db; const r = results();
    const typeBtns = Core.TYPES.map(t => `<button class="chip-btn" aria-pressed="${Q.type === t}" data-act="db-type" data-t="${t}" style="min-height:28px;padding:2px 9px;font-size:12px">${t}</button>`).join('');
    const sel = (id, label, opts, val) => `<label class="f" style="flex:1;min-width:120px"><span>${label}</span><select id="${id}" data-chg="db-f" data-k="${id.replace('db-', '')}"><option value="">Any</option>${opts.map(o => `<option value="${esc(o.v)}"${val === o.v ? ' selected' : ''}>${esc(o.l)}</option>`).join('')}</select></label>`;
    return `<div class="stack">
<div class="row spread"><h2>Database</h2><div class="row tight"><span class="pill gold" title="Regulation set, data date and patch count">${esc(db.label)}</span><button class="btn small" data-act="patch-open">Patch console</button></div></div>
<div class="card flat stack">
 <div class="omni"><input type="search" id="omni" placeholder="Search: name, type, ability, move, item, effect" value="${esc(Q.q)}" data-inp="db-q" aria-label="Search the database" autocomplete="off"></div>
 <div class="row tight"><button class="chip-btn" aria-pressed="${Q.kind === 'pokemon'}" data-act="db-kind" data-k="pokemon">Pokémon</button><button class="chip-btn" aria-pressed="${Q.kind === 'item'}" data-act="db-kind" data-k="item">Items</button><button class="chip-btn" aria-pressed="${Q.kind === 'move'}" data-act="db-kind" data-k="move">Moves</button><button class="chip-btn" aria-pressed="${Q.kind === 'ability'}" data-act="db-kind" data-k="ability">Abilities</button><span class="muted small" id="db-count" style="margin-left:6px">${countLabel(r.count)}</span></div>
 ${(Q.kind === 'pokemon' || Q.kind === 'move') ? `<div class="facets">${typeBtns}</div>` : ''}
 ${Q.kind === 'pokemon' ? `<div class="row">${sel('db-role', 'Role', db.roles.map(x => ({ v: x, l: x })), Q.role)}${sel('db-tier', 'Usage tier', db.tiers.map(x => ({ v: x, l: x + ' tier' })), Q.tier)}${sel('db-speed', 'Speed tier', db.speedTiers.map(x => ({ v: x.k, l: x.label })), Q.speed)}</div>` : ''}
 ${Q.kind === 'move' ? `<div class="row">${sel('db-cat', 'Category', [{ v: 'Physical', l: 'Physical' }, { v: 'Special', l: 'Special' }, { v: 'Status', l: 'Status' }], Q.cat)}</div>` : ''}
</div>
<div class="dbgrid" id="db-grid">${r.html}</div>
<div class="muted small">Usage tiers: S is 25% of teams or more, A 10%, B 4%, C 1%. Speed tiers come from base Speed. Tap any move, item or ability for effects, STAB, type matchups and full rules.</div>
</div>`;
  };

  // ---------- inspector ----------
  function openSpecies(name, opts) {
    const s = A.db.byName.get(name); if (!s) return;
    const I = UI.Info;
    if (!opts || !opts.fromInfo) { if (I && I.navStack) I.navStack.length = 0; }
    const back = (I && I.navStack && I.navStack.length) ? I.navStack[I.navStack.length - 1] : null;
    const backBtn = back ? `<button type="button" class="btn small info-back" data-act="info-back">← ${esc(back.label)}</button>` : '';
    const sp = s.speed;
    const monsAbove = A.db.species.filter(x => x.usage > 0).sort((a, b) => b.usage - a.usage).slice(0, 12);
    const outspeeds = monsAbove.filter(x => x.n !== s.n && sp.max > x.speed.max).length;
    const isStabMove = (mn) => {
      if (!I) return false;
      const mx = I.moveObj(mn); if (!mx) return false;
      const st = I.stabInfo(mx, s.n);
      return !!(st && st.hasBase);
    };
    const mvChip = (mn, p) => {
      const stab = isStabMove(mn);
      return `<button type="button" class="tag info-tag-btn${stab ? ' stab' : ''}" data-act="db-sp-info" data-kind="move" data-n="${esc(mn)}" data-sp="${esc(s.n)}" title="View move details">${esc(mn)}${stab ? ' ★' : ''}${p != null ? ' ' + p + '%' : ''}</button>`;
    };
    const megas = s.mg.map(m => `<div class="card flat" style="padding:8px 10px"><b>${esc(m.forme)}</b> <span class="muted small">via <button type="button" class="info-lnk" data-act="db-sp-info" data-kind="item" data-n="${esc(m.stone)}" data-sp="${esc(s.n)}">${esc(m.stone)}</button></span><div class="row tight" style="margin:4px 0">${typeChips(m.types)}</div><div class="small muted">${(m.abilities || []).map(a => `<button type="button" class="info-lnk" data-act="db-sp-info" data-kind="ability" data-n="${esc(a)}" data-sp="${esc(s.n)}">${esc(a)}</button>`).join(', ')} · BST ${m.b.reduce((a, b) => a + b, 0)}</div></div>`).join('');
    const moves = s.topMoves.length ? s.topMoves.map(m => mvChip(m.n, m.p)).join(' ') : '<span class="muted small">No usage data yet.</span>';
    const items = s.topItems.length ? s.topItems.map(i => `<button type="button" class="chip-btn info-item-chip" data-act="db-sp-info" data-kind="item" data-n="${esc(i.n)}" data-sp="${esc(s.n)}">${Sprites.item(i.n, { size: 22 })}<span class="small">${esc(i.n)} ${i.p}%</span></button>`).join(' ') : '<span class="muted small">No usage data yet.</span>';
    const abLinks = s.a.map(a => `<button type="button" class="info-lnk" data-act="db-sp-info" data-kind="ability" data-n="${esc(a)}" data-sp="${esc(s.n)}">${esc(a)}</button>`).join(' · ');
    UI.dialog(`${backBtn}<div class="row" style="align-items:flex-start;flex-wrap:nowrap;margin-top:${backBtn ? '8px' : '0'}">${Sprites.mon(s.n, { size: 84, types: s.t, base: s.b })}<div class="grow"><h2 style="font-size:30px">${esc(s.n)}</h2><div class="row tight" style="margin:4px 0">${typeChips(s.t)} ${tierBadge(s.tier)}${s.patched ? ' <span class="tag gold">patched</span>' : ''}</div><div class="small muted">${abLinks}</div></div></div>
<div class="stack" style="margin-top:12px">
 <div>${statLines(s.b)}<div class="small muted" style="margin-top:4px">Base stat total ${s.bst}</div></div>
 <div class="row tight">${s.roles.map(r => `<span class="tag cyan">${esc(r)}</span>`).join('')}</div>
 <div class="card flat"><b>Speed tier: ${esc(sp.tier.label)}</b><div class="mono small" style="margin-top:4px">${sp.min} (0 SP, minus) · ${sp.max} (32 SP) · ${sp.plus} (32 SP, plus nature)</div><div class="small muted">Outspeeds ${outspeeds} of the 12 most used Pokémon at 32 SP and a neutral nature. Under Tailwind: ${sp.max * 2}.</div></div>
 ${megas ? `<div><div class="small muted" style="margin-bottom:4px">MEGA FORMS</div>${megas}</div>` : ''}
 <div><div class="small muted" style="margin-bottom:4px">COMMON ITEMS</div><div class="row tight">${items}</div></div>
 <div><div class="small muted" style="margin-bottom:4px">COMMON MOVES (★ = STAB)</div><div class="row tight">${moves}</div></div>
 <details class="ex"><summary>Full legal movepool (${s.m.length})</summary><div class="row tight" style="margin-top:6px">${s.m.map(m => mvChip(m, null)).join('')}</div></details>
 ${s.patched ? '<div class="tip">This entry comes from a patch. Its stats, types, abilities and moves also feed the simulator.</div>' : ''}
 <div class="row"><button class="btn primary" data-act="db-add" data-n="${esc(s.n)}">Add to a team</button><button class="btn" data-act="db-pin" data-n="${esc(s.n)}">${((Store.prefs.pinned || []).includes(s.n)) ? 'Unpin threat' : 'Pin as threat'}</button><button class="btn" data-act="dlg-close">Close</button></div>
</div>`, (h) => Sprites.enhance(h));
  }
  function openItem(name) {
    const I = UI.Info;
    if (I) { I.open('item', name); return; }
    const i = A.db.itemByName.get(name); if (!i) return;
    UI.dialog(`<div class="row" style="flex-wrap:nowrap">${Sprites.item(i.n, { size: 64 })}<div class="grow"><h2 style="font-size:28px">${esc(i.n)}</h2>${i.mega ? '<span class="tag gold">Mega Stone</span>' : ''}</div></div>
<p style="margin-top:10px">${esc(i.desc || 'No description in the data.')}</p>
${i.megaOf ? `<p class="small muted">Lets ${esc(i.megaOf)} Mega Evolve.</p>` : ''}
${i.users.length ? `<div class="small muted" style="margin-bottom:4px">USED BY</div><div class="row tight">${i.users.map(u => `<button class="chip-btn" data-act="db-open" data-n="${esc(u.n)}">${esc(u.n)}${u.p ? ' ' + u.p + '%' : ''}</button>`).join('')}</div>` : ''}
<div class="row" style="margin-top:12px"><button class="btn" data-act="dlg-close">Close</button></div>`, (h) => Sprites.enhance(h));
  }
  UI.dbOpenSpecies = openSpecies;
  UI.dbOpenItem = openItem;

  // ---------- add or swap into a team ----------
  function placeDialog(name) {
    const teams = Store.list();
    if (!teams.length) {
      UI.dialog(`<h3>No teams yet</h3><p>Start a team with ${esc(name)}?</p><div class="row"><button class="btn primary" data-act="db-newteam" data-n="${esc(name)}">Create a team</button><button class="btn" data-act="dlg-close">Cancel</button></div>`); return;
    }
    A.place = { n: name, team: teams[0].id };
    UI.dialog(`<h3>Add ${esc(name)} to a team</h3><div class="stack"><label class="f"><span>Team</span><select id="pl-team" data-chg="pl-team">${teams.map(t => `<option value="${esc(t.id)}">${esc(t.name || 'Untitled team')}</option>`).join('')}</select></label><label class="f"><span>Position</span><select id="pl-slot"></select></label><div class="small muted">It arrives with the common set for it. You can edit the set afterwards. If it has an item that is already on the team, the item is cleared.</div><div class="row"><button class="btn primary" data-act="db-place">Add it</button><button class="btn" data-act="dlg-close">Cancel</button></div></div>`, () => fillSlots());
  }
  function fillSlots() {
    const t = Store.get(A.place.team); const sel = $('pl-slot'); if (!sel || !t) return;
    sel.innerHTML = (t.sets.length < 6 ? `<option value="add">Add as Pokémon ${t.sets.length + 1}</option>` : '') + t.sets.map((s, i) => `<option value="${i}">Swap out ${esc(s.species)}${t.star === i ? ' (star)' : ''}</option>`).join('');
  }

  // ---------- patch console ----------
  const EXAMPLE = `{
  "version": "Reg M-D v1.3",
  "note": "Balance patch example",
  "species": {
    "Virizion": { "base": { "spe": 112 } },
    "Newmon": {
      "types": ["Fire", "Fighting"], "abilities": ["Blaze"],
      "base": { "hp": 90, "atk": 120, "def": 80, "spa": 60, "spd": 80, "spe": 110 },
      "moves": ["Close Combat", "Flare Blitz", "Protect", "Fake Out"],
      "megas": [{ "stone": "Newmonite", "forme": "Newmon-Mega", "types": ["Fire", "Fighting"], "abilities": ["Tough Claws"], "base": { "atk": 150 } }]
    }
  },
  "items": { "New Berry": { "desc": "Example item." } },
  "usage": { "Rillaboom": 58.2 }
}`;
  function patchList() {
    const ps = Store.prefs.patches || [];
    if (!ps.length) return '<div class="muted small">No patches applied. The database is the shipped snapshot.</div>';
    return ps.map((p, i) => `<div class="card flat row spread" style="padding:8px 10px"><div><b>${esc(p.name)}</b><div class="small muted">${esc(DexDB.describe(p))} · ${esc(UI.fmtDate(p.at))}</div></div><button class="btn small danger" data-act="patch-remove" data-i="${i}">Remove</button></div>`).join('');
  }
  function patchDialog(msg) {
    UI.dialog(`<h3>Patch console</h3><p class="muted small">Paste a JSON patch to change base stats, types, abilities, movepools, Mega forms, items and usage, or paste Pokémon Showdown sets to extend the set library or add an opponent team. Patches are stored with your account (or on this device) and applied on every load. Stats, types, abilities and movepools also change the simulation.</p>
<label class="f"><span>Patch or sets</span><textarea id="patch-text" placeholder='{ "species": { ... } }  or  Rillaboom @ Assault Vest ...' style="min-height:150px">${esc(A.patchDraft || '')}</textarea></label>
<div class="row" style="margin:8px 0"><label class="f" style="min-width:210px"><span>If it is Showdown text</span><select id="patch-mode"><option value="library">Add to the set library</option><option value="team">Add as an opponent team</option></select></label></div>
<div id="patch-msg" class="${msg && msg.err ? 'err' : 'small'}">${msg ? esc(msg.text) : ''}</div>
<div class="row" style="margin:8px 0"><button class="btn primary" data-act="patch-apply">Check and apply</button><button class="btn" data-act="patch-example">Show an example</button><button class="btn" data-act="dlg-close">Close</button></div>
<h4 style="margin:10px 0 6px">Applied patches</h4><div class="stack" id="patch-list">${patchList()}</div>`);
  }

  Object.assign(UI.inputs, { 'db-q': (el) => { Q.q = el.value; Q.limit = 48; UI.dbRefresh(); } });
  Object.assign(UI.changes, {
    'db-f': (el) => { Q[el.dataset.k] = el.value; Q.limit = 48; UI.dbRefresh(); },
    'pl-team': (el) => { A.place.team = el.value; fillSlots(); },
  });
  Object.assign(UI.actions, {
    'db-open': (el) => openSpecies(el.dataset.n),
    'db-open-item': (el) => openItem(el.dataset.n),
    'db-open-move': (el) => UI.Info && UI.Info.open('move', el.dataset.n),
    'db-open-ability': (el) => UI.Info && UI.Info.open('ability', el.dataset.n),
    'db-sp-info': (el, ev) => {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      const sp = el.dataset.sp;
      if (UI.Info) UI.Info.open(el.dataset.kind, el.dataset.n, { species: sp, backLabel: sp, backFn: () => openSpecies(sp, { fromInfo: true }) });
    },
    'db-kind': (el) => { Q.kind = el.dataset.k; Q.limit = 48; Q.type = Q.role = Q.tier = Q.speed = Q.cat = ''; UI.rerender(true); },
    'db-type': (el) => { Q.type = Q.type === el.dataset.t ? '' : el.dataset.t; Q.limit = 48; UI.rerender(true); },
    'db-more': () => { Q.limit += 48; UI.dbRefresh(); },
    'db-add': (el) => placeDialog(el.dataset.n),
    'db-pin': (el) => { const n = el.dataset.n; const cur = Store.prefs.pinned || []; Store.savePrefs({ pinned: cur.includes(n) ? cur.filter(x => x !== n) : cur.concat([n]) }); UI.toast(cur.includes(n) ? 'Unpinned' : 'Pinned. It appears in the Telemetry lab.'); UI.closeDialog(); },
    'db-newteam': (el) => { const set = UI.defaultSet(el.dataset.n); const t = Store.saveTeam({ id: Store.newId(), name: 'New team', sets: [set], star: -1, share: 0.35 }); UI.closeDialog(); UI.go('team', t.id, 'sets'); },
    'db-place': () => {
      const t = Store.get(A.place.team); if (!t) return; const v = $('pl-slot').value; const set = UI.defaultSet(A.place.n); if (!set) return;
      const sets = Core.clone(t.sets); const taken = new Set(sets.filter((_, i) => String(i) !== v).map(s => s.item).filter(Boolean));
      if (taken.has(set.item)) set.item = '';
      let star = t.star;
      if (v === 'add') sets.push(set); else { sets[+v] = set; if (t.star === +v) star = -1; }
      Store.saveTeam(Object.assign({}, t, { sets, star, result: t.result })); UI.closeDialog(); UI.toast(`${A.place.n} added to ${t.name || 'the team'}`); UI.go('team', t.id, 'sets');
    },
    'patch-open': () => patchDialog(),
    'patch-example': () => { const ta = $('patch-text'); if (ta) { ta.value = EXAMPLE; A.patchDraft = EXAMPLE; } },
    'patch-apply': () => {
      const text = $('patch-text').value; A.patchDraft = text; const mode = $('patch-mode').value;
      const known = new Set(A.legal.species.map(s => s.n));
      const r = DexDB.parsePatch(text, mode, known);
      if (r.errors) { patchDialog({ err: true, text: r.errors.slice(0, 6).join(' ') }); $('patch-text').value = text; return; }
      const next = (Store.prefs.patches || []).concat([r.patch]);
      if (JSON.stringify(next).length > 200000) { patchDialog({ err: true, text: 'Too many patches stored. Remove an old one first.' }); $('patch-text').value = text; return; }
      Store.savePrefs({ patches: next }); A.patchDraft = ''; UI.rebuildData();
      patchDialog({ text: 'Applied: ' + DexDB.describe(r.patch) + '.' });
    },
    'patch-remove': (el) => { const ps = (Store.prefs.patches || []).slice(); ps.splice(+el.dataset.i, 1); Store.savePrefs({ patches: ps }); UI.rebuildData(); patchDialog({ text: 'Removed.' }); },
  });
  UI.actions['dlg-close'] = UI.actions['dlg-close'] || (() => UI.closeDialog());
})();
