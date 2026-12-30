'use strict';

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        const ColorEngine = require('../color-engine');
        const Layers = require('../layers');
        const ShadersWarpStylize = require('../shaders/warp-stylize');
        module.exports = factory(ColorEngine, Layers, ShadersWarpStylize);
    } else {
        root.VaultEditor = root.VaultEditor || {};
        root.VaultEditor.PaintRetouch = factory(
            root.VaultEditor.ColorEngine,
            root.VaultEditor.Layers,
            root.VaultEditor.ShadersWarpStylize
        );
    }
})(typeof window !== 'undefined' ? window : globalThis, function (ColorEngine, Layers, ShadersWarpStylize) {
    const { clamp, clamp01, hexToRgb, rgbToHsl, hslToRgb } = ColorEngine;
    const { blendRgb, paintLayerMask } = Layers;
    const { applyLiquifyBrush, sampleBilinear } = ShadersWarpStylize;

    function selectionWeight(selectionMask, docX, docY) {
        if (!selectionMask || !selectionMask.hasSelection()) return 1;
        return selectionMask.alphaAt(docX, docY);
    }

    function brushFalloff(distNorm, hardness = 0.8) {
        if (distNorm >= 1) return 0;
        if (hardness >= 0.99) return 1;
        const inner = clamp01(hardness);
        if (distNorm <= inner) return 1;
        const t = (distNorm - inner) / Math.max(0.01, 1 - inner);
        return 1 - t * t * (3 - 2 * t);
    }

    /** A copy of a piece of a layer to write to, while the layer itself is still being read. */
    class Patch {
        constructor(layer, left, top, right, bottom) {
            Object.assign(this, { layer, left, top, width: Math.max(0, right - left + 1), height: Math.max(0, bottom - top + 1) });
            this.data = new Uint8ClampedArray(this.width * this.height * 4);
            for (let row = 0; row < this.height; row++) this.data.set(this._row(row), row * this.width * 4);
        }

        _row(row) {
            const from = ((this.top + row) * this.layer.width + this.left) * 4;
            return this.layer.pixels.subarray(from, from + this.width * 4);
        }

        at(x, y) { return ((y - this.top) * this.width + x - this.left) * 4; }

        put() {
            for (let row = 0; row < this.height; row++) this._row(row).set(this.data.subarray(row * this.width * 4, (row + 1) * this.width * 4));
        }
    }

    /**
     * One stroke of the brush or the eraser, on a layer or on its mask. Its opacity counts once, however often the
     * stroke crosses itself: `cover` holds how much of each pixel the brush has reached.
     */
    class BrushStroke {
        constructor(layer, { size = 24, hardness = 0.7, opacity = 1, color = '#000000', erase = false, onMask = false, selection = null }) {
            Object.assign(this, { layer, radius: Math.max(0.5, size / 2), hardness, opacity, erase, onMask, selection });
            this.rgb = hexToRgb(color);
            this.pixels = onMask ? layer.mask.data : layer.pixels;
            this.width = onMask ? layer.mask.width : layer.width;
            this.height = onMask ? layer.mask.height : layer.height;
            this.before = this.pixels.slice();
            this.cover = new Uint8Array(this.width * this.height);
            this.last = null;
        }

        /** Bring the stroke to a point of the document. */
        to(x, y) {
            if (!this.last) this._dab(x, y);
            else {
                const { x: x0, y: y0 } = this.last;
                const steps = Math.max(1, Math.ceil(Math.hypot(x - x0, y - y0) / Math.max(0.75, this.radius * 0.2)));
                for (let i = 1; i <= steps; i++) this._dab(x0 + ((x - x0) * i) / steps, y0 + ((y - y0) * i) / steps);
            }
            this.last = { x, y };
        }

        _dab(docX, docY) {
            const { layer, radius, width, height, cover, before, pixels, rgb } = this;
            const left = layer.x || 0, top = layer.y || 0;
            const cx = docX - left, cy = docY - top;
            for (let y = Math.max(0, Math.floor(cy - radius - 1)); y <= Math.min(height - 1, Math.ceil(cy + radius + 1)); y++) {
                for (let x = Math.max(0, Math.floor(cx - radius - 1)); x <= Math.min(width - 1, Math.ceil(cx + radius + 1)); x++) {
                    const i = y * width + x;
                    const reached = Math.round(brushFalloff(Math.hypot(x + 0.5 - cx, y + 0.5 - cy) / radius, this.hardness) * 255);
                    if (reached <= cover[i]) continue;
                    cover[i] = reached;
                    const strength = (reached / 255) * this.opacity * selectionWeight(this.selection, x + left, y + top);
                    if (this.onMask) {
                        pixels[i] = Math.round(before[i] + ((this.erase ? 0 : 255) - before[i]) * strength);
                        continue;
                    }
                    const p = i * 4;
                    const alpha = before[p + 3] / 255;
                    if (this.erase) { pixels[p + 3] = Math.round(before[p + 3] * (1 - strength)); continue; }
                    const out = strength + alpha * (1 - strength);
                    if (out <= 0) continue;
                    for (let c = 0; c < 3; c++) pixels[p + c] = Math.round((rgb[c] * strength + before[p + c] * alpha * (1 - strength)) / out);
                    pixels[p + 3] = Math.round(out * 255);
                }
            }
        }
    }

    /** Push, bloat, pucker or twirl the pixels under the brush; `dx`, `dy` is how far the pointer moved. */
    function warpDab(layer, docX, docY, dx, dy, { mode = 'push', size = 60, strength = 0.5, selection = null } = {}) {
        if (!layer?.pixels || layer.locked) return;
        const radius = Math.max(2, size / 2);
        const { width, height } = layer;
        const cx = docX - (layer.x || 0), cy = docY - (layer.y || 0);
        const patch = new Patch(layer, Math.max(0, Math.floor(cx - radius)), Math.max(0, Math.floor(cy - radius)),
            Math.min(width - 1, Math.ceil(cx + radius)), Math.min(height - 1, Math.ceil(cy + radius)));
        for (let y = patch.top; y < patch.top + patch.height; y++) {
            for (let x = patch.left; x < patch.left + patch.width; x++) {
                const rx = x - cx, ry = y - cy;
                const near = 1 - (rx * rx + ry * ry) / (radius * radius);
                if (near <= 0) continue;
                const pull = near * near * strength * selectionWeight(selection, x + (layer.x || 0), y + (layer.y || 0));
                let sx = x, sy = y;
                if (mode === 'push') { sx -= dx * pull; sy -= dy * pull; }
                else if (mode === 'twirl') {
                    const turn = -0.2 * pull;
                    sx = cx + rx * Math.cos(turn) - ry * Math.sin(turn);
                    sy = cy + rx * Math.sin(turn) + ry * Math.cos(turn);
                } else {
                    const scale = 1 + (mode === 'bloat' ? -0.12 : 0.12) * pull;
                    sx = cx + rx * scale;
                    sy = cy + ry * scale;
                }
                patch.data.set(sampleBilinear(layer.pixels, width, height, clamp(sx, 0, width - 1), clamp(sy, 0, height - 1)), patch.at(x, y));
            }
        }
        patch.put();
    }

    /**
     * Exponential / Chaikin stroke stabilizer (`smoothing` in `0..1`).
     */
    function smoothStrokePoints(points, smoothing = 0.35) {
        if (!Array.isArray(points) || points.length <= 2 || smoothing <= 0.01) return points;
        const alpha = clamp(1 - smoothing * 0.85, 0.12, 1);
        const out = [{ x: points[0].x, y: points[0].y }];
        let sx = points[0].x, sy = points[0].y;
        for (let i = 1; i < points.length; i++) {
            sx = sx + (points[i].x - sx) * alpha;
            sy = sy + (points[i].y - sy) * alpha;
            out.push({ x: sx, y: sy });
        }
        return out;
    }

    /**
     * Paint or Erase a single dab at document coordinates `(docX, docY)` onto `layer`
     * (or onto `layer.mask` when `opts.editMask` is true).
     */
    function stampBrushDab(layer, docX, docY, opts = {}) {
        if (!layer || layer.locked) return;
        const size = Math.max(1, Number(opts.size ?? 12));
        const radius = Math.max(0.5, size * 0.5);
        const hardness = clamp01(Number(opts.hardness ?? 0.8));
        const opacity = clamp01(Number(opts.opacity ?? 1));
        const flow = clamp01(Number(opts.flow ?? 1));
        const erase = !!opts.erase;
        const selMask = opts.selectionMask || null;

        const lxCenter = docX - (layer.x || 0);
        const lyCenter = docY - (layer.y || 0);

        if (opts.editMask && layer.mask) {
            const val = erase ? 0 : 255;
            paintLayerMask(layer.mask, lxCenter, lyCenter, radius, hardness, val, opacity * flow);
            return;
        }

        if (!layer.pixels) return;
        const rgb = Array.isArray(opts.color) ? opts.color : hexToRgb(opts.color || '#ff3355');
        const lw = layer.width, lh = layer.height;
        const minX = Math.max(0, Math.floor(lxCenter - radius - 1));
        const maxX = Math.min(lw - 1, Math.ceil(lxCenter + radius + 1));
        const minY = Math.max(0, Math.floor(lyCenter - radius - 1));
        const maxY = Math.min(lh - 1, Math.ceil(lyCenter + radius + 1));

        for (let ly = minY; ly <= maxY; ly++) {
            const dy = ly + (layer.y || 0);
            for (let lx = minX; lx <= maxX; lx++) {
                const dx = lx + (layer.x || 0);
                const selW = selectionWeight(selMask, dx, dy);
                if (selW <= 0) continue;

                const dist = Math.hypot(lx + 0.5 - lxCenter, ly + 0.5 - lyCenter) / radius;
                const fall = brushFalloff(dist, hardness);
                if (fall <= 0) continue;

                const strength = clamp01(fall * opacity * flow * selW);
                const p4 = (ly * lw + lx) * 4;

                if (erase) {
                    layer.pixels[p4 + 3] = Math.round(layer.pixels[p4 + 3] * (1 - strength));
                } else {
                    const dstA = layer.pixels[p4 + 3] / 255;
                    const outA = strength + dstA * (1 - strength);
                    if (outA > 1e-6) {
                        layer.pixels[p4] = Math.round((rgb[0] * strength + layer.pixels[p4] * dstA * (1 - strength)) / outA);
                        layer.pixels[p4 + 1] = Math.round((rgb[1] * strength + layer.pixels[p4 + 1] * dstA * (1 - strength)) / outA);
                        layer.pixels[p4 + 2] = Math.round((rgb[2] * strength + layer.pixels[p4 + 2] * dstA * (1 - strength)) / outA);
                    }
                    layer.pixels[p4 + 3] = Math.round(clamp01(outA) * 255);
                }
            }
        }
    }

    /**
     * Stamp an entire polyline stroke with configurable brush spacing & smoothing.
     */
    function stampBrushStroke(layer, points, opts = {}) {
        if (!layer || !Array.isArray(points) || !points.length) return;
        const pts = smoothStrokePoints(points, Number(opts.smoothing ?? 0.25));
        const size = Math.max(1, Number(opts.size ?? 12));
        const step = Math.max(0.75, size * clamp(Number(opts.spacing ?? 0.25), 0.05, 2));

        stampBrushDab(layer, pts[0].x, pts[0].y, opts);
        let carry = 0;
        for (let i = 1; i < pts.length; i++) {
            const p0 = pts[i - 1], p1 = pts[i];
            const segLen = Math.hypot(p1.x - p0.x, p1.y - p0.y);
            if (segLen < 1e-5) continue;
            let d = step - carry;
            while (d <= segLen) {
                const t = d / segLen;
                stampBrushDab(layer, p0.x + (p1.x - p0.x) * t, p0.y + (p1.y - p0.y) * t, opts);
                d += step;
            }
            carry = segLen - (d - step);
        }
    }

    /**
     * Paint Bucket flood-fill on `layer` starting at document point `(docX, docY)`.
     */
    function floodFillBucket(layer, docX, docY, opts = {}) {
        if (!layer || !layer.pixels || layer.locked) return;
        const lw = layer.width, lh = layer.height;
        const sx = clamp(Math.floor(docX - (layer.x || 0)), 0, lw - 1);
        const sy = clamp(Math.floor(docY - (layer.y || 0)), 0, lh - 1);
        const rgb = Array.isArray(opts.color) ? opts.color : hexToRgb(opts.color || '#5b3df5');
        const tolerance = clamp(Number(opts.tolerance ?? 32), 0, 255);
        const opacity = clamp01(Number(opts.opacity ?? 1));
        const contiguous = opts.contiguous !== false;
        const selMask = opts.selectionMask || null;

        const seed4 = (sy * lw + sx) * 4;
        const refR = layer.pixels[seed4], refG = layer.pixels[seed4 + 1], refB = layer.pixels[seed4 + 2], refA = layer.pixels[seed4 + 3];
        const px = layer.pixels;

        const matches = i4 => {
            const dr = px[i4] - refR, dg = px[i4 + 1] - refG, db = px[i4 + 2] - refB, da = px[i4 + 3] - refA;
            return Math.sqrt(0.3 * dr * dr + 0.59 * dg * dg + 0.11 * db * db + 0.25 * da * da) <= tolerance;
        };

        const fillIdx = idx => {
            const lx = idx % lw;
            const ly = (idx - lx) / lw;
            const selW = selectionWeight(selMask, lx + (layer.x || 0), ly + (layer.y || 0));
            if (selW <= 0) return;
            const a = opacity * selW;
            const p4 = idx * 4;
            const dstA = px[p4 + 3] / 255;
            const outA = a + dstA * (1 - a);
            if (outA > 1e-6) {
                px[p4] = Math.round((rgb[0] * a + px[p4] * dstA * (1 - a)) / outA);
                px[p4 + 1] = Math.round((rgb[1] * a + px[p4 + 1] * dstA * (1 - a)) / outA);
                px[p4 + 2] = Math.round((rgb[2] * a + px[p4 + 2] * dstA * (1 - a)) / outA);
            }
            px[p4 + 3] = Math.round(clamp01(outA) * 255);
        };

        if (!contiguous) {
            for (let i = 0; i < lw * lh; i++) {
                if (matches(i * 4)) fillIdx(i);
            }
            return;
        }

        const visited = new Uint8Array(lw * lh);
        const queue = new Int32Array(lw * lh);
        let head = 0, tail = 0;
        const start = sy * lw + sx;
        visited[start] = 1;
        queue[tail++] = start;

        while (head < tail) {
            const cur = queue[head++];
            fillIdx(cur);
            const cx = cur % lw;
            const cy = (cur - cx) / lw;
            const nb = [
                cx > 0 ? cur - 1 : -1,
                cx < lw - 1 ? cur + 1 : -1,
                cy > 0 ? cur - lw : -1,
                cy < lh - 1 ? cur + lw : -1,
            ];
            for (let n = 0; n < 4; n++) {
                const ni = nb[n];
                if (ni < 0 || visited[ni]) continue;
                visited[ni] = 1;
                if (matches(ni * 4)) queue[tail++] = ni;
            }
        }
    }

    /**
     * Render Linear or Radial Gradient onto `layer` (respecting active selection mask, blend mode & opacity).
     */
    function renderGradientFill(layer, x0, y0, x1, y1, opts = {}) {
        if (!layer || !layer.pixels || layer.locked) return;
        const type = opts.type === 'radial' ? 'radial' : 'linear';
        const cStart = Array.isArray(opts.startColor) ? opts.startColor : hexToRgb(opts.startColor || '#111318');
        const cEnd = Array.isArray(opts.endColor) ? opts.endColor : hexToRgb(opts.endColor || '#ffffff');
        const endTransparent = !!opts.endTransparent;
        const opacity = clamp01(Number(opts.opacity ?? 1));
        const blendMode = opts.blendMode || 'normal';
        const selMask = opts.selectionMask || null;

        const dx = x1 - x0, dy = y1 - y0;
        const len2 = Math.max(1e-4, dx * dx + dy * dy);
        const len = Math.sqrt(len2);
        const lw = layer.width, lh = layer.height;
        const px = layer.pixels;

        for (let ly = 0; ly < lh; ly++) {
            const docY = ly + (layer.y || 0);
            for (let lx = 0; lx < lw; lx++) {
                const docX = lx + (layer.x || 0);
                const selW = selectionWeight(selMask, docX, docY);
                if (selW <= 0) continue;

                const t = type === 'radial'
                    ? clamp01(Math.hypot(docX - x0, docY - y0) / len)
                    : clamp01(((docX - x0) * dx + (docY - y0) * dy) / len2);

                const sr = (cStart[0] + (cEnd[0] - cStart[0]) * t) / 255;
                const sg = (cStart[1] + (cEnd[1] - cStart[1]) * t) / 255;
                const sb = (cStart[2] + (cEnd[2] - cStart[2]) * t) / 255;
                const gradAlpha = (endTransparent ? (1 - t) : 1) * opacity * selW;
                if (gradAlpha <= 0) continue;

                const p4 = (ly * lw + lx) * 4;
                const dstA = px[p4 + 3] / 255;
                const br = px[p4] / 255, bg = px[p4 + 1] / 255, bb = px[p4 + 2] / 255;
                const blended = dstA > 0 ? blendRgb(blendMode, br, bg, bb, sr, sg, sb) : [sr, sg, sb];
                const outA = gradAlpha + dstA * (1 - gradAlpha);
                if (outA > 1e-6) {
                    const mr = sr * (1 - dstA) + blended[0] * dstA;
                    const mg = sg * (1 - dstA) + blended[1] * dstA;
                    const mb = sb * (1 - dstA) + blended[2] * dstA;
                    px[p4] = Math.round(((mr * gradAlpha + br * dstA * (1 - gradAlpha)) / outA) * 255);
                    px[p4 + 1] = Math.round(((mg * gradAlpha + bg * dstA * (1 - gradAlpha)) / outA) * 255);
                    px[p4 + 2] = Math.round(((mb * gradAlpha + bb * dstA * (1 - gradAlpha)) / outA) * 255);
                }
                px[p4 + 3] = Math.round(clamp01(outA) * 255);
            }
        }
    }

    /**
     * Clone Stamp dab: copies pixels from `(srcX, srcY)` in `sourceSnapshot` onto `(dstX, dstY)` in `layer`.
     */
    function cloneStampDab(layer, sourceSnapshot, srcW, srcH, dstX, dstY, srcX, srcY, opts = {}) {
        if (!layer || !layer.pixels || layer.locked || !sourceSnapshot) return;
        const size = Math.max(2, Number(opts.size ?? 20));
        const radius = size * 0.5;
        const hardness = clamp01(Number(opts.hardness ?? 0.65));
        const opacity = clamp01(Number(opts.opacity ?? 1));
        const selMask = opts.selectionMask || null;

        const lw = layer.width, lh = layer.height;
        const lxC = dstX - (layer.x || 0), lyC = dstY - (layer.y || 0);
        const minX = Math.max(0, Math.floor(lxC - radius - 1));
        const maxX = Math.min(lw - 1, Math.ceil(lxC + radius + 1));
        const minY = Math.max(0, Math.floor(lyC - radius - 1));
        const maxY = Math.min(lh - 1, Math.ceil(lyC + radius + 1));

        for (let ly = minY; ly <= maxY; ly++) {
            const docY = ly + (layer.y || 0);
            for (let lx = minX; lx <= maxX; lx++) {
                const docX = lx + (layer.x || 0);
                const selW = selectionWeight(selMask, docX, docY);
                if (selW <= 0) continue;

                const offX = docX - dstX;
                const offY = docY - dstY;
                const dist = Math.hypot(offX, offY) / radius;
                const fall = brushFalloff(dist, hardness);
                if (fall <= 0) continue;

                const sx = clamp(Math.round(srcX + offX), 0, srcW - 1);
                const sy = clamp(Math.round(srcY + offY), 0, srcH - 1);
                const s4 = (sy * srcW + sx) * 4;
                const d4 = (ly * lw + lx) * 4;
                const w = fall * opacity * selW * (sourceSnapshot[s4 + 3] / 255);
                if (w <= 0) continue;

                layer.pixels[d4] = Math.round(layer.pixels[d4] + (sourceSnapshot[s4] - layer.pixels[d4]) * w);
                layer.pixels[d4 + 1] = Math.round(layer.pixels[d4 + 1] + (sourceSnapshot[s4 + 1] - layer.pixels[d4 + 1]) * w);
                layer.pixels[d4 + 2] = Math.round(layer.pixels[d4 + 2] + (sourceSnapshot[s4 + 2] - layer.pixels[d4 + 2]) * w);
                layer.pixels[d4 + 3] = Math.max(layer.pixels[d4 + 3], Math.round(w * 255));
            }
        }
    }

    /**
     * Spot Healing & Source-Sampled Healing Brush dab:
     * Matches local destination perimeter mean luminance/color while transferring clean texture
     * (either from surrounding ring for Spot Heal, or from `opts.sourceOffset = { dx, dy }` for Healing Brush).
     */
    function spotHealDab(layer, docX, docY, opts = {}) {
        if (!layer || !layer.pixels || layer.locked) return;
        const size = Math.max(4, Number(opts.size ?? 20));
        const radius = size * 0.5;
        const hardness = clamp01(Number(opts.hardness ?? 0.5));
        const selMask = opts.selectionMask || null;
        const lw = layer.width, lh = layer.height;
        const lxC = docX - (layer.x || 0);
        const lyC = docY - (layer.y || 0);

        // 1. Sample clean perimeter ring around destination to learn target shading
        let dstRingR = 0, dstRingG = 0, dstRingB = 0, ringCount = 0;
        const ringSamples = 24;
        const ringRad = radius + 2;
        for (let k = 0; k < ringSamples; k++) {
            const ang = (k / ringSamples) * Math.PI * 2;
            const rx = clamp(Math.round(lxC + Math.cos(ang) * ringRad), 0, lw - 1);
            const ry = clamp(Math.round(lyC + Math.sin(ang) * ringRad), 0, lh - 1);
            const p4 = (ry * lw + rx) * 4;
            if (layer.pixels[p4 + 3] === 0) continue;
            dstRingR += layer.pixels[p4];
            dstRingG += layer.pixels[p4 + 1];
            dstRingB += layer.pixels[p4 + 2];
            ringCount++;
        }
        if (!ringCount) return;
        dstRingR /= ringCount;
        dstRingG /= ringCount;
        dstRingB /= ringCount;

        // 2. Determine texture source center (explicit sourceOffset for Healing Brush, or cleanest outer patch for Spot Heal)
        let srcOffsetX = opts.sourceOffset?.dx ?? null;
        let srcOffsetY = opts.sourceOffset?.dy ?? null;
        if (srcOffsetX === null || srcOffsetY === null) {
            // Pick an adjacent patch offset at 1.6x radius inside layer bounds
            const candidates = [
                [radius * 1.6, 0], [-radius * 1.6, 0], [0, radius * 1.6], [0, -radius * 1.6],
            ];
            srcOffsetX = 0; srcOffsetY = 0;
            let bestDiff = Infinity;
            for (const [ox, oy] of candidates) {
                const tx = lxC + ox, ty = lyC + oy;
                if (tx < radius || ty < radius || tx >= lw - radius || ty >= lh - radius) continue;
                const p4 = (Math.round(ty) * lw + Math.round(tx)) * 4;
                const diff = Math.abs(layer.pixels[p4] - dstRingR) + Math.abs(layer.pixels[p4 + 1] - dstRingG) + Math.abs(layer.pixels[p4 + 2] - dstRingB);
                if (diff < bestDiff) {
                    bestDiff = diff;
                    srcOffsetX = ox;
                    srcOffsetY = oy;
                }
            }
        }

        // Compute source patch mean so we transfer zero-mean high-frequency detail onto smooth destination shading
        const snap = layer.pixels;
        const sxC = clamp(lxC + srcOffsetX, 0, lw - 1);
        const syC = clamp(lyC + srcOffsetY, 0, lh - 1);
        let srcMeanR = 0, srcMeanG = 0, srcMeanB = 0, srcCnt = 0;
        const minX = Math.max(0, Math.floor(lxC - radius - 1));
        const maxX = Math.min(lw - 1, Math.ceil(lxC + radius + 1));
        const minY = Math.max(0, Math.floor(lyC - radius - 1));
        const maxY = Math.min(lh - 1, Math.ceil(lyC + radius + 1));

        for (let ly = minY; ly <= maxY; ly++) {
            for (let lx = minX; lx <= maxX; lx++) {
                if (Math.hypot(lx - lxC, ly - lyC) > radius) continue;
                const sx = clamp(Math.round(sxC + (lx - lxC)), 0, lw - 1);
                const sy = clamp(Math.round(syC + (ly - lyC)), 0, lh - 1);
                const s4 = (sy * lw + sx) * 4;
                srcMeanR += snap[s4];
                srcMeanG += snap[s4 + 1];
                srcMeanB += snap[s4 + 2];
                srcCnt++;
            }
        }
        if (!srcCnt) return;
        const patch = new Patch(layer, minX, minY, maxX, maxY);
        srcMeanR /= srcCnt; srcMeanG /= srcCnt; srcMeanB /= srcCnt;

        for (let ly = minY; ly <= maxY; ly++) {
            const docY = ly + (layer.y || 0);
            for (let lx = minX; lx <= maxX; lx++) {
                const docX = lx + (layer.x || 0);
                const selW = selectionWeight(selMask, docX, docY);
                if (selW <= 0) continue;

                const dist = Math.hypot(lx - lxC, ly - lyC) / radius;
                const fall = brushFalloff(dist, hardness) * selW;
                if (fall <= 0) continue;

                const sx = clamp(Math.round(sxC + (lx - lxC)), 0, lw - 1);
                const sy = clamp(Math.round(syC + (ly - lyC)), 0, lh - 1);
                const s4 = (sy * lw + sx) * 4;
                const d4 = (ly * lw + lx) * 4;

                const o = patch.at(lx, ly);
                const healedR = clamp(dstRingR + (snap[s4] - srcMeanR), 0, 255);
                const healedG = clamp(dstRingG + (snap[s4 + 1] - srcMeanG), 0, 255);
                const healedB = clamp(dstRingB + (snap[s4 + 2] - srcMeanB), 0, 255);

                patch.data[o] = snap[d4] + (healedR - snap[d4]) * fall;
                patch.data[o + 1] = snap[d4 + 1] + (healedG - snap[d4 + 1]) * fall;
                patch.data[o + 2] = snap[d4 + 2] + (healedB - snap[d4 + 2]) * fall;
            }
        }
        patch.put();
    }

    /**
     * Dodge (lighten), Burn (darken), and Sponge (saturate/desaturate) brush dab,
     * scoped to `'shadows' | 'midtones' | 'highlights'`.
     */
    function dodgeBurnSpongeDab(layer, docX, docY, opts = {}) {
        if (!layer || !layer.pixels || layer.locked) return;
        const mode = opts.mode || 'dodge'; // 'dodge' | 'burn' | 'sponge'
        const range = opts.range || 'midtones'; // 'shadows' | 'midtones' | 'highlights'
        const exposure = clamp01(Number(opts.exposure ?? 0.35));
        const spongeAction = opts.spongeMode || 'desaturate'; // 'desaturate' | 'saturate'
        const size = Math.max(2, Number(opts.size ?? 24));
        const radius = size * 0.5;
        const hardness = clamp01(Number(opts.hardness ?? 0.4));
        const selMask = opts.selectionMask || null;

        const lw = layer.width, lh = layer.height;
        const lxC = docX - (layer.x || 0), lyC = docY - (layer.y || 0);
        const minX = Math.max(0, Math.floor(lxC - radius - 1));
        const maxX = Math.min(lw - 1, Math.ceil(lxC + radius + 1));
        const minY = Math.max(0, Math.floor(lyC - radius - 1));
        const maxY = Math.min(lh - 1, Math.ceil(lyC + radius + 1));

        for (let ly = minY; ly <= maxY; ly++) {
            const dy = ly + (layer.y || 0);
            for (let lx = minX; lx <= maxX; lx++) {
                const dx = lx + (layer.x || 0);
                const selW = selectionWeight(selMask, dx, dy);
                if (selW <= 0) continue;

                const dist = Math.hypot(lx - lxC, ly - lyC) / radius;
                const fall = brushFalloff(dist, hardness) * exposure * selW;
                if (fall <= 0) continue;

                const p4 = (ly * lw + lx) * 4;
                if (layer.pixels[p4 + 3] === 0) continue;
                let r = layer.pixels[p4] / 255;
                let g = layer.pixels[p4 + 1] / 255;
                let b = layer.pixels[p4 + 2] / 255;

                if (mode === 'sponge') {
                    const hsl = rgbToHsl(r, g, b);
                    const delta = spongeAction === 'saturate' ? fall * 0.6 : -fall * 0.6;
                    hsl[1] = clamp01(hsl[1] + delta);
                    const rgb = hslToRgb(hsl[0], hsl[1], hsl[2]);
                    r = rgb[0]; g = rgb[1]; b = rgb[2];
                } else {
                    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                    let rangeWeight = 1;
                    if (range === 'shadows') rangeWeight = Math.pow(1 - luma, 1.5);
                    else if (range === 'highlights') rangeWeight = Math.pow(luma, 1.5);
                    else rangeWeight = Math.max(0.15, 1 - Math.abs(luma - 0.5) * 1.8);

                    const amt = fall * rangeWeight * 0.45;
                    if (mode === 'dodge') {
                        r = clamp01(r + (1 - r) * amt);
                        g = clamp01(g + (1 - g) * amt);
                        b = clamp01(b + (1 - b) * amt);
                    } else {
                        r = clamp01(r * (1 - amt));
                        g = clamp01(g * (1 - amt));
                        b = clamp01(b * (1 - amt));
                    }
                }

                layer.pixels[p4] = Math.round(r * 255);
                layer.pixels[p4 + 1] = Math.round(g * 255);
                layer.pixels[p4 + 2] = Math.round(b * 255);
            }
        }
    }

    /**
     * Local Smudge, Blur, or Sharpen brush dab.
     */
    function smudgeBlurSharpenDab(layer, docX, docY, prevDocX, prevDocY, opts = {}) {
        if (!layer || !layer.pixels || layer.locked) return;
        const mode = opts.mode || 'blur'; // 'smudge' | 'blur' | 'sharpen'
        const strength = clamp01(Number(opts.strength ?? 0.5));
        const size = Math.max(3, Number(opts.size ?? 20));
        const radius = size * 0.5;
        const hardness = clamp01(Number(opts.hardness ?? 0.5));
        const selMask = opts.selectionMask || null;

        const lw = layer.width, lh = layer.height;
        const lxC = docX - (layer.x || 0), lyC = docY - (layer.y || 0);
        const minX = Math.max(0, Math.floor(lxC - radius - 1));
        const maxX = Math.min(lw - 1, Math.ceil(lxC + radius + 1));
        const minY = Math.max(0, Math.floor(lyC - radius - 1));
        const maxY = Math.min(lh - 1, Math.ceil(lyC + radius + 1));
        const snap = layer.pixels;
        const patch = new Patch(layer, minX, minY, maxX, maxY);

        const offX = (prevDocX ?? docX) - docX;
        const offY = (prevDocY ?? docY) - docY;

        for (let ly = minY; ly <= maxY; ly++) {
            const dy = ly + (layer.y || 0);
            for (let lx = minX; lx <= maxX; lx++) {
                const dx = lx + (layer.x || 0);
                const selW = selectionWeight(selMask, dx, dy);
                if (selW <= 0) continue;

                const dist = Math.hypot(lx - lxC, ly - lyC) / radius;
                const fall = brushFalloff(dist, hardness) * strength * selW;
                if (fall <= 0) continue;

                const p4 = (ly * lw + lx) * 4;
                const o = patch.at(lx, ly);
                if (mode === 'smudge') {
                    const sx = clamp(Math.round(lx + offX), 0, lw - 1);
                    const sy = clamp(Math.round(ly + offY), 0, lh - 1);
                    const s4 = (sy * lw + sx) * 4;
                    patch.data[o] = Math.round(snap[p4] + (snap[s4] - snap[p4]) * fall);
                    patch.data[o + 1] = Math.round(snap[p4 + 1] + (snap[s4 + 1] - snap[p4 + 1]) * fall);
                    patch.data[o + 2] = Math.round(snap[p4 + 2] + (snap[s4 + 2] - snap[p4 + 2]) * fall);
                } else {
                    // 3x3 local neighborhood average
                    let ar = 0, ag = 0, ab = 0, cnt = 0;
                    for (let ky = -1; ky <= 1; ky++) {
                        const ny = clamp(ly + ky, 0, lh - 1);
                        for (let kx = -1; kx <= 1; kx++) {
                            const nx = clamp(lx + kx, 0, lw - 1);
                            const n4 = (ny * lw + nx) * 4;
                            ar += snap[n4]; ag += snap[n4 + 1]; ab += snap[n4 + 2];
                            cnt++;
                        }
                    }
                    ar /= cnt; ag /= cnt; ab /= cnt;
                    if (mode === 'blur') {
                        patch.data[o] = Math.round(snap[p4] + (ar - snap[p4]) * fall);
                        patch.data[o + 1] = Math.round(snap[p4 + 1] + (ag - snap[p4 + 1]) * fall);
                        patch.data[o + 2] = Math.round(snap[p4 + 2] + (ab - snap[p4 + 2]) * fall);
                    } else {
                        patch.data[o] = Math.round(clamp(snap[p4] + (snap[p4] - ar) * fall * 1.5, 0, 255));
                        patch.data[o + 1] = Math.round(clamp(snap[p4 + 1] + (snap[p4 + 1] - ag) * fall * 1.5, 0, 255));
                        patch.data[o + 2] = Math.round(clamp(snap[p4 + 2] + (snap[p4 + 2] - ab) * fall * 1.5, 0, 255));
                    }
                }
            }
        }
        patch.put();
    }

    /**
     * Red-Eye Removal within a clicked/dragged rectangle:
     * Identifies pixels with strong red-excess (`R / avg(G, B)`) and replaces them with natural dark pupil neutral tones
     * while preserving bright white catchlight highlights.
     */
    function redEyeReduceRect(layer, x0, y0, x1, y1, opts = {}) {
        if (!layer || !layer.pixels || layer.locked) return 0;
        const sensitivity = clamp(Number(opts.sensitivity ?? 1.5), 1.15, 2.5);
        const darken = clamp01(Number(opts.darken ?? 0.65));
        const lw = layer.width, lh = layer.height;
        const left = clamp(Math.floor(Math.min(x0, x1) - (layer.x || 0)), 0, lw - 1);
        const right = clamp(Math.ceil(Math.max(x0, x1) - (layer.x || 0)), 0, lw - 1);
        const top = clamp(Math.floor(Math.min(y0, y1) - (layer.y || 0)), 0, lh - 1);
        const bottom = clamp(Math.ceil(Math.max(y0, y1) - (layer.y || 0)), 0, lh - 1);

        const cx = (left + right) * 0.5;
        const cy = (top + bottom) * 0.5;
        const rx = Math.max(2, (right - left) * 0.5);
        const ry = Math.max(2, (bottom - top) * 0.5);
        let modified = 0;

        for (let ly = top; ly <= bottom; ly++) {
            for (let lx = left; lx <= right; lx++) {
                const normDist = Math.hypot((lx - cx) / rx, (ly - cy) / ry);
                if (normDist > 1.05) continue;
                const p4 = (ly * lw + lx) * 4;
                const r = layer.pixels[p4], g = layer.pixels[p4 + 1], b = layer.pixels[p4 + 2];
                // Preserve specular white catchlights
                if (r > 230 && g > 215 && b > 215) continue;

                const avgGB = Math.max(8, (g + b) * 0.5);
                const redRatio = r / avgGB;
                if (redRatio >= sensitivity && r > 40) {
                    const edgeFade = clamp01((1.05 - normDist) * 3);
                    const excess = clamp01((redRatio - sensitivity) / 1.2 + 0.35) * edgeFade;
                    const targetNeutral = avgGB * (1 - darken * 0.55);
                    layer.pixels[p4] = Math.round(r + (targetNeutral - r) * excess);
                    layer.pixels[p4 + 1] = Math.round(g + (targetNeutral - g) * excess * 0.5);
                    layer.pixels[p4 + 2] = Math.round(b + (targetNeutral - b) * excess * 0.5);
                    modified++;
                }
            }
        }
        return modified;
    }

    /**
     * Interactive Liquify brush stroke wrapper (push, bloat, pucker, twirl-cw, twirl-ccw, reconstruct).
     */
    function liquifyStroke(liquifyMesh, x0, y0, x1, y1, opts = {}) {
        if (!liquifyMesh) return null;
        applyLiquifyBrush(
            liquifyMesh,
            x1,
            y1,
            Math.max(4, Number(opts.radius ?? 32)),
            clamp(Number(opts.strength ?? 0.5), 0.02, 1),
            opts.mode || 'push',
            x1 - x0,
            y1 - y0
        );
        return liquifyMesh;
    }

    return {
        BrushStroke,
        warpDab,
        smoothStrokePoints,
        stampBrushDab,
        stampBrushStroke,
        floodFillBucket,
        renderGradientFill,
        cloneStampDab,
        spotHealDab,
        dodgeBurnSpongeDab,
        smudgeBlurSharpenDab,
        redEyeReduceRect,
        liquifyStroke,
    };
});
