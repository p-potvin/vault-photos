'use strict';

/**
 * Free Transform. A state is `{ box, cx, cy, sx, sy, angle }`: the box it started from, where its centre is now, its
 * scale on each side (negative = mirrored) and its turn in radians. Matrices are in canvas order `[a, b, c, d, e, f]`.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require('../clipboard'), require('../layers'));
    else {
        root.VaultEditor = root.VaultEditor || {};
        root.VaultEditor.Transform = factory(root.VaultEditor.Clipboard, root.VaultEditor.Layers);
    }
})(typeof window !== 'undefined' ? window : globalThis, function (Clipboard, Layers) {
    const HANDLES = {
        nw: [-1, -1], n: [0, -1], ne: [1, -1], e: [1, 0], se: [1, 1], s: [0, 1], sw: [-1, 1], w: [-1, 0],
    };

    const startState = box => ({ box, cx: box.x + box.width / 2, cy: box.y + box.height / 2, sx: 1, sy: 1, angle: 0 });
    const turn = (x, y, angle) => [x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle)];

    function matrixOf({ box, cx, cy, sx, sy, angle }) {
        const cos = Math.cos(angle), sin = Math.sin(angle);
        const a = cos * sx, b = sin * sx, c = -sin * sy, d = cos * sy;
        const mx = box.x + box.width / 2, my = box.y + box.height / 2;
        return [a, b, c, d, cx - a * mx - c * my, cy - b * mx - d * my];
    }

    const applyMatrix = ([a, b, c, d, e, f], x, y) => [a * x + c * y + e, b * x + d * y + f];
    const isIdentity = s => s.sx === 1 && s.sy === 1 && s.angle === 0 &&
        s.cx === s.box.x + s.box.width / 2 && s.cy === s.box.y + s.box.height / 2;

    /** Where a handle is; `[hx, hy]` are -1, 0 or 1. */
    function handleAt(state, [hx, hy]) {
        const [x, y] = turn(hx * state.box.width / 2 * state.sx, hy * state.box.height / 2 * state.sy, state.angle);
        return [state.cx + x, state.cy + y];
    }

    /** A handle's name, 'inside', or 'rotate' for the space around the box. */
    function hitTest(state, x, y, radius) {
        for (const [name, side] of Object.entries(HANDLES)) {
            const [hx, hy] = handleAt(state, side);
            if (Math.hypot(hx - x, hy - y) <= radius) return name;
        }
        const [lx, ly] = turn(x - state.cx, y - state.cy, -state.angle);
        const inside = Math.abs(lx) <= Math.abs(state.box.width * state.sx) / 2 && Math.abs(ly) <= Math.abs(state.box.height * state.sy) / 2;
        return inside ? 'inside' : 'rotate';
    }

    /** At least a pixel, on the side it is on. */
    const scaleFor = (size, length) => (Math.abs(size) < 1 ? (size < 0 ? -1 : 1) : size) / length;

    /**
     * The state after dragging `handle` from `from` to `to`. Corners keep the proportions unless `free`; `centred`
     * scales around the centre; `snap` turns in steps of 15 degrees and keeps moves on one axis.
     */
    function dragState(start, handle, from, to, { free = false, centred = false, snap = false } = {}) {
        const { box, angle } = start;
        if (handle === 'inside') {
            let dx = Math.round(to.x - from.x), dy = Math.round(to.y - from.y);
            if (snap) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
            return { ...start, cx: start.cx + dx, cy: start.cy + dy };
        }
        if (handle === 'rotate') {
            const delta = Math.atan2(to.y - start.cy, to.x - start.cx) - Math.atan2(from.y - start.cy, from.x - start.cx);
            const step = Math.PI / 12;
            return { ...start, angle: snap ? Math.round((angle + delta) / step) * step : angle + delta };
        }
        const [hx, hy] = HANDLES[handle];
        const reach = centred ? 1 : 2;  // the side being dragged is this many half boxes from what stays put
        const old = [hx * box.width / 2 * start.sx * reach, hy * box.height / 2 * start.sy * reach];
        const moved = turn(to.x - from.x, to.y - from.y, -angle);
        let { sx, sy } = start;
        if (hx && hy && !free) {
            const length = old[0] * old[0] + old[1] * old[1] || 1;
            let k = ((old[0] + moved[0]) * old[0] + (old[1] + moved[1]) * old[1]) / length;
            const least = 1 / Math.min(Math.abs(box.width * sx), Math.abs(box.height * sy));
            if (Math.abs(k) < least) k = k < 0 ? -least : least;
            sx *= k;
            sy *= k;
        } else {
            if (hx) sx = scaleFor((old[0] + moved[0]) * hx * 2 / reach, box.width);
            if (hy) sy = scaleFor((old[1] + moved[1]) * hy * 2 / reach, box.height);
        }
        if (centred) return { ...start, sx, sy };
        const [ax, ay] = handleAt(start, [-hx, -hy]);
        const [ox, oy] = turn(hx * box.width / 2 * sx, hy * box.height / 2 * sy, angle);
        return { ...start, sx, sy, cx: ax + ox, cy: ay + oy };
    }

    /** The part of a picture that is not empty, as a document box. */
    function contentBox({ pixels, width, height, x = 0, y = 0 }) {
        let left = width, right = -1, top = -1, bottom = -1;
        for (let row = 0; row < height; row++) {
            for (let col = 0; col < width; col++) {
                if (!pixels[(row * width + col) * 4 + 3]) continue;
                if (col < left) left = col;
                if (col > right) right = col;
                if (top < 0) top = row;
                bottom = row;
            }
        }
        return right < 0 ? null : { x: x + left, y: y + top, width: right - left + 1, height: bottom - top + 1 };
    }

    function toCanvas(pixels, width, height) {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        canvas.getContext('2d').putImageData(new ImageData(pixels, width, height), 0, 0);
        return canvas;
    }

    /** Draw `source` (a canvas standing at x, y) through a matrix; returns what falls inside `limit`, or null. */
    function drawThrough(source, x, y, matrix, limit) {
        const xs = [], ys = [];
        for (const [px, py] of [[x, y], [x + source.width, y], [x, y + source.height], [x + source.width, y + source.height]]) {
            const [qx, qy] = applyMatrix(matrix, px, py);
            xs.push(qx);
            ys.push(qy);
        }
        const tidy = 1e-6; // a right angle's rounding must not add an empty row
        const left = Math.max(limit.x, Math.floor(Math.min(...xs) + tidy)), top = Math.max(limit.y, Math.floor(Math.min(...ys) + tidy));
        const width = Math.min(limit.x + limit.width, Math.ceil(Math.max(...xs) - tidy)) - left;
        const height = Math.min(limit.y + limit.height, Math.ceil(Math.max(...ys) - tidy)) - top;
        if (width <= 0 || height <= 0) return null;
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        context.imageSmoothingQuality = 'high';
        const [a, b, c, d, e, f] = matrix;
        context.setTransform(a, b, c, d, e - left, f - top);
        context.drawImage(source, x, y);
        return { x: left, y: top, width, height, pixels: context.getImageData(0, 0, width, height).data };
    }

    const asPicture = (values, width, height) => {
        const pixels = new Uint8ClampedArray(width * height * 4);
        for (let i = 0; i < values.length; i++) pixels[i * 4 + 3] = values[i];
        return toCanvas(pixels, width, height);
    };
    const alphaOf = pixels => {
        const values = new Uint8Array(pixels.length / 4);
        for (let i = 0; i < values.length; i++) values[i] = pixels[i * 4 + 3];
        return values;
    };

    /** Transforms a selection from the shape it had at the start. */
    class SelectionTransform {
        constructor(selection) {
            this.width = selection.width;
            this.height = selection.height;
            this.box = selection.bounds(1);
            const { x, y, width, height } = this.box;
            const values = new Uint8Array(width * height);
            for (let row = 0; row < height; row++) {
                const from = (y + row) * selection.width + x;
                values.set(selection.data.subarray(from, from + width), row * width);
            }
            this.source = asPicture(values, width, height);
        }

        applyTo(selection, matrix) {
            const { width, height } = this;
            const data = new Uint8Array(width * height);
            const part = drawThrough(this.source, this.box.x, this.box.y, matrix, { x: 0, y: 0, width, height });
            if (part) {
                const values = alphaOf(part.pixels);
                for (let row = 0; row < part.height; row++) {
                    data.set(values.subarray(row * part.width, (row + 1) * part.width), (part.y + row) * width + part.x);
                }
            }
            selection.replaceWith({ width, height, data });
        }
    }

    /** Transforms a layer, or the selected pixels of a layer, always from the pixels it had at the start. */
    class LayerTransform {
        constructor(doc, layer, selection = null) {
            this.doc = doc;
            this.layerId = layer.id;
            this.base = { ...layer, x: layer.x || 0, y: layer.y || 0, pixels: layer.pixels.slice(), mask: Layers.cloneMask(layer.mask) };
            this.part = selection ? Clipboard.copyFromLayer({ ...layer, mask: null }, selection) : this.base;
            this.floating = !!selection;
            this.box = this.part && (selection ? selection.bounds(1) : contentBox(this.part));
            if (!this.box) return;
            if (selection) Clipboard.clearSelected(this.base, selection);
            this.source = toCanvas(this.part.pixels, this.part.width, this.part.height);
            const { mask } = this.base;
            if (!selection && mask) this.maskSource = asPicture(mask.data, mask.width, mask.height);
        }

        /** `preview` draws only what shows on the canvas: an enlarged photo is too much to draw in full on every frame. */
        apply(matrix, { preview = false } = {}) {
            const { doc, base, part } = this;
            const layer = doc.findLayer(this.layerId);
            // What leaves the canvas is kept, within reason, so it can be moved back
            const limit = preview ? { x: 0, y: 0, width: doc.width, height: doc.height } : { x: -doc.width, y: -doc.height, width: doc.width * 3, height: doc.height * 3 };
            const drawn = drawThrough(this.source, part.x, part.y, matrix, limit) ||
                { x: 0, y: 0, width: 1, height: 1, pixels: new Uint8ClampedArray(4) };
            if (this.floating) {
                Object.assign(layer, {
                    x: base.x, y: base.y, width: base.width, height: base.height, pixels: base.pixels.slice(), mask: Layers.cloneMask(base.mask),
                });
                Clipboard.mergeClip(layer, drawn, doc.width, doc.height);
                return;
            }
            Object.assign(layer, drawn);
            if (!this.maskSource) return;
            const mask = drawThrough(this.maskSource, base.x, base.y, matrix, drawn);
            layer.mask = { ...base.mask, width: drawn.width, height: drawn.height, data: new Uint8Array(drawn.width * drawn.height) };
            if (mask) layer.mask.data.set(alphaOf(mask.pixels));
        }
    }

    /** Turn everything on the canvas around its middle, by an angle in radians. The canvas keeps its size. */
    function turnDocument(doc, angle) {
        const { width, height } = doc;
        const matrix = matrixOf({ ...startState({ x: 0, y: 0, width, height }), angle });
        const limit = { x: 0, y: 0, width, height };
        const turnMask = mask => {
            const part = drawThrough(asPicture(mask.data, mask.width, mask.height), 0, 0, matrix, limit);
            const data = new Uint8Array(width * height);
            const values = part && alphaOf(part.pixels);
            for (let row = 0; part && row < part.height; row++) {
                data.set(values.subarray(row * part.width, (row + 1) * part.width), (part.y + row) * width + part.x);
            }
            return data;
        };
        const turnAll = layers => layers.forEach((layer, i) => {
            if (layer.children) { turnAll(layer.children); return; }
            if (layer.pixels) {
                const flat = layers[i] = Layers.rasterizeLayer(layer);
                const { mask, x = 0, y = 0 } = flat;
                const drawn = drawThrough(toCanvas(flat.pixels, flat.width, flat.height), x, y, matrix, limit)
                    || { x: 0, y: 0, width: 1, height: 1, pixels: new Uint8ClampedArray(4) };
                Object.assign(flat, drawn);
                if (!mask) return;
                const part = drawThrough(asPicture(mask.data, mask.width, mask.height), x, y, matrix, drawn);
                flat.mask = { ...mask, width: drawn.width, height: drawn.height, data: new Uint8Array(drawn.width * drawn.height) };
                if (part) flat.mask.data.set(alphaOf(part.pixels));
            } else if (layer.mask) layer.mask = { ...layer.mask, data: turnMask(layer.mask) };
        });
        turnAll(doc.layers);
        doc._changeSaved(mask => mask.replaceWith({ width, height, data: turnMask(mask) }), (x, y) => applyMatrix(matrix, x, y));
    }

    return {
        turnDocument, HANDLES, startState, matrixOf, applyMatrix, isIdentity, handleAt, hitTest, dragState, contentBox, LayerTransform, SelectionTransform,
    };
});
