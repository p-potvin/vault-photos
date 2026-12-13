'use strict';

// SFW / NSFW: the same switch as vault-raggae's catalog app, SFW by default. In SFW mode the folders listed in the
// `nsfwFolders` setting (kept on this PC, never in the repo) are left out of the library, the timeline, the filters,
// the folder list and the offline scan, and the People galleries vault-raggae counts as NSFW are not offered.

const path = require('node:path');

/** vault-raggae's `picture_vectors.NSFW_GALLERIES`. */
const NSFW_GALLERIES = new Set(['amd', 'gallery']);

/** SFW unless the user picked NSFW (`photosSfw: false`). */
function isSfw(settings) {
    return !settings || settings.photosSfw !== false;
}

function normalize(folder) {
    return path.win32.normalize(String(folder)).replace(/[\\/]+$/, '');
}

/** The folders to leave out now: `nsfwFolders` in SFW mode, none in NSFW mode. */
function hiddenFolders(settings) {
    if (!isSfw(settings) || !Array.isArray(settings?.nsfwFolders)) return [];
    const seen = new Map();
    for (const folder of settings.nsfwFolders) {
        if (typeof folder !== 'string' || !folder.trim()) continue;
        const f = normalize(folder);
        if (!seen.has(f.toLowerCase())) seen.set(f.toLowerCase(), f);
    }
    return [...seen.values()];
}

/** Whether `file` is one of `hidden` or inside one (case ignored, as on Windows). */
function isHidden(file, hidden) {
    if (!hidden.length || typeof file !== 'string' || !file) return false;
    const target = normalize(file).toLowerCase();
    return hidden.some(folder => {
        const f = folder.toLowerCase();
        return target === f || target.startsWith(`${f}\\`);
    });
}

function galleryHidden(gallery, settings) {
    return isSfw(settings) && NSFW_GALLERIES.has(gallery);
}

module.exports = { NSFW_GALLERIES, isSfw, hiddenFolders, isHidden, galleryHidden };
