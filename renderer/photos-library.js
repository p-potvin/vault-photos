/* ==========================================================================
   Vault Explorer — Photos tab (Library, People, Albums, Folders)
   Design contract (operator, Tue 10 Nov 2026):
     • Sidebar: Library, People, My Albums (window.vf type 'album'), Folders (under the photo folders)
     • Library by date taken (vault-raggae: EXIF, else the earlier file date): Years / Months / Days / All Photos
     • Square tiles or the river (masonry), size slider (Ctrl+wheel); crops, thumbnails, training sets left out
       unless "Show all"
     • People: the KFC identities (~45k), paged and searchable; Rename / Not this person filed for KFC
     • Covers: the user's picture, else a 2x2 collage, else an abstract cover with the name (as the Music tab)
     • Selection: click, Ctrl / Shift + click, Ctrl+A, box drag; a bar with every action; full keyboard
     • Info panel on demand (I); Live / Motion Photos loop silently on hover
     • The gateway down: the photo folders scanned here, file dates, no People, a note saying so
   Data: vault-raggae's /v1/photos/* and /v1/identities (src/ipc/photos.ipc.js); tiles from its /v1/img.
   ========================================================================== */

(function () {
    const GW = (window.electronAPI && window.electronAPI.raggaeUrl) || 'http://127.0.0.1:8750';   // RAGGAE_URL
    const PAGE = 300;
    const PEOPLE_PAGE = 120;
    const GALLERIES = [{ id: 'amd', label: 'People', nsfw: true }, { id: 'gallery', label: 'Performers', nsfw: true },
        { id: 'celebrities', label: 'Celebrities' }];
    /** The People galleries the content switch allows (src/sfw.js refuses the others in the main process too). */
    const galleries = () => GALLERIES.filter(g => !g.nsfw || (window.photosSfw && !window.photosSfw()));
    const IMG_SIZES = [96, 160, 240, 320, 480, 640, 960, 1280];
    const PHOTO_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic', 'heif', 'avif', 'tiff', 'tif']);
    // a drawn cross: the ✕ character sits off center in most fonts
    const CROSS = '<svg viewBox="0 0 20 20" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M5 5l10 10M15 5L5 15"/></svg>';

    const S = {
        built: false,
        view: 'library',            // library | places | people | person | album | folder | search | hidden
        ask: null,                  // the search view: { q } or { like: photo }; people: names that match q
        zoom: 'days',               // years | months | days | all
        yearFilter: null,
        before: null,               // library cursor to start from (a month picked in Months)
        items: [], next: null, loading: false, offline: false, error: null, gen: 0,
        periods: null,
        sel: new Set(), anchor: -1, focus: -1,
        infoOpen: false,
        people: [], peopleOffset: 0, peopleTotal: null, peopleQ: '', gallery: null,
        filters: {},                // make, model, lens, from, to, gps (plan phase 2); place, country (phase 3)
        facets: null,
        places: null,               // /v1/photos/places (plan phase 3)
        placesDown: false,          // the gateway did not answer places: the view hides
        filterLabels: {},           // place / country: the name shown on the filter chip
        person: null, album: null, folder: null,
        folders: null,
        scrollPos: {}, renderedViewKey: null, pendingScroll: null, restoringScroll: false,
    };

    function gallery() {
        const ok = galleries();
        if (!ok.some(g => g.id === S.gallery)) S.gallery = ok[0].id;
        return S.gallery;
    }

    // ── Filters (EXIF, plan phase 2) ─────────────────────────────────────────
    const FILTER_KEYS = ['make', 'model', 'lens', 'from', 'to', 'gps', 'place', 'country'];
    function filterParams() {
        const out = {};
        for (const k of FILTER_KEYS) if (S.filters[k]) out[k] = S.filters[k];
        return out;
    }
    const filtering = () => Object.keys(filterParams()).length > 0;
    const filtersApply = () => S.view === 'library' || S.view === 'folder';

    async function loadFacets() {
        const gen = S.gen;
        const r = S.view === 'folder' ? [S.folder] : roots();
        const res = r.length ? await get('/v1/photos/facets', { roots: r.join(';'), all: showAll() ? 1 : '', ...filterParams() }) : null;
        if (gen !== S.gen) return;
        S.facets = res && !res.error ? res : null;
        renderFilters();
    }

    function renderFilters() {
        const bar = document.getElementById('pl-filters');
        if (!bar) return;
        const on = filtersApply() && !S.offline && (S.facets || filtering());
        bar.style.display = on ? '' : 'none';
        if (!on) { bar.innerHTML = ''; return; }
        const f = S.facets || { cameras: [], lenses: [], gps: { with: 0, without: 0 }, years: [] };
        const n = (v) => Number(v || 0).toLocaleString(window.photoLocale());
        const camKey = (make, model) => JSON.stringify([make || '', model || '']);
        const camNow = S.filters.model ? camKey(S.filters.make, S.filters.model) : '';
        const cams = f.cameras.map(c => ({ key: camKey(c.make, c.model), label: `${window.cameraName(c.make, c.model)} (${n(c.count)})` }));
        if (camNow && !cams.some(c => c.key === camNow)) cams.unshift({ key: camNow, label: window.cameraName(S.filters.make, S.filters.model) });
        const lenses = f.lenses.map(l => ({ key: l.lens, label: `${l.lens} (${n(l.count)})` }));
        if (S.filters.lens && !lenses.some(l => l.key === S.filters.lens)) lenses.unshift({ key: S.filters.lens, label: S.filters.lens });
        const chip = (key, label, value) => `<button type="button" class="pl-chip" data-unset="${key}" aria-label="${esc(`${label}: ${value}. Remove this filter`)}">
            <span>${esc(label)}: <b>${esc(value)}</b></span>${CROSS}</button>`;
        const opt = (value, label, now) => `<option value="${esc(value)}"${value === now ? ' selected' : ''}>${esc(label)}</option>`;
        const years = (f.years || []).map(y => y.year).filter(Boolean);
        const lo = years.length ? `${years[years.length - 1]}-01` : '';
        const hi = years.length ? `${years[0]}-12` : '';
        bar.innerHTML = `
            <span class="pl-filters__label" aria-hidden="true">Filters</span>
            <select class="pl-input" id="pl-f-camera" aria-label="Camera">${opt('', 'All cameras', camNow)}${cams.map(c => opt(c.key, c.label, camNow)).join('')}</select>
            <select class="pl-input" id="pl-f-lens" aria-label="Lens">${opt('', 'All lenses', S.filters.lens || '')}${lenses.map(l => opt(l.key, l.label, S.filters.lens)).join('')}</select>
            <select class="pl-input" id="pl-f-gps" aria-label="Location">${opt('', 'Any location', S.filters.gps || '')}${opt('1', `With location (${n(f.gps.with)})`, S.filters.gps)}${opt('0', `Without location (${n(f.gps.without)})`, S.filters.gps)}</select>
            <label class="pl-filters__date">From <input class="pl-input" type="month" id="pl-f-from" value="${esc(S.filters.from || '')}" min="${lo}" max="${hi}"></label>
            <label class="pl-filters__date">To <input class="pl-input" type="month" id="pl-f-to" value="${esc(S.filters.to || '')}" min="${lo}" max="${hi}"></label>
            ${S.filters.place ? chip('place', 'Place', S.filterLabels.place || S.filters.place) : ''}
            ${S.filters.country ? chip('country', 'Country', S.filterLabels.country || S.filters.country) : ''}
            ${filtering() ? `<button type="button" class="pl-link" id="pl-f-clear">Clear filters</button>` : ''}
            ${S.facets ? `<span class="pl-filters__count" role="status">${esc(n(S.facets.total))} photos</span>` : ''}`;
        const set = (patch) => { saveScroll(); Object.assign(S.filters, patch); S.before = null; reload(); };
        bar.querySelector('#pl-f-camera').addEventListener('change', (e) => {
            const [make, model] = e.target.value ? JSON.parse(e.target.value) : ['', ''];
            set({ make, model });
        });
        bar.querySelector('#pl-f-lens').addEventListener('change', (e) => set({ lens: e.target.value }));
        bar.querySelector('#pl-f-gps').addEventListener('change', (e) => set({ gps: e.target.value }));
        bar.querySelector('#pl-f-from').addEventListener('change', (e) => set({ from: e.target.value }));
        bar.querySelector('#pl-f-to').addEventListener('change', (e) => set({ to: e.target.value }));
        bar.querySelectorAll('[data-unset]').forEach(b => b.addEventListener('click', () => set({ [b.dataset.unset]: '' })));
        const clear = bar.querySelector('#pl-f-clear');
        if (clear) clear.addEventListener('click', () => { set({ make: '', model: '', lens: '', from: '', to: '', gps: '', place: '', country: '' }); document.getElementById('pl-f-camera')?.focus(); });
    }

    function viewKey() {
        if (S.view === 'folder') {
            const norm = String(S.folder || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
            return `folder:${norm}:${S.zoom}:${JSON.stringify(filterParams())}`;
        }
        if (S.view === 'album') return `album:${(S.album && S.album.id) || ''}`;
        if (S.view === 'person') return `person:${S.person ? `${S.person.gallery}:${S.person.id}` : ''}`;
        if (S.view === 'people') return `people:${gallery()}:${S.peopleQ}`;
        if (S.view === 'places') return 'places';
        if (S.view === 'hidden') return 'hidden';
        if (S.view === 'search') return `search:${S.ask?.q || ''}:${S.ask?.like?.vw_id || ''}`;
        return `library:${S.zoom}:${S.yearFilter || ''}:${S.before || ''}:${JSON.stringify(filterParams())}`;
    }

    function saveScroll() {
        const scroll = document.getElementById('pl-scroll');
        if (!scroll || S.restoringScroll || S.pendingScroll || !S.renderedViewKey || scroll.clientHeight === 0) return;
        S.scrollPos[S.renderedViewKey] = {
            top: scroll.scrollTop,
            count: S.view === 'people' ? S.people.length : S.items.length,
        };
    }

    function applyPendingScroll() {
        const scroll = document.getElementById('pl-scroll');
        const key = viewKey();
        S.renderedViewKey = key;
        if (!scroll || !S.pendingScroll || S.pendingScroll.key !== key) {
            S.restoringScroll = false;
            return;
        }

        S.restoringScroll = true;
        scroll.scrollTop = S.pendingScroll.top;

        if (scroll.scrollTop < S.pendingScroll.top - 4 && S.pendingScroll.attempts < 20) {
            if (S.view === 'people' && S.peopleTotal !== null && S.people.length < S.peopleTotal && !S.loading) {
                S.pendingScroll.attempts++;
                loadPeople(false);
                return;
            }
            if (['library', 'folder', 'person'].includes(S.view) && S.zoom !== 'years' && S.zoom !== 'months' && S.next && !S.loading) {
                S.pendingScroll.attempts++;
                loadMore();
                return;
            }
        }

        const target = S.pendingScroll.top;
        const expectedKey = key;
        S.pendingScroll = null;
        const schedule = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (cb) => setTimeout(cb, 0);
        schedule(() => {
            const area = document.getElementById('pl-scroll');
            if (area && viewKey() === expectedKey) area.scrollTop = target;
            schedule(() => { S.restoringScroll = false; });
        });
    }

    const api = () => window.electronAPI || {};
    const settings = () => (window.appSettings = window.appSettings || {});
    const esc = (s) => (window.escapeHtml ? window.escapeHtml(String(s ?? '')) : String(s ?? '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;'));
    const baseName = (p) => (p || '').split(/[\\/]/).pop();
    const isPhoto = (p) => PHOTO_EXTS.has((p || '').split('.').pop().toLowerCase());

    function roots() {
        const s = settings();
        if (Array.isArray(s.photoRoots) && s.photoRoots.length) return s.photoRoots;
        return s.defaultFolderAlbums ? [s.defaultFolderAlbums] : [];
    }
    function layout() { return settings().photosLayout === 'river' ? 'river' : 'tiles'; }
    function tileSize() { return Math.max(90, Math.min(420, settings().photosTileSize || 180)); }
    function showAll() { return !!settings().photosShowAll; }
    function save() {
        if (api().saveSettings) api().saveSettings(window.appSettings).catch(error => {
            if (window.showToast) window.showToast(`Could not save settings: ${error.message}`, 'error');
        });
    }

    function thumb(path, px) {
        if (S.offline || !path) return window.sanitizePath(path);
        const want = Math.round(px * (window.devicePixelRatio || 1));
        const w = IMG_SIZES.find(s => s >= want) || 1280;
        return `${GW}/v1/img?path=${encodeURIComponent(path)}&w=${w}`;
    }

    async function get(route, params) {
        if (!api().photosGet) return null;
        return api().photosGet(route, params);
    }

    // ── Shell ───────────────────────────────────────────────────────────────
    function build() {
        const root = document.getElementById('albums-container');
        if (!root || S.built) return root;
        S.built = true;
        root.innerHTML = `
        <div class="pl-shell">
          <aside class="pl-side" id="pl-side"></aside>
          <section class="pl-main">
            <div class="pl-toolbar">
              <div class="pl-title"><h2 id="pl-title">Library</h2><span id="pl-sub"></span></div>
              <div class="pl-seg" id="pl-zoom">
                ${['years', 'months', 'days', 'all'].map(z => `<button data-zoom="${z}">${{ years: 'Years', months: 'Months', days: 'Days', all: 'All photos' }[z]}</button>`).join('')}
              </div>
              <span class="pl-spacer"></span>
              <input id="pl-ask" class="pl-input" type="search" aria-label="Search photos" placeholder="Search photos: beach at sunset…">
              <input id="pl-search" class="pl-input" type="search" aria-label="Search people" placeholder="Search people…" style="display:none">
              <select id="pl-gallery" class="pl-input" aria-label="Gallery" style="display:none"></select>
              <label class="pl-check" title="Also show crops, thumbnails, training sets and renders"><input type="checkbox" id="pl-all"> Show all</label>
              <div class="pl-seg" id="pl-layout"><button data-layout="tiles" title="Square tiles" aria-label="Square tiles"><svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3" y="3" width="5.5" height="5.5" rx="1"/><rect x="11.5" y="3" width="5.5" height="5.5" rx="1"/><rect x="3" y="11.5" width="5.5" height="5.5" rx="1"/><rect x="11.5" y="11.5" width="5.5" height="5.5" rx="1"/></svg></button><button data-layout="river" title="River" aria-label="River"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 4h8v7H3zM14 4h7v11h-7zM3 14h8v6H3zM14 18h7v2h-7z"/></svg></button></div>
              <input id="pl-size" type="range" min="90" max="420" step="10" title="Tile size (Ctrl + wheel)" aria-label="Tile size">
              <button class="pl-btn" id="pl-info-btn" title="Info (I)" aria-label="Info" aria-controls="pl-info" aria-expanded="false"><svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="10" cy="10" r="7.5"/><path d="M10 9v5"/><circle cx="10" cy="6.3" r=".9" fill="currentColor"/></svg></button>
            </div>
            <div class="pl-filters" id="pl-filters" role="group" aria-label="Filters" style="display:none"></div>
            <div class="pl-progress" id="pl-progress"></div>
            <div class="pl-note" id="pl-note" style="display:none"></div>
            <div class="pl-body">
              <div class="pl-scroll" id="pl-scroll" tabindex="-1"><div id="pl-content"></div><div class="pl-box" id="pl-box"></div></div>
              <aside class="pl-info" id="pl-info" aria-label="Photo details" inert><button class="pl-btn" id="pl-info-close">Close</button><div id="pl-info-content"></div></aside>
            </div>
            <div class="pl-selbar" id="pl-selbar"></div>
          </section>
        </div>`;
        bindShell();
        return root;
    }

    function bindShell() {
        document.getElementById('pl-zoom').addEventListener('click', (e) => {
            const z = e.target.closest('[data-zoom]');
            if (!z) return;
            saveScroll();
            S.zoom = z.dataset.zoom;
            S.yearFilter = null;
            S.before = null;
            show('library');
        });
        document.getElementById('pl-layout').addEventListener('click', (e) => {
            const b = e.target.closest('[data-layout]');
            if (!b) return;
            settings().photosLayout = b.dataset.layout;
            save();
            renderContent();
        });
        const size = document.getElementById('pl-size');
        size.value = tileSize();
        size.addEventListener('input', () => setSize(+size.value));
        const all = document.getElementById('pl-all');
        all.checked = showAll();
        all.addEventListener('change', () => { settings().photosShowAll = all.checked; save(); reload(); });
        document.getElementById('pl-info-btn').addEventListener('click', toggleInfo);
        document.getElementById('pl-info-close').addEventListener('click', toggleInfo);
        const ask = document.getElementById('pl-ask');
        ask.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && ask.value.trim()) { e.preventDefault(); askFor({ q: ask.value.trim() }); }
            else if (e.key === 'Escape' && S.view === 'search') { e.preventDefault(); leaveSearch(); }
        });
        const search = document.getElementById('pl-search');
        let t = null;
        search.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { S.peopleQ = search.value.trim(); loadPeople(true); }, 250); });
        document.getElementById('pl-gallery').addEventListener('change', (e) => { S.gallery = e.target.value; loadPeople(true); });

        const scroll = document.getElementById('pl-scroll');
        scroll.addEventListener('scroll', () => {
            saveScroll();
            if (scroll.scrollTop + scroll.clientHeight < scroll.scrollHeight - 800) return;
            if (S.view === 'people') loadPeople(false);
            else if (['library', 'folder', 'person'].includes(S.view) && S.zoom !== 'years' && S.zoom !== 'months') loadMore();
        });
        scroll.addEventListener('wheel', (e) => {
            if (!e.ctrlKey) return;
            e.preventDefault();
            setSize(tileSize() + (e.deltaY < 0 ? 20 : -20));
        }, { passive: false });
        bindBoxSelect(scroll);
    }

    function setSize(px) {
        settings().photosTileSize = Math.max(90, Math.min(420, px));
        document.getElementById('pl-size').value = settings().photosTileSize;
        document.getElementById('pl-content').style.setProperty('--pl-size', `${settings().photosTileSize}px`);
        clearTimeout(setSize._t);
        setSize._t = setTimeout(save, 400);
    }

    // ── Sidebar ─────────────────────────────────────────────────────────────
    async function renderSide() {
        const side = document.getElementById('pl-side');
        if (!side) return;
        if (S.folders === null) {
            S.folders = api().photosFolders ? await api().photosFolders(roots()) : [];
        }
        const albums = window.vf ? window.vf.list({ type: 'album', parentId: null }) : [];
        const item = (key, label, count, cover, active) => `
            <button type="button" class="pl-side__item${active ? ' is-active' : ''}" data-key="${esc(key)}">
              <span class="pl-side__thumb">${cover || ''}</span><span class="pl-side__name">${esc(label)}</span>
              ${count !== null && count !== undefined ? `<span class="pl-side__count">${count}</span>` : ''}</button>`;
        // vaultnoir's icons are drawn on a 20 grid; the map pin is ours, on 24
        const icon = (d, grid = 20) => `<svg viewBox="0 0 ${grid} ${grid}" width="18" height="18" fill="none" stroke="currentColor" stroke-width="${grid * 0.08}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
        side.innerHTML = `
            <div class="pl-side__head">Photos</div>
            ${item('library', 'Library', null, icon('<rect x="2.5" y="3.5" width="15" height="13" rx="1.5"/><circle cx="7" cy="8" r="1.5"/><path d="M2.5 14l4.5-4 3.5 3 2.5-2 4.5 4"/>'), S.view === 'library')}
            ${S.offline || S.placesDown ? '' : item('places', 'Places', null, icon('<path d="M12 21s-7-6.1-7-11.5A7 7 0 0 1 19 9.5C19 14.9 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>', 24), S.view === 'places')}
            ${item('people', 'People', S.peopleTotal, icon('<circle cx="8" cy="7" r="3"/><path d="M2.5 16.5c.6-3 2.8-4.5 5.5-4.5s4.9 1.5 5.5 4.5"/><path d="M13.5 4.2a3 3 0 010 5.6M15.5 12.3c1 .7 1.7 2 2 4.2"/>'), S.view === 'people' || S.view === 'person')}
            ${(settings().hiddenPhotos || []).length ? item('hidden', 'Hidden', settings().hiddenPhotos.length, icon('<circle cx="10" cy="10" r="7.5"/><circle cx="10" cy="10" r="4"/><path d="M3.5 3.5l13 13"/>'), S.view === 'hidden') : ''}
            <div class="pl-side__head">My albums <button class="pl-side__add" id="pl-new-album" title="New album" aria-label="New album"><svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M10 4v12M4 10h12"/></svg></button></div>
            ${albums.map(a => item('album:' + a.id, a.name, window.vf.itemsOf(a.id).length,
                coverHtml('album:' + a.id, window.vf.itemsOf(a.id), a.name, false), S.view === 'album' && S.album && S.album.id === a.id)).join('') || '<div class="pl-side__empty">No albums yet</div>'}
            <div class="pl-side__head">Folders</div>
            ${(S.folders || []).map(f => item('folder:' + f.path, f.name, null, icon('<path d="M2.5 5.5a1.5 1.5 0 0 1 1.5-1.5h3.5l2 2.2H16a1.5 1.5 0 0 1 1.5 1.5v6.8A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5z"/>'),
                S.view === 'folder' && S.folder === f.path)).join('') || `<div class="pl-side__empty">${roots().length ? 'No subfolders' : 'Choose photo folders in Settings.'}</div>`}`;
        side.querySelectorAll('.pl-side__item').forEach(d => {
            d.addEventListener('click', () => {
                saveScroll();
                if (window.closePhotosDrawer) window.closePhotosDrawer(true);
                const k = d.dataset.key;
                if (k === 'library') { S.zoom = S.zoom || 'days'; show('library'); }
                else if (k === 'places') show('places');
                else if (k === 'people') show('people');
                else if (k === 'hidden') show('hidden');
                else if (k.startsWith('album:')) { S.album = albums.find(a => a.id === k.slice(6)); show('album'); }
                else if (k.startsWith('folder:')) { S.folder = k.slice(7); show('folder'); }
            });
            if (d.dataset.key.startsWith('album:')) d.addEventListener('contextmenu', (e) => albumMenu(e, d.dataset.key.slice(6)));
        });
        const nb = document.getElementById('pl-new-album');
        if (nb) nb.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (window.createCustomPhotoAlbum) await window.createCustomPhotoAlbum(null, selectedPaths());
            renderSide();
        });
    }

    function albumMenu(ev, id) {
        ev.preventDefault();
        menu(ev, [
            ['Rename album', async () => { const a = window.vf.list({ type: 'album' }).find(x => x.id === id); if (a && window.renameCustomPhotoAlbum) await window.renameCustomPhotoAlbum(id, a.name); renderSide(); }],
            ['Choose cover…', () => pickCover('album:' + id)],
            ['Reset cover', () => { delete (settings().albumCovers || {})['album:' + id]; save(); renderSide(); }],
            ['Delete album', async () => { const a = window.vf.list({ type: 'album' }).find(x => x.id === id); if (a && window.deleteCustomPhotoAlbum) await window.deleteCustomPhotoAlbum(id, a.name); if (S.album && S.album.id === id) show('library'); else renderSide(); }, true],
        ]);
    }

    async function pickCover(key) {
        try {
            const file = await api().choosePhoto();
            if (!file) return;
            settings().albumCovers = settings().albumCovers || {};
            settings().albumCovers[key] = file;
            save();
            renderSide();
            if (S.view === 'album') renderContent();
        } catch (error) { if (window.showToast) window.showToast(error.message, 'error'); }
    }

    // ── Covers (the Music tab's rules) ───────────────────────────────────────
    function hashOf(text) {
        let h = 2166136261;
        for (const ch of text || '') { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
        return h >>> 0;
    }
    function coverHtml(key, paths, name, withName) {
        const own = (settings().albumCovers || {})[key];
        const pics = own ? [own] : (paths || []).filter(isPhoto);
        const img = (p, px) => `<img src="${esc(thumb(p, px))}" alt="" loading="lazy" draggable="false">`;
        if (!own && pics.length >= 4) return `<span class="pl-cover pl-cover--collage">${pics.slice(0, 4).map(p => img(p, 120)).join('')}</span>`;
        if (pics.length) return `<span class="pl-cover">${img(pics[0], 240)}</span>`;
        return `<span class="pl-cover pl-cover--abstract" style="--cover-hue:${hashOf(name) % 360}">${withName ? `<b>${esc(name)}</b>` : ''}</span>`;
    }

    // ── Views ───────────────────────────────────────────────────────────────
    function show(view) {
        saveScroll();
        S.view = view;
        S.sel.clear();
        S.focus = -1;
        S.anchor = -1;
        renderSelBar();             // the selection belonged to the view being left
        if (S.infoOpen) renderInfo();
        renderSide();
        reload();
    }

    function reload() {
        S.gen++;
        S.loading = false;          // a request still in flight belongs to the old view: its answer is dropped (gen)
        S.items = [];
        S.next = null;
        S.error = null;
        S.periods = null;
        const key = viewKey();
        S.renderedViewKey = null;
        const saved = S.scrollPos[key];
        S.pendingScroll = (saved && saved.top > 0)
            ? { key, top: saved.top, count: saved.count || 0, attempts: 0 }
            : null;
        S.restoringScroll = !!S.pendingScroll;
        const scroll = document.getElementById('pl-scroll');
        if (scroll && !S.pendingScroll) scroll.scrollTop = 0;
        S.facets = null;
        chrome();
        if (filtersApply() && roots().length) loadFacets();
        if (S.view === 'places') { loadPlaces(); return; }
        if (S.view === 'people') { loadPeople(true); return; }
        if (S.view === 'album') { loadAlbum(); return; }
        if (S.view === 'hidden') { loadHidden(); return; }
        if (S.view === 'search') { loadSearch(); return; }
        if ((S.view === 'library' || S.view === 'folder') && (S.zoom === 'years' || S.zoom === 'months')) { loadPeriods(); return; }
        loadMore();
    }

    function chrome() {
        const title = document.getElementById('pl-title');
        const sub = document.getElementById('pl-sub');
        const zoom = document.getElementById('pl-zoom');
        const libLike = S.view === 'library' || S.view === 'folder';
        zoom.style.display = libLike ? '' : 'none';
        zoom.querySelectorAll('button').forEach(b => b.classList.toggle('is-on', b.dataset.zoom === S.zoom));
        document.getElementById('pl-search').style.display = S.view === 'people' ? '' : 'none';
        const ask = document.getElementById('pl-ask');
        ask.style.display = ['people', 'places'].includes(S.view) ? 'none' : '';
        ask.value = S.view === 'search' ? S.ask?.q || '' : '';
        const gal = document.getElementById('pl-gallery');
        gal.style.display = S.view === 'people' ? '' : 'none';
        gal.innerHTML = galleries().map(g => `<option value="${g.id}">${g.label}</option>`).join('');
        gal.value = gallery();
        renderFilters();
        const tiles = S.view !== 'places' && S.view !== 'people';
        for (const id of ['pl-layout', 'pl-size']) document.getElementById(id).style.display = tiles ? '' : 'none';
        document.getElementById('pl-layout').querySelectorAll('button').forEach(b => b.classList.toggle('is-on', b.dataset.layout === layout()));
        title.textContent = S.view === 'places' ? 'Places' : S.view === 'people' ? 'People' : S.view === 'person' ? (S.person && S.person.name) || 'Person'
            : S.view === 'album' ? (S.album && S.album.name) || 'Album' : S.view === 'search' ? (S.ask?.like ? 'More like this' : 'Search')
            : S.view === 'hidden' ? 'Hidden' : S.view === 'folder' ? baseName(S.folder) : 'Library';
        sub.textContent = '';
        if (S.view === 'person') sub.innerHTML = `<button class="pl-link" id="pl-back-people">‹ People</button> <button class="pl-link" id="pl-rename">Rename…</button>`;
        if (S.view === 'search') {
            sub.innerHTML = '<button class="pl-link" id="pl-back-library">‹ Library</button>'
                + (S.ask?.people || []).map((p, i) => ` <button class="pl-link" data-person="${i}">${esc(p.name)}</button>`).join('');
            document.getElementById('pl-back-library').onclick = leaveSearch;
            sub.querySelectorAll('[data-person]').forEach(b => { b.onclick = () => {
                const p = S.ask.people[+b.dataset.person];
                saveScroll();
                S.person = { gallery: p.gallery, id: p.id, name: p.name };
                show('person');
            }; });
        }
        const back = document.getElementById('pl-back-people');
        if (back) back.onclick = () => { saveScroll(); show('people'); };
        const ren = document.getElementById('pl-rename');
        if (ren) ren.onclick = renamePerson;
        note();
    }

    function note() {
        const n = document.getElementById('pl-note');
        let text = '';
        if (S.error) text = S.error;
        else if (S.offline) text = filtering() ? 'Catalog offline: filters need the catalog; showing the folders on disk, by file date.'
            : 'Catalog offline: photos from the folders on disk, by file date; People unavailable.';
        else if (!roots().length && S.view === 'library') text = 'Choose photo folders in Settings.';
        n.textContent = text;
        if (S.error) {
            const retry = document.createElement('button');
            retry.className = 'pl-btn';
            retry.textContent = 'Retry';
            retry.addEventListener('click', reload);
            n.append(' ', retry);
        }
        n.style.display = text ? '' : 'none';
    }

    function progress(on) {
        const p = document.getElementById('pl-progress');
        if (p) p.classList.toggle('is-on', !!on);
        const status = document.getElementById('app-status');
        if (status) status.textContent = on ? (S.view === 'people' ? 'Loading people…' :
            S.view === 'person' ? 'Loading person’s photos…' : 'Loading photos…') : '';
    }

    // Library / folder / person pages
    async function loadMore() {
        if (S.loading || (S.items.length && !S.next)) return;
        S.loading = true;
        progress(true);
        const gen = S.gen;
        let res;
        if (S.view === 'person') {
            res = await get(`/v1/photos/person/${S.person.gallery}/${S.person.id}`, { limit: PAGE, offset: S.items.length });
            if (res && res.items) res.next = S.items.length + res.items.length < (res.total || 0) ? 'more' : null;
        } else {
            const r = S.view === 'folder' ? [S.folder] : roots();
            const before = S.next || S.before || undefined;
            res = r.length ? await get('/v1/photos/library', { roots: r.join(';'), all: showAll() ? 1 : '', before, limit: PAGE, ...filterParams() }) : { items: [] };
        }
        if (gen !== S.gen) return;
        S.loading = false;
        progress(false);
        if (res === null) { offline(); return; }
        if (res.error) {
            S.error = res.status === 503
                ? 'The photos\' dates are not read yet in vault-raggae (python -m app.photos exif --execute).'
                : `Could not load photos (${res.error}).`;
            note();
            renderContent();
            return;
        }
        if (S.offline || S.placesDown) {       // the catalog answers again: Places comes back
            S.offline = false;
            S.placesDown = false;
            renderSide();
        }
        const firstPage = !S.items.length;     // a new view or filter: the old tiles go (append would keep them)
        S.items.push(...res.items.map(toItem).filter(visible));
        S.next = res.next || null;
        note();
        renderContent(!firstPage);
    }

    function toItem(r) {
        return { ...r, name: baseName(r.path), type: 'image', selectedPerson: S.view === 'person' ? S.person : null };
    }

    /** Hidden photos stay out of the library and the search. A person's pages count what they hold: left whole. */
    const visible = (it) => !['library', 'search'].includes(S.view) || !window.isHiddenPhoto(it.path);

    // ── Search by what a photo shows (plan phase 4): vault-raggae's album vectors, SFW-scoped in the main process ──
    function askFor(ask) {
        S.ask = ask;
        show('search');
    }
    function leaveSearch() {
        S.ask = null;
        show('library');
    }

    async function loadSearch() {
        const gen = S.gen;
        const { q, like } = S.ask;
        S.loading = true;
        progress(true);
        renderContent();
        const [res, people] = await Promise.all([
            like ? get('/v1/photos/similar', { vw_id: like.vw_id, limit: 120 }) : get('/v1/photos/search', { q, limit: 120 }),
            q ? get('/v1/identities', { gallery: gallery(), q, limit: 5, sort: 'crops' }) : null,
        ]);
        if (gen !== S.gen) return;
        S.loading = false;
        progress(false);
        S.ask.people = (people?.items || []).map(p => ({ id: p.id, name: p.name, gallery: gallery() }));
        if (!res || res.error) {
            S.error = !res ? 'Search needs the catalog; it is offline.'
                : like && res.status === 404 ? 'Only photos of the iCloud album can be compared.' : 'Search is not available right now.';
        } else S.items = res.items.map(toItem).filter(visible);
        chrome();
        renderContent();
    }

    async function moreLikeThis(it) {
        if (!it.vw_id && window.findPhotoId) {
            try { await window.findPhotoId(it); } catch { /* said below */ }
        }
        if (it.vw_id) askFor({ like: it });
        else window.showToast('This photo is not in the catalog yet.');
    }
    window.photosMoreLikeThis = moreLikeThis;

    async function offline() {
        const was = S.offline;
        S.offline = true;
        renderFilters();
        if (!was) renderSide();     // Places needs the gateway: its item hides
        const gen = S.gen;
        if (S.view === 'person') {
            S.error = 'People require the gateway.';
            note();
            renderContent();
            return;
        }
        const r = S.view === 'folder' ? [S.folder] : roots();
        progress(true);
        let result;
        try { result = await api().scanPhotos(r, showAll()); }
        catch (error) {
            if (gen !== S.gen) return;
            S.error = `Could not scan folders: ${error.message}`;
            progress(false);
            note();
            renderContent();
            return;
        }
        if (gen !== S.gen) return;
        const all = result.items;
        if (result.errors.length) S.error = `Some folders could not be scanned: ${result.errors[0]}`;
        const fileDate = (mt) => {
            const d = mt ? new Date(mt > 1e12 ? mt : mt * 1000) : null;
            return d && !isNaN(d.getTime()) ? d.toISOString().slice(0, 19) : '';       // a bad mtime: undated
        };
        S.items = all.filter(visible).map(i => ({ ...i, taken: fileDate(i.mtime), taken_from: 'file' }))
            .sort((a, b) => (a.taken < b.taken ? 1 : -1));
        const monthBoundary = S.before ? S.before.slice(0, 10) : null;
        const selectedMonth = monthBoundary
            ? new Date(Date.parse(`${monthBoundary.slice(0, 7)}-01T00:00:00Z`) - 1).toISOString().slice(0, 7)
            : null;
        if (selectedMonth) S.items = S.items.filter(item => item.taken.startsWith(selectedMonth));
        if (S.zoom === 'years' || S.zoom === 'months') {
            const groups = new Map();
            for (const item of S.items) {
                const period = item.taken.slice(0, S.zoom === 'years' ? 4 : 7);
                if (!period || (S.yearFilter && !period.startsWith(S.yearFilter))) continue;
                const group = groups.get(period) || { period, count: 0, cover: [] };
                group.count++;
                if (group.cover.length < 4) group.cover.push(item.path);
                groups.set(period, group);
            }
            S.periods = [...groups.values()];
        }
        S.next = null;
        S.loading = false;
        progress(false);
        chrome();
        renderContent();
    }

    async function loadPeriods() {
        progress(true);
        const gen = S.gen;
        const r = S.view === 'folder' ? [S.folder] : roots();
        const res = await get('/v1/photos/timeline', { roots: r.join(';'), all: showAll() ? 1 : '', by: S.zoom === 'years' ? 'year' : 'month', ...filterParams() });
        if (gen !== S.gen) return;
        progress(false);
        if (res === null) { offline(); return; }
        if (res.error) {
            S.error = `Could not load dates (${res.error}).`;
            note();
            return;
        }
        S.periods = (res.periods || []).filter(p => !S.yearFilter || p.period.startsWith(S.yearFilter));
        renderContent();
    }

    // Places (plan phase 3): /v1/photos/places, SFW-scoped in the main process like the library
    async function loadPlaces() {
        progress(true);
        const gen = S.gen;
        const r = roots();
        const res = r.length ? await get('/v1/photos/places', { roots: r.join(';'), all: showAll() ? 1 : '' })
            : { places: [], countries: [], unnamed: 0, no_position: 0 };
        if (gen !== S.gen) return;
        progress(false);
        if (res === null) {                 // the gateway is down: no Places view rather than an error
            S.placesDown = true;
            if (window.showToast) window.showToast('Places need the catalog; it is offline.');
            show('library');
            return;
        }
        if (res.error) {
            S.error = res.status === 503
                ? 'Places are not named yet in vault-raggae (python -m app.photos exif --execute).'
                : `Could not load places (${res.error}).`;
            S.places = null;
            note();
            renderContent();
            return;
        }
        S.places = res;
        renderContent();
    }

    function renderPlaces(c) {
        if (!S.places) {
            c.className = 'pl-content pl-content--places';
            c.innerHTML = S.error ? '' : '<div class="pl-empty">Loading places…</div>';
            return;
        }
        window.PhotoPlaces.render(c, S.places, {
            thumb, esc, locale: window.photoLocale(),
            onPlace: (p) => filterBy({ place: String(p.place_id), country: '' },
                { place: [p.place, p.region && p.region !== p.place ? p.region : '', p.country].filter(Boolean).join(', ') }),
            onCountry: (cc, name) => filterBy({ country: cc, place: '' }, { country: name || cc }),
        });
        S.renderedViewKey = viewKey();
        applyPendingScroll();
    }

    /** A place or country picked in Places: the library, filtered by it (the other filters are kept). */
    function filterBy(patch, labels) {
        saveScroll();
        Object.assign(S.filters, patch);
        Object.assign(S.filterLabels, labels);
        S.zoom = 'days';
        S.yearFilter = null;
        S.before = null;
        show('library');
    }

    async function loadPeople(reset) {
        if (reset) { S.people = []; S.peopleOffset = 0; S.peopleTotal = null; S.gen++; S.loading = false; }
        if (S.loading || (S.peopleTotal !== null && S.people.length >= S.peopleTotal)) return;
        S.loading = true;
        progress(true);
        const gen = S.gen;
        const res = await get('/v1/identities', { gallery: gallery(), q: S.peopleQ, limit: PEOPLE_PAGE, offset: S.people.length, count: 1, sort: 'crops' });
        if (gen !== S.gen) return;
        S.loading = false;
        progress(false);
        if (res === null || res.error) {
            S.offline = res === null;
            S.error = res && res.error ? `People unavailable (${res.error}).` : null;
            note();
            document.getElementById('pl-content').innerHTML = '<div class="pl-empty">People need the catalog (vault-raggae).</div>';
            return;
        }
        S.offline = false;
        S.people.push(...res.items);
        S.peopleTotal = res.count ?? S.people.length;
        renderContent(!reset);
    }

    function loadAlbum() {
        const paths = window.vf ? window.vf.itemsOf(S.album.id) : [];
        S.items = paths.map(p => ({ path: p, name: baseName(p), type: 'image' }));
        S.next = null;
        renderContent();
    }

    async function loadHidden() {
        const gen = S.gen;
        const paths = await api().allowedPhotos(settings().hiddenPhotos || []);
        if (gen !== S.gen) return;
        S.items = paths.map(p => ({ path: p, name: baseName(p), type: 'image' }));
        S.next = null;
        renderContent();
    }

    // ── Content ─────────────────────────────────────────────────────────────
    function renderContent(append) {
        const c = document.getElementById('pl-content');
        if (!c) return;
        c.style.setProperty('--pl-size', `${tileSize()}px`);
        c.className = `pl-content pl-content--${layout()}`;
        if (S.view === 'people') { renderPeople(c, append); return; }
        if (S.view === 'places') { renderPlaces(c); return; }
        if ((S.view === 'library' || S.view === 'folder') && (S.zoom === 'years' || S.zoom === 'months')) { renderPeriods(c); return; }
        if (!S.items.length) {
            c.innerHTML = S.loading ? skeleton() : `<div class="pl-empty">${S.view === 'album' ? 'This album is empty. Select photos and use “Add to album”.' : S.error ? '' : 'No photos here.'}</div>`;
            if (!S.loading) {
                S.pendingScroll = null;
                S.restoringScroll = false;
                S.renderedViewKey = viewKey();
            }
            return;
        }
        // grouped by day (Days, person, folder) or one block (All Photos, album)
        const byDay = !['album', 'search', 'hidden'].includes(S.view) && S.zoom !== 'all';
        const start = append ? c.querySelectorAll('.pl-tile').length : 0;
        if (!append || start === 0) c.innerHTML = '';
        let section = c.lastElementChild && c.lastElementChild.classList.contains('pl-section') ? c.lastElementChild : null;
        let lastDay = section ? section.dataset.day : null;
        for (let i = start; i < S.items.length; i++) {
            const it = S.items[i];
            const day = byDay ? (it.taken || '').slice(0, 10) : 'all';
            if (!section || day !== lastDay) {
                section = document.createElement('div');
                section.className = 'pl-section';
                section.dataset.day = day;
                if (byDay) section.innerHTML = `<div class="pl-day">${esc(dayLabel(day))}</div>`;
                const grid = document.createElement('div');
                grid.className = 'pl-grid';
                section.appendChild(grid);
                c.appendChild(section);
                lastDay = day;
            }
            section.lastElementChild.appendChild(tile(it, i));
        }
        paintSelection();
        applyPendingScroll();
    }

    function skeleton() {
        return `<div class="pl-grid">${'<div class="pl-tile pl-tile--skel"></div>'.repeat(24)}</div>`;
    }

    function dayLabel(day) {
        if (!day || day.length < 10) return 'Undated';
        const d = new Date(day + 'T12:00:00');
        return d.toLocaleDateString(window.photoLocale(), { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });
    }

    function tile(it, i) {
        const d = document.createElement('div');
        d.className = 'pl-tile' + (it.live ? ' pl-tile--live' : '');
        d.tabIndex = 0;
        d.setAttribute('role', 'group');
        d.setAttribute('aria-label', `${it.name} (${window.photoLocale() === 'fr-CA' ? 'Entrée pour ouvrir' : 'press Enter to open'})`);
        d.dataset.i = i;
        if (layout() === 'river' && it.width && it.height) d.style.aspectRatio = `${it.width} / ${it.height}`;
        const img = document.createElement('img');
        img.loading = 'lazy';
        img.decoding = 'async';
        img.draggable = false;
        img.alt = '';
        img.src = thumb(it.path, tileSize());
        img.onload = () => d.classList.add('is-loaded');
        img.onerror = () => { if (!img.dataset.fallback) { img.dataset.fallback = 1; img.src = window.sanitizePath(it.path); } else d.classList.add('is-broken'); };
        d.appendChild(img);
        const check = document.createElement('span');
        check.className = 'pl-selected-icon';
        check.innerHTML = '<svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M4 10.5l3.5 3.5L16 5.5"/></svg>';
        d.appendChild(check);
        if (it.live) {
            const badge = document.createElement('span');
            badge.className = 'pl-live';
            badge.textContent = 'LIVE';
            d.appendChild(badge);
            d.addEventListener('mouseenter', () => {
                const v = document.createElement('video');
                v.className = 'pl-live-video';
                v.src = window.sanitizePath(it.live);
                v.muted = true; v.loop = true; v.autoplay = true; v.playsInline = true; v.controls = false;
                d.appendChild(v);
            });
            d.addEventListener('mouseleave', () => d.querySelectorAll('video').forEach(v => { v.pause(); v.remove(); }));
        }
        if (S.view === 'person' && it.crop_id) {
            const x = document.createElement('button');
            x.className = 'pl-tile__x pl-x';
            x.title = `Not ${S.person.name}`;
            x.innerHTML = CROSS;
            x.addEventListener('click', (e) => { e.stopPropagation(); notThisPerson(S.person, it.crop_id, i); });
            d.appendChild(x);
        }
        if (S.view === 'album') {
            const x = document.createElement('button');
            x.className = 'pl-tile__x pl-x';
            x.title = 'Remove from album';
            x.innerHTML = CROSS;
            x.addEventListener('click', (e) => { e.stopPropagation(); window.vf.removeItems(S.album.id, [it.path]); loadAlbum(); renderSide(); });
            d.appendChild(x);
        }
        const fav = isFav(it.path);
        if (fav) { const f = document.createElement('span'); f.className = 'pl-fav'; f.innerHTML = '<svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor" stroke="currentColor"><path d="M10 2.8l2.2 4.6 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5L2.8 8.1l5-.7z" fill="currentColor"/></svg>'; d.appendChild(f); }
        d.addEventListener('mousedown', (e) => { if (e.button === 0) e.stopPropagation(); });
        d.addEventListener('focus', () => { S.focus = i; });
        d.addEventListener('keydown', e => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                select(i, e.ctrlKey || e.metaKey, e.shiftKey);
                openViewer(i);
            }
        });
        d.addEventListener('click', (e) => clickTile(e, i));
        d.addEventListener('dblclick', () => openViewer(i));
        d.addEventListener('contextmenu', (e) => { if (!S.sel.has(i)) select(i, false, false); tileMenu(e); });
        return d;
    }

    function renderPeriods(c) {
        const ps = S.periods;
        if (!ps) { c.innerHTML = skeleton(); return; }
        if (!ps.length) {
            c.innerHTML = '<div class="pl-empty">No photos here.</div>';
            S.pendingScroll = null;
            S.restoringScroll = false;
            S.renderedViewKey = viewKey();
            return;
        }
        c.className = 'pl-content pl-content--periods';
        c.innerHTML = (S.yearFilter ? `<button class="pl-link pl-crumb" id="pl-all-years">‹ All years</button>` : '') +
            `<div class="pl-periods">${ps.map(p => `
            <button type="button" class="pl-period" data-period="${esc(p.period)}">
              ${coverHtml('period:' + p.period, p.cover, p.period, false)}
              <div class="pl-period__label">${esc(periodLabel(p.period))}</div><div class="pl-period__count">${p.count.toLocaleString()} photo${p.count === 1 ? "" : "s"}</div>
            </button>`).join('')}</div>`;
        c.querySelectorAll('.pl-period').forEach(el => el.addEventListener('click', () => {
            saveScroll();
            const p = el.dataset.period;
            if (S.zoom === 'years') { S.zoom = 'months'; S.yearFilter = p; }
            else { S.zoom = 'days'; S.before = monthEnd(p) + '|'; }
            reload();
        }));
        const back = document.getElementById('pl-all-years');
        if (back) back.onclick = () => { saveScroll(); S.zoom = 'years'; S.yearFilter = null; reload(); };
        applyPendingScroll();
    }

    function periodLabel(p) {
        if (p.length === 4) return p;
        const [y, m] = p.split('-');
        return new Date(Number(y), Number(m) - 1, 1).toLocaleDateString(window.photoLocale(), { month: 'long', year: 'numeric' });
    }
    function monthEnd(p) {
        const [y, m = 12] = p.split('-').map(Number);      // a year alone: its end
        const ny = m === 12 ? y + 1 : y, nm = m === 12 ? 1 : m + 1;
        return `${ny}-${String(nm).padStart(2, '0')}-01T00:00:00`;
    }

    function renderPeople(c, append) {
        c.className = 'pl-content pl-content--people';
        if (!append) c.innerHTML = `<div class="pl-people"></div>`;
        const grid = c.querySelector('.pl-people');
        if (!grid) return;
        const start = grid.children.length;
        for (let i = start; i < S.people.length; i++) {
            const p = S.people[i];
            const d = document.createElement('button');
            d.type = 'button';
            d.className = 'pl-person';
            d.innerHTML = `<span class="pl-person__face">${p.cover ? `<img src="${esc(thumb(p.cover, 160))}" alt="" loading="lazy">` : ''}</span>
                <span class="pl-person__name" title="${esc(p.name)}">${esc(p.name)}</span><span class="pl-person__count">${(p.sample_count || 0).toLocaleString()}</span>`;
            d.addEventListener('click', () => { saveScroll(); S.person = { gallery: gallery(), id: p.id, name: p.name }; show('person'); });
            grid.appendChild(d);
        }
        if (!S.people.length && !S.loading) grid.innerHTML = '<div class="pl-empty">Nobody matches.</div>';
        const side = document.querySelector('.pl-side__item[data-key="people"] .pl-side__count');
        if (side && S.peopleTotal !== null) side.textContent = S.peopleTotal.toLocaleString();
        applyPendingScroll();
    }

    // ── Selection ───────────────────────────────────────────────────────────
    function isFav(p) {
        return typeof window.isFavorite === 'function' ? window.isFavorite(p) : false;
    }
    function selectedPaths() { return [...S.sel].sort((a, b) => a - b).map(i => S.items[i] && S.items[i].path).filter(Boolean); }

    function clickTile(e, i) {
        select(i, e.ctrlKey || e.metaKey, e.shiftKey);
    }

    function select(i, toggle, range) {
        if (range && S.anchor >= 0) {
            if (!toggle) S.sel.clear();
            const [a, b] = [Math.min(S.anchor, i), Math.max(S.anchor, i)];
            for (let k = a; k <= b; k++) S.sel.add(k);
        } else if (toggle) {
            if (S.sel.has(i)) S.sel.delete(i); else S.sel.add(i);
            S.anchor = i;
        } else {
            S.sel.clear();
            S.sel.add(i);
            S.anchor = i;
        }
        S.focus = i;
        paintSelection();
        if (S.infoOpen) renderInfo();
    }

    function paintSelection() {
        document.querySelectorAll('#pl-content .pl-tile').forEach(t => {
            const i = +t.dataset.i;
            t.classList.toggle('is-selected', S.sel.has(i));
            t.classList.toggle('is-focus', i === S.focus);
            const name = S.items[i]?.name || '';
            const qc = window.photoLocale() === 'fr-CA';
            t.setAttribute('aria-label', `${name} (${qc ? 'Entrée pour ouvrir' : 'press Enter to open'})` +
                (S.sel.has(i) ? (qc ? ' (sélectionné)' : ' (selected)') : ''));
        });
        renderSelBar();
    }

    function bindBoxSelect(scroll) {
        const box = document.getElementById('pl-box');
        let start = null, base = null;
        // window listeners only while a box is being drawn (Gemini on #70)
        const onUp = () => {
            start = null;
            box.style.display = 'none';
            window.removeEventListener('mousemove', onMove);
            window.removeEventListener('mouseup', onUp);
        };
        scroll.addEventListener('mousedown', (e) => {
            if (e.button !== 0 || e.target.closest('.pl-tile, .pl-period, .pl-person, button, input')) return;
            const r = scroll.getBoundingClientRect();
            start = { x: e.clientX - r.left + scroll.scrollLeft, y: e.clientY - r.top + scroll.scrollTop };
            base = (e.ctrlKey || e.shiftKey) ? new Set(S.sel) : new Set();
            if (!e.ctrlKey && !e.shiftKey) { S.sel.clear(); paintSelection(); }
            e.preventDefault();
            window.addEventListener('mousemove', onMove);
            window.addEventListener('mouseup', onUp);
        });
        function onMove(e) {
            if (!start) return;
            const r = scroll.getBoundingClientRect();
            const cur = { x: e.clientX - r.left + scroll.scrollLeft, y: e.clientY - r.top + scroll.scrollTop };
            const x1 = Math.min(start.x, cur.x), y1 = Math.min(start.y, cur.y), x2 = Math.max(start.x, cur.x), y2 = Math.max(start.y, cur.y);
            Object.assign(box.style, { display: 'block', left: `${x1}px`, top: `${y1}px`, width: `${x2 - x1}px`, height: `${y2 - y1}px` });
            S.sel = new Set(base);
            document.querySelectorAll('#pl-content .pl-tile').forEach(t => {
                const tr = t.getBoundingClientRect();
                const tx1 = tr.left - r.left + scroll.scrollLeft, ty1 = tr.top - r.top + scroll.scrollTop;
                if (tx1 < x2 && tx1 + tr.width > x1 && ty1 < y2 && ty1 + tr.height > y1) S.sel.add(+t.dataset.i);
            });
            paintSelection();
        }
    }

    // ── Actions ─────────────────────────────────────────────────────────────
    const ACTIONS = [
        { id: 'album', label: 'Add to album', key: '', run: (e) => addToAlbumMenu(e) },
        { id: 'fav', label: 'Favorite', key: 'F', run: () => favorite() },
        { id: 'similar', label: 'More like this', key: '', run: () => { const it = selItems()[0]; if (it) moreLikeThis(it); } },
        { id: 'hide', label: 'Hide', key: 'H', run: () => hide() },
        { id: 'edit', label: 'Edit', key: 'E', run: () => edit() },
        { id: 'upscale', label: 'Upscale', key: '', run: () => upscale() },
        { id: 'info', label: 'Info / people', key: 'I', run: () => toggleInfo() },
        { id: 'folder', label: 'Show in folder', key: '', run: () => showInFolder() },
        { id: 'delete', label: 'Delete', key: 'Del', run: () => del(), danger: true },
    ];

    function renderSelBar() {
        const bar = document.getElementById('pl-selbar');
        if (!bar) return;
        const n = S.sel.size;
        bar.classList.toggle('is-on', n > 0);
        if (!n) { bar.innerHTML = ''; return; }
        bar.innerHTML = `<span class="pl-selbar__n">${n} selected</span>` + ACTIONS.map(a =>
            `<button class="pl-btn${a.danger ? ' pl-btn--danger' : ''}" data-act="${a.id}" title="${esc(a.label)}${a.key ? ` (${a.key})` : ''}">${esc(a.label)}</button>`).join('') +
            `<button class="pl-btn pl-x" data-act="clear" title="Clear selection (Esc)">${CROSS}</button>`;
        bar.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', (e) => {
            if (b.dataset.act === 'clear') { S.sel.clear(); paintSelection(); return; }
            ACTIONS.find(a => a.id === b.dataset.act).run(e);
        }));
    }

    function selItems() { return [...S.sel].sort((a, b) => a - b).map(i => S.items[i]).filter(Boolean); }

    function favorite() {
        const items = selItems();
        if (typeof window.toggleFavorite !== 'function') return;
        const anyOff = items.some(it => !isFav(it.path));
        // all on when any is off, else all off (one toast for the batch)
        items.forEach(it => { if (isFav(it.path) !== anyOff) window.toggleFavorite(it.path, null, true).catch(error => window.showToast(error.message, 'error')); });
        if (window.showToast) window.showToast(`${anyOff ? 'Added to' : 'Removed from'} Favorites: ${items.length}`, 'info');
        renderContent();
    }
    /** Hide, or show again when every selected photo is hidden already. */
    async function hide() {
        const paths = selectedPaths();
        if (!paths.length) return;
        const on = paths.some(p => !window.isHiddenPhoto(p));
        try { await window.setHiddenPhotos(paths, on); }
        catch (error) { window.showToast(error.message, 'error'); return; }
        window.showToast(on ? 'Hidden. The files are still on disk; find them under Hidden.' : 'Shown again.');
        S.sel.clear();
        S.focus = -1;
        if (S.view === 'hidden') loadHidden();
        else { S.items = S.items.filter(visible); renderContent(); }
        renderSelBar();
        renderSide();
    }
    function edit() {
        const it = selItems()[0];
        if (it && window.openPhotoEditor) window.openPhotoEditor(it, S.items);
    }
    async function upscale() {
        const items = selItems();
        if (!api().enhanceImageRealESRGAN) return;
        if (window.showToast) window.showToast(`Upscaling ${items.length} photo${items.length > 1 ? 's' : ''}…`, 'info');
        let failed = 0;
        for (const it of items) {
            const result = await api().enhanceImageRealESRGAN(it.path);
            if (!result.success) { failed++; if (window.showToast) window.showToast(result.error, 'error'); }
        }
        if (!failed && window.showToast) window.showToast('Upscale done', 'success');
    }
    function showInFolder() {
        const it = selItems()[0];
        if (it && api().showInFolder) api().showInFolder(it.path);
    }
    async function del() {
        const items = selItems();
        if (!items.length || (!api().deleteItems && !api().deleteItem)) return;
        const ok = window.showConfirmDialog
            ? await window.showConfirmDialog(`Send ${items.length} photo${items.length > 1 ? 's' : ''} to the Recycle Bin?`, 'Delete')
            : confirm(`Send ${items.length} photo(s) to the Recycle Bin?`);
        if (!ok) return;
        const gone = new Set();
        const errors = [];
        const warnings = [];
        try {
            const results = api().deleteItems
                ? await api().deleteItems(items.map(item => item.path))
                : await Promise.all(items.map(async item => {
                    const result = await api().deleteItem(item.path);
                    return { ...result, path: item.path };
                }));
            items.forEach((item, index) => {
                const result = results.find(entry => entry.path === item.path) || results[index];
                if (result?.success) {
                    gone.add(item.path);
                    if (result.warning) warnings.push(result.warning);
                } else {
                    errors.push(result?.error || 'Delete failed');
                }
            });
        } catch (error) {
            errors.push(error.message);
        }
        S.items = S.items.filter(i => !gone.has(i.path));
        S.sel.clear();
        renderContent();
        if (errors.length && window.showToast) window.showToast(`Could not delete ${errors.length} file(s): ${errors[0]}`, 'error');
        else if (warnings.length && window.showToast) window.showToast(warnings[0], 'warning');
    }

    function addToAlbumMenu(e) {
        const paths = selectedPaths();
        const albums = window.vf ? window.vf.list({ type: 'album', parentId: null }) : [];
        menu(e, [
            ...albums.map(a => [a.name, () => { window.vf.addItems(a.id, paths); if (window.showToast) window.showToast(`Added ${paths.length} to "${a.name}"`, 'success'); renderSide(); }]),
            ['+ New album…', async () => { if (window.createCustomPhotoAlbum) await window.createCustomPhotoAlbum(null, paths); renderSide(); }],
        ]);
    }

    function tileMenu(e) {
        e.preventDefault();
        menu(e, [
            ['Open', () => openViewer(S.focus)],
            ...ACTIONS.filter(a => a.id !== 'album').map(a => [a.label, () => a.run(e), a.danger]),
            ['Add to album…', () => addToAlbumMenu(e)],
        ]);
    }

    function menu(ev, rows) {
        document.querySelectorAll('.pl-menu').forEach(m => m.remove());
        const m = document.createElement('div');
        m.className = 'pl-menu';
        m.style.left = `${Math.min(ev.clientX, window.innerWidth - 220)}px`;
        m.style.top = `${Math.min(ev.clientY, window.innerHeight - rows.length * 30 - 16)}px`;
        // one close handler, removed whichever way the menu goes (a pick used to leave it on the document)
        const close = (e2) => {
            if (e2 && m.contains(e2.target)) return;
            m.remove();
            document.removeEventListener('mousedown', close);
        };
        rows.forEach(([label, cb, danger]) => {
            const r = document.createElement('div');
            r.className = 'pl-menu__item' + (danger ? ' is-danger' : '');
            r.textContent = label;
            r.addEventListener('click', () => { close(); cb(); });
            m.appendChild(r);
        });
        document.body.appendChild(m);
        setTimeout(() => document.addEventListener('mousedown', close), 0);
    }

    function openViewer(i) {
        if (i < 0 || !S.items[i]) return;
        if (window.openImageViewer) window.openImageViewer(i, S.items);
    }

    // ── People quick fixes (filed for ColONEL-KFC through the gateway, audited) ──
    async function renamePerson() {
        const p = S.person;
        if (!p) return;
        const name = window.showPromptDialog ? await window.showPromptDialog(`Rename ${p.name}:`, p.name, 'New name') : prompt('New name', p.name);
        if (!name || name.trim() === p.name) return;
        const res = await api().photosRequest(p.gallery, p.id, { op: 'rename', name: name.trim() });
        if (window.showToast) window.showToast(res && !res.error ? `Rename to "${name.trim()}" sent to KFC` : `Rename failed: ${res && res.error}`, res && !res.error ? 'success' : 'error');
    }
    async function notThisPerson(p, cropId, i) {
        const res = await api().photosRequest(p.gallery, p.id, { op: 'remove_crop', crop_id: cropId });
        if (res && !res.error) {
            if (window.showToast) window.showToast(`Sent to KFC: not ${p.name}`, 'success');
            if (i !== undefined && S.view === 'person') { S.items.splice(i, 1); renderContent(); }
            if (S.infoOpen) renderInfo();
        } else if (window.showToast) window.showToast(`Could not file it: ${res && res.error}`, 'error');
    }

    // ── Info panel ──────────────────────────────────────────────────────────
    function toggleInfo() {
        S.infoOpen = !S.infoOpen;
        document.getElementById('pl-info').classList.toggle('is-open', S.infoOpen);
        document.getElementById('pl-info').inert = !S.infoOpen;
        document.getElementById('pl-info-btn').classList.toggle('is-on', S.infoOpen);
        document.getElementById('pl-info-btn').setAttribute('aria-expanded', String(S.infoOpen));
        if (S.infoOpen) {
            renderInfo();
            if (window.innerWidth < 960) document.getElementById('pl-info-close').focus();
        } else document.getElementById('pl-info-btn').focus();
    }

    async function renderInfo() {
        const box = document.getElementById('pl-info-content');
        const it = S.items[S.focus];
        if (!box) return;
        if (!it) { box.innerHTML = '<div class="pl-info__empty">Select a photo to see its details.</div>'; return; }
        box.innerHTML = `<div class="pl-info__name">${esc(it.name)}</div><div class="pl-info__empty">Loading…</div>`;
        function detailUnavailable(message, allowCorrection) {
            box.innerHTML = `<div class="pl-info__name">${esc(it.name)}</div><div class="pl-info__empty">${esc(message)}</div>`;
            if (it.selectedPerson && it.crop_id) {
                const person = document.createElement('div');
                person.className = 'pl-info__person';
                const name = document.createElement('span');
                name.textContent = it.selectedPerson.name;
                person.append(name);
                if (allowCorrection) {
                    const button = document.createElement('button');
                    button.className = 'pl-link';
                    button.textContent = 'Not this person';
                    button.addEventListener('click', () => notThisPerson(it.selectedPerson, it.crop_id));
                    person.append(button);
                }
                box.append(person);
            } else if (it.indexedNames?.length) {
                for (const match of it.indexedNames) {
                    const person = document.createElement('div');
                    person.className = 'pl-info__person';
                    person.textContent = match.name;
                    box.append(person);
                }
            }
            const retry = document.createElement('button');
            retry.className = 'pl-btn';
            retry.textContent = 'Retry';
            retry.addEventListener('click', renderInfo);
            box.append(retry);
        }
        let d = it;
        if (!it.vw_id && !S.offline) {
            try { await window.findPhotoId(it); }
            catch (error) {
                if (S.items[S.focus] !== it) return;
                detailUnavailable(`Photo details unavailable: ${error.message}`, false);
                return;
            }
            if (S.items[S.focus] !== it) return;
            if (!it.vw_id && it.indexedNames?.length) {
                d = { ...it, people: it.indexedNames.map(person => ({ name: person.name })) };
            }
        }
        if (it.vw_id && !S.offline) {
            const r = await get(`/v1/photos/${it.vw_id}`);
            if (!r) {
                if (S.items[S.focus] !== it) return;
                detailUnavailable('Photo details unavailable: gateway offline.', false);
                return;
            }
            if (r && r.error) {
                if (S.items[S.focus] !== it) return;
                detailUnavailable(`Photo details unavailable: ${r.error}`, true);
                return;
            }
            if (r) d = { ...it, ...r };
        }
        if (S.items[S.focus] !== it) return;
        const people = (d.people || []).map(p => `
            <div class="pl-info__person"><span>${esc(p.name || `#${p.identity_id}`)}</span>
            ${p.identity_id && p.gallery ? `<button class="pl-link" data-g="${esc(p.gallery)}" data-id="${p.identity_id}" data-crop="${p.crop_id}" data-name="${esc(p.name || '')}">Not this person</button>` : ''}</div>`).join('');
        box.innerHTML = `
            <div class="pl-info__name">${esc(d.name)}</div>
            ${window.photoInfoRows(d)}
            <div class="pl-info__head">People</div>${people || '<div class="pl-info__empty">No indexed matches. Check the gallery index or run recognition.</div>'}
            ${d.gallery_mapping_error ? `<div class="pl-info__empty">Gallery mapping unavailable: ${esc(d.gallery_mapping_error)}</div>` : ''}
            ${(d.people || []).some(p => p.identity_id && !p.gallery) ? '<div class="pl-info__empty">Some gallery paths are not configured in the gateway; corrections are unavailable.</div>' : ''}`;
        box.querySelectorAll('[data-crop]').forEach(b => b.addEventListener('click', () =>
            notThisPerson({ gallery: b.dataset.g, id: +b.dataset.id, name: b.dataset.name || 'this person' }, +b.dataset.crop)));
    }

    // ── Keyboard ────────────────────────────────────────────────────────────
    function columns() {
        const tiles = [...document.querySelectorAll('#pl-content .pl-tile')];
        if (tiles.length < 2) return 1;
        const top = tiles[0].getBoundingClientRect().top;
        const n = tiles.findIndex(t => t.getBoundingClientRect().top !== top);
        return n > 0 ? n : tiles.length;
    }

    document.addEventListener('keydown', (e) => {
        const c = document.getElementById('albums-container');
        if (!c || c.style.display === 'none' || !S.built) return;
        // the viewer / editor owns the keys while it is open (its hidden modal's style says "flex-direction": test the
        // display itself, not the style text)
        const open = (id) => { const m = document.getElementById(id); return m && getComputedStyle(m).display !== 'none'; };
        if (open('image-viewer-modal') || open('photo-editor-modal')) return;
        if (e.key === 'Escape' && S.infoOpen && window.innerWidth < 960) { e.preventDefault(); toggleInfo(); return; }
        if (e.target.closest && e.target.closest('input, textarea, select, button, [contenteditable="true"]')) return;
        const n = S.items.length;
        const k = e.key;
        const move = (to) => {
            if (!n) return;
            to = Math.max(0, Math.min(n - 1, to));
            select(to, false, e.shiftKey);
            const t = document.querySelector(`#pl-content .pl-tile[data-i="${to}"]`);
            if (t) { t.scrollIntoView({ block: 'nearest' }); t.focus({ preventScroll: true }); }
        };
        if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'a') { e.preventDefault(); S.items.forEach((_, i) => S.sel.add(i)); paintSelection(); return; }
        if (k === 'ArrowRight') { e.preventDefault(); move(S.focus + 1); }
        else if (k === 'ArrowLeft') { e.preventDefault(); move(S.focus - 1); }
        else if (k === 'ArrowDown') { e.preventDefault(); move(S.focus + columns()); }
        else if (k === 'ArrowUp') { e.preventDefault(); move(S.focus - columns()); }
        else if (k === 'Enter' || k === ' ') { if (S.focus >= 0) { e.preventDefault(); openViewer(S.focus); } }
        else if (k === 'Escape') { if (S.sel.size) { S.sel.clear(); paintSelection(); } else if (S.view === 'person') show('people'); else if (S.view === 'search') leaveSearch(); }
        else if (k === 'Delete') { if (S.sel.size) del(); }
        else if (k.toLowerCase() === 'f' && S.sel.size) favorite();
        else if (k.toLowerCase() === 'h' && S.sel.size && !e.ctrlKey && !e.metaKey) hide();
        else if (k.toLowerCase() === 'e' && S.sel.size) edit();
        else if (k.toLowerCase() === 'i') toggleInfo();
        else if (k === '+' || k === '=') setSize(tileSize() + 20);
        else if (k === '-') setSize(tileSize() - 20);
    });

    // ── Styles (vaultnoir's tokens, see app.css; quick motion, none with reduced motion) ──
    function injectStyles() {
        if (document.getElementById('pl-styles')) return;
        const st = document.createElement('style');
        st.id = 'pl-styles';
        st.textContent = `
        #albums-container { padding: 0; overflow: hidden; }
        .pl-shell { display: flex; width: 100%; height: 100%; }
        .pl-side { flex: 0 0 230px; border-right: 1px solid var(--vwnr-line); padding: 14px 10px; overflow-y: auto; }
        .pl-side__head { display: flex; align-items: center; justify-content: space-between; font-size: var(--vwnr-text-sm); font-weight: 600; color: var(--vwnr-muted); margin: 14px 6px 6px; }
        .pl-side__head:first-child { margin-top: 0; }
        .pl-side__add { display: grid; place-items: center; width: 24px; height: 24px; padding: 0; border: 0; border-radius: var(--vwnr-radius-sm); background: transparent; color: var(--vwnr-muted); }
        .pl-side__add svg { width: 16px; height: 16px; }
        .pl-side__add:hover { background: var(--vwnr-surface-3); color: var(--vwnr-text); }
        .pl-side__item { display: flex; align-items: center; gap: 9px; width: 100%; padding: 6px 8px; border: 0; border-radius: var(--vwnr-radius-sm); background: transparent; font-size: 13px; text-align: left; user-select: none; }
        .pl-side__item:hover { background: var(--vwnr-surface-2); }
        .pl-side__item.is-active { background: var(--vwnr-surface-3); font-weight: 600; }
        .pl-side__thumb { width: 24px; height: 24px; flex-shrink: 0; display: flex; align-items: center; justify-content: center; border-radius: var(--vwnr-radius-xs); overflow: hidden; color: var(--vwnr-muted); }
        .pl-side__item.is-active .pl-side__thumb { color: var(--vwnr-accent-text); }
        .pl-side__name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .pl-side__count { font: var(--vwnr-text-xs) var(--vwnr-font-mono); color: var(--vwnr-muted); }
        .pl-side__empty { font-size: var(--vwnr-text-sm); color: var(--vwnr-muted); padding: 4px 8px; }
        .pl-main { flex: 1; min-width: 0; display: flex; flex-direction: column; position: relative; }
        .pl-toolbar { display: flex; align-items: center; gap: 10px; padding: 12px 18px; border-bottom: 1px solid var(--vwnr-line); flex-wrap: wrap; }
        .pl-title { display: flex; align-items: baseline; gap: 10px; min-width: 0; }
        .pl-title h2 { font-size: var(--vwnr-text-lg); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 320px; }
        .pl-spacer { flex: 1; }
        .pl-seg { display: inline-flex; gap: 1px; padding: 1px; border: 1px solid var(--vwnr-line); border-radius: var(--vwnr-radius); background: var(--vwnr-surface); }
        .pl-seg button { display: inline-flex; align-items: center; justify-content: center; min-height: 24px; padding: 0 9px; border: 0; border-radius: 6px; background: transparent; color: var(--vwnr-muted); font-size: var(--vwnr-text-sm); font-weight: 500;
            transition: background var(--vwnr-fast) var(--vwnr-ease), color var(--vwnr-fast) var(--vwnr-ease); }
        .pl-seg button svg { width: 16px; height: 16px; }
        .pl-seg button:hover { color: var(--vwnr-text); background: var(--vwnr-surface-2); }
        .pl-seg button.is-on { color: var(--vwnr-text); background: var(--vwnr-surface-3); box-shadow: inset 0 0 0 1px var(--vwnr-line-2); }
        .pl-input { background: var(--vwnr-surface); border: 1px solid var(--vwnr-line-2); border-radius: var(--vwnr-radius-sm); padding: 5px 10px; font-size: 13px; }
        .pl-check { font-size: 13px; color: var(--vwnr-muted); display: flex; gap: 5px; align-items: center; cursor: pointer; }
        #pl-size { width: 110px; }
        .pl-btn { background: var(--vwnr-surface-2); border: 1px solid var(--vwnr-line-2); padding: 5px 10px; border-radius: var(--vwnr-radius-sm); font-size: 13px; font-weight: 500;
            transition: background var(--vwnr-fast) var(--vwnr-ease); }
        .pl-btn:hover { background: var(--vwnr-surface-3); }
        .pl-btn.is-on { color: var(--vwnr-accent-text); border-color: var(--vwnr-accent-soft); background: var(--vwnr-accent-softer); }
        .pl-btn svg { display: block; width: 16px; height: 16px; }
        .pl-btn--danger { color: var(--vwnr-danger); background: var(--vwnr-danger-soft); border-color: transparent; }
        .pl-btn--danger:hover { background: var(--vwnr-danger-soft); border-color: var(--vwnr-danger); }
        .pl-link { background: none; border: none; color: var(--vwnr-accent-text); font-size: 13px; padding: 0; }
        .pl-link:hover { text-decoration: underline; text-underline-offset: 3px; }
        .pl-progress { height: 2px; background: transparent; position: relative; overflow: hidden; }
        .pl-progress.is-on::after { content: ''; position: absolute; inset: 0; width: 30%; background: var(--vwnr-accent); animation: pl-run 1s linear infinite; }
        @keyframes pl-run { from { transform: translateX(-100%); } to { transform: translateX(350%); } }
        .pl-note { font-size: 13px; color: var(--vwnr-warning); background: var(--vwnr-warning-soft); padding: 6px 18px; border-bottom: 1px solid var(--vwnr-line); }
        .pl-body { flex: 1; display: flex; min-height: 0; }
        .pl-scroll { flex: 1; overflow-y: auto; position: relative; padding: 10px 18px 80px; outline: none; user-select: none; }
        .pl-box { position: absolute; display: none; border: 1px solid var(--vwnr-accent); background: var(--vwnr-accent-soft); pointer-events: none; z-index: 4; }
        .pl-section { margin-bottom: 14px; }
        .pl-day { font-size: 13px; font-weight: 600; margin: 10px 2px 8px; }
        .pl-content--tiles .pl-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(var(--pl-size, 180px), 1fr)); gap: 4px; }
        .pl-content--tiles .pl-tile { aspect-ratio: 1 / 1; }
        .pl-content--river .pl-grid { columns: var(--pl-size, 180px); column-gap: 6px; }
        .pl-content--river .pl-tile { break-inside: avoid; margin-bottom: 6px; min-height: 60px; }
        .pl-tile { position: relative; overflow: hidden; border-radius: var(--vwnr-radius-xs); cursor: default; background: var(--vwnr-surface-3); }
        .pl-tile:not(.is-loaded)::before { content: ''; position: absolute; inset: 0; background: linear-gradient(90deg, transparent, var(--vwnr-surface-2), transparent); animation: pl-shimmer 1.2s infinite; }
        @keyframes pl-shimmer { from { transform: translateX(-100%); } to { transform: translateX(100%); } }
        .pl-tile img, .pl-live-video { width: 100%; height: 100%; object-fit: cover; display: block; }
        .pl-content--river .pl-tile img { height: auto; }
        .pl-live-video { position: absolute; inset: 0; }
        .pl-tile--skel { aspect-ratio: 1 / 1; }
        .pl-tile.is-broken img { visibility: hidden; }
        /* selected: the 2px accent ring; keyboard focus: the theme's ring just outside it, so both can show */
        .pl-tile.is-selected { box-shadow: 0 0 0 2px var(--vwnr-accent); z-index: 1; }
        .pl-tile:focus-visible { outline-offset: 2px; z-index: 2; }
        .pl-selected-icon { display: none; position: absolute; top: 5px; left: 5px; width: 22px; height: 22px; border-radius: 50%; background: var(--vwnr-accent-fill); color: var(--vwnr-accent-on); align-items: center; justify-content: center; }
        .pl-tile.is-selected .pl-selected-icon { display: flex; }
        .pl-live, .pl-fav, .pl-tile__x { position: absolute; z-index: 2; background: var(--vwnr-media-scrim); color: var(--vwnr-on-media); }
        .pl-live { top: 5px; right: 5px; font-size: var(--vwnr-text-xs); font-weight: 500; line-height: 16px; padding: 0 6px; border-radius: var(--vwnr-radius-xs); }
        .pl-fav { bottom: 5px; left: 5px; display: grid; place-items: center; width: 22px; height: 22px; border-radius: 50%; }
        .pl-fav svg { width: 14px; height: 14px; }
        .pl-tile__x { top: 4px; right: 4px; z-index: 3; width: 24px; height: 24px; border-radius: 50%; border: none; padding: 0; display: flex; align-items: center; justify-content: center;
            opacity: 0; transition: opacity var(--vwnr-fast) var(--vwnr-ease); }
        .pl-tile:hover .pl-tile__x, .pl-tile__x:focus-visible { opacity: 1; }
        .pl-btn.pl-x { display: inline-flex; align-items: center; justify-content: center; padding: 5px 8px; }
        .pl-empty { padding: 60px 0; text-align: center; color: var(--vwnr-muted); }
        .pl-periods { display: grid; grid-template-columns: repeat(auto-fill, minmax(calc(var(--pl-size, 180px) * 1.4), 1fr)); gap: 16px; }
        .pl-content--periods { --pl-size: 180px; }
        .pl-period { padding: 0; border: 0; background: transparent; text-align: left; }
        /* height: auto, or .pl-cover's height: 100% wins over the square and a tall picture runs over the label */
        .pl-period .pl-cover, .pl-place .pl-cover { height: auto; aspect-ratio: 1 / 1; border-radius: var(--vwnr-radius-lg); }
        .pl-period:hover .pl-cover, .pl-place:hover .pl-cover { box-shadow: 0 0 0 2px var(--vwnr-line-2); }
        .pl-period__label { font-weight: 600; margin-top: 8px; }
        .pl-period__count { font-size: var(--vwnr-text-sm); color: var(--vwnr-muted); }
        .pl-crumb { margin: 4px 0 12px; display: inline-block; }
        .pl-cover { display: block; width: 100%; height: 100%; overflow: hidden; position: relative; background: var(--vwnr-surface-3); }
        .pl-cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
        .pl-cover--collage { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-template-rows: repeat(2, minmax(0, 1fr)); }
        .pl-cover--collage img { min-height: 0; min-width: 0; }
        .pl-period .pl-cover:not(.pl-cover--collage) img { position: absolute; inset: 0; }
        .pl-cover--abstract { background: linear-gradient(180deg, hsl(var(--cover-hue, 270), 45%, 22%), hsl(calc(var(--cover-hue, 270) + 25), 55%, 62%) 75%, hsl(calc(var(--cover-hue, 270) + 50), 60%, 86%)); }
        .pl-cover--abstract b { position: absolute; top: 8%; left: 8%; right: 8%; color: var(--vwnr-on-media); font-size: 15px; }
        .pl-people { display: grid; grid-template-columns: repeat(auto-fill, minmax(118px, 1fr)); gap: 18px 12px; padding-top: 8px; }
        .pl-person { display: flex; flex-direction: column; align-items: center; gap: 5px; min-width: 0; padding: 0; border: 0; background: transparent; }
        .pl-person__face { width: 96px; height: 96px; border-radius: 50%; overflow: hidden; background: var(--vwnr-surface-3); transition: box-shadow var(--vwnr-fast) var(--vwnr-ease); }
        .pl-person__face img { width: 100%; height: 100%; object-fit: cover; }
        .pl-person:hover .pl-person__face { box-shadow: 0 0 0 2px var(--vwnr-accent); }
        .pl-person__name { font-size: 13px; font-weight: 500; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .pl-person__count { font: var(--vwnr-text-xs) var(--vwnr-font-mono); color: var(--vwnr-muted); }
        .pl-filters { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 8px 18px; border-bottom: 1px solid var(--vwnr-line); }
        .pl-filters__label, .pl-filters__date, .pl-filters__count { font-size: 13px; color: var(--vwnr-muted); }
        .pl-filters__date { display: inline-flex; align-items: center; gap: 5px; }
        .pl-filters__count { margin-left: auto; font-variant-numeric: tabular-nums; }
        .pl-filters select.pl-input { max-width: 240px; }
        .pl-filters .pl-input { min-height: 26px; }
        .pl-dialog { padding: 18px; min-width: 360px; max-width: min(560px, 92vw); }
        .pl-dialog h3 { margin: 0 0 12px; font-size: var(--vwnr-text-lg); }
        .pl-dialog .pl-seg button { min-width: 56px; }
        .pl-dialog__hint { font-size: 13px; color: var(--vwnr-muted); margin: 10px 0; }
        .pl-dialog__head { font-size: var(--vwnr-text-sm); font-weight: 600; color: var(--vwnr-muted); margin: 14px 0 6px; }
        .pl-dialog__list { list-style: none; margin: 0; padding: 0; max-height: 40vh; overflow-y: auto; }
        .pl-dialog__list li { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 6px 0; font-size: 13px; border-bottom: 1px solid var(--vwnr-line); }
        .pl-dialog__list li span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .pl-dialog__actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; }
        .pl-info { width: 0; overflow: hidden; border-left: 1px solid transparent; }
        .pl-info.is-open { width: 300px; border-left-color: var(--vwnr-line); padding: 14px; overflow-y: auto; }
        .pl-info__name { font-weight: 600; margin-bottom: 10px; word-break: break-all; font-size: 13px; }
        .pl-info__row { display: flex; flex-direction: column; gap: 1px; margin-bottom: 9px; font-size: 13px; }
        .pl-info__row span { color: var(--vwnr-muted); font-size: var(--vwnr-text-sm); }
        .pl-info__row b { font-weight: 500; word-break: break-word; }
        .pl-info__head { font-size: var(--vwnr-text-sm); font-weight: 600; color: var(--vwnr-muted); margin: 14px 0 6px; }
        .pl-info__person { display: flex; justify-content: space-between; gap: 8px; font-size: 13px; padding: 4px 0; }
        .pl-info__empty { font-size: 13px; color: var(--vwnr-muted); }
        .pl-selbar { position: absolute; left: 50%; bottom: 14px; transform: translate(-50%, 20px); opacity: 0; pointer-events: none; transition: opacity var(--vwnr-base) var(--vwnr-ease), transform var(--vwnr-base) var(--vwnr-ease);
            display: flex; gap: 6px; align-items: center; padding: 8px 10px; border-radius: var(--vwnr-radius-xl); background: var(--vwnr-surface);
            border: 1px solid var(--vwnr-line-2); box-shadow: var(--vwnr-shadow); z-index: 20; white-space: nowrap; }
        .pl-selbar.is-on { opacity: 1; transform: translate(-50%, 0); pointer-events: auto; }
        .pl-selbar__n { font-size: 13px; font-weight: 600; margin: 0 6px 0 4px; }
        .pl-menu { position: fixed; z-index: 5000; background: var(--vwnr-surface); border: 1px solid var(--vwnr-line-2); border-radius: var(--vwnr-radius-lg);
            box-shadow: var(--vwnr-shadow); min-width: 190px; padding: 4px; font-size: 13px; max-height: 70vh; overflow-y: auto; }
        .pl-menu__item { padding: 5px 10px; border-radius: 6px; cursor: pointer; }
        .pl-menu__item:hover { background: var(--vwnr-surface-3); }
        .pl-menu__item.is-danger { color: var(--vwnr-danger); }
        .pl-chip { position: relative; display: inline-flex; align-items: center; gap: 6px; min-height: 26px; padding: 2px 6px 2px 8px;
            border: 1px solid var(--vwnr-accent-soft); border-radius: var(--vwnr-radius); background: var(--vwnr-accent-softer); color: var(--vwnr-accent-text); font-size: 13px; }
        .pl-chip b { font-weight: 600; }
        .pl-chip:hover { background: var(--vwnr-accent-soft); }
        .pl-places__summary { font-size: 13px; color: var(--vwnr-muted); margin: 4px 0 10px; }
        .pl-map { position: relative; height: clamp(260px, 44vh, 520px); border: 1px solid var(--vwnr-line); border-radius: var(--vwnr-radius-xl); overflow: hidden;
            background: var(--vwnr-surface); margin-bottom: 18px; }
        .pl-map__svg { width: 100%; height: 100%; display: block; cursor: grab; touch-action: none; }
        .pl-map__svg:active { cursor: grabbing; }
        .pl-map__sea { fill: var(--vwnr-surface); }
        .pl-map__land path { fill: var(--vwnr-surface-3); stroke: var(--vwnr-surface); stroke-width: 1; vector-effect: non-scaling-stroke; }
        .pl-map__land path.has-photos { fill: var(--vwnr-ramp-2); }
        .pl-map__dot { cursor: pointer; outline: none; }
        .pl-map__hit { fill: transparent; }
        /* one place in the accent, several together in the text colour */
        .pl-map__mark { fill: var(--vwnr-accent-fill); stroke: var(--vwnr-surface); stroke-width: 1.5; vector-effect: non-scaling-stroke; }
        .pl-map__dot.is-cluster .pl-map__mark { fill: var(--vwnr-text); }
        .pl-map__dot:hover .pl-map__mark { stroke: var(--vwnr-text); stroke-width: 2; }
        .pl-map__dot:focus-visible .pl-map__mark { stroke: var(--vwnr-focus); stroke-width: 3; }
        .pl-map__n { fill: var(--vwnr-accent-on); font-family: var(--vwnr-font-ui); font-weight: 600; text-anchor: middle; dominant-baseline: central; pointer-events: none; }
        .pl-map__tools { position: absolute; top: 10px; right: 10px; display: flex; flex-direction: column; gap: 4px; }
        .pl-map__btn { position: relative; width: 28px; height: 28px; display: flex; align-items: center; justify-content: center; padding: 0;
            border: 1px solid var(--vwnr-line-2); border-radius: var(--vwnr-radius-sm); background: var(--vwnr-surface-2); font-size: 16px; }
        .pl-map__btn:hover { background: var(--vwnr-surface-3); }
        .pl-places__country { margin-bottom: 22px; }
        .pl-places__head { margin: 0 0 8px; font-size: inherit; }
        .pl-places__cc { display: inline-flex; align-items: baseline; gap: 10px; min-height: 26px; padding: 0 4px; background: none; border: none; font-size: 16px; font-weight: 600; }
        .pl-places__cc:hover span:first-child { color: var(--vwnr-accent-text); text-decoration: underline; text-underline-offset: 4px; }
        .pl-places__n { font-size: var(--vwnr-text-sm); font-weight: 400; color: var(--vwnr-muted); }
        .pl-places__grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 14px; }
        .pl-place { display: flex; flex-direction: column; gap: 2px; padding: 0; border: 0; background: transparent; text-align: left; min-width: 0; }
        .pl-place__name { font-size: 13px; font-weight: 600; margin-top: 6px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .pl-place__sub { font-size: var(--vwnr-text-sm); color: var(--vwnr-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        `;
        document.head.appendChild(st);
    }

    // ── Entry ───────────────────────────────────────────────────────────────
    function render() {
        injectStyles();
        const root = build();
        if (!root) return;
        window.syncPhotosDrawer();
        renderSide();
        if (!S.items.length && !S.loading && S.view !== 'people') reload();
        else {
            chrome();
            const key = viewKey();
            const saved = S.scrollPos[key];
            const scroll = document.getElementById('pl-scroll');
            if (scroll && saved && saved.top > 0) {
                S.restoringScroll = true;
                const schedule = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (cb) => setTimeout(cb, 0);
                schedule(() => {
                    const area = document.getElementById('pl-scroll');
                    if (area && viewKey() === key) area.scrollTop = saved.top;
                    schedule(() => { S.restoringScroll = false; });
                });
            }
        }
    }

    window.renderAlbums = render;
    window.renderPhotosLibrary = render;
    window.reloadPhotosLibrary = () => { renderSide(); reload(); };
    window.photosContentChanged = () => {
        S.folders = null;                       // the folder list hides the SFW folders
        S.scrollPos = {};
        if (S.view === 'person' && !galleries().some(g => g.id === S.person?.gallery)) S.view = 'people';
        S.people = []; S.peopleTotal = null;
        renderSide();
        reload();
    };
    window.refreshPhotosLanguage = () => {
        const scroll = document.getElementById('pl-scroll');
        const top = scroll?.scrollTop || 0;
        renderSide();
        chrome();
        renderContent();
        if (S.infoOpen) renderInfo();
        requestAnimationFrame(() => { if (scroll) scroll.scrollTop = top; });
    };
    window.photosLibraryState = S;            // tests and debugging
})();
