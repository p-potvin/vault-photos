'use strict';

window.el = id => document.getElementById(id);
window.appSettings = {};
window.allItems = [];
document.addEventListener('error', event => {
    if (event.target instanceof HTMLImageElement && event.target.matches('.pl-cover img, .pl-person__face img')) {
        event.target.style.visibility = 'hidden';
    }
}, true);
window.sanitizePath = value => {
    const path = String(value).replace(/\\/g, '/');
    if (path.startsWith('//')) {
        const parts = path.slice(2).split('/');
        return 'file://' + parts.map(encodeURIComponent).join('/');
    }
    return 'file:///' + path.split('/').map((part, index) => index === 0 ? part : encodeURIComponent(part)).join('/');
};
window.showToast = message => {
    const status = el('app-status');
    status.textContent = message;
};
window.syncPhotosDrawer = () => {
    const sidebar = el('pl-side');
    if (sidebar) sidebar.inert = innerWidth < 960 && !document.body.classList.contains('navigation-open');
};
window.setPhotosBackgroundInert = value => {
    document.querySelector('.app-rail').inert = value;
    el('albums-container').inert = value;
};
// ── Navigation: the rail's button hides the library sidebar on a wide window (remembered) and opens it as a drawer
// on a narrow one ────────────────────────────────────────────────────────────
const narrowWindow = () => innerWidth < 960;
window.syncNavButton = () => {
    const open = narrowWindow() ? document.body.classList.contains('navigation-open')
        : !document.body.classList.contains('sidebar-collapsed');
    el('navigation-drawer').setAttribute('aria-expanded', String(open));
};
window.closePhotosDrawer = (fromSidebar = false) => {
    if (!document.body.classList.contains('navigation-open')) return;
    document.body.classList.remove('navigation-open');
    window.syncPhotosDrawer();
    window.syncNavButton();
    if (fromSidebar && narrowWindow()) el('navigation-drawer').focus();
};
function toggleNavigation() {
    if (narrowWindow()) {
        document.body.classList.toggle('navigation-open');
        window.syncPhotosDrawer();
        if (document.body.classList.contains('navigation-open')) document.querySelector('.pl-side__item')?.focus();
    } else {
        const collapsed = document.body.classList.toggle('sidebar-collapsed');
        window.appSettings.sidebarCollapsed = collapsed;
        window.electronAPI.saveSettings(window.appSettings).catch(error => window.showToast(error.message));
    }
    window.syncNavButton();
}
window.findPhotoId = async item => {
    if (item.vw_id) return item.vw_id;
    if (item.indexLookupComplete) return null;
    if (!item.path || window.photosLibraryState?.offline) return null;
    const data = await window.electronAPI.photosGet('/v1/media/by-path', { path: item.path });
    if (!data) throw new Error('Gateway is offline');
    if (data.error) {
        if (data.status === 404) { item.indexLookupComplete = true; return null; }
        throw new Error(data.error);
    }
    item.vw_id = data.vw_id || null;
    item.indexedNames = data.identities || [];
    item.indexLookupComplete = true;
    return item.vw_id;
};
window.photoBoxes = async item => {
    if (item.recognizedBoxes) return item.recognizedBoxes;
    if (item.selectedPerson && item.bbox) {
        const bbox = typeof item.bbox === 'string' ? JSON.parse(item.bbox) : item.bbox;
        if (Array.isArray(bbox)) return [bbox];
    }
    const id = await window.findPhotoId(item);
    if (!id) return [];
    const data = await window.electronAPI.photosGet(`/v1/photos/${id}`);
    if (!data) throw new Error('Gateway is offline');
    if (data.error) throw new Error(data.error);
    return window.PhotoFraming.boxesForPerson(data.people || [], item.selectedPerson || null);
};
// ── Photo details (the library's info panel and the viewer's) ──────────────
const escText = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
/** The picture's catalog record merged over the grid item, or the item alone when the catalog can't say. */
window.photoDetails = async item => {
    const id = await window.findPhotoId(item);
    if (!id) return { ...item };
    const data = await window.electronAPI.photosGet(`/v1/photos/${id}`);
    if (!data) throw new Error('gateway offline');
    if (data.error) throw new Error(data.error);
    return { ...item, ...data };
};
/** Camera as people say it: "Canon EOS R6", not "Canon Canon EOS R6". */
window.cameraName = (make, model) => {
    if (!model) return make || '';
    return make && !model.toLowerCase().startsWith(make.toLowerCase().split(' ')[0]) ? `${make} ${model}` : model;
};
/** The rows every details panel shows (EXIF, size, place, Live Photo, folder); empty values are left out. */
window.photoInfoRows = d => {
    const row = (label, value) => (value || value === 0)
        ? `<div class="pl-info__row"><span>${label}</span><b>${escText(value)}</b></div>` : '';
    const taken = d.taken ? new Date(d.taken).toLocaleString(window.photoLocale(), { dateStyle: 'full', timeStyle: 'short' }) : '';
    const source = { exif: 'from the camera', file: 'file date' }[d.taken_from];
    const size = d.width && d.height
        ? `${d.width} × ${d.height}` + (d.file_size ? ` · ${window.formatBytes ? window.formatBytes(d.file_size) : `${(d.file_size / 1048576).toFixed(1)} MB`}` : '')
        : '';
    // the town vault-raggae named from GeoNames (plan phase 3), never the raw coordinates
    const place = d.place ? [d.place, d.region, d.country].filter((v, i, all) => v && all.indexOf(v) === i).join(', ')
        : d.lat !== undefined && d.lat !== null ? 'Position recorded, no town nearby' : '';
    return row('Taken', taken + (taken && source ? ` (${source})` : ''))
        + row('Camera', window.cameraName(d.make, d.model)) + row('Lens', d.lens)
        + row('ISO', d.iso) + row('Aperture', d.fnumber ? `ƒ/${d.fnumber}` : '')
        + row('Shutter', d.exposure ? `${d.exposure} s` : '') + row('Focal length', d.focal ? `${Math.round(d.focal)} mm` : '')
        + row('Size', size) + row('Place', place)
        + row('Live Photo', d.live ? String(d.live).split(/[\\/]/).pop() : '')
        + row('Folder', (d.path || '').replace(/[\\/][^\\/]*$/, ''));
};

