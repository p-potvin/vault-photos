'use strict';

/**
 * Pixels in and out of a selection: copy, clear, fill, stroke, paste and move. A "clip" is
 * `{ pixels, width, height, x, y }`, RGBA placed at `(x, y)` on the canvas. No DOM here, so Node can test it.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory(require('./color-engine'), require('./layers'));
    } else {
        root.VaultEditor = root.VaultEditor || {};
        root.VaultEditor.Clipboard = factory(root.VaultEditor.ColorEngine, root.VaultEditor.Layers);
    }
})(typeof window !== 'undefined' ? window : globalThis, function (ColorEngine, Layers) {
    const { hexToRgb } = ColorEngine;
    const { createRasterLayer, maskAlphaAt, compositeLayerPixelsOnto, cloneMask } = Layers;

    function intersect(a, b) {
        const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
        const width = Math.min(a.x + a.width, b.x + b.width) - x;
        const height = Math.min(a.y + a.height, b.y + b.height) - y;
        return width > 0 && height > 0 ? { x, y, width, height } : null;
    }

    const boxOf = layer => ({ x: layer.x || 0, y: layer.y || 0, width: layer.width, height: layer.height });
    const isEmpty = pixels => {
        for (let i = 3; i < pixels.length; i += 4) if (pixels[i] > 0) return false;
        return true;
    };

    /**
     * Copy what `layer` shows (its mask included) inside `selection`, or the whole layer without a selection.
     * Returns null when there is nothing there.
     */
    function copyFromLayer(layer, selection = null) {
        if (!layer || !layer.pixels) return null;
        const area = selection ? selection.bounds(1) : boxOf(layer);
        const box = area && intersect(area, boxOf(layer));
        if (!box) return null;
        const pixels = new Uint8ClampedArray(box.width * box.height * 4);
        for (let y = 0; y < box.height; y++) {
            for (let x = 0; x < box.width; x++) {
                const lx = box.x + x - (layer.x || 0), ly = box.y + y - (layer.y || 0);
                const from = (ly * layer.width + lx) * 4, to = (y * box.width + x) * 4;
                let alpha = layer.pixels[from + 3];
                if (layer.mask) alpha *= maskAlphaAt(layer.mask, lx, ly);
                if (selection) alpha *= selection.data[(box.y + y) * selection.width + box.x + x] / 255;
                if (alpha <= 0) continue;
                pixels[to] = layer.pixels[from];
                pixels[to + 1] = layer.pixels[from + 1];
                pixels[to + 2] = layer.pixels[from + 2];
                pixels[to + 3] = Math.round(alpha);
            }
        }
        return isEmpty(pixels) ? null : { ...box, pixels };
    }

    /** Copy from a canvas-sized RGBA buffer, such as the composite of every layer ("Copy merged"). */
    function copyFromPixels(pixels, width, height, selection = null) {
        return copyFromLayer({ pixels, width, height, x: 0, y: 0 }, selection);
    }

    /** Erase the selected pixels of a layer, as much as they are selected. */
    function clearSelected(layer, selection) {
        const box = intersect(selection.bounds(1) || { x: 0, y: 0, width: 0, height: 0 }, boxOf(layer));
        if (!box) return false;
        for (let y = box.y; y < box.y + box.height; y++) {
            for (let x = box.x; x < box.x + box.width; x++) {
                const p = ((y - (layer.y || 0)) * layer.width + x - (layer.x || 0)) * 4 + 3;
                layer.pixels[p] = Math.round(layer.pixels[p] * (1 - selection.data[y * selection.width + x] / 255));
            }
        }
        return true;
    }

    /** Extend a layer so it also covers `box`; the new area is transparent, and shown by the layer's mask. */
    function growLayer(layer, box) {
        const own = boxOf(layer);
        const x = Math.min(own.x, box.x), y = Math.min(own.y, box.y);
        const width = Math.max(own.x + own.width, box.x + box.width) - x;
        const height = Math.max(own.y + own.height, box.y + box.height) - y;
        if (x === own.x && y === own.y && width === own.width && height === own.height) return;
        const ox = own.x - x, oy = own.y - y;
        const pixels = new Uint8ClampedArray(width * height * 4);
        for (let row = 0; row < own.height; row++) {
            pixels.set(layer.pixels.subarray(row * own.width * 4, (row + 1) * own.width * 4), ((row + oy) * width + ox) * 4);
        }
        if (layer.mask) {
            const mask = cloneMask(layer.mask);
            mask.data = new Uint8Array(width * height).fill(mask.inverted ? 0 : 255);
            for (let row = 0; row < layer.mask.height; row++) {
                mask.data.set(layer.mask.data.subarray(row * layer.mask.width, (row + 1) * layer.mask.width), (row + oy) * width + ox);
            }
            mask.width = width;
            mask.height = height;
            layer.mask = mask;
        }
        Object.assign(layer, { x, y, width, height, pixels });
    }

    /** Draw a clip onto a raster layer, which grows to hold it but never past the canvas. */
    function mergeClip(layer, clip, docW, docH) {
        const visible = intersect(clip, { x: 0, y: 0, width: docW, height: docH });
        if (visible) growLayer(layer, visible);
        compositeLayerPixelsOnto(layer.pixels, layer.width, layer.height, clip.pixels,
            clip.x - layer.x, clip.y - layer.y, clip.width, clip.height);
    }

    /** One colour in the shape of a selection. */
    function colorClip(selection, color) {
        const box = selection.bounds(1);
        if (!box) return null;
        const [r, g, b] = hexToRgb(color);
        const pixels = new Uint8ClampedArray(box.width * box.height * 4);
        for (let y = 0; y < box.height; y++) {
            for (let x = 0; x < box.width; x++) {
                const p = (y * box.width + x) * 4;
                pixels[p] = r;
                pixels[p + 1] = g;
                pixels[p + 2] = b;
                pixels[p + 3] = selection.data[(box.y + y) * selection.width + box.x + x];
            }
        }
        return { ...box, pixels };
    }

    function fillSelected(layer, selection, color, docW, docH) {
        const clip = colorClip(selection, color);
        if (clip) mergeClip(layer, clip, docW, docH);
        return !!clip;
    }

    function strokeSelected(layer, selection, color, width, docW, docH) {
        const band = selection.clone();
        band.border(width);
        return fillSelected(layer, band, color, docW, docH);
    }

    /** Where a pasted clip goes: its own place, the middle of the selection, or the middle of the canvas. */
    function pastePosition(clip, docW, docH, { inPlace = false, target = null } = {}) {
        if (inPlace) return { x: clip.x, y: clip.y };
        const area = target || { x: 0, y: 0, width: docW, height: docH };
        return {
            x: Math.round(area.x + (area.width - clip.width) / 2),
            y: Math.round(area.y + (area.height - clip.height) / 2),
        };
    }

    function layerFromClip(clip, opts = {}) {
        return createRasterLayer({ name: 'Layer', ...clip, ...opts });
    }

    /**
     * Moves a layer, or the selected pixels of a layer, by an offset from where it started. `moveTo` can be called
     * any number of times: the picture under moving pixels is kept, so it is never damaged on the way.
     */
    class MoveSession {
        constructor(doc, layer, selection = null, { duplicate = false } = {}) {
            this.doc = doc;
            this.layerId = layer.id;
            this.dx = this.dy = 0;
            this.origin = { x: layer.x || 0, y: layer.y || 0 };
            const parts = group => group.children.flatMap(child => (child.type === 'group' ? parts(child) : [child]));
            /** The layers in a group, which move together. */
            this.parts = layer.type === 'group' ? parts(layer).map(({ id, x = 0, y = 0 }) => ({ id, x, y })) : null;
            this.clip = selection ? copyFromLayer({ ...layer, mask: null }, selection) : null;
            this.empty = !!selection && !this.clip;
            if (!this.clip) return;
            this.selection = selection.clone();
            this.base = { ...layer, pixels: layer.pixels.slice(), mask: cloneMask(layer.mask) };
            if (!duplicate) clearSelected(this.base, selection);
        }

        moveTo(dx, dy, selection = null) {
            const layer = this.doc.findLayer(this.layerId);
            if (!layer || this.empty) return;
            this.dx = Math.round(dx);
            this.dy = Math.round(dy);
            if (this.parts) {
                for (const { id, x, y } of this.parts) Object.assign(this.doc.findLayer(id) || {}, { x: x + this.dx, y: y + this.dy });
                return;
            }
            if (!this.clip) {
                layer.x = this.origin.x + this.dx;
                layer.y = this.origin.y + this.dy;
                return;
            }
            Object.assign(layer, {
                x: this.base.x || 0, y: this.base.y || 0, width: this.base.width, height: this.base.height,
                pixels: this.base.pixels.slice(), mask: cloneMask(this.base.mask),
            });
            mergeClip(layer, { ...this.clip, x: this.clip.x + this.dx, y: this.clip.y + this.dy }, this.doc.width, this.doc.height);
            if (!selection) return;
            const moved = this.selection.clone();
            moved.translate(this.dx, this.dy);
            selection.replaceWith(moved);
        }
    }

    return {
        copyFromLayer,
        copyFromPixels,
        clearSelected,
        growLayer,
        mergeClip,
        fillSelected,
        strokeSelected,
        pastePosition,
        layerFromClip,
        MoveSession,
    };
});
