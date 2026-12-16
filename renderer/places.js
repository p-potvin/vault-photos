'use strict';
// Places (plan phase 3): the places list grouped by country and an offline world map. The outline is
// renderer/world-110m.js (Natural Earth 1:110m, equirectangular, built by scripts/build-world.js): a position maps
// linearly onto it, so no tiles and no network call. Dots are sized by count (square root) and merged on a grid in
// screen pixels, so close towns become one dot at a wide zoom and split apart when zoomed in.

(function (root) {
    const SCALE = 10;                       // world-110m.js: 10 map units a degree
    const WORLD_W = 360 * SCALE, WORLD_H = 180 * SCALE;
    const CELL_PX = 36;                     // towns closer than this on screen share a dot
    const R_MIN_PX = 5, R_MAX_PX = 18;      // a dot's drawn radius; its hit area is never under 22 px (44 px across)
    const HIT_PX = 22;
    const MIN_W = 24 * SCALE;               // the closest zoom: 24 degrees across

    const project = (lat, lon) => [(lon + 180) * SCALE, (90 - lat) * SCALE];

    /** Places merged by a screen grid: `k` screen pixels per map unit. Each cluster keeps its places (most photos
     *  first), its count and the count-weighted mean of their positions. */
    function cluster(places, k, cell = CELL_PX) {
        const size = cell / k;
        const cells = new Map();
        for (const p of places) {
            if (typeof p.lat !== 'number' || typeof p.lon !== 'number') continue;
            const [x, y] = project(p.lat, p.lon);
            const key = `${Math.floor(x / size)}:${Math.floor(y / size)}`;
            const c = cells.get(key) || { places: [], count: 0, sx: 0, sy: 0 };
            c.places.push(p);
            c.count += p.count;
            c.sx += x * p.count;
            c.sy += y * p.count;
            cells.set(key, c);
        }
        return [...cells.values()].map(c => ({
            places: c.places.sort((a, b) => b.count - a.count), count: c.count,
            x: c.count ? c.sx / c.count : 0, y: c.count ? c.sy / c.count : 0,
        })).sort((a, b) => b.count - a.count);
    }

    /** A dot's radius in screen pixels for `count`, against the largest cluster (square root: area follows count). */
    function radius(count, max) {
        return R_MIN_PX + (R_MAX_PX - R_MIN_PX) * Math.sqrt(count / Math.max(1, max));
    }

    /** The view that shows every place (map units), padded, no closer than MIN_W, at the box's aspect ratio. */
    function fitView(places, aspect) {
        const pts = places.filter(p => typeof p.lat === 'number').map(p => project(p.lat, p.lon));
        if (!pts.length) return { x: 0, y: 0, w: WORLD_W, h: WORLD_W / aspect };
        let x0 = Math.min(...pts.map(p => p[0])), x1 = Math.max(...pts.map(p => p[0]));
        let y0 = Math.min(...pts.map(p => p[1])), y1 = Math.max(...pts.map(p => p[1]));
        let w = Math.max(MIN_W * 2, (x1 - x0) * 1.3, (y1 - y0) * 1.3 * aspect);
        w = Math.min(w, WORLD_W);
        const h = w / aspect;
        return clampView({ x: (x0 + x1) / 2 - w / 2, y: (y0 + y1) / 2 - h / 2, w, h });
    }

    function clampView(v) {
        const w = Math.max(MIN_W, Math.min(WORLD_W, v.w));
        const h = v.h * (w / v.w);
        const x = Math.max(-w * 0.25, Math.min(WORLD_W - w * 0.75, v.x));
        const y = Math.max(-h * 0.25, Math.min(WORLD_H - h * 0.75, v.y));
        return { x, y, w, h };
    }

    /** The number written on a map dot: its photo count, short enough to fit (1,234 -> 1.2K). */
    function dotCount(count, locale) {
        const v = Number(count || 0);
        if (v < 1000) return String(v);
        try { return new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(v); }
        catch { return `${Math.round(v / 100) / 10}K`; }
    }

    const SVG = 'http://www.w3.org/2000/svg';
    const svgEl = (name, attrs = {}) => {
        const e = document.createElementNS(SVG, name);
        for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
        return e;
    };

    /** The map: `data` is `/v1/photos/places`; `onPlace(place)` and `onCountry(cc, name)` filter the library. */
    function map(host, data, { onPlace, onCountry, locale }) {
        const world = root.WORLD_110M;
        const wrap = document.createElement('div');
        wrap.className = 'pl-map';
        const n = (v) => Number(v || 0).toLocaleString(locale);
        if (!world) { wrap.innerHTML = '<div class="pl-empty">World outline missing.</div>'; host.append(wrap); return; }
        const places = data.places || [];
        const withPhotos = new Set((data.countries || []).map(c => c.cc));
        const svg = svgEl('svg', { class: 'pl-map__svg', role: 'group', 'aria-label': 'Map of places' });
        const sea = svgEl('rect', { x: -WORLD_W, y: -WORLD_H, width: WORLD_W * 3, height: WORLD_H * 3, class: 'pl-map__sea' });
        const land = svgEl('g', { class: 'pl-map__land', 'aria-hidden': 'true' });
        for (const c of world.countries) {
            land.append(svgEl('path', { d: c.d, class: withPhotos.has(c.iso) ? 'has-photos' : '' }));
        }
        const dots = svgEl('g', { class: 'pl-map__dots' });
        svg.append(sea, land, dots);
        const tools = document.createElement('div');
        tools.className = 'pl-map__tools';
        tools.innerHTML = `<button type="button" class="pl-map__btn" data-z="in" aria-label="Zoom in" title="Zoom in">+</button>
            <button type="button" class="pl-map__btn" data-z="out" aria-label="Zoom out" title="Zoom out">−</button>
            <button type="button" class="pl-map__btn" data-z="fit" aria-label="Show every place" title="Show every place">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg></button>`;
        wrap.append(svg, tools);
        host.append(wrap);

        const box = () => ({ w: svg.clientWidth || 800, h: svg.clientHeight || 400 });
        let view = fitView(places, box().w / box().h);

        function draw() {
            const { w, h } = box();
            view = clampView({ ...view, h: view.w * (h / w) });
            svg.setAttribute('viewBox', `${view.x} ${view.y} ${view.w} ${view.h}`);
            const k = w / view.w;
            const groups = cluster(places, k);
            const max = groups.length ? groups[0].count : 1;
            dots.replaceChildren();
            for (const g of groups.slice().reverse()) {      // the largest drawn last, on top
                const r = radius(g.count, max) / k;
                const one = g.places.length === 1;
                const label = one
                    ? `${[g.places[0].place, g.places[0].country].filter(Boolean).join(', ')}: ${n(g.count)} photo${g.count === 1 ? '' : 's'}`
                    : `${g.places.length} places (${g.places.slice(0, 3).map(p => p.place).join(', ')}${g.places.length > 3 ? '…' : ''}): ${n(g.count)} photos`;
                const dot = svgEl('g', { class: `pl-map__dot${one ? '' : ' is-cluster'}`, role: 'button', tabindex: 0, 'aria-label': label });
                const title = svgEl('title');
                title.textContent = label;
                dot.append(title,
                    svgEl('circle', { cx: g.x, cy: g.y, r: Math.max(r, HIT_PX / k), class: 'pl-map__hit' }),
                    svgEl('circle', { cx: g.x, cy: g.y, r, class: 'pl-map__mark' }));
                if (r * k >= 10) {                          // the photos taken there, not the number of places
                    const txt = dotCount(g.count, locale);
                    const t = svgEl('text', { x: g.x, y: g.y, class: 'pl-map__n', 'font-size': (txt.length > 3 ? 8 : 10) / k, 'aria-hidden': 'true' });
                    t.textContent = txt;
                    dot.append(t);
                }
                const act = () => pick(g);
                dot.addEventListener('click', act);
                dot.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); act(); } });
                dots.append(dot);
            }
        }

        function zoomAt(f, cx, cy) {
            const w = Math.max(MIN_W, Math.min(WORLD_W, view.w / f));
            const s = w / view.w;
            view = { x: cx - (cx - view.x) * s, y: cy - (cy - view.y) * s, w, h: view.h * s };
            draw();
        }

        /** One place: filter by it. Several: zoom in on them; at the closest zoom, their country (when they share one). */
        function pick(g) {
            if (g.places.length === 1) { onPlace(g.places[0]); return; }
            if (view.w > MIN_W) { zoomAt(3, g.x, g.y); return; }
            const ccs = new Set(g.places.map(p => p.cc));
            if (ccs.size === 1) onCountry(g.places[0].cc, g.places[0].country);
            else onPlace(g.places[0]);
        }

        tools.addEventListener('click', (e) => {
            const b = e.target.closest('[data-z]');
            if (!b) return;
            if (b.dataset.z === 'fit') { view = fitView(places, box().w / box().h); draw(); return; }
            zoomAt(b.dataset.z === 'in' ? 2 : 0.5, view.x + view.w / 2, view.y + view.h / 2);
        });
        svg.addEventListener('wheel', (e) => {
            e.preventDefault();
            const rect = svg.getBoundingClientRect();
            const cx = view.x + (e.clientX - rect.left) / rect.width * view.w;
            const cy = view.y + (e.clientY - rect.top) / rect.height * view.h;
            zoomAt(e.deltaY < 0 ? 1.25 : 0.8, cx, cy);
        }, { passive: false });
        let drag = null;
        svg.addEventListener('pointerdown', (e) => {
            if (e.button !== 0 || e.target.closest('.pl-map__dot')) return;
            drag = { x: e.clientX, y: e.clientY, view: { ...view }, moved: false };
            svg.setPointerCapture(e.pointerId);
        });
        svg.addEventListener('pointermove', (e) => {
            if (!drag) return;
            const rect = svg.getBoundingClientRect();
            const dx = (e.clientX - drag.x) / rect.width * view.w, dy = (e.clientY - drag.y) / rect.height * view.h;
            if (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 3) drag.moved = true;
            view = clampView({ ...drag.view, x: drag.view.x - dx, y: drag.view.y - dy });
            svg.setAttribute('viewBox', `${view.x} ${view.y} ${view.w} ${view.h}`);
        });
        const end = () => { if (drag && drag.moved) draw(); drag = null; };
        svg.addEventListener('pointerup', end);
        svg.addEventListener('pointercancel', end);
        if (typeof ResizeObserver === 'function') {
            let last = 0;
            new ResizeObserver(() => { const w = svg.clientWidth; if (w && w !== last) { last = w; draw(); } }).observe(svg);
        }
        draw();
    }

    /** The Places view: a summary, the map and the places grouped by country (most photos first). */
    function render(c, data, { thumb, esc, onPlace, onCountry, locale }) {
        const n = (v) => Number(v || 0).toLocaleString(locale);
        const places = data.places || [];
        const countries = data.countries || [];
        c.className = 'pl-content pl-content--places';
        c.innerHTML = '';
        const summary = document.createElement('p');
        summary.className = 'pl-places__summary';
        const named = places.reduce((s, p) => s + p.count, 0);
        summary.textContent = `${n(named)} photo${named === 1 ? '' : 's'} in ${n(places.length)} place${places.length === 1 ? '' : 's'}, ${n(countries.length)} countr${countries.length === 1 ? 'y' : 'ies'}`
            + (data.unnamed ? ` · ${n(data.unnamed)} with a position but no town nearby` : '')
            + (data.no_position ? ` · ${n(data.no_position)} without a position` : '');
        c.append(summary);
        if (!places.length) {
            const empty = document.createElement('div');
            empty.className = 'pl-empty';
            empty.textContent = 'No named places yet: photos need a GPS position, and vault-raggae names them on its hourly read.';
            c.append(empty);
            return;
        }
        map(c, data, { onPlace, onCountry, locale });
        const byCc = new Map();
        for (const p of places) {
            if (!byCc.has(p.cc)) byCc.set(p.cc, []);
            byCc.get(p.cc).push(p);
        }
        const list = document.createElement('div');
        list.className = 'pl-places';
        for (const country of countries) {
            const ps = byCc.get(country.cc) || [];
            const sec = document.createElement('section');
            sec.className = 'pl-places__country';
            sec.setAttribute('aria-label', country.country || country.cc || 'Unknown country');
            sec.innerHTML = `<h3 class="pl-places__head"><button type="button" class="pl-places__cc" data-cc="${esc(country.cc || '')}">
                  <span>${esc(country.country || country.cc || '?')}</span><span class="pl-places__n">${n(country.count)} photo${country.count === 1 ? '' : 's'}</span></button></h3>
                <div class="pl-places__grid">${ps.map(p => `
                  <button type="button" class="pl-place" data-id="${esc(p.place_id)}">
                    <span class="pl-cover">${p.cover ? `<img src="${esc(thumb(p.cover, 240))}" alt="" loading="lazy" draggable="false">` : ''}</span>
                    <span class="pl-place__name">${esc(p.place || '?')}</span>
                    <span class="pl-place__sub">${esc([p.region && p.region !== p.place ? p.region : '', `${n(p.count)} photo${p.count === 1 ? '' : 's'}`].filter(Boolean).join(' · '))}</span>
                  </button>`).join('')}</div>`;
            sec.querySelector('.pl-places__cc').addEventListener('click', () => onCountry(country.cc, country.country));
            sec.querySelectorAll('.pl-place').forEach(b => b.addEventListener('click', () => {
                const p = ps.find(x => String(x.place_id) === b.dataset.id);
                if (p) onPlace(p);
            }));
            list.append(sec);
        }
        c.append(list);
    }

    const api = { cluster, radius, fitView, project, render, dotCount, CELL_PX };
    root.PhotoPlaces = api;
    if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