// ── SFW / NSFW (vault-raggae's catalog app has the same switch; SFW by default) ─
window.photosSfw = () => window.appSettings.photosSfw !== false;
function syncContentButton() {
    const button = el('content-mode');
    if (!button) return;
    const mode = window.photosSfw() ? 'SFW' : 'NSFW';
    button.textContent = mode;
    button.setAttribute('aria-label', `Content: ${mode}`);
    button.title = `Content: ${mode}`;
}
async function applyContentSettings() {
    await window.electronAPI.saveSettings(window.appSettings);
    syncContentButton();
    if (window.photosContentChanged) window.photosContentChanged();
}
/** Content: SFW / NSFW. SFW shows only pictures their tag-images sidecar calls safe: nothing to set up. */
window.openContentSettings = () => {
    const returnTo = document.activeElement;
    const dialog = document.createElement('dialog');
    dialog.className = 'pl-dialog';
    dialog.setAttribute('aria-labelledby', 'content-title');
    const render = () => {
        const sfw = window.photosSfw();
        dialog.innerHTML = `
            <h3 id="content-title">Content</h3>
            <div class="pl-seg" role="radiogroup" aria-label="Content">
              <button type="button" role="radio" aria-checked="${sfw}" class="${sfw ? 'is-on' : ''}" data-mode="sfw">SFW</button>
              <button type="button" role="radio" aria-checked="${!sfw}" class="${sfw ? '' : 'is-on'}" data-mode="nsfw">NSFW</button>
            </div>
            <p class="pl-dialog__hint">${sfw
                ? 'SFW shows only photos tagged safe, and hides the People and Performers galleries. New photos appear once the daily tagging reaches them.'
                : 'NSFW shows everything.'}</p>
            <div class="pl-dialog__actions">
              <button type="button" class="pl-btn" data-close>Close</button>
            </div>`;
        dialog.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', async () => {
            window.appSettings.photosSfw = b.dataset.mode === 'sfw';
            await applyContentSettings();
            render();
            dialog.querySelector(`[data-mode="${b.dataset.mode}"]`).focus();
        }));
        dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
    };
    render();
    document.body.append(dialog);
    dialog.addEventListener('close', () => { dialog.remove(); (returnTo?.isConnected ? returnTo : el('content-mode')).focus(); });
    dialog.showModal();
    dialog.querySelector('.is-on').focus();
};

