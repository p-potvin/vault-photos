'use strict';

// SFW / NSFW: the same switch as vault-raggae's catalog app, SFW by default. Nothing to set up: SFW shows only the
// pictures `vw tag-images` (NudeNet and pose models) tagged safe in their JSON sidecar. vault-raggae reads the sidecars
// into `photo_meta.nsfw` and answers `sfw=1`; the offline folder scan reads them here, with the same rule. A picture
// not tagged yet stays hidden in SFW until the daily tag job reaches it. The People galleries vault-raggae counts as
// NSFW are not offered in SFW.

const fs = require('node:fs/promises');
const path = require('node:path');

/** vault-raggae's `picture_vectors.NSFW_GALLERIES` (`amd`: People, `gallery`: Performers). */
const NSFW_GALLERIES = new Set(['amd', 'gallery']);

/** NudeNet's explicit classes (vault-commander `image_tagger/nsfw_detector.EXPLICIT_EXPOSED_CLASSES`). */
const EXPLICIT_PARTS = new Set(['FEMALE_BREAST_EXPOSED', 'FEMALE_GENITALIA_EXPOSED', 'MALE_GENITALIA_EXPOSED',
    'BUTTOCKS_EXPOSED', 'ANUS_EXPOSED']);
/** The tagger's uncertain band starts here (`image.NSFW` null between it and its 0.45 threshold). */
const UNCERTAIN_SCORE = 0.35;

/** vault-raggae `sidecar_names.MEDIA_EXTENSIONS`: a sibling with one of these makes a stem-named sidecar ambiguous. */
const MEDIA_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif', '.avif', '.tiff', '.mp4', '.mkv', '.webm',
    '.mov', '.m4v', '.avi', '.flv', '.wmv', '.mp3', '.wav', '.flac', '.m4a', '.aac', '.opus', '.ogg'];

/** SFW unless the user picked NSFW (`photosSfw: false`). */
function isSfw(settings) {
    return !settings || settings.photosSfw !== false;
}

function galleryHidden(gallery, settings) {
    return isSfw(settings) && NSFW_GALLERIES.has(gallery);
}

/** vault-raggae `photos.nsfw_of`: 1, 0, or null when the sidecar's `image` section was never written. */
function nsfwOf(image) {
    if (!image || typeof image !== 'object' || !('tags' in image)) return null;
    if (image.NSFW === 'nude') return 1;
    if (image.NSFW == null) {
        const parts = image.details?.nsfw_detections || [];
        if (parts.some(x => x && EXPLICIT_PARTS.has(x.class) && (x.score || 0) >= UNCERTAIN_SCORE)) return 1;
    }
    return 0;
}

async function isFile(file) {
    try { return (await fs.stat(file)).isFile(); } catch (_) { return false; }
}

/** vault-raggae `sidecar_names.resolve`: the full-name forms first, the stem forms only when no sibling shares the
 *  stem. */
async function sidecarOf(file) {
    const ext = path.extname(file);
    const stem = file.slice(0, file.length - ext.length);
    for (const candidate of [`${file}.json`, `${file}.meta.json`]) if (await isFile(candidate)) return candidate;
    let ambiguous = null;
    for (const candidate of [`${stem}.json`, `${stem}.meta.json`]) {
        if (!(await isFile(candidate))) continue;
        if (ambiguous === null) {
            ambiguous = false;
            for (const other of MEDIA_EXTENSIONS) {
                if (other === ext.toLowerCase()) continue;
                if (await isFile(stem + other) || await isFile(stem + other.toUpperCase())) { ambiguous = true; break; }
            }
        }
        if (!ambiguous) return candidate;
    }
    return null;
}

/** A picture's flag from its sidecar: 1, 0, or null (no sidecar, not tagged, unreadable). */
async function nsfwOfFile(file) {
    const sidecar = await sidecarOf(file);
    if (!sidecar) return null;
    try { return nsfwOf(JSON.parse(await fs.readFile(sidecar, 'utf8'))?.image); } catch (_) { return null; }
}

module.exports = { NSFW_GALLERIES, isSfw, galleryHidden, nsfwOf, sidecarOf, nsfwOfFile };
