'use strict';

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        const ColorEngine = require('./color-engine');
        const Layers = require('./layers');
        module.exports = factory(ColorEngine, Layers);
    } else {
        root.VaultEditor = root.VaultEditor || {};
        root.VaultEditor.Selection = factory(root.VaultEditor.ColorEngine, root.VaultEditor.Layers);
    }
})(typeof window !== 'undefined' ? window : globalThis, function (ColorEngine, Layers) {
    const { clamp, clamp01 } = ColorEngine;
    const { createRasterLayer, createLayerMask } = Layers;

    const BOOLEAN_MODES = ['replace', 'add', 'subtract', 'intersect'];

    /** Bounding box `[x0, y0, x1, y1)` of the non-zero values, grown by `pad` and clipped to the canvas. */
    function paddedBounds(src, w, h, pad) {
        let minX = w, minY = -1, maxX = -1, maxY = -1;
        for (let y = 0; y < h; y++) {
            const row = y * w;
            let first = 0;
            while (first < w && src[row + first] === 0) first++;
            if (first === w) continue;
            let last = w - 1;
            while (src[row + last] === 0) last--;
            if (minY < 0) minY = y;
            maxY = y;
            if (first < minX) minX = first;
            if (last > maxX) maxX = last;
        }
        if (maxY < 0) return null;
        return {
            x0: Math.max(0, minX - pad), y0: Math.max(0, minY - pad),
            x1: Math.min(w, maxX + 1 + pad), y1: Math.min(h, maxY + 1 + pad),
        };
    }

    /** Run `fn(region, rw, rh)` on the part of the mask that can change, and write its result back. */
    function processRegion(src, w, h, pad, fn) {
        const out = new Uint8Array(w * h);
        const box = paddedBounds(src, w, h, pad);
        if (!box) return out;
        const rw = box.x1 - box.x0, rh = box.y1 - box.y0;
        const region = new Uint8Array(rw * rh);
        for (let y = 0; y < rh; y++) {
            const from = (box.y0 + y) * w + box.x0;
            region.set(src.subarray(from, from + rw), y * rw);
        }
        const result = fn(region, rw, rh);
        for (let y = 0; y < rh; y++) out.set(result.subarray(y * rw, (y + 1) * rw), (box.y0 + y) * w + box.x0);
        return out;
    }

    function boxBlurRows(src, dst, w, h, r) {
        const inv = 1 / (2 * r + 1);
        for (let y = 0; y < h; y++) {
            const row = y * w;
            let sum = 0;
            for (let k = -r; k <= r; k++) sum += src[row + clamp(k, 0, w - 1)];
            for (let x = 0; x < w; x++) {
                dst[row + x] = sum * inv;
                sum += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
            }
        }
    }

    function boxBlurColumns(src, dst, w, h, r) {
        const inv = 1 / (2 * r + 1);
        const sums = new Float64Array(w);
        for (let k = -r; k <= r; k++) {
            const row = clamp(k, 0, h - 1) * w;
            for (let x = 0; x < w; x++) sums[x] += src[row + x];
        }
        for (let y = 0; y < h; y++) {
            const row = y * w;
            const enter = Math.min(h - 1, y + r + 1) * w;
            const leave = Math.max(0, y - r) * w;
            for (let x = 0; x < w; x++) {
                dst[row + x] = sums[x] * inv;
                sums[x] += src[enter + x] - src[leave + x];
            }
        }
    }

    function gaussianSmall(src, w, h, sigma) {
        const radius = Math.max(1, Math.ceil(sigma * 3));
        const kernel = new Float32Array(radius * 2 + 1);
        let sum = 0;
        for (let k = -radius; k <= radius; k++) {
            kernel[k + radius] = Math.exp(-(k * k) / (2 * sigma * sigma));
            sum += kernel[k + radius];
        }
        for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;
        const tmp = new Float32Array(w * h);
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                let acc = 0;
                for (let k = -radius; k <= radius; k++) acc += src[y * w + clamp(x + k, 0, w - 1)] * kernel[k + radius];
                tmp[y * w + x] = acc;
            }
        }
        const out = new Float32Array(w * h);
        for (let y = 0; y < h; y++) {
            for (let k = -radius; k <= radius; k++) {
                const from = clamp(y + k, 0, h - 1) * w;
                const weight = kernel[k + radius];
                for (let x = 0; x < w; x++) out[y * w + x] += tmp[from + x] * weight;
            }
        }
        return out;
    }

    /**
     * Gaussian blur of a mask. Small sigmas use the kernel itself; larger ones three box blurs, whose cost
     * does not depend on the radius. A selection that touches the canvas edge stays solid there.
     */
    function blurAlpha1D(src, w, h, sigma) {
        if (!(sigma > 0.05)) return new Uint8Array(src);
        return processRegion(src, w, h, Math.ceil(sigma * 3) + 3, (region, rw, rh) => {
            let result;
            if (sigma < 2) {
                result = gaussianSmall(region, rw, rh, sigma);
            } else {
                // Box widths whose combined variance is sigma² (Kovesi, "Fast Almost-Gaussian Filtering")
                const ideal = Math.sqrt((12 * sigma * sigma) / 3 + 1);
                let low = Math.floor(ideal);
                if (low % 2 === 0) low--;
                const lowCount = Math.round((12 * sigma * sigma - 3 * low * low - 12 * low - 9) / (-4 * low - 4));
                let a = Float32Array.from(region);
                let b = new Float32Array(rw * rh);
                for (let pass = 0; pass < 3; pass++) {
                    const r = ((pass < lowCount ? low : low + 2) - 1) / 2;
                    boxBlurRows(a, b, rw, rh, r);
                    boxBlurColumns(b, a, rw, rh, r);
                }
                result = a;
            }
            const out = new Uint8Array(rw * rh);
            for (let i = 0; i < out.length; i++) out[i] = Math.round(result[i]);
            return out;
        });
    }

    /** Running max (or min) over `2r + 1` values of one line, in constant time per value (van Herk). */
    function morphLine(data, start, stride, len, r, dilate, outside, buf, fwd, back) {
        const size = 2 * r + 1;
        const n = len + 2 * r;
        for (let i = 0; i < r; i++) { buf[i] = outside; buf[n - 1 - i] = outside; }
        for (let i = 0; i < len; i++) buf[i + r] = data[start + i * stride];
        for (let i = 0; i < n; i++) {
            const v = buf[i];
            fwd[i] = i % size === 0 ? v : dilate ? Math.max(fwd[i - 1], v) : Math.min(fwd[i - 1], v);
        }
        for (let i = n - 1; i >= 0; i--) {
            const v = buf[i];
            back[i] = i === n - 1 || (i + 1) % size === 0 ? v : dilate ? Math.max(back[i + 1], v) : Math.min(back[i + 1], v);
        }
        for (let i = 0; i < len; i++) {
            data[start + i * stride] = dilate ? Math.max(back[i], fwd[i + 2 * r]) : Math.min(back[i], fwd[i + 2 * r]);
        }
    }

    /**
     * Grow or shrink a mask by `radius` px with an octagon, keeping soft edges. When shrinking, what lies
     * outside the canvas counts as selected unless `outsideSelected` is false.
     */
    function morphAlpha(src, w, h, radius, dilate = true, outsideSelected = true) {
        const r = Math.max(0, Math.round(radius));
        if (r === 0) return new Uint8Array(src);
        return processRegion(src, w, h, r + 1, (data, rw, rh) => {
            // An octagon is a square plus two diagonal strokes; the square must be at least 1 px or it leaves holes
            const diagonal = Math.max(0, Math.min(Math.round(r * (1 - Math.SQRT1_2)), Math.floor((r - 1) / 2)));
            const straight = r - 2 * diagonal;
            const outside = dilate ? 0 : outsideSelected ? 255 : 0;
            const longest = Math.max(rw, rh) + 2 * r;
            const buf = new Uint8Array(longest), fwd = new Uint8Array(longest), back = new Uint8Array(longest);
            const line = (start, stride, len, reach) => morphLine(data, start, stride, len, reach, dilate, outside, buf, fwd, back);
            for (let y = 0; y < rh; y++) line(y * rw, 1, rw, straight);
            for (let x = 0; x < rw; x++) line(x, rw, rh, straight);
            if (diagonal > 0) {
                // One direction at a time: a pixel must not be reached by both before the first pass is over
                for (let x = 0; x < rw; x++) line(x, rw + 1, Math.min(rw - x, rh), diagonal);
                for (let y = 1; y < rh; y++) line(y * rw, rw + 1, Math.min(rw, rh - y), diagonal);
                for (let x = 0; x < rw; x++) line(x, rw - 1, Math.min(x + 1, rh), diagonal);
                for (let y = 1; y < rh; y++) line(y * rw + rw - 1, rw - 1, Math.min(rw, rh - y), diagonal);
            }
            return data;
        });
    }

    function combineMaskArrays(existing, incoming, mode = 'replace') {
        const n = existing.length;
        const out = new Uint8Array(n);
        if (mode === 'add') {
            for (let i = 0; i < n; i++) {
                const a = existing[i], b = incoming[i] || 0;
                out[i] = Math.round(255 - ((255 - a) * (255 - b)) / 255);
            }
        } else if (mode === 'subtract') {
            for (let i = 0; i < n; i++) {
                const a = existing[i], b = incoming[i] || 0;
                out[i] = Math.round((a * (255 - b)) / 255);
            }
        } else if (mode === 'intersect') {
            for (let i = 0; i < n; i++) {
                const a = existing[i], b = incoming[i] || 0;
                out[i] = Math.round((a * b) / 255);
            }
        } else {
            out.set(incoming.subarray(0, n));
        }
        return out;
    }

    let revisions = 0;
    const STRIPE = 8;
    let stripeTile = null;
    function stripePattern(ctx) {
        if (!stripeTile) {
            stripeTile = document.createElement('canvas');
            stripeTile.width = stripeTile.height = STRIPE;
            const tile = stripeTile.getContext('2d');
            tile.fillStyle = '#111318';
            for (let y = 0; y < STRIPE; y++) {
                for (let x = 0; x < STRIPE; x++) if ((x + y) % STRIPE < STRIPE / 2) tile.fillRect(x, y, 1, 1);
            }
        }
        return ctx.createPattern(stripeTile, 'repeat');
    }

    class SelectionMask {
        constructor(width = 1, height = 1, initialData = null) {
            this.width = Math.max(1, Math.round(width));
            this.height = Math.max(1, Math.round(height));
            this.data = initialData
                ? new Uint8Array(initialData)
                : new Uint8Array(this.width * this.height);
            this._invalidate();
        }

        _invalidate() {
            this.revision = ++revisions;   // tells views built from this mask that they are out of date
            this._activeCache = null;
            this._segmentsCache = null;
        }

        /** Independent copy; an unchanged mask is shared with `previous`, the last undo snapshot. */
        clone(previous = null) {
            const copy = new SelectionMask(1, 1);
            copy.width = this.width;
            copy.height = this.height;
            copy.data = Layers.copyOrShare(this.data, previous?.data);
            copy._invalidate();
            return copy;
        }

        /** Take over the content of another selection, copying it. */
        replaceWith(other) {
            this.width = other.width;
            this.height = other.height;
            this.data = new Uint8Array(other.data);
            this._invalidate();
        }

        resize(newWidth, newHeight) {
            const nw = Math.max(1, Math.round(newWidth));
            const nh = Math.max(1, Math.round(newHeight));
            if (nw === this.width && nh === this.height) return;
            if (!this.hasSelection()) {
                this.width = nw;
                this.height = nh;
                this.data = new Uint8Array(nw * nh);
                this._invalidate();
                return;
            }
            const next = new Uint8Array(nw * nh);
            for (let dy = 0; dy < nh; dy++) {
                const sy = Math.min(this.height - 1, Math.floor(((dy + 0.5) * this.height) / nh));
                for (let dx = 0; dx < nw; dx++) {
                    const sx = Math.min(this.width - 1, Math.floor(((dx + 0.5) * this.width) / nw));
                    next[dy * nw + dx] = this.data[sy * this.width + sx];
                }
            }
            this.width = nw;
            this.height = nh;
            this.data = next;
            this._invalidate();
        }

        hasSelection() {
            if (this._activeCache !== null) return this._activeCache;
            for (let i = 0; i < this.data.length; i++) {
                if (this.data[i] > 0) {
                    this._activeCache = true;
                    return true;
                }
            }
            this._activeCache = false;
            return false;
        }

        selectedCount(threshold = 1) {
            let count = 0;
            for (let i = 0; i < this.data.length; i++) {
                if (this.data[i] >= threshold) count++;
            }
            return count;
        }

        alphaAt(x, y) {
            if (!this.hasSelection()) return 1;
            const ix = Math.floor(x);
            const iy = Math.floor(y);
            if (ix < 0 || iy < 0 || ix >= this.width || iy >= this.height) return 0;
            return this.data[iy * this.width + ix] / 255;
        }

        bounds(threshold = 1) {
            let minX = this.width, minY = this.height, maxX = -1, maxY = -1;
            for (let y = 0; y < this.height; y++) {
                const row = y * this.width;
                for (let x = 0; x < this.width; x++) {
                    if (this.data[row + x] >= threshold) {
                        if (x < minX) minX = x;
                        if (y < minY) minY = y;
                        if (x > maxX) maxX = x;
                        if (y > maxY) maxY = y;
                    }
                }
            }
            if (maxX < minX || maxY < minY) return null;
            return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
        }

        selectAll() {
            this.data.fill(255);
            this._invalidate();
        }

        clear() {
            this.data.fill(0);
            this._invalidate();
        }

        invert() {
            if (!this.hasSelection()) {
                this.selectAll();
                return;
            }
            for (let i = 0; i < this.data.length; i++) {
                this.data[i] = 255 - this.data[i];
            }
            this._invalidate();
        }

        applyIncoming(incomingData, mode = 'replace') {
            const effectiveMode = (!this.hasSelection() && (mode === 'intersect' || mode === 'subtract'))
                ? (mode === 'intersect' ? 'replace' : 'subtract')
                : mode;
            if (!this.hasSelection() && effectiveMode === 'subtract') {
                return;
            }
            this.data = combineMaskArrays(this.data, incomingData, BOOLEAN_MODES.includes(effectiveMode) ? effectiveMode : 'replace');
            this._invalidate();
        }

        feather(radiusPx) {
            if (!this.hasSelection() || radiusPx <= 0) return;
            this.data = blurAlpha1D(this.data, this.width, this.height, radiusPx);
            this._invalidate();
        }

        expand(px) {
            if (!this.hasSelection() || px <= 0) return;
            this.data = morphAlpha(this.data, this.width, this.height, px, true);
            this._invalidate();
        }

        contract(px) {
            if (!this.hasSelection() || px <= 0) return;
            this.data = morphAlpha(this.data, this.width, this.height, px, false);
            this._invalidate();
        }

        smooth(radiusPx) {
            if (!this.hasSelection() || radiusPx <= 0) return;
            const blurred = blurAlpha1D(this.data, this.width, this.height, radiusPx);
            for (let i = 0; i < blurred.length; i++) {
                const v = blurred[i] / 255;
                const s = clamp01((v - 0.42) / 0.16);
                blurred[i] = Math.round(s * 255);
            }
            this.data = blurred;
            this._invalidate();
        }

        /** Hard edge again: pixels at least half selected become fully selected, the others not at all. */
        sharpen() {
            if (!this.hasSelection()) return;
            this.data = this.data.map(v => (v >= 128 ? 255 : 0));
            this._invalidate();
        }

        /** Replace the selection by a band of `widthPx` centred on its outline. */
        border(widthPx) {
            if (!this.hasSelection() || !(widthPx > 0)) return;
            const outer = Math.max(1, Math.ceil(widthPx / 2));
            const inner = Math.max(0, Math.floor(widthPx / 2));
            const grown = morphAlpha(this.data, this.width, this.height, outer, true);
            const core = inner > 0 ? morphAlpha(this.data, this.width, this.height, inner, false, false) : this.data;
            for (let i = 0; i < grown.length; i++) grown[i] = Math.min(grown[i], 255 - core[i]);
            this.data = grown;
            this._invalidate();
        }

        /** Select the unselected areas that are entirely surrounded by the selection. */
        removeHoles() {
            if (!this.hasSelection()) return;
            const { width: w, height: h, data } = this;
            const outside = new Uint8Array(w * h);
            const queue = new Int32Array(w * h);
            let head = 0, tail = 0;
            const visit = i => { if (!outside[i] && data[i] < 128) { outside[i] = 1; queue[tail++] = i; } };
            for (let x = 0; x < w; x++) { visit(x); visit((h - 1) * w + x); }
            for (let y = 0; y < h; y++) { visit(y * w); visit(y * w + w - 1); }
            const spread = step => {
                while (head < tail) {
                    const i = queue[head++];
                    const x = i % w;
                    if (x > 0) step(i - 1, i);
                    if (x < w - 1) step(i + 1, i);
                    if (i >= w) step(i - w, i);
                    if (i < w * (h - 1)) step(i + w, i);
                }
            };
            spread(visit);
            // Fill each hole, then its soft rim: climb from the hole until the selection is solid
            const out = new Uint8Array(data);
            head = tail = 0;
            for (let i = 0; i < out.length; i++) {
                if (data[i] < 128 && !outside[i]) { out[i] = 255; queue[tail++] = i; }
            }
            spread((next, from) => {
                if (out[next] === 255 || outside[next] || data[next] < data[from]) return;
                out[next] = 255;
                queue[tail++] = next;
            });
            this.data = out;
            this._invalidate();
        }

        /** Replace the selection by a rounded rectangle filling its bounding box. */
        roundedRectangle(radiusPercent = 50) {
            const box = this.bounds(128) || this.bounds(1);
            if (!box) return;
            const r = (Math.min(box.width, box.height) / 2) * clamp(radiusPercent, 0, 100) / 100;
            const out = new Uint8Array(this.width * this.height);
            for (let y = 0; y < box.height; y++) {
                const cy = Math.max(r - (y + 0.5), y + 0.5 - (box.height - r), 0);
                for (let x = 0; x < box.width; x++) {
                    const cx = Math.max(r - (x + 0.5), x + 0.5 - (box.width - r), 0);
                    const coverage = cx > 0 && cy > 0 ? clamp01(r - Math.hypot(cx, cy) + 0.5) : 1;
                    out[(box.y + y) * this.width + box.x + x] = Math.round(coverage * 255);
                }
            }
            this.data = out;
            this._invalidate();
        }

        /** Rebuild on a `nw` x `nh` canvas, each pixel coming from `source(x, y)` = [oldX, oldY]. */
        _remap(nw, nh, source) {
            const next = new Uint8Array(nw * nh);
            if (this.hasSelection()) {
                for (let y = 0; y < nh; y++) {
                    for (let x = 0; x < nw; x++) {
                        const [sx, sy] = source(x, y);
                        if (sx >= 0 && sy >= 0 && sx < this.width && sy < this.height) next[y * nw + x] = this.data[sy * this.width + sx];
                    }
                }
            }
            this.width = nw;
            this.height = nh;
            this.data = next;
            this._invalidate();
        }

        translate(dx, dy) {
            this.reframe(-Math.round(dx), -Math.round(dy), this.width, this.height);
        }

        /** Follow a crop or a canvas resize: the new canvas starts at `(x, y)` of the old one. */
        reframe(x, y, nw, nh) {
            x = Math.round(x); y = Math.round(y);
            nw = Math.max(1, Math.round(nw)); nh = Math.max(1, Math.round(nh));
            const next = new Uint8Array(nw * nh);
            const from = Math.max(0, x), to = Math.min(this.width, x + nw);
            if (to > from) {
                for (let row = Math.max(0, -y); row < nh && row + y < this.height; row++) {
                    const start = (row + y) * this.width;
                    next.set(this.data.subarray(start + from, start + to), row * nw + from - x);
                }
            }
            this.width = nw;
            this.height = nh;
            this.data = next;
            this._invalidate();
        }

        rotate90(clockwise = true) {
            const { width: w, height: h } = this;
            this._remap(h, w, clockwise ? (x, y) => [y, h - 1 - x] : (x, y) => [w - 1 - y, x]);
        }

        flip(horizontal = true) {
            const { width: w, height: h } = this;
            this._remap(w, h, horizontal ? (x, y) => [w - 1 - x, y] : (x, y) => [x, h - 1 - y]);
        }

        /** Selection made of what a layer shows (its pixels' alpha and mask), like Ctrl+click on a thumbnail. */
        static fromLayer(layer, docW, docH, maskOnly = false) {
            const sel = new SelectionMask(docW, docH);
            const lx = layer.x || 0, ly = layer.y || 0;
            const lw = layer.width || docW, lh = layer.height || docH;
            for (let y = Math.max(0, ly); y < Math.min(docH, ly + lh); y++) {
                for (let x = Math.max(0, lx); x < Math.min(docW, lx + lw); x++) {
                    let a = !maskOnly && layer.pixels ? layer.pixels[((y - ly) * lw + x - lx) * 4 + 3] : 255;
                    if (layer.mask) a *= Layers.maskAlphaAt(layer.mask, x - lx, y - ly);
                    sel.data[y * docW + x] = Math.round(a);
                }
            }
            sel._invalidate();
            return sel;
        }

        /**
         * Image-guided edge refinement (joint bilateral boundary snap + smooth + shift + feather + contrast).
         */
        refineEdge(rgba, opts = {}) {
            if (!this.hasSelection()) return;
            const radius = clamp(Math.round(opts.radius ?? 2), 0, 16);
            const smoothAmt = Math.max(0, Number(opts.smooth ?? 0));
            const featherAmt = Math.max(0, Number(opts.feather ?? 0));
            const contrastAmt = clamp01(Number(opts.contrast ?? 0));
            const shiftPx = Number(opts.shift ?? 0);

            let work = new Uint8Array(this.data);
            const w = this.width, h = this.height;

            if (shiftPx > 0.25) work = morphAlpha(work, w, h, Math.round(shiftPx), true);
            else if (shiftPx < -0.25) work = morphAlpha(work, w, h, Math.round(-shiftPx), false);

            if (smoothAmt > 0.1) {
                work = blurAlpha1D(work, w, h, smoothAmt);
            }

            // Joint bilateral edge snapping in the narrow transition band
            if (rgba && rgba.length >= w * h * 4 && radius >= 1) {
                const dilated = morphAlpha(work, w, h, radius, true);
                const eroded = morphAlpha(work, w, h, radius, false);
                const refined = new Uint8Array(work);
                const colorSigma2 = 2 * 28 * 28;
                const spatialSigma2 = 2 * radius * radius;

                for (let y = 0; y < h; y++) {
                    for (let x = 0; x < w; x++) {
                        const idx = y * w + x;
                        // Only refine boundary band pixels
                        if (dilated[idx] - eroded[idx] < 16) continue;
                        const p4 = idx * 4;
                        const cr = rgba[p4], cg = rgba[p4 + 1], cb = rgba[p4 + 2];
                        let accA = 0, wSum = 0;
                        const y0 = Math.max(0, y - radius), y1 = Math.min(h - 1, y + radius);
                        const x0 = Math.max(0, x - radius), x1 = Math.min(w - 1, x + radius);
                        for (let sy = y0; sy <= y1; sy++) {
                            for (let sx = x0; sx <= x1; sx++) {
                                const sIdx = sy * w + sx;
                                const sp4 = sIdx * 4;
                                const dr = rgba[sp4] - cr;
                                const dg = rgba[sp4 + 1] - cg;
                                const db = rgba[sp4 + 2] - cb;
                                const d2 = (sx - x) * (sx - x) + (sy - y) * (sy - y);
                                const c2 = dr * dr + dg * dg + db * db;
                                const wt = Math.exp(-d2 / spatialSigma2 - c2 / colorSigma2);
                                accA += work[sIdx] * wt;
                                wSum += wt;
                            }
                        }
                        if (wSum > 0) refined[idx] = clamp(Math.round(accA / wSum), 0, 255);
                    }
                }
                work = refined;
            }

            if (featherAmt > 0.05) {
                work = blurAlpha1D(work, w, h, featherAmt);
            }

            if (contrastAmt > 0.01) {
                const gain = 1 + contrastAmt * 6;
                for (let i = 0; i < work.length; i++) {
                    const n = work[i] / 255;
                    work[i] = Math.round(clamp01((n - 0.5) * gain + 0.5) * 255);
                }
            }

            this.data = work;
            this._invalidate();
        }

        /**
         * Convert active document selection into a non-destructive raster layer mask on `layer`.
         */
        toLayerMask(layer) {
            if (!layer) return null;
            const lw = layer.width || this.width;
            const lh = layer.height || this.height;
            const lx = layer.x || 0;
            const ly = layer.y || 0;
            const mask = createLayerMask(lw, lh, 0);
            if (!this.hasSelection()) {
                mask.data.fill(255);
            } else {
                for (let y = 0; y < lh; y++) {
                    const dy = ly + y;
                    if (dy < 0 || dy >= this.height) continue;
                    for (let x = 0; x < lw; x++) {
                        const dx = lx + x;
                        if (dx < 0 || dx >= this.width) continue;
                        mask.data[y * lw + x] = this.data[dy * this.width + dx];
                    }
                }
            }
            layer.mask = mask;
            return mask;
        }

        /**
         * Build RGBA buffer for Quick Mask (`Q`) translucent rubylith overlay.
         */
        buildQuickMaskOverlay() {
            const out = new Uint8ClampedArray(this.width * this.height * 4);
            for (let i = 0; i < this.data.length; i++) {
                const unselected = 255 - this.data[i];
                if (unselected <= 0) continue;
                const p = i * 4;
                out[p] = 220;
                out[p + 1] = 38;
                out[p + 2] = 38;
                out[p + 3] = Math.round(unselected * 0.45);
            }
            return out;
        }

        /**
         * Outline of the selection (where the mask crosses 128) as `[x0, y0, x1, y1, ...]`, collinear pixel
         * edges merged into runs.
         */
        getContourSegments() {
            if (this._segmentsCache) return this._segmentsCache;
            const { width: w, height: h, data } = this;
            const segs = [];
            const box = this.hasSelection() ? this.bounds(128) : null;
            if (box) {
                const on = (x, y) => x >= 0 && y >= 0 && x < w && y < h && data[y * w + x] >= 128;
                const x1 = box.x + box.width, y1 = box.y + box.height;
                for (let y = box.y; y <= y1; y++) {
                    let start = -1, side = 0;
                    for (let x = box.x; x <= x1; x++) {
                        const inside = x < x1 && on(x, y), above = x < x1 && on(x, y - 1);
                        const edge = inside === above ? 0 : inside ? 1 : 2;
                        if (edge === side) continue;
                        if (side) segs.push(start, y, x, y);
                        start = x;
                        side = edge;
                    }
                }
                for (let x = box.x; x <= x1; x++) {
                    let start = -1, side = 0;
                    for (let y = box.y; y <= y1; y++) {
                        const inside = y < y1 && on(x, y), left = y < y1 && on(x - 1, y);
                        const edge = inside === left ? 0 : inside ? 1 : 2;
                        if (edge === side) continue;
                        if (side) segs.push(x, start, x, y);
                        start = y;
                        side = edge;
                    }
                }
            }
            this._segmentsCache = new Float32Array(segs);
            return this._segmentsCache;
        }

        _outlinePath() {
            if (this._pathCache && this._pathCache.segs === this.getContourSegments()) return this._pathCache.path;
            const segs = this.getContourSegments();
            const path = new Path2D();
            for (let i = 0; i < segs.length; i += 4) {
                path.moveTo(segs[i], segs[i + 1]);
                path.lineTo(segs[i + 2], segs[i + 3]);
            }
            this._pathCache = { segs, path };
            return path;
        }

        /**
         * Marching ants: a white outline under moving diagonal stripes. Stripes rather than a dash pattern, which
         * would restart on each of the outline's short segments and blink instead of march.
         */
        drawMarchingAnts(ctx, zoom = 1, phase = 0) {
            if (!ctx || !this.getContourSegments().length) return;
            const path = this._outlinePath();
            const px = 1 / Math.max(1e-4, zoom);
            ctx.save();
            ctx.lineWidth = 1.25 * px;
            ctx.strokeStyle = '#ffffff';
            ctx.stroke(path);
            const stripes = stripePattern(ctx);
            stripes.setTransform(new DOMMatrix([px, 0, 0, px, phase * px, 0]));
            ctx.strokeStyle = stripes;
            ctx.stroke(path);
            ctx.restore();
        }
    }

    return {
        BOOLEAN_MODES,
        blurAlpha1D,
        morphAlpha,
        combineMaskArrays,
        SelectionMask,
    };
});