// ── Settings (0.6.0): folders, content, language, marker sizes, keys. Everything that sat in the old header. ────
const SHORTCUTS = [
    ['Ctrl + ,', 'Settings'], ['I', 'Photo details'], ['← →', 'Previous / next photo'], ['+ − 0', 'Zoom in / out / fit'],
    ['Double-click', 'Fit / actual size'], ['Space', 'Slideshow'], ['Ctrl + Z, Ctrl + Y', 'Undo, redo (editor)'],
    ['Ctrl + S', 'Save copy (editor)'], ['F', 'Photo strip (editor)'],
];
window.markerSize = key => window.appSettings[key] || 16;
function setMarkerSize(key, value) {
    window.appSettings[key] = Number(value);
    window.dispatchEvent(new CustomEvent('photos-marker-size', { detail: { key, value: Number(value) } }));
    return window.electronAPI.saveSettings(window.appSettings);
}
window.openSettings = () => {
    if (document.querySelector('dialog.vp-settings')) return;
    const returnTo = document.activeElement;
    const dialog = document.createElement('dialog');
    dialog.className = 'pl-dialog vp-settings';
    dialog.setAttribute('aria-labelledby', 'settings-title');
    const esc = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const render = () => {
        const roots = window.appSettings.photoRoots || [];
        const sfw = window.photosSfw();
        const lang = window.appSettings.language === 'qc' ? 'qc' : 'en';
        dialog.innerHTML = `
            <h3 id="settings-title">Settings</h3>
            <section aria-labelledby="settings-folders">
              <h4 id="settings-folders">Photo folders</h4>
              <ul class="vp-settings__roots">${roots.map(root => `<li>${esc(root)}</li>`).join('') || '<li>None yet</li>'}</ul>
              <button type="button" class="pl-btn" id="choose-folder">Choose photo folders</button>
            </section>
            <section aria-labelledby="settings-content">
              <h4 id="settings-content">Content</h4>
              <div class="pl-seg" role="radiogroup" aria-labelledby="settings-content">
                <button type="button" role="radio" aria-checked="${sfw}" class="${sfw ? 'is-on' : ''}" data-mode="sfw">SFW</button>
                <button type="button" role="radio" aria-checked="${!sfw}" class="${sfw ? '' : 'is-on'}" data-mode="nsfw">NSFW</button>
              </div>
            </section>
            <section aria-labelledby="settings-language">
              <h4 id="settings-language">Language</h4>
              <div class="pl-seg" role="radiogroup" aria-labelledby="settings-language">
                <button type="button" role="radio" data-lang="en" aria-checked="${lang === 'en'}" class="${lang === 'en' ? 'is-on' : ''}">English</button>
                <button type="button" role="radio" data-lang="qc" aria-checked="${lang === 'qc'}" class="${lang === 'qc' ? 'is-on' : ''}" lang="fr-CA">Français (QC)</button>
              </div>
            </section>
            <section aria-labelledby="settings-markers">
              <h4 id="settings-markers">Pointer marker</h4>
              <label class="vp-settings__row">Viewer <input id="iv-indicator-size" type="range" min="4" max="64" value="${window.markerSize('viewerIndicatorSize')}"></label>
              <label class="vp-settings__row">Editor <input id="editor-indicator-size" type="range" min="4" max="64" value="${window.markerSize('editorIndicatorSize')}"></label>
            </section>
            <section aria-labelledby="settings-keys">
              <h4 id="settings-keys">Keyboard</h4>
              <dl class="vp-settings__keys">${SHORTCUTS.map(([keys, what]) => `<dt>${esc(keys)}</dt><dd>${esc(what)}</dd>`).join('')}</dl>
            </section>
            <div class="pl-dialog__actions"><button type="button" class="pl-btn" data-close>Close</button></div>`;
        dialog.querySelector('#choose-folder').addEventListener('click', async () => {
            try {
                const folders = await window.electronAPI.chooseFolder();
                if (!folders?.length) return;
                window.appSettings.photoRoots = folders;
                await window.electronAPI.saveSettings(window.appSettings);
                window.photosLibraryState.folders = null;
                window.reloadPhotosLibrary();
                render();
                dialog.querySelector('#choose-folder').focus();
            } catch (error) { window.showToast(error.message); }
        });
        dialog.querySelectorAll('[data-mode]').forEach(button => button.addEventListener('click', async () => {
            window.appSettings.photosSfw = button.dataset.mode === 'sfw';
            await applyContentSettings();
            render();
            dialog.querySelector(`[data-mode="${button.dataset.mode}"]`).focus();
        }));
        dialog.querySelectorAll('[data-lang]').forEach(button => button.addEventListener('click', async () => {
            window.appSettings.language = button.dataset.lang;
            window.setLanguage(window.appSettings.language);
            if (window.refreshPhotosLanguage) window.refreshPhotosLanguage();
            render();
            window.setLanguage(window.appSettings.language);
            dialog.querySelector(`[data-lang="${button.dataset.lang}"]`).focus();
            try { await window.electronAPI.saveSettings(window.appSettings); }
            catch (error) { window.showToast(error.message); }
        }));
        for (const [id, key] of [['iv-indicator-size', 'viewerIndicatorSize'], ['editor-indicator-size', 'editorIndicatorSize']]) {
            dialog.querySelector(`#${id}`).addEventListener('input', event => {
                setMarkerSize(key, event.target.value).catch(error => window.showToast(error.message));
            });
        }
        dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
    };
    render();
    document.body.append(dialog);
    dialog.addEventListener('close', () => { dialog.remove(); (returnTo?.isConnected ? returnTo : el('open-settings')).focus(); });
    dialog.showModal();
    dialog.querySelector('#choose-folder').focus();
};

