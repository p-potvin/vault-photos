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

    function blurAlpha1D(src, w, h, sigma) {
        if (sigma <= 0.05) return new Uint8Array(src);
        const radius = Math.min(48, Math.max(1, Math.ceil(sigma * 2.5)));
        const kernel = new Float32Array(radius * 2 + 1);
        const twoSigma2 = 2 * sigma * sigma;
        let sum = 0;
        for (let k = -radius; k <= radius; k++) {
            const wt = Math.exp(-(k * k) / Math.max(1e-4, twoSigma2));
            kernel[k + radius] = wt;
            sum += wt;
        }
        for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;

        const tmp = new Float32Array(w * h);
        for (let y = 0; y < h; y++) {
            const row = y * w;
            for (let x = 0; x < w; x++) {
                let acc = 0;
                for (let k = -radius; k <= radius; k++) {
                    acc += src[row + clamp(x + k, 0, w - 1)] * kernel[k + radius];
                }
                tmp[row + x] = acc;
            }
        }
        const out = new Uint8Array(w * h);
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                let acc = 0;
                for (let k = -radius; k <= radius; k++) {
                    acc += tmp[clamp(y + k, 0, h - 1) * w + x] * kernel[k + radius];
                }
                out[y * w + x] = clamp(Math.round(acc), 0, 255);
            }
        }
        return out;
    }

    function morphAlpha(src, w, h, radius, dilate = true) {
        const r = Math.min(64, Math.max(0, Math.round(radius)));
        if (r === 0) return new Uint8Array(src);
        // Separable Chebyshev / circular approximation via 2-pass window + corner check
        const tmp = new Uint8Array(w * h);
        for (let y = 0; y < h; y++) {
            const row = y * w;
            for (let x = 0; x < w; x++) {
                let best = dilate ? 0 : 255;
                const x0 = Math.max(0, x - r);
                const x1 = Math.min(w - 1, x + r);
                for (let sx = x0; sx <= x1; sx++) {
                    const v = src[row + sx];
                    if (dilate ? v > best : v < best) best = v;
                }
                tmp[row + x] = best;
            }
        }
        const out = new Uint8Array(w * h);
        for (let y = 0; y < h; y++) {
            const y0 = Math.max(0, y - r);
            const y1 = Math.min(h - 1, y + r);
            for (let x = 0; x < w; x++) {
                let best = dilate ? 0 : 255;
                for (let sy = y0; sy <= y1; sy++) {
                    const v = tmp[sy * w + x];
                    if (dilate ? v > best : v < best) best = v;
                }
                out[y * w + x] = best;
            }
        }
        return out;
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

    class SelectionMask {
        constructor(width = 1, height = 1, initialData = null) {
            this.width = Math.max(1, Math.round(width));
            this.height = Math.max(1, Math.round(height));
            this.data = initialData
                ? new Uint8Array(initialData)
                : new Uint8Array(this.width * this.height);
            this.quickMask = false;
            this._activeCache = null;
            this._segmentsCache = null;
        }

        _invalidate() {
            this._activeCache = null;
            this._segmentsCache = null;
        }

        clone() {
            const copy = new SelectionMask(this.width, this.height, this.data);
            copy.quickMask = this.quickMask;
            return copy;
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
            this._activeCache = true;
            this._segmentsCache = null;
        }

        clear() {
            this.data.fill(0);
            this._activeCache = false;
            this._segmentsCache = null;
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
            const lw = layer.width;
            const lh = layer.height;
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
         * Extract selected pixels from `sourceLayer` (or document composite) onto a new raster layer (`Ctrl+J`).
         */
        extractToNewLayer(doc, sourceLayer = null) {
            if (!doc) return null;
            const bounds = this.hasSelection()
                ? this.bounds(1)
                : { x: 0, y: 0, width: doc.width, height: doc.height };
            if (!bounds) return null;

            const srcComposite = sourceLayer && sourceLayer.pixels
                ? null
                : doc.composite();

            const outPixels = new Uint8ClampedArray(bounds.width * bounds.height * 4);
            for (let y = 0; y < bounds.height; y++) {
                const docY = bounds.y + y;
                for (let x = 0; x < bounds.width; x++) {
                    const docX = bounds.x + x;
                    const selA = this.hasSelection() ? this.data[docY * this.width + docX] / 255 : 1;
                    if (selA <= 0) continue;

                    let r = 0, g = 0, b = 0, a = 0;
                    if (sourceLayer && sourceLayer.pixels) {
                        const lx = docX - (sourceLayer.x || 0);
                        const ly = docY - (sourceLayer.y || 0);
                        if (lx >= 0 && ly >= 0 && lx < sourceLayer.width && ly < sourceLayer.height) {
                            const sIdx = (ly * sourceLayer.width + lx) * 4;
                            r = sourceLayer.pixels[sIdx];
                            g = sourceLayer.pixels[sIdx + 1];
                            b = sourceLayer.pixels[sIdx + 2];
                            a = sourceLayer.pixels[sIdx + 3];
                        }
                    } else if (srcComposite) {
                        const sIdx = (docY * doc.width + docX) * 4;
                        r = srcComposite[sIdx];
                        g = srcComposite[sIdx + 1];
                        b = srcComposite[sIdx + 2];
                        a = srcComposite[sIdx + 3];
                    }

                    const dIdx = (y * bounds.width + x) * 4;
                    outPixels[dIdx] = r;
                    outPixels[dIdx + 1] = g;
                    outPixels[dIdx + 2] = b;
                    outPixels[dIdx + 3] = Math.round(a * selA);
                }
            }

            const newLayer = createRasterLayer({
                name: sourceLayer ? `${sourceLayer.name} copy` : 'Selection copy',
                x: bounds.x,
                y: bounds.y,
                width: bounds.width,
                height: bounds.height,
                pixels: outPixels,
            });
            doc.addLayer(newLayer);
            return newLayer;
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
         * Extract contour line segments `[x0, y0, x1, y1, ...]` where mask crosses 128.
         */
        getContourSegments() {
            if (this._segmentsCache) return this._segmentsCache;
            if (!this.hasSelection()) {
                this._segmentsCache = new Float32Array(0);
                return this._segmentsCache;
            }
            const w = this.width;
            const h = this.height;
            // Adaptive step for very high-res images so contour extraction & drawing stay fast
            const step = Math.max(1, Math.floor(Math.max(w, h) / 1024));
            const segs = [];
            const isSel = (x, y) => {
                if (x < 0 || y < 0 || x >= w || y >= h) return false;
                return this.data[y * w + x] >= 128;
            };

            for (let y = 0; y < h; y += step) {
                const yNext = Math.min(h, y + step);
                for (let x = 0; x < w; x += step) {
                    const cur = isSel(x, y);
                    if (!cur) continue;
                    const xNext = Math.min(w, x + step);
                    if (!isSel(x, y - step)) segs.push(x, y, xNext, y);
                    if (!isSel(x, yNext)) segs.push(x, yNext, xNext, yNext);
                    if (!isSel(x - step, y)) segs.push(x, y, x, yNext);
                    if (!isSel(xNext, y)) segs.push(xNext, y, xNext, yNext);
                }
            }
            this._segmentsCache = new Float32Array(segs);
            return this._segmentsCache;
        }

        /**
         * Render animated black-and-white marching ants contour on a 2D canvas context.
         */
        drawMarchingAnts(ctx, zoom = 1, phase = 0) {
            if (!ctx || !this.hasSelection()) return;
            const segs = this.getContourSegments();
            if (!segs.length) return;
            const invZoom = 1 / Math.max(0.05, zoom);
            const dash = Math.max(3, 5 * invZoom);

            ctx.save();
            ctx.lineWidth = Math.max(0.75, 1.25 * invZoom);
            ctx.beginPath();
            for (let i = 0; i < segs.length; i += 4) {
                ctx.moveTo(segs[i], segs[i + 1]);
                ctx.lineTo(segs[i + 2], segs[i + 3]);
            }
            ctx.strokeStyle = '#ffffff';
            ctx.setLineDash([]);
            ctx.stroke();

            ctx.strokeStyle = '#111318';
            ctx.setLineDash([dash, dash]);
            ctx.lineDashOffset = -phase * invZoom;
            ctx.stroke();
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
