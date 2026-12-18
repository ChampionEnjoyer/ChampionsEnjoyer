// Sprites and item badges that never show a broken image. Every badge renders a vector hex first (type colours, initials and a
// stat signature). High-res Official Artwork (2D) fades in over it, falling back automatically to Pokémon HOME (3D) ->
// pixel sprite -> vector hex if a form is missing or offline.
(function () {
  'use strict';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const BASE = 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/';
  const TYPE_COLORS = { Normal: '#8a8a74', Fire: '#e0612a', Water: '#3d7fe0', Electric: '#c99a00', Grass: '#3f9a33', Ice: '#3a9eb0', Fighting: '#b32e28', Poison: '#8b3d9a', Ground: '#a98340', Flying: '#6e82d4', Psychic: '#d94a7a', Bug: '#7e8e12', Rock: '#8f7d2c', Ghost: '#5d4a8a', Dragon: '#5a35cc', Dark: '#5a463a', Steel: '#6f8090', Fairy: '#d46aa6' };

  // PokéAPI form ids for every Mega form in its data (read from PokéAPI's pokemon table). A form that is not here simply uses the hex badge.
  const MEGA_IDS = {"Venusaur-Mega": 10033, "Charizard-Mega-X": 10034, "Charizard-Mega-Y": 10035, "Blastoise-Mega": 10036, "Alakazam-Mega": 10037, "Gengar-Mega": 10038, "Kangaskhan-Mega": 10039, "Pinsir-Mega": 10040, "Gyarados-Mega": 10041, "Aerodactyl-Mega": 10042, "Mewtwo-Mega-X": 10043, "Mewtwo-Mega-Y": 10044, "Ampharos-Mega": 10045, "Scizor-Mega": 10046, "Heracross-Mega": 10047, "Houndoom-Mega": 10048, "Tyranitar-Mega": 10049, "Blaziken-Mega": 10050, "Gardevoir-Mega": 10051, "Mawile-Mega": 10052, "Aggron-Mega": 10053, "Medicham-Mega": 10054, "Manectric-Mega": 10055, "Banette-Mega": 10056, "Absol-Mega": 10057, "Garchomp-Mega": 10058, "Lucario-Mega": 10059, "Abomasnow-Mega": 10060, "Latias-Mega": 10062, "Latios-Mega": 10063, "Swampert-Mega": 10064, "Sceptile-Mega": 10065, "Sableye-Mega": 10066, "Altaria-Mega": 10067, "Gallade-Mega": 10068, "Audino-Mega": 10069, "Sharpedo-Mega": 10070, "Slowbro-Mega": 10071, "Steelix-Mega": 10072, "Pidgeot-Mega": 10073, "Glalie-Mega": 10074, "Diancie-Mega": 10075, "Metagross-Mega": 10076, "Rayquaza-Mega": 10079, "Camerupt-Mega": 10087, "Lopunny-Mega": 10088, "Salamence-Mega": 10089, "Beedrill-Mega": 10090, "Clefable-Mega": 10278, "Victreebel-Mega": 10279, "Starmie-Mega": 10280, "Dragonite-Mega": 10281, "Meganium-Mega": 10282, "Feraligatr-Mega": 10283, "Skarmory-Mega": 10284, "Froslass-Mega": 10285, "Emboar-Mega": 10286, "Excadrill-Mega": 10287, "Scolipede-Mega": 10288, "Scrafty-Mega": 10289, "Eelektross-Mega": 10290, "Chandelure-Mega": 10291, "Chesnaught-Mega": 10292, "Delphox-Mega": 10293, "Greninja-Mega": 10294, "Pyroar-Mega": 10295, "Floette-Mega": 10296, "Malamar-Mega": 10297, "Barbaracle-Mega": 10298, "Dragalge-Mega": 10299, "Hawlucha-Mega": 10300, "Zygarde-Mega": 10301, "Drampa-Mega": 10302, "Falinks-Mega": 10303, "Raichu-Mega-X": 10304, "Raichu-Mega-Y": 10305, "Chimecho-Mega": 10306, "Absol-Mega-Z": 10307, "Staraptor-Mega": 10308, "Garchomp-Mega-Z": 10309, "Lucario-Mega-Z": 10310, "Heatran-Mega": 10311, "Darkrai-Mega": 10312, "Golurk-Mega": 10313, "Meowstic-Male-Mega": 10314, "Crabominable-Mega": 10315, "Golisopod-Mega": 10316, "Magearna-Mega": 10317, "Magearna-Original-Mega": 10318, "Zeraora-Mega": 10319, "Scovillain-Mega": 10320, "Glimmora-Mega": 10321, "Tatsugiri-Curly-Mega": 10322, "Tatsugiri-Droopy-Mega": 10323, "Tatsugiri-Stretchy-Mega": 10324, "Baxcalibur-Mega": 10325, "Meowstic-Female-Mega": 10326};
  // Regional and alternate forms, from the same table.
  const FORM_IDS = {"Raichu-Alola": 10100, "Ninetales-Alola": 10104, "Persian-Alola": 10108, "Arcanine-Hisui": 10230, "Slowbro-Galar": 10165, "Tauros-Paldea-Combat": 10250, "Tauros-Paldea-Blaze": 10251, "Tauros-Paldea-Aqua": 10252, "Typhlosion-Hisui": 10233, "Slowking-Galar": 10172, "Rotom-Heat": 10008, "Rotom-Wash": 10009, "Rotom-Frost": 10010, "Rotom-Fan": 10011, "Rotom-Mow": 10012, "Samurott-Hisui": 10236, "Zoroark-Hisui": 10239, "Stunfisk-Galar": 10180, "Floette-Eternal": 10061, "Meowstic-F": 10025, "Goodra-Hisui": 10242, "Avalugg-Hisui": 10243, "Decidueye-Hisui": 10244, "Lycanroc-Midnight": 10126, "Lycanroc-Dusk": 10152, "Toxtricity-Low-Key": 10184, "Indeedee-F": 10186, "Basculegion-F": 10248, "Meowstic-M-Mega": 10314, "Meowstic-F-Mega": 10326};
  const S = { ok: true, observing: false };

  const initials = (n) => { const w = String(n).replace(/-Mega.*$/, '').split(/[\s-]+/).filter(Boolean); return (w.length > 1 ? w[0][0] + w[1][0] : String(n).slice(0, 2)).toUpperCase(); };
  function dexNum(name) { try { const sp = Core.dex().species.get(name); return sp && sp.exists && sp.num > 0 && sp.num < 2000 ? sp : null; } catch (e) { return null; } }

  function spriteId(name) {
    if (MEGA_IDS[name]) return MEGA_IDS[name];
    if (FORM_IDS[name]) return FORM_IDS[name];
    const sp = dexNum(name); if (!sp) return null;
    if (sp.forme && /Mega/.test(sp.forme)) return null;
    if (sp.baseSpecies !== sp.name) return null;
    return sp.num;
  }

  // Primary URL (Official Artwork 2D) + tiered fallback chain (HOME 3D -> Pixel)
  function urls(name) {
    const id = spriteId(name);
    if (!id) return [];
    return [
      BASE + 'pokemon/other/official-artwork/' + id + '.png',
      BASE + 'pokemon/other/home/' + id + '.png',
      BASE + 'pokemon/' + id + '.png'
    ];
  }
  function url(name) {
    const list = urls(name);
    return list.length ? list[0] : null;
  }
  const itemUrl = (name) => BASE + 'items/' + String(name).toLowerCase().replace(/['’.]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '.png';

  function hex(size, fillA, fillB, label, bars, accent) {
    const id = 'g' + Math.random().toString(36).slice(2, 8);
    const pts = '50,4 92,27 92,73 50,96 8,73 8,27';
    const barsSvg = bars ? bars.map((v, i) => { const h = Math.max(2, Math.min(18, v / 255 * 18)); return `<rect x="${27 + i * 8.2}" y="${82 - h}" width="5" height="${h}" fill="${accent || '#00F0FF'}" opacity=".9"/>`; }).join('') : '';
    return `<svg viewBox="0 0 100 100" aria-hidden="true"><defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${fillA}"/><stop offset=".5" stop-color="${fillA}"/><stop offset=".5" stop-color="${fillB}"/><stop offset="1" stop-color="${fillB}"/></linearGradient></defs><polygon points="${pts}" fill="#0B0F18"/><polygon points="${pts}" fill="url(#${id})" opacity=".42"/><polygon points="${pts}" fill="none" stroke="${accent || '#00F0FF'}" stroke-width="3"/><text x="50" y="${bars ? 52 : 59}" text-anchor="middle" font-family="Barlow Condensed, Arial Narrow, sans-serif" font-weight="800" font-size="30" fill="#E8EDF7" letter-spacing="1">${esc(label)}</text>${barsSvg}</svg>`;
  }

  // species: name. opts: {size, types, base (array of 6), mega}
  function mon(name, opts) {
    opts = opts || {}; const size = opts.size || 64;
    let types = opts.types, base = opts.base;
    if (!types || !base) { try { const sp = Core.specInfo(name); if (sp) { types = types || sp.t; base = base || sp.b; } else { const d = Core.dex().species.get(name); if (d.exists) { types = types || d.types; base = base || Object.values(d.baseStats); } } } catch (e) { /* ignore */ } }
    types = types && types.length ? types : ['Normal'];
    const a = TYPE_COLORS[types[0]] || '#667', b = TYPE_COLORS[types[1] || types[0]] || a;
    const chain = urls(name);
    const srcAttr = chain.length ? ` data-srcs="${esc(chain.join('|'))}" data-kind="mon"` : '';
    return `<span class="sprite" style="--sz:${size}px" title="${esc(name)}"${srcAttr}>${hex(size, a, b, initials(name), base, opts.mega ? '#FFB800' : '#00F0FF')}</span>`;
  }

  const ITEM_COLORS = { mega: '#FFB800', berry: '#FF3B5C', choice: '#00F0FF', default: '#97A3BC' };
  function item(name, opts) {
    opts = opts || {}; const size = opts.size || 28;
    if (!name) return `<span class="ibadge" style="--sz:${size}px" title="No item">${hex(size, '#1E2638', '#1E2638', '–', null, '#2B3650')}</span>`;
    const kind = /ite( [XY])?$/.test(name) && name !== 'Eviolite' ? 'mega' : /Berry$/.test(name) ? 'berry' : /^Choice/.test(name) ? 'choice' : 'default';
    const col = ITEM_COLORS[kind];
    const srcAttr = ` data-srcs="${esc(itemUrl(name))}" data-kind="item"`;
    return `<span class="ibadge" style="--sz:${size}px" title="${esc(name)}"${srcAttr}>${hex(size, '#171D2C', '#171D2C', initials(name), null, col)}</span>`;
  }

  // Upgrade placeholders to real pictures using the fallback chain; a failed chain leaves the hex untouched
  function enhance(root) {
    const scope = root || document;
    const nodes = [];
    if (scope.matches && scope.matches('[data-srcs], [data-src]')) nodes.push(scope);
    if (scope.querySelectorAll) scope.querySelectorAll('[data-srcs], [data-src]').forEach(el => nodes.push(el));

    nodes.forEach(el => {
      const raw = el.getAttribute('data-srcs') || el.getAttribute('data-src');
      const kind = el.getAttribute('data-kind') || (el.classList.contains('ibadge') ? 'item' : 'mon');
      el.removeAttribute('data-srcs');
      el.removeAttribute('data-src');
      if (!raw) return;

      const chain = raw.split('|').filter(Boolean);
      let idx = 0;

      const tryNext = () => {
        if (idx >= chain.length) return; // keep the tactical hex
        const src = chain[idx++];
        const isPixel = kind === 'item' || /\/pokemon\/\d+\.png$/.test(src);
        const im = new Image();
        im.alt = '';
        im.onload = () => {
          if (!im.naturalWidth) { tryNext(); return; }
          if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
          im.style.cssText = [
            'position:absolute',
            'inset:0',
            'width:100%',
            'height:100%',
            'object-fit:contain',
            isPixel ? 'image-rendering:pixelated' : 'image-rendering:auto',
            'filter:drop-shadow(0 2px 6px rgba(0,0,0,0.55))',
            'opacity:0',
            'transition:opacity 0.22s ease'
          ].join(';');
          el.appendChild(im);
          const svg = el.querySelector('svg');
          requestAnimationFrame(() => {
            im.style.opacity = '1';
            if (svg) {
              svg.style.transition = 'opacity 0.18s ease';
              svg.style.opacity = '0';
            }
          });
        };
        im.onerror = tryNext;
        im.src = src;
      };
      tryNext();
    });
  }

  // Keep compatibility with callers expecting probe() to return a Promise
  function probe() {
    S.ok = true;
    try { sessionStorage.setItem('pcs.sprites', '1'); } catch (e) { /* ignore */ }
    enhance(document);
    return Promise.resolve(true);
  }

  // Automatically enhance dynamically rendered cards across tab switches and filters
  function watch() {
    if (S.observing || typeof MutationObserver === 'undefined') return;
    const start = () => {
      if (S.observing || !document.body) return;
      S.observing = true;
      enhance(document);
      new MutationObserver(muts => {
        for (const m of muts) {
          for (const n of m.addedNodes) {
            if (n.nodeType !== 1) continue;
            if ((n.matches && n.matches('[data-srcs], [data-src]')) || (n.querySelector && n.querySelector('[data-srcs], [data-src]'))) {
              enhance(n);
            }
          }
        }
      }).observe(document.body, { childList: true, subtree: true });
    };
    if (document.body) start();
    else document.addEventListener('DOMContentLoaded', start, { once: true });
  }
  watch();

  globalThis.Sprites = { mon, item, enhance, probe, url, urls, itemUrl, TYPE_COLORS, initials, get ok() { return S.ok; } };
})();