window.isFavorite = file => (window.appSettings.favorites || []).includes(file);
window.toggleFavorite = file => {
    const favorites = window.appSettings.favorites || (window.appSettings.favorites = []);
    const index = favorites.indexOf(file);
    if (index < 0) favorites.push(file); else favorites.splice(index, 1);
    return window.electronAPI.saveSettings(window.appSettings);
};
// Hidden photos leave the library and the search (not the disk, albums or folders); Hidden in the sidebar lists them.
window.isHiddenPhoto = file => (window.appSettings.hiddenPhotos || []).includes(file);
window.setHiddenPhotos = (files, hide) => {
    const hidden = new Set(window.appSettings.hiddenPhotos || []);
    for (const file of files) if (hide) hidden.add(file); else hidden.delete(file);
    window.appSettings.hiddenPhotos = [...hidden];
    return window.electronAPI.saveSettings(window.appSettings);
};
window.createCustomPhotoAlbum = async (_name, paths = []) => {
    const name = await window.showPromptDialog('New album name');
    if (!name) return;
    const result = window.vf.create({ name: name.trim(), type: 'album' });
    if (!result.ok) throw new Error(result.error);
    window.vf.addItems(result.folder.id, paths);
};
window.renameCustomPhotoAlbum = async (id, name) => {
    const next = await window.showPromptDialog('Rename album', name);
    if (!next) return;
    const result = window.vf.rename(id, next.trim());
    if (!result.ok) throw new Error(result.error);
};
window.deleteCustomPhotoAlbum = async (id, name) => {
    if (await window.showConfirmDialog(`Delete album "${name}"? Photos remain on disk.`)) window.vf.remove(id);
};
window.showPromptDialog = (label, initial = '') => new Promise(resolve => {
    const dialog = document.createElement('dialog');
    const form = document.createElement('form');
    form.method = 'dialog';
    const description = document.createElement('label');
    description.textContent = label;
    const input = document.createElement('input');
    input.value = initial;
    description.appendChild(input);
    const ok = document.createElement('button');
    ok.type = 'submit';
    ok.textContent = 'OK';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => dialog.close());
    form.append(description, ok, cancel);
    dialog.append(form);
    document.body.append(dialog);
    form.addEventListener('submit', event => { event.preventDefault(); dialog.close('ok'); });
    dialog.addEventListener('close', () => { resolve(dialog.returnValue === 'ok' ? input.value : null); dialog.remove(); });
    dialog.showModal();
    input.focus();
});
window.showConfirmDialog = message => new Promise(resolve => {
    const dialog = document.createElement('dialog');
    const text = document.createElement('p');
    text.textContent = message;
    const ok = document.createElement('button');
    ok.textContent = 'Confirm';
    const cancel = document.createElement('button');
    cancel.textContent = 'Cancel';
    ok.addEventListener('click', () => dialog.close('ok'));
    cancel.addEventListener('click', () => dialog.close());
    dialog.append(text, ok, cancel);
    document.body.append(dialog);
    dialog.addEventListener('close', () => { resolve(dialog.returnValue === 'ok'); dialog.remove(); });
    dialog.showModal();
    cancel.focus();
});

document.addEventListener('DOMContentLoaded', async () => {
    try {
        window.appSettings = await window.electronAPI.getSettings();
        window.dispatchEvent(new Event('photos-settings-ready'));
        window.setLanguage(window.appSettings.language);
        syncContentButton();
        el('content-mode').addEventListener('click', () => window.openContentSettings());
        window.vf.migrateLegacy();
        document.body.classList.toggle('sidebar-collapsed', !!window.appSettings.sidebarCollapsed);
        window.syncNavButton();
        el('navigation-drawer').addEventListener('click', toggleNavigation);
        el('open-settings').addEventListener('click', () => window.openSettings());
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape' && document.body.classList.contains('navigation-open')) {
                window.closePhotosDrawer();
                el('navigation-drawer').focus();
                event.stopPropagation();
            }
            const modalOpen = [...document.querySelectorAll('#photo-editor-modal, #image-viewer-modal')]
                .some(modal => getComputedStyle(modal).display !== 'none');
            if (event.ctrlKey && event.key === ',' && !modalOpen && !document.querySelector('dialog[open]')) {
                event.preventDefault();
                window.openSettings();
            }
        });
        window.addEventListener('resize', () => { window.syncPhotosDrawer(); window.syncNavButton(); });
        window.renderPhotosLibrary();
    } catch (error) {
        window.showToast(error.message);
        console.error('Photos startup failed:', error);
    }
});
