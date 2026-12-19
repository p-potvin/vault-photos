'use strict';

function boxesForPerson(people, selected) {
    const valid = people.filter(person => Array.isArray(person.bbox) && person.bbox.length === 4 &&
        person.bbox.every(Number.isFinite) && person.bbox[2] > person.bbox[0] && person.bbox[3] > person.bbox[1]);
    if (!selected) return valid.map(person => person.bbox);
    return valid.filter(person => person.identity_id === selected.id &&
        (person.gallery === selected.gallery || (selected.galleryPath && person.gallery === selected.galleryPath)))
        .map(person => person.bbox);
}

function frameImage(image, viewport, boxes = []) {
    const { width, height } = image;
    if (![width, height, viewport.width, viewport.height].every(n => Number.isFinite(n) && n > 0)) {
        throw new Error('Image and viewport dimensions must be positive');
    }
    const bounded = boxes.filter(box => Array.isArray(box) && box.length === 4 && box.every(Number.isFinite))
        .map(([x1, y1, x2, y2]) => [
            Math.max(0, x1), Math.max(0, y1), Math.min(width, x2), Math.min(height, y2),
        ]).filter(([x1, y1, x2, y2]) => x2 > x1 && y2 > y1);
    const area = bounded.length ? [
        Math.min(...bounded.map(b => b[0])), Math.min(...bounded.map(b => b[1])),
        Math.max(...bounded.map(b => b[2])), Math.max(...bounded.map(b => b[3])),
    ] : [0, 0, width, height];
    const [x1, y1, x2, y2] = area;
    const padding = bounded.length ? 1.5 : 1;
    const scale = Math.min(100, viewport.width / ((x2 - x1) * padding),
        viewport.height / ((y2 - y1) * padding));
    return { scale, x: viewport.width / 2 - (x1 + x2) / 2 * scale,
        y: viewport.height / 2 - (y1 + y2) / 2 * scale };
}

// Closest zoom: 3000% (michael, Sat 19 Dec 2026; was 10000%).
const MAX_ZOOM = 30;

function zoomAt(transform, point, nextScale) {
    if (!Number.isFinite(nextScale) || nextScale <= 0 || !Number.isFinite(transform.scale) || transform.scale <= 0) {
        throw new Error('Zoom scale must be positive');
    }
    const scale = Math.min(MAX_ZOOM, Math.max(0.001, nextScale));
    const ratio = scale / transform.scale;
    return { scale, x: point.x - (point.x - transform.x) * ratio,
        y: point.y - (point.y - transform.y) * ratio };
}

function mapBox(box, from, to) {
    if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite) ||
        ![from.width, from.height, to.width, to.height].every(n => Number.isFinite(n) && n > 0)) {
        throw new Error('Invalid bounding box or dimensions');
    }
    return [box[0] * to.width / from.width, box[1] * to.height / from.height,
        box[2] * to.width / from.width, box[3] * to.height / from.height];
}

if (typeof module !== 'undefined') module.exports = { boxesForPerson, frameImage, zoomAt, mapBox, MAX_ZOOM };
else window.PhotoFraming = { boxesForPerson, frameImage, zoomAt, mapBox, MAX_ZOOM };
