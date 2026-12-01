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
    document.querySelector('.app-header').inert = value;
    el('albums-container').inert = value;
};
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
window.isFavorite = file => (window.appSettings.favorites || []).includes(file);
window.toggleFavorite = file => {
    const favorites = window.appSettings.favorites || (window.appSettings.favorites = []);
    const index = favorites.indexOf(file);
    if (index < 0) favorites.push(file); else favorites.splice(index, 1);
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
        el('language').addEventListener('click', async () => {
            window.appSettings.language = window.appSettings.language === 'qc' ? 'en' : 'qc';
            window.setLanguage(window.appSettings.language);
            if (window.refreshPhotosLanguage) window.refreshPhotosLanguage();
            try { await window.electronAPI.saveSettings(window.appSettings); }
            catch (error) { window.showToast(error.message); }
        });
        window.vf.migrateLegacy();
        el('navigation-drawer').addEventListener('click', () => {
            const open = document.body.classList.toggle('navigation-open');
            el('navigation-drawer').setAttribute('aria-expanded', String(open));
            window.syncPhotosDrawer();
            if (open) document.querySelector('.pl-side__item')?.focus();
        });
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape' && document.body.classList.contains('navigation-open')) {
                document.body.classList.remove('navigation-open');
                el('navigation-drawer').setAttribute('aria-expanded', 'false');
                window.syncPhotosDrawer();
                el('navigation-drawer').focus();
                event.stopPropagation();
            }
        });
        window.addEventListener('resize', window.syncPhotosDrawer);
        el('choose-folder').addEventListener('click', async () => {
            try {
                const folders = await window.electronAPI.chooseFolder();
                if (!folders?.length) return;
                window.appSettings.photoRoots = folders;
                await window.electronAPI.saveSettings(window.appSettings);
                window.photosLibraryState.folders = null;
                window.reloadPhotosLibrary();
            } catch (error) { window.showToast(error.message); }
        });
        window.renderPhotosLibrary();
    } catch (error) {
        window.showToast(error.message);
        console.error('Photos startup failed:', error);
    }
});
