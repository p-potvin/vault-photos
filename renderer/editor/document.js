'use strict';

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        const ColorEngine = require('./color-engine');
        const Layers = require('./layers');
        module.exports = factory(ColorEngine, Layers, require('./selection'), require('./paths'), require('./layer-styles'));
    } else {
        root.VaultEditor = root.VaultEditor || {};
        root.VaultEditor.Document = factory(root.VaultEditor.ColorEngine, root.VaultEditor.Layers, root.VaultEditor.Selection, root.VaultEditor.Paths, root.VaultEditor.LayerStyles);
    }
})(typeof window !== 'undefined' ? window : globalThis, function (ColorEngine, Layers, { SelectionMask }, Paths, { scaled }) {
    const { clamp, convertBufferColorSpace } = ColorEngine;
    const {
        defaultAdjustmentParams,
        createRasterLayer,
        createAdjustmentLayer,
        createTextLayer,
        createShapeLayer,
        createGroupLayer,
        rasterizeTextLayerInPlace,
        rasterizeShapeLayerInPlace,
        cloneLayer,
        cloneParams,
        reserveLayerId,
        rasterizeLayer,
        compositeStack,
    } = Layers;

    const NEW_CANVAS_PRESETS = [
        { id: 'hd-1080p', name: 'HD 1080p', width: 1920, height: 1080, dpi: 72, colorSpace: 'srgb' },
        { id: 'uhd-4k', name: '4K UHD', width: 3840, height: 2160, dpi: 72, colorSpace: 'srgb' },
        { id: 'social-square', name: 'Social square', width: 1080, height: 1080, dpi: 72, colorSpace: 'srgb' },
        { id: 'story-9x16', name: 'Story 9:16', width: 1080, height: 1920, dpi: 72, colorSpace: 'srgb' },
        { id: 'photo-4x6', name: 'Photo 4×6 in', width: 1800, height: 1200, dpi: 300, colorSpace: 'srgb' },
        { id: 'photo-5x7', name: 'Photo 5×7 in', width: 2100, height: 1500, dpi: 300, colorSpace: 'adobe-rgb' },
        { id: 'a4-print', name: 'A4 print', width: 2480, height: 3508, dpi: 300, colorSpace: 'adobe-rgb' },
    ];

    const ANCHORS_9 = ['nw', 'n', 'ne', 'w', 'c', 'e', 'sw', 's', 'se'];

    // ── Image Resampling Kernels (Nearest, Bilinear, Bicubic, Lanczos-3) ────
    function sinc(x) {
        if (Math.abs(x) < 1e-7) return 1;
        const px = Math.PI * x;
        return Math.sin(px) / px;
    }

    function lanczosWeight(x, a = 3) {
        const ax = Math.abs(x);
        if (ax >= a) return 0;
        return sinc(x) * sinc(x / a);
    }

    function cubicWeight(x) {
        const ax = Math.abs(x);
        if (ax <= 1) return (1.5 * ax - 2.5) * ax * ax + 1;
        if (ax < 2) return ((-0.5 * ax + 2.5) * ax - 4) * ax + 2;
        return 0;
    }

    function resizeSeparable(pixels, sw, sh, dw, dh, kernelFn, support) {
        const horiz = new Float32Array(dw * sh * 4);
        const scaleX = sw / dw;
        const filterScaleX = Math.max(1, scaleX);
        const radiusX = support * filterScaleX;

        // Precompute horizontal taps per destination column
        for (let dx = 0; dx < dw; dx++) {
            const center = (dx + 0.5) * scaleX - 0.5;
            const left = Math.floor(center - radiusX);
            const right = Math.ceil(center + radiusX);
            const taps = [];
            let wSum = 0;
            for (let sx = left; sx <= right; sx++) {
                const w = kernelFn((center - sx) / filterScaleX);
                if (w !== 0) {
                    taps.push({ idx: clamp(sx, 0, sw - 1), w });
                    wSum += w;
                }
            }
            if (wSum === 0) { taps.push({ idx: clamp(Math.round(center), 0, sw - 1), w: 1 }); wSum = 1; }
            for (let y = 0; y < sh; y++) {
                let r = 0, g = 0, b = 0, a = 0;
                const rowBase = y * sw * 4;
                for (let t = 0; t < taps.length; t++) {
                    const p = rowBase + taps[t].idx * 4;
                    const tw = taps[t].w;
                    r += pixels[p] * tw;
                    g += pixels[p + 1] * tw;
                    b += pixels[p + 2] * tw;
                    a += pixels[p + 3] * tw;
                }
                const outIdx = (y * dw + dx) * 4;
                horiz[outIdx] = r / wSum;
                horiz[outIdx + 1] = g / wSum;
                horiz[outIdx + 2] = b / wSum;
                horiz[outIdx + 3] = a / wSum;
            }
        }

        const dst = new Uint8ClampedArray(dw * dh * 4);
        const scaleY = sh / dh;
        const filterScaleY = Math.max(1, scaleY);
        const radiusY = support * filterScaleY;

        for (let dy = 0; dy < dh; dy++) {
            const center = (dy + 0.5) * scaleY - 0.5;
            const top = Math.floor(center - radiusY);
            const bottom = Math.ceil(center + radiusY);
            const taps = [];
            let wSum = 0;
            for (let sy = top; sy <= bottom; sy++) {
                const w = kernelFn((center - sy) / filterScaleY);
                if (w !== 0) {
                    taps.push({ idx: clamp(sy, 0, sh - 1), w });
                    wSum += w;
                }
            }
            if (wSum === 0) { taps.push({ idx: clamp(Math.round(center), 0, sh - 1), w: 1 }); wSum = 1; }
            for (let dx = 0; dx < dw; dx++) {
                let r = 0, g = 0, b = 0, a = 0;
                for (let t = 0; t < taps.length; t++) {
                    const p = (taps[t].idx * dw + dx) * 4;
                    const tw = taps[t].w;
                    r += horiz[p] * tw;
                    g += horiz[p + 1] * tw;
                    b += horiz[p + 2] * tw;
                    a += horiz[p + 3] * tw;
                }
                const outIdx = (dy * dw + dx) * 4;
                dst[outIdx] = Math.round(clamp(r / wSum, 0, 255));
                dst[outIdx + 1] = Math.round(clamp(g / wSum, 0, 255));
                dst[outIdx + 2] = Math.round(clamp(b / wSum, 0, 255));
                dst[outIdx + 3] = Math.round(clamp(a / wSum, 0, 255));
            }
        }
        return dst;
    }

    function resizePixels(pixels, sw, sh, dw, dh, method = 'lanczos') {
        dw = Math.max(1, Math.round(dw));
        dh = Math.max(1, Math.round(dh));
        if (sw === dw && sh === dh) return new Uint8ClampedArray(pixels);

        if (method === 'nearest') {
            const dst = new Uint8ClampedArray(dw * dh * 4);
            for (let dy = 0; dy < dh; dy++) {
                const sy = Math.min(sh - 1, Math.floor((dy + 0.5) * sh / dh));
                for (let dx = 0; dx < dw; dx++) {
                    const sx = Math.min(sw - 1, Math.floor((dx + 0.5) * sw / dw));
                    const sIdx = (sy * sw + sx) * 4;
                    const dIdx = (dy * dw + dx) * 4;
                    dst[dIdx] = pixels[sIdx];
                    dst[dIdx + 1] = pixels[sIdx + 1];
                    dst[dIdx + 2] = pixels[sIdx + 2];
                    dst[dIdx + 3] = pixels[sIdx + 3];
                }
            }
            return dst;
        }
        if (method === 'bilinear') {
            return resizeSeparable(pixels, sw, sh, dw, dh, x => Math.max(0, 1 - Math.abs(x)), 1);
        }
        if (method === 'bicubic') {
            return resizeSeparable(pixels, sw, sh, dw, dh, cubicWeight, 2);
        }
        // Default: Lanczos-3
        return resizeSeparable(pixels, sw, sh, dw, dh, x => lanczosWeight(x, 3), 3);
    }

    function resizeMaskData(maskData, sw, sh, dw, dh) {
        dw = Math.max(1, Math.round(dw));
        dh = Math.max(1, Math.round(dh));
        if (sw === dw && sh === dh) return new Uint8Array(maskData);
        const out = new Uint8Array(dw * dh);
        for (let dy = 0; dy < dh; dy++) {
            const fy = ((dy + 0.5) * sh) / dh - 0.5;
            const y0 = clamp(Math.floor(fy), 0, sh - 1);
            const y1 = clamp(y0 + 1, 0, sh - 1);
            const ty = clamp(fy - Math.floor(fy), 0, 1);
            for (let dx = 0; dx < dw; dx++) {
                const fx = ((dx + 0.5) * sw) / dw - 0.5;
                const x0 = clamp(Math.floor(fx), 0, sw - 1);
                const x1 = clamp(x0 + 1, 0, sw - 1);
                const tx = clamp(fx - Math.floor(fx), 0, 1);
                const v00 = maskData[y0 * sw + x0], v10 = maskData[y0 * sw + x1];
                const v01 = maskData[y1 * sw + x0], v11 = maskData[y1 * sw + x1];
                const v0 = v00 + (v10 - v00) * tx;
                const v1 = v01 + (v11 - v01) * tx;
                out[dy * dw + dx] = Math.round(v0 + (v1 - v0) * ty);
            }
        }
        return out;
    }

    function rotatePixels90(pixels, w, h, clockwise = true) {
        const nw = h, nh = w;
        const out = new Uint8ClampedArray(nw * nh * 4);
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const nx = clockwise ? h - 1 - y : y;
                const ny = clockwise ? x : w - 1 - x;
                const s = (y * w + x) * 4;
                const d = (ny * nw + nx) * 4;
                out[d] = pixels[s];
                out[d + 1] = pixels[s + 1];
                out[d + 2] = pixels[s + 2];
                out[d + 3] = pixels[s + 3];
            }
        }
        return out;
    }

    function flipPixels(pixels, w, h, horizontal = true) {
        const out = new Uint8ClampedArray(w * h * 4);
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const nx = horizontal ? w - 1 - x : x;
                const ny = horizontal ? y : h - 1 - y;
                const s = (y * w + x) * 4;
                const d = (ny * w + nx) * 4;
                out[d] = pixels[s];
                out[d + 1] = pixels[s + 1];
                out[d + 2] = pixels[s + 2];
                out[d + 3] = pixels[s + 3];
            }
        }
        return out;
    }

    function anchorOffset(oldW, oldH, newW, newH, anchor = 'c') {
        const dw = newW - oldW;
        const dh = newH - oldH;
        const a = ANCHORS_9.includes(anchor) ? anchor : 'c';
        let ox = Math.round(dw / 2);
        let oy = Math.round(dh / 2);
        if (a.includes('w')) ox = 0;
        else if (a.includes('e')) ox = dw;
        if (a.includes('n')) oy = 0;
        else if (a.includes('s')) oy = dh;
        return { ox, oy };
    }

    /** Adjustment and group masks cover the canvas, not a layer: move them when the canvas is cropped or resized. */
    function reframeCanvasMask(layer, ox, oy, newW, newH) {
        const mask = layer.mask;
        if (!mask || (layer.type !== 'adjustment' && layer.type !== 'group')) return;
        const data = new Uint8Array(newW * newH);
        for (let y = Math.max(0, -oy); y < mask.height && y + oy < newH; y++) {
            for (let x = Math.max(0, -ox); x < mask.width && x + ox < newW; x++) {
                data[(y + oy) * newW + x + ox] = mask.data[y * mask.width + x];
            }
        }
        mask.data = data;
        mask.width = newW;
        mask.height = newH;
    }

    // ── EditorDocument Class ────────────────────────────────────────────────
    class EditorDocument {
        constructor(opts = {}) {
            this.width = Math.max(1, Math.round(opts.width || 1));
            this.height = Math.max(1, Math.round(opts.height || 1));
            this.dpi = Math.max(1, Math.round(opts.dpi || 72));
            this.colorSpace = opts.colorSpace || 'srgb';
            this.background = opts.background || 'transparent';
            this.name = opts.name || 'Untitled';
            this.sourcePath = opts.sourcePath || null;

            this.layers = Array.isArray(opts.layers) ? opts.layers.map(l => cloneLayer(l)) : [];
            if (!this.layers.length && opts.createInitialLayer !== false) {
                const fill = new Uint8ClampedArray(this.width * this.height * 4);
                if (this.background && this.background !== 'transparent') {
                    const rgb = this.background === 'white' ? [255, 255, 255]
                        : this.background === 'black' ? [0, 0, 0]
                            : ColorEngine.hexToRgb(this.background);
                    for (let i = 0; i < fill.length; i += 4) {
                        fill[i] = rgb[0]; fill[i + 1] = rgb[1]; fill[i + 2] = rgb[2]; fill[i + 3] = 255;
                    }
                }
                const bg = createRasterLayer({ name: 'Photo', width: this.width, height: this.height, pixels: fill });
                this.layers.push(bg);
            }
            this.activeLayerId = opts.activeLayerId || (this.layers[this.layers.length - 1]?.id ?? null);
            this.editingMask = !!opts.editingMask;
            this.liveAdjustments = { ...defaultAdjustmentParams(), ...(opts.liveAdjustments || {}) };

            // Canvas overlays & view aides
            this.showRulers = !!opts.showRulers;
            this.showGrid = !!opts.showGrid;
            this.gridSize = Math.max(4, Number(opts.gridSize || 32));
            this.snapToGrid = opts.snapToGrid !== false;
            this.snapToGuides = opts.snapToGuides !== false;
            this.guides = Array.isArray(opts.guides) ? opts.guides.map(g => ({ ...g })) : [];

            // Saved selections (Photoshop's alpha channels, each `{ id, name, mask }`) and vector paths
            this.channels = opts.channels || [];
            this.paths = opts.paths || [];
            this.activePathId = opts.activePathId || null;

            // Soft-proofing & Before/After comparison
            this.softProofSpace = opts.softProofSpace || 'srgb';
            this.gamutWarning = !!opts.gamutWarning;
            this.splitCompare = {
                enabled: false,
                mode: 'split', // 'split' | 'hold'
                position: 0.5,
                holding: false,
                ...(opts.splitCompare || {}),
            };
        }

        static fromPixels(pixels, width, height, opts = {}) {
            const base = createRasterLayer({
                name: opts.layerName || 'Photo',
                width,
                height,
                pixels,
            });
            return new EditorDocument({
                ...opts,
                width,
                height,
                layers: [base],
                activeLayerId: base.id,
            });
        }

        /** Independent copy. With `previous` (the last undo snapshot), arrays that did not change are shared with it. */
        clone(previous = null) {
            const before = previous && previous.layers ? new Map(previous.layers.map(l => [l.id, l])) : new Map();
            const copy = new EditorDocument({
                width: this.width,
                height: this.height,
                dpi: this.dpi,
                colorSpace: this.colorSpace,
                background: this.background,
                name: this.name,
                sourcePath: this.sourcePath,
                activeLayerId: this.activeLayerId,
                editingMask: this.editingMask,
                liveAdjustments: cloneParams(this.liveAdjustments, previous?.liveAdjustments),
                showRulers: this.showRulers,
                showGrid: this.showGrid,
                gridSize: this.gridSize,
                snapToGrid: this.snapToGrid,
                snapToGuides: this.snapToGuides,
                guides: this.guides,
                softProofSpace: this.softProofSpace,
                gamutWarning: this.gamutWarning,
                splitCompare: this.splitCompare,
                createInitialLayer: false,
            });
            copy.layers = this.layers.map(l => cloneLayer(l, false, before.get(l.id)));
            const masks = new Map((previous?.channels || []).map(channel => [channel.id, channel.mask]));
            copy.channels = this.channels.map(channel => ({ ...channel, mask: channel.mask.clone(masks.get(channel.id)) }));
            copy.paths = this.paths.map(Paths.clonePath);
            copy.activePathId = this.activePathId;
            return copy;
        }

        // ── Saved selections and paths ──────────────────────────────────────
        saveChannel(name, mask) {
            const same = this.channels.find(channel => channel.name === name);
            if (same) same.mask = mask;
            else this.channels.push({ id: `channel-${crypto.randomUUID()}`, name, mask });
        }

        getActivePath() {
            return this.paths.find(path => path.id === this.activePathId) || null;
        }

        /** Add a path under a free name and make it the active one. */
        addPath(subpaths = [], name = '') {
            let number = this.paths.length;
            do { number++; } while (!name && this.paths.some(path => path.name === `Path ${number}`));
            const path = Paths.createPath(name || `Path ${number}`, subpaths);
            this.paths.push(path);
            this.activePathId = path.id;
            return path;
        }

        /** Scale the saved selections and paths to a canvas size that is about to be set. */
        resizeSaved(w, h) {
            const sx = w / this.width, sy = h / this.height;
            this._changeSaved(mask => mask.replaceWith({
                width: w, height: h, data: resizeMaskData(mask.data, mask.width, mask.height, w, h),
            }), (x, y) => [x * sx, y * sy]);
        }

        /** Saved selections and paths follow what happens to the whole canvas. */
        _changeSaved(changeMask, movePoint) {
            for (const channel of this.channels) changeMask(channel.mask);
            for (const path of this.paths) Paths.mapPath(path, movePoint);
        }

        findLayerEntry(id, list = this.layers, parent = null) {
            for (let i = 0; i < list.length; i++) {
                if (list[i].id === id) return { layer: list[i], list, index: i, parent };
                if (list[i].type === 'group' && Array.isArray(list[i].children)) {
                    const found = this.findLayerEntry(id, list[i].children, list[i]);
                    if (found) return found;
                }
            }
            return null;
        }

        findLayer(id) {
            return this.findLayerEntry(id)?.layer || null;
        }

        getActiveLayer() {
            return this.findLayer(this.activeLayerId) || this.layers[this.layers.length - 1] || null;
        }

        addLayer(layer, aboveActive = true) {
            if (aboveActive && this.activeLayerId) {
                const entry = this.findLayerEntry(this.activeLayerId);
                if (entry) {
                    entry.list.splice(entry.index + 1, 0, layer);
                    this.activeLayerId = layer.id;
                    return layer;
                }
            }
            this.layers.push(layer);
            this.activeLayerId = layer.id;
            return layer;
        }

        removeLayer(id) {
            if (this.layers.length <= 1 && this.layers[0]?.id === id) return false;
            const entry = this.findLayerEntry(id);
            if (!entry) return false;
            entry.list.splice(entry.index, 1);
            if (this.activeLayerId === id) {
                const next = entry.list[Math.max(0, entry.index - 1)] || this.layers[this.layers.length - 1];
                this.activeLayerId = next ? next.id : null;
            }
            return true;
        }

        duplicateLayer(id = this.activeLayerId) {
            const entry = this.findLayerEntry(id);
            if (!entry) return null;
            const copy = cloneLayer(entry.layer, true);
            copy.name = `${entry.layer.name} copy`;
            entry.list.splice(entry.index + 1, 0, copy);
            this.activeLayerId = copy.id;
            return copy;
        }

        reorderLayer(id, toIndex) {
            const entry = this.findLayerEntry(id);
            if (!entry) return false;
            const clamped = clamp(toIndex, 0, entry.list.length - 1);
            if (clamped === entry.index) return false;
            const [item] = entry.list.splice(entry.index, 1);
            entry.list.splice(clamped, 0, item);
            return true;
        }

        /** Whether a layer can go `where` ('above', 'below' or, for a group, 'into') another one. */
        canPlace(id, targetId, where) {
            const entry = this.findLayerEntry(id), target = this.findLayer(targetId);
            if (!entry || !target || id === targetId || (where === 'into' && target.type !== 'group')) return false;
            return !(entry.layer.children && this.findLayerEntry(targetId, entry.layer.children)); // not into itself
        }

        placeLayer(id, targetId, where) {
            if (!this.canPlace(id, targetId, where)) return false;
            const { layer, list, index } = this.findLayerEntry(id);
            list.splice(index, 1);
            const target = this.findLayerEntry(targetId);
            if (where === 'into') target.layer.children.push(layer);
            else target.list.splice(target.index + (where === 'above' ? 1 : 0), 0, layer);
            return true;
        }

        /** Put a layer in a new group of its own. */
        groupLayer(id = this.activeLayerId, name = 'Group') {
            const entry = this.findLayerEntry(id);
            if (!entry) return null;
            const group = Layers.createGroupLayer({ name, blendMode: Layers.PASS_THROUGH });
            group.children = [entry.layer];
            entry.list[entry.index] = group;
            this.activeLayerId = group.id;
            return group;
        }

        ungroup(id = this.activeLayerId) {
            const entry = this.findLayerEntry(id);
            if (entry?.layer.type !== 'group') return false;
            const { children } = entry.layer;
            if (!children.length && this.layers.length === 1) return false;
            entry.list.splice(entry.index, 1, ...children);
            this.activeLayerId = (children[children.length - 1] || entry.list[entry.index - 1] || entry.list[0] || this.layers[this.layers.length - 1]).id;
            return true;
        }

        /** Make one layer of pixels of a group. */
        mergeGroup(id = this.activeLayerId, applyAdjustmentsFn = null) {
            const entry = this.findLayerEntry(id);
            if (entry?.layer.type !== 'group') return null;
            const { layer } = entry;
            const pixels = compositeStack(layer.children, this.width, this.height, applyAdjustmentsFn, null);
            entry.list[entry.index] = createRasterLayer({ ...layer, width: this.width, height: this.height, pixels });
            return entry.list[entry.index];
        }

        /** One layer of everything that shows; hidden layers stay as they are. */
        mergeVisible(applyAdjustmentsFn = null) {
            const at = this.layers.findIndex(layer => layer.visible !== false);
            if (at < 0) return null;
            const pixels = compositeStack(this.layers, this.width, this.height, applyAdjustmentsFn, null);
            const merged = createRasterLayer({ name: this.layers[at].name, width: this.width, height: this.height, pixels });
            this.layers = this.layers.flatMap((layer, i) => (i === at ? [merged] : layer.visible === false ? [layer] : []));
            this.activeLayerId = merged.id;
            return merged;
        }

        rasterizeLayerById(id = this.activeLayerId) {
            const entry = this.findLayerEntry(id);
            if (!entry) return null;
            const ras = rasterizeLayer(entry.layer);
            entry.list[entry.index] = ras;
            return ras;
        }

        mergeDown(id = this.activeLayerId, applyAdjustmentsFn = null) {
            const entry = this.findLayerEntry(id);
            if (!entry || entry.index <= 0) return null;
            const upper = entry.layer;
            const lower = entry.list[entry.index - 1];
            if (upper.locked || lower.locked) return null;
            const mergedPixels = compositeStack([lower, upper], this.width, this.height, applyAdjustmentsFn, null);
            const merged = createRasterLayer({
                id: lower.id,
                name: lower.name,
                visible: true,
                opacity: 1,
                blendMode: 'normal',
                x: 0,
                y: 0,
                width: this.width,
                height: this.height,
                pixels: mergedPixels,
            });
            entry.list.splice(entry.index - 1, 2, merged);
            this.activeLayerId = merged.id;
            return merged;
        }

        flatten(applyAdjustmentsFn = null) {
            let pixels = compositeStack(this.layers, this.width, this.height, applyAdjustmentsFn, this.background);
            if (applyAdjustmentsFn && !Layers.isNeutralAdjustments(this.liveAdjustments)) {
                pixels = applyAdjustmentsFn(pixels, this.width, this.height, this.liveAdjustments);
                this.liveAdjustments = defaultAdjustmentParams();
            }
            const flat = createRasterLayer({
                name: 'Photo',
                width: this.width,
                height: this.height,
                pixels,
            });
            this.layers = [flat];
            this.activeLayerId = flat.id;
            this.editingMask = false;
            return flat;
        }

        composite(applyAdjustmentsFn = null, opts = {}) {
            const rawComposite = compositeStack(
                this.layers,
                this.width,
                this.height,
                opts.beforeOnly ? null : applyAdjustmentsFn,
                this.background
            );
            if (opts.beforeOnly || opts.skipLive) return rawComposite;
            if (applyAdjustmentsFn && !Layers.isNeutralAdjustments(this.liveAdjustments)) {
                return applyAdjustmentsFn(rawComposite, this.width, this.height, this.liveAdjustments);
            }
            return rawComposite;
        }

        // ── Image & Canvas Resizing / Transforms ────────────────────────────
        resizeImage(newW, newH, method = 'lanczos') {
            newW = Math.max(1, Math.round(newW));
            newH = Math.max(1, Math.round(newH));
            const sx = newW / this.width;
            const sy = newH / this.height;
            const scaleLayerList = list => {
                for (const layer of list) {
                    if (layer.styles) layer.styles = scaled(layer.styles, (sx + sy) / 2);
                    if (layer.type === 'group' && layer.children) {
                        scaleLayerList(layer.children);
                    } else if (layer.type === 'text') {
                        layer.x = Math.round((layer.x || 0) * sx);
                        layer.y = Math.round((layer.y || 0) * sy);
                        layer.width = Math.max(1, Math.round(layer.width * sx));
                        layer.height = Math.max(1, Math.round(layer.height * sy));
                        layer.textMeta.fontSize = Math.max(6, Math.round(layer.textMeta.fontSize * ((sx + sy) * 0.5)));
                        layer.textMeta.tx *= sx;
                        layer.textMeta.ty *= sy;
                        rasterizeTextLayerInPlace(layer);
                    } else if (layer.type === 'shape') {
                        layer.x = Math.round((layer.x || 0) * sx);
                        layer.y = Math.round((layer.y || 0) * sy);
                        layer.width = Math.max(1, Math.round(layer.width * sx));
                        layer.height = Math.max(1, Math.round(layer.height * sy));
                        layer.shapeMeta.x1 *= sx;
                        layer.shapeMeta.y1 *= sy;
                        layer.shapeMeta.x2 *= sx;
                        layer.shapeMeta.y2 *= sy;
                        layer.shapeMeta.strokeWidth = Math.max(1, layer.shapeMeta.strokeWidth * ((sx + sy) * 0.5));
                        rasterizeShapeLayerInPlace(layer);
                    } else if (layer.pixels) {
                        const lw = Math.max(1, Math.round(layer.width * sx));
                        const lh = Math.max(1, Math.round(layer.height * sy));
                        layer.pixels = resizePixels(layer.pixels, layer.width, layer.height, lw, lh, method);
                        layer.x = Math.round((layer.x || 0) * sx);
                        layer.y = Math.round((layer.y || 0) * sy);
                        layer.width = lw;
                        layer.height = lh;
                    }
                    if (layer.mask) {
                        const mw = layer.width || newW;
                        const mh = layer.height || newH;
                        layer.mask.data = resizeMaskData(layer.mask.data, layer.mask.width, layer.mask.height, mw, mh);
                        layer.mask.width = mw;
                        layer.mask.height = mh;
                    }
                }
            };
            scaleLayerList(this.layers);
            this.resizeSaved(newW, newH);
            this.width = newW;
            this.height = newH;
            return this;
        }

        resizeCanvas(newW, newH, anchor = 'c', fill = null) {
            newW = Math.max(1, Math.round(newW));
            newH = Math.max(1, Math.round(newH));
            const { ox, oy } = anchorOffset(this.width, this.height, newW, newH, anchor);
            const shiftLayers = list => {
                for (const layer of list) {
                    if (layer.type === 'group' && layer.children) shiftLayers(layer.children);
                    else if (layer.type !== 'adjustment') {
                        layer.x = (layer.x || 0) + ox;
                        layer.y = (layer.y || 0) + oy;
                    }
                    reframeCanvasMask(layer, ox, oy, newW, newH);
                }
            };
            shiftLayers(this.layers);
            this._changeSaved(mask => mask.reframe(-ox, -oy, newW, newH), (x, y) => [x + ox, y + oy]);
            if (fill !== null && fill !== undefined) this.background = fill;
            this.width = newW;
            this.height = newH;
            return this;
        }

        crop(x, y, w, h) {
            x = Math.round(x);
            y = Math.round(y);
            w = Math.max(1, Math.round(w));
            h = Math.max(1, Math.round(h));
            const shiftLayers = list => {
                for (const layer of list) {
                    if (layer.type === 'group' && layer.children) shiftLayers(layer.children);
                    else if (layer.type !== 'adjustment') {
                        layer.x = (layer.x || 0) - x;
                        layer.y = (layer.y || 0) - y;
                    }
                    reframeCanvasMask(layer, -x, -y, w, h);
                }
            };
            shiftLayers(this.layers);
            this._changeSaved(mask => mask.reframe(x, y, w, h), (px, py) => [px - x, py - y]);
            this.width = w;
            this.height = h;
            return this;
        }

        trimTransparent(applyAdjustmentsFn = null) {
            const comp = this.composite(applyAdjustmentsFn);
            let minX = this.width, minY = this.height, maxX = -1, maxY = -1;
            for (let y = 0; y < this.height; y++) {
                for (let x = 0; x < this.width; x++) {
                    if (comp[(y * this.width + x) * 4 + 3] > 0) {
                        if (x < minX) minX = x;
                        if (y < minY) minY = y;
                        if (x > maxX) maxX = x;
                        if (y > maxY) maxY = y;
                    }
                }
            }
            if (maxX < minX || maxY < minY) return false;
            const nw = maxX - minX + 1;
            const nh = maxY - minY + 1;
            if (nw === this.width && nh === this.height && minX === 0 && minY === 0) return false;
            this.crop(minX, minY, nw, nh);
            return true;
        }

        rotate90(clockwise = true) {
            const oldW = this.width, oldH = this.height;
            const rotList = list => {
                for (const layer of list) {
                    if (layer.type === 'group' && layer.children) {
                        rotList(layer.children);
                        continue;
                    }
                    if (layer.pixels) {
                        if (layer.type === 'text' || layer.type === 'shape') {
                            const ras = rasterizeLayer(layer);
                            Object.assign(layer, ras);
                        }
                        layer.pixels = rotatePixels90(layer.pixels, layer.width, layer.height, clockwise);
                        const lx = layer.x || 0, ly = layer.y || 0, lw = layer.width, lh = layer.height;
                        layer.x = clockwise ? oldH - (ly + lh) : ly;
                        layer.y = clockwise ? lx : oldW - (lx + lw);
                        layer.width = lh;
                        layer.height = lw;
                    }
                    if (layer.mask) {
                        const mw = layer.mask.width, mh = layer.mask.height;
                        const out = new Uint8Array(mw * mh);
                        for (let y = 0; y < mh; y++) {
                            for (let x = 0; x < mw; x++) {
                                const nx = clockwise ? mh - 1 - y : y;
                                const ny = clockwise ? x : mw - 1 - x;
                                out[ny * mh + nx] = layer.mask.data[y * mw + x];
                            }
                        }
                        layer.mask.data = out;
                        layer.mask.width = mh;
                        layer.mask.height = mw;
                    }
                }
            };
            rotList(this.layers);
            this._changeSaved(mask => mask.rotate90(clockwise), (x, y) => (clockwise ? [oldH - y, x] : [y, oldW - x]));
            this.width = oldH;
            this.height = oldW;
            return this;
        }

        flip(horizontal = true) {
            const docW = this.width, docH = this.height;
            const flipList = list => {
                for (const layer of list) {
                    if (layer.type === 'group' && layer.children) {
                        flipList(layer.children);
                        continue;
                    }
                    if (layer.pixels) {
                        if (layer.type === 'text' || layer.type === 'shape') {
                            const ras = rasterizeLayer(layer);
                            Object.assign(layer, ras);
                        }
                        layer.pixels = flipPixels(layer.pixels, layer.width, layer.height, horizontal);
                        if (horizontal) layer.x = docW - ((layer.x || 0) + layer.width);
                        else layer.y = docH - ((layer.y || 0) + layer.height);
                    }
                    if (layer.mask) {
                        const mw = layer.mask.width, mh = layer.mask.height;
                        const out = new Uint8Array(mw * mh);
                        for (let y = 0; y < mh; y++) {
                            for (let x = 0; x < mw; x++) {
                                const nx = horizontal ? mw - 1 - x : x;
                                const ny = horizontal ? y : mh - 1 - y;
                                out[ny * mw + nx] = layer.mask.data[y * mw + x];
                            }
                        }
                        layer.mask.data = out;
                    }
                }
            };
            flipList(this.layers);
            this._changeSaved(mask => mask.flip(horizontal), (x, y) => (horizontal ? [docW - x, y] : [x, docH - y]));
            return this;
        }

        // ── Color Profile Assign & Convert ──────────────────────────────────
        assignColorProfile(spaceId) {
            if (ColorEngine.COLOR_SPACES[spaceId]) this.colorSpace = spaceId;
            return this;
        }

        convertColorProfile(targetSpaceId) {
            if (!ColorEngine.COLOR_SPACES[targetSpaceId] || targetSpaceId === this.colorSpace) return this;
            const fromSpace = this.colorSpace;
            const convList = list => {
                for (const layer of list) {
                    if (layer.type === 'group' && layer.children) convList(layer.children);
                    else if (layer.pixels) {
                        layer.pixels = convertBufferColorSpace(layer.pixels, fromSpace, targetSpaceId);
                    }
                }
            };
            convList(this.layers);
            this.colorSpace = targetSpaceId;
            return this;
        }

        // ── Snap Helper (Grid, Guides, Canvas Edges) ────────────────────────
        snapPoint(x, y, threshold = 6) {
            let sx = x, sy = y;
            if (this.snapToGuides) {
                const vTargets = [0, this.width / 2, this.width, ...this.guides.filter(g => g.axis === 'v').map(g => g.pos)];
                const hTargets = [0, this.height / 2, this.height, ...this.guides.filter(g => g.axis === 'h').map(g => g.pos)];
                for (const vx of vTargets) if (Math.abs(sx - vx) <= threshold) { sx = vx; break; }
                for (const hy of hTargets) if (Math.abs(sy - hy) <= threshold) { sy = hy; break; }
            }
            if (this.snapToGrid && this.showGrid && this.gridSize > 1) {
                const gx = Math.round(x / this.gridSize) * this.gridSize;
                const gy = Math.round(y / this.gridSize) * this.gridSize;
                if (sx === x && Math.abs(x - gx) <= threshold) sx = gx;
                if (sy === y && Math.abs(y - gy) <= threshold) sy = gy;
            }
            return { x: sx, y: sy };
        }

        // ── Format Bridge Serialization (.vpdoc / .psd / .ora / .xcf / .kra) ─
        toFormatDocument(applyAdjustmentsFn = null) {
            const encodeLayer = layer => {
                const out = {
                    id: layer.id,
                    name: layer.name,
                    type: layer.type,
                    visible: layer.visible !== false,
                    opacity: layer.opacity ?? 1,
                    blendMode: layer.blendMode || 'normal',
                    locked: !!layer.locked,
                    clipToBelow: !!layer.clipToBelow,
                    clipping: !!layer.clipToBelow,
                    x: layer.x || 0,
                    y: layer.y || 0,
                    left: layer.x || 0,
                    top: layer.y || 0,
                    width: layer.width || this.width,
                    height: layer.height || this.height,
                };
                if (layer.pixels) {
                    out.rgbaBuffer = new Uint8Array(layer.pixels.buffer, layer.pixels.byteOffset, layer.pixels.byteLength);
                    out.pixels = out.rgbaBuffer;
                }
                if (layer.params) out.params = layer.params;
                if (layer.textMeta) out.textMeta = layer.textMeta;
                if (layer.shapeMeta) out.shapeMeta = layer.shapeMeta;
                if (layer.styles) out.styles = layer.styles;
                if (layer.type === 'group') out.opened = layer.expanded !== false;
                if (layer.mask) {
                    // No file format knows an inverted mask, so it is written as it looks
                    const data = layer.mask.inverted ? layer.mask.data.map(v => 255 - v) : new Uint8Array(layer.mask.data);
                    out.mask = {
                        x: layer.x || 0,
                        y: layer.y || 0,
                        width: layer.mask.width,
                        height: layer.mask.height,
                        enabled: layer.mask.enabled !== false,
                        data,
                        rgbaBuffer: data,
                    };
                }
                if (layer.children) out.children = layer.children.map(encodeLayer);
                return out;
            };
            const composite = this.composite(applyAdjustmentsFn);
            const compBytes = new Uint8Array(composite.buffer, composite.byteOffset, composite.byteLength);
            return {
                version: 1,
                name: this.name,
                width: this.width,
                height: this.height,
                dpi: this.dpi,
                colorSpace: this.colorSpace,
                background: this.background,
                liveAdjustments: this.liveAdjustments,
                activeLayerId: this.activeLayerId,
                layers: this.layers.map(encodeLayer),
                channels: this.channels.map(({ id, name, mask }) => ({
                    id, name, width: mask.width, height: mask.height, data: new Uint8Array(mask.data),
                })),
                paths: this.paths.map(Paths.clonePath),
                compositePixels: compBytes,
                rgbaBuffer: compBytes,
            };
        }

        static fromFormatDocument(raw) {
            if (!raw || typeof raw !== 'object') throw new Error('Invalid project document');
            const docW = Math.max(1, Math.round(raw.width || 1));
            const docH = Math.max(1, Math.round(raw.height || 1));
            const normSpace = s => {
                const low = String(s || 'srgb').toLowerCase();
                if (low.includes('p3')) return 'display-p3';
                if (low.includes('adobe')) return 'adobe-rgb';
                if (low.includes('prophoto') || low.includes('romm')) return 'prophoto-rgb';
                return 'srgb';
            };
            const decodeLayer = l => {
                reserveLayerId(l.id);
                const type = l.type || (l.children ? 'group' : l.textMeta || l.text ? 'text' : 'raster');
                const x = Math.round(l.x ?? l.left ?? l.offsetX ?? 0);
                const y = Math.round(l.y ?? l.top ?? l.offsetY ?? 0);
                const w = Math.max(1, Math.round(l.width || docW));
                const h = Math.max(1, Math.round(l.height || docH));
                const rawPixels = l.rgbaBuffer || l.pixels || l.data || l.rgba || l.imageData?.data || null;
                let mask = null;
                if (l.mask && (l.mask.data || l.mask.pixels || l.mask.rgbaBuffer)) {
                    const srcMask = l.mask.data || l.mask.pixels || l.mask.rgbaBuffer;
                    // Support 1-channel alpha OR 4-channel RGBA masks from PSD/ORA importers
                    const mw = l.mask.width || w;
                    const mh = l.mask.height || h;
                    let mData;
                    if (srcMask.length === mw * mh * 4) {
                        mData = new Uint8Array(mw * mh);
                        for (let i = 0; i < mw * mh; i++) mData[i] = srcMask[i * 4];
                    } else {
                        mData = new Uint8Array(srcMask);
                    }
                    // A file may give the mask a place and size of its own; here it lies on its layer, or on the canvas
                    const box = l.children || type === 'adjustment' ? { x: 0, y: 0, width: docW, height: docH } : { x, y, width: w, height: h };
                    const dx = (l.mask.x ?? box.x) - box.x, dy = (l.mask.y ?? box.y) - box.y;
                    if (dx || dy || mw !== box.width || mh !== box.height) {
                        const fitted = new Uint8Array(box.width * box.height).fill(l.mask.defaultColor ?? 255);
                        for (let my = Math.max(0, -dy); my < mh && my + dy < box.height; my++) {
                            for (let mx = Math.max(0, -dx); mx < mw && mx + dx < box.width; mx++) {
                                fitted[(my + dy) * box.width + mx + dx] = mData[my * mw + mx];
                            }
                        }
                        mData = fitted;
                    }
                    mask = {
                        width: box.width, height: box.height, data: mData, enabled: l.mask.enabled !== false,
                        inverted: !!(l.mask.inverted || l.mask.invert),
                    };
                }
                const common = {
                    id: l.id,
                    name: l.name || 'Layer',
                    visible: l.visible !== false && !l.hidden,
                    opacity: typeof l.opacity === 'number' ? (l.opacity > 1 ? l.opacity / 255 : l.opacity) : 1,
                    blendMode: l.blendMode || 'normal',
                    locked: !!l.locked,
                    clipToBelow: !!(l.clipToBelow || l.clipping),
                    styles: l.styles,
                    expanded: l.opened,
                    x,
                    y,
                    width: w,
                    height: h,
                    mask,
                };
                if (type === 'group') {
                    return createGroupLayer({ ...common, children: (l.children || []).map(decodeLayer) });
                }
                if (type === 'adjustment') {
                    return createAdjustmentLayer({ ...common, params: l.params || l.adjustments || {} });
                }
                if (type === 'text') {
                    return createTextLayer({
                        ...common,
                        textMeta: l.textMeta || (typeof l.text === 'object' ? l.text : { text: String(l.text || 'Text') }),
                        pixels: rawPixels ? new Uint8ClampedArray(rawPixels) : null,
                    });
                }
                if (type === 'shape') {
                    return createShapeLayer({
                        ...common,
                        shapeMeta: l.shapeMeta || {},
                        pixels: rawPixels ? new Uint8ClampedArray(rawPixels) : null,
                    });
                }
                return createRasterLayer({
                    ...common,
                    pixels: rawPixels ? new Uint8ClampedArray(rawPixels) : new Uint8ClampedArray(w * h * 4),
                });
            };

            const flatRaw = raw.rgbaBuffer || raw.pixels || raw.data || raw.compositePixels;
            const layers = Array.isArray(raw.layers) && raw.layers.length
                ? raw.layers.map(decodeLayer)
                : flatRaw
                    ? [createRasterLayer({
                        name: raw.name || 'Photo',
                        width: docW,
                        height: docH,
                        pixels: new Uint8ClampedArray(flatRaw),
                    })]
                    : [];

            return new EditorDocument({
                name: raw.name || raw.metadata?.documentName || 'Untitled',
                width: docW,
                height: docH,
                dpi: raw.dpi || raw.resolution || 72,
                colorSpace: normSpace(raw.colorSpace || raw.colorProfile?.space),
                background: raw.background || 'transparent',
                liveAdjustments: raw.liveAdjustments || {},
                activeLayerId: raw.activeLayerId,
                layers,
                channels: (raw.channels || []).filter(({ width, height, data }) => width === docW && height === docH && data?.length === docW * docH)
                    .map(({ id, name, data }) => ({ id, name, mask: new SelectionMask(docW, docH, new Uint8Array(data)) })),
                paths: (raw.paths || []).map(Paths.clonePath),
                activePathId: raw.paths?.at(-1)?.id,
            });
        }
    }

    return {
        NEW_CANVAS_PRESETS,
        ANCHORS_9,
        resizePixels,
        resizeMaskData,
        rotatePixels90,
        flipPixels,
        anchorOffset,
        EditorDocument,
    };
});
