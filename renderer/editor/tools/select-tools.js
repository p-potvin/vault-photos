'use strict';

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        const ColorEngine = require('../color-engine');
        const Selection = require('../selection');
        module.exports = factory(ColorEngine, Selection);
    } else {
        root.VaultEditor = root.VaultEditor || {};
        root.VaultEditor.SelectTools = factory(root.VaultEditor.ColorEngine, root.VaultEditor.Selection);
    }
})(typeof window !== 'undefined' ? window : globalThis, function (ColorEngine, Selection) {
    const { clamp, clamp01, rgbToLab } = ColorEngine;
    const { blurAlpha1D } = Selection;

    /**
     * Rectangular Marquee mask (`Uint8Array`).
     */
    function createRectSelection(w, h, x0, y0, x1, y1, feather = 0) {
        const mask = new Uint8Array(w * h);
        const left = clamp(Math.floor(Math.min(x0, x1)), 0, w);
        const right = clamp(Math.ceil(Math.max(x0, x1)), 0, w);
        const top = clamp(Math.floor(Math.min(y0, y1)), 0, h);
        const bottom = clamp(Math.ceil(Math.max(y0, y1)), 0, h);
        for (let y = top; y < bottom; y++) {
            mask.fill(255, y * w + left, y * w + right);
        }
        return feather > 0 ? blurAlpha1D(mask, w, h, feather) : mask;
    }

    /**
     * Elliptical Marquee mask (`Uint8Array`) with 1px anti-aliased edge.
     */
    function createEllipseSelection(w, h, x0, y0, x1, y1, feather = 0, antiAlias = true) {
        const mask = new Uint8Array(w * h);
        const cx = (x0 + x1) * 0.5;
        const cy = (y0 + y1) * 0.5;
        const rx = Math.max(0.5, Math.abs(x1 - x0) * 0.5);
        const ry = Math.max(0.5, Math.abs(y1 - y0) * 0.5);
        const minY = clamp(Math.floor(cy - ry - 1), 0, h - 1);
        const maxY = clamp(Math.ceil(cy + ry + 1), 0, h - 1);
        const minX = clamp(Math.floor(cx - rx - 1), 0, w - 1);
        const maxX = clamp(Math.ceil(cx + rx + 1), 0, w - 1);
        const avgR = Math.max(1, (rx + ry) * 0.5);

        for (let y = minY; y <= maxY; y++) {
            const ny = (y + 0.5 - cy) / ry;
            for (let x = minX; x <= maxX; x++) {
                const nx = (x + 0.5 - cx) / rx;
                const d = Math.hypot(nx, ny);
                if (!antiAlias) {
                    if (d <= 1) mask[y * w + x] = 255;
                } else {
                    const edgeWidth = 1 / avgR;
                    const cov = clamp01((1 + edgeWidth * 0.5 - d) / edgeWidth);
                    if (cov > 0) mask[y * w + x] = Math.round(cov * 255);
                }
            }
        }
        return feather > 0 ? blurAlpha1D(mask, w, h, feather) : mask;
    }

    /**
     * Scanline Polygon / Freehand / Magnetic Lasso rasterizer (`Uint8Array`).
     */
    function createPolygonSelection(w, h, points, feather = 0) {
        const mask = new Uint8Array(w * h);
        if (!Array.isArray(points) || points.length < 3) return mask;
        let minY = h - 1, maxY = 0;
        for (const p of points) {
            if (p.y < minY) minY = Math.floor(p.y);
            if (p.y > maxY) maxY = Math.ceil(p.y);
        }
        minY = clamp(minY, 0, h - 1);
        maxY = clamp(maxY, 0, h - 1);

        const n = points.length;
        for (let y = minY; y <= maxY; y++) {
            const scanY = y + 0.5;
            const nodes = [];
            for (let i = 0, j = n - 1; i < n; j = i++) {
                const pi = points[i], pj = points[j];
                if ((pi.y < scanY && pj.y >= scanY) || (pj.y < scanY && pi.y >= scanY)) {
                    const xCross = pi.x + ((scanY - pi.y) / (pj.y - pi.y)) * (pj.x - pi.x);
                    nodes.push(xCross);
                }
            }
            nodes.sort((a, b) => a - b);
            for (let k = 0; k < nodes.length - 1; k += 2) {
                const xStart = clamp(Math.round(nodes[k]), 0, w);
                const xEnd = clamp(Math.round(nodes[k + 1]), 0, w);
                if (xEnd > xStart) mask.fill(255, y * w + xStart, y * w + xEnd);
            }
        }
        return feather > 0 ? blurAlpha1D(mask, w, h, feather) : mask;
    }

    /**
     * Precompute Sobel gradient magnitude map (`Float32Array(w * h)`) for Magnetic Lasso & Smart Select.
     */
    function computeSobelEdgeMap(rgba, w, h) {
        const luma = new Float32Array(w * h);
        for (let i = 0, p = 0; i < w * h; i++, p += 4) {
            luma[i] = 0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2];
        }
        const grad = new Float32Array(w * h);
        for (let y = 0; y < h; y++) {
            const ym = Math.max(0, y - 1), yp = Math.min(h - 1, y + 1);
            for (let x = 0; x < w; x++) {
                const xm = Math.max(0, x - 1), xp = Math.min(w - 1, x + 1);
                const tl = luma[ym * w + xm], tc = luma[ym * w + x], tr = luma[ym * w + xp];
                const ml = luma[y * w + xm], mr = luma[y * w + xp];
                const bl = luma[yp * w + xm], bc = luma[yp * w + x], br = luma[yp * w + xp];
                const gx = -tl - 2 * ml - bl + tr + 2 * mr + br;
                const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
                grad[y * w + x] = Math.hypot(gx, gy);
            }
        }
        return grad;
    }

    /**
     * Snap cursor point `(x, y)` to the strongest Sobel edge within `searchRadius`.
     */
    function snapMagneticPoint(edgeMap, w, h, x, y, searchRadius = 10) {
        const cx = clamp(Math.round(x), 0, w - 1);
        const cy = clamp(Math.round(y), 0, h - 1);
        const r = Math.max(1, Math.round(searchRadius));
        let bestX = cx, bestY = cy;
        let bestScore = -1;

        const y0 = Math.max(0, cy - r), y1 = Math.min(h - 1, cy + r);
        const x0 = Math.max(0, cx - r), x1 = Math.min(w - 1, cx + r);
        for (let sy = y0; sy <= y1; sy++) {
            for (let sx = x0; sx <= x1; sx++) {
                const dist = Math.hypot(sx - cx, sy - cy);
                if (dist > r) continue;
                // Prefer high gradient close to cursor
                const g = edgeMap[sy * w + sx];
                const score = g * (1 - 0.35 * (dist / r));
                if (score > bestScore) {
                    bestScore = score;
                    bestX = sx;
                    bestY = sy;
                }
            }
        }
        if (bestScore < 12) return { x: cx, y: cy };
        return { x: bestX, y: bestY };
    }

    /**
     * Trace a Magnetic Lasso path segment between `fromPt` and `toPt`, snapping intermediate points to Sobel edges.
     */
    function traceMagneticSegment(edgeMap, w, h, fromPt, toPt, searchRadius = 10) {
        const dist = Math.hypot(toPt.x - fromPt.x, toPt.y - fromPt.y);
        const steps = Math.max(1, Math.ceil(dist / 4));
        const pts = [];
        for (let s = 1; s <= steps; s++) {
            const t = s / steps;
            const px = fromPt.x + (toPt.x - fromPt.x) * t;
            const py = fromPt.y + (toPt.y - fromPt.y) * t;
            pts.push(snapMagneticPoint(edgeMap, w, h, px, py, searchRadius));
        }
        return pts;
    }

    /**
     * Paint onto a selection mask buffer (`Uint8Array`) along a segment `(x0,y0)->(x1,y1)`.
     */
    function paintSelectionBrush(maskData, w, h, x0, y0, x1, y1, opts = {}) {
        const radius = Math.max(1, Number(opts.radius ?? 16));
        const hardness = clamp01(Number(opts.hardness ?? 0.8));
        const subtract = !!opts.subtract;
        const dist = Math.hypot(x1 - x0, y1 - y0);
        const step = Math.max(1, radius * 0.25);
        const steps = Math.max(1, Math.ceil(dist / step));

        for (let s = 0; s <= steps; s++) {
            const t = steps === 0 ? 0 : s / steps;
            const cx = x0 + (x1 - x0) * t;
            const cy = y0 + (y1 - y0) * t;
            const minX = Math.max(0, Math.floor(cx - radius - 1));
            const maxX = Math.min(w - 1, Math.ceil(cx + radius + 1));
            const minY = Math.max(0, Math.floor(cy - radius - 1));
            const maxY = Math.min(h - 1, Math.ceil(cy + radius + 1));

            for (let y = minY; y <= maxY; y++) {
                for (let x = minX; x <= maxX; x++) {
                    const d = Math.hypot(x - cx, y - cy) / radius;
                    if (d >= 1) continue;
                    const falloff = hardness >= 0.99 ? 1 : clamp01((1 - d) / Math.max(0.01, 1 - hardness));
                    const idx = y * w + x;
                    if (subtract) {
                        maskData[idx] = Math.round(maskData[idx] * (1 - falloff));
                    } else {
                        maskData[idx] = Math.max(maskData[idx], Math.round(falloff * 255));
                    }
                }
            }
        }
        return maskData;
    }

    function colorDistance(rgba, idx4, refR, refG, refB, refA, refLab, useLab) {
        const r = rgba[idx4], g = rgba[idx4 + 1], b = rgba[idx4 + 2], a = rgba[idx4 + 3];
        if (a < 8 && refA < 8) return 0;
        if (useLab) {
            const lab = rgbToLab(r / 255, g / 255, b / 255);
            const dL = lab[0] - refLab[0];
            const da = lab[1] - refLab[1];
            const db = lab[2] - refLab[2];
            // Scale CIE76 deltaE (~0..100) into 0..255 tolerance units
            return Math.hypot(dL, da, db) * 2.55;
        }
        // Perceptually weighted Euclidean RGB distance normalized to 0..255
        const dr = r - refR, dg = g - refG, db = b - refB, da = (a - refA) * 0.5;
        return Math.sqrt(0.3 * dr * dr + 0.59 * dg * dg + 0.11 * db * db + 0.25 * da * da);
    }

    /**
     * Fuzzy / Magic Wand selection (`Uint8Array`) supporting contiguous flood-fill or global color match,
     * RGB or perceptual Lab ΔE distance, tolerance `0..255`, and anti-aliased boundary ramp.
     */
    function magicWandSelect(rgba, w, h, seedX, seedY, opts = {}) {
        const sx = clamp(Math.floor(seedX), 0, w - 1);
        const sy = clamp(Math.floor(seedY), 0, h - 1);
        const tolerance = clamp(Number(opts.tolerance ?? 32), 0, 255);
        const contiguous = opts.contiguous !== false;
        const useLab = opts.colorSpace === 'lab';
        const antiAlias = opts.antiAlias !== false;
        const feather = Math.max(0, Number(opts.feather ?? 0));

        const seed4 = (sy * w + sx) * 4;
        const refR = rgba[seed4], refG = rgba[seed4 + 1], refB = rgba[seed4 + 2], refA = rgba[seed4 + 3];
        const refLab = useLab ? rgbToLab(refR / 255, refG / 255, refB / 255) : null;
        const aaBand = antiAlias ? Math.max(2, tolerance * 0.15) : 0;

        const mask = new Uint8Array(w * h);

        if (!contiguous) {
            for (let i = 0; i < w * h; i++) {
                const dist = colorDistance(rgba, i * 4, refR, refG, refB, refA, refLab, useLab);
                if (dist <= tolerance) {
                    mask[i] = 255;
                } else if (aaBand > 0 && dist <= tolerance + aaBand) {
                    mask[i] = Math.round((1 - (dist - tolerance) / aaBand) * 255);
                }
            }
            return feather > 0 ? blurAlpha1D(mask, w, h, feather) : mask;
        }

        // Contiguous 4-connected BFS flood fill
        const visited = new Uint8Array(w * h);
        const queue = new Int32Array(w * h);
        let head = 0, tail = 0;
        const startIdx = sy * w + sx;
        visited[startIdx] = 1;
        mask[startIdx] = 255;
        queue[tail++] = startIdx;

        while (head < tail) {
            const cur = queue[head++];
            const cx = cur % w;
            const cy = (cur - cx) / w;

            const neighbors = [
                cx > 0 ? cur - 1 : -1,
                cx < w - 1 ? cur + 1 : -1,
                cy > 0 ? cur - w : -1,
                cy < h - 1 ? cur + w : -1,
            ];
            for (let n = 0; n < 4; n++) {
                const ni = neighbors[n];
                if (ni < 0 || visited[ni]) continue;
                visited[ni] = 1;
                const dist = colorDistance(rgba, ni * 4, refR, refG, refB, refA, refLab, useLab);
                if (dist <= tolerance) {
                    mask[ni] = 255;
                    queue[tail++] = ni;
                } else if (aaBand > 0 && dist <= tolerance + aaBand) {
                    mask[ni] = Math.round((1 - (dist - tolerance) / aaBand) * 255);
                }
            }
        }
        return feather > 0 ? blurAlpha1D(mask, w, h, feather) : mask;
    }

    /**
     * Smart / Quick Selection brush: edge-aware region growing seeded from painted brush stroke points,
     * halting cleanly at strong Sobel gradients and color jumps.
     */
    function quickSmartSelect(rgba, w, h, strokePoints, opts = {}) {
        const mask = new Uint8Array(w * h);
        if (!Array.isArray(strokePoints) || !strokePoints.length) return mask;

        const brushRadius = Math.max(2, Number(opts.radius ?? 12));
        const tolerance = clamp(Number(opts.tolerance ?? 38), 4, 180);
        const edgeMap = opts.edgeMap || computeSobelEdgeMap(rgba, w, h);

        // Gather mean seed color from brush stroke samples
        let rAcc = 0, gAcc = 0, bAcc = 0, seedCount = 0;
        const visited = new Uint8Array(w * h);
        const queue = new Int32Array(w * h);
        let head = 0, tail = 0;

        for (const pt of strokePoints) {
            const px = clamp(Math.round(pt.x), 0, w - 1);
            const py = clamp(Math.round(pt.y), 0, h - 1);
            const rSeed = Math.max(1, Math.round(brushRadius * 0.45));
            for (let y = Math.max(0, py - rSeed); y <= Math.min(h - 1, py + rSeed); y++) {
                for (let x = Math.max(0, px - rSeed); x <= Math.min(w - 1, px + rSeed); x++) {
                    if (Math.hypot(x - px, y - py) > rSeed) continue;
                    const idx = y * w + x;
                    const p4 = idx * 4;
                    rAcc += rgba[p4];
                    gAcc += rgba[p4 + 1];
                    bAcc += rgba[p4 + 2];
                    seedCount++;
                    if (!visited[idx]) {
                        visited[idx] = 1;
                        mask[idx] = 255;
                        queue[tail++] = idx;
                    }
                }
            }
        }
        if (!seedCount) return mask;
        const meanR = rAcc / seedCount;
        const meanG = gAcc / seedCount;
        const meanB = bAcc / seedCount;
        const maxGrowDist = Math.max(brushRadius * 4, Math.min(w, h) * 0.45);
        const originPt = strokePoints[strokePoints.length - 1];
        const edgeThreshold = Math.max(35, tolerance * 2.4);

        while (head < tail) {
            const cur = queue[head++];
            const cx = cur % w;
            const cy = (cur - cx) / w;
            if (Math.hypot(cx - originPt.x, cy - originPt.y) > maxGrowDist && strokePoints.length === 1) continue;

            const c4 = cur * 4;
            const cr = rgba[c4], cg = rgba[c4 + 1], cb = rgba[c4 + 2];

            const neighbors = [
                cx > 0 ? cur - 1 : -1,
                cx < w - 1 ? cur + 1 : -1,
                cy > 0 ? cur - w : -1,
                cy < h - 1 ? cur + w : -1,
            ];
            for (let n = 0; n < 4; n++) {
                const ni = neighbors[n];
                if (ni < 0 || visited[ni]) continue;
                visited[ni] = 1;

                // Stop at strong Sobel boundaries
                if (edgeMap[ni] > edgeThreshold) continue;

                const n4 = ni * 4;
                const drMean = rgba[n4] - meanR;
                const dgMean = rgba[n4 + 1] - meanG;
                const dbMean = rgba[n4 + 2] - meanB;
                const distMean = Math.sqrt(0.3 * drMean * drMean + 0.59 * dgMean * dgMean + 0.11 * dbMean * dbMean);

                const drStep = rgba[n4] - cr;
                const dgStep = rgba[n4 + 1] - cg;
                const dbStep = rgba[n4 + 2] - cb;
                const distStep = Math.sqrt(0.3 * drStep * drStep + 0.59 * dgStep * dgStep + 0.11 * dbStep * dbStep);

                if (distMean <= tolerance && distStep <= tolerance * 0.55) {
                    mask[ni] = 255;
                    queue[tail++] = ni;
                }
            }
        }

        // Light anti-aliased smoothing
        return blurAlpha1D(mask, w, h, 0.75);
    }

    /**
     * Remove specks and pinholes: every connected area smaller than `share` of what is selected is turned over.
     * What an object segmentation returns often has some.
     */
    function removeSpecks(mask, w, h, share = 0.002) {
        const out = new Uint8Array(mask);
        const seen = new Uint8Array(w * h);
        const stack = new Int32Array(w * h);
        const selected = mask.reduce((count, v) => count + (v >= 128), 0);
        const least = selected * share;
        for (let first = 0; first < mask.length; first++) {
            if (seen[first]) continue;
            const on = mask[first] >= 128;
            const same = i => !seen[i] && (mask[i] >= 128) === on;
            // `stack` keeps the area's pixels: those below `next` are done
            let size = 1;
            stack[0] = first;
            seen[first] = 1;
            for (let next = 0; next < size; next++) {
                const i = stack[next], x = i % w;
                for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
                    if (j < 0 || j >= mask.length || !same(j)) continue;
                    seen[j] = 1;
                    stack[size++] = j;
                }
            }
            if (size < least) for (let k = 0; k < size; k++) out[stack[k]] = on ? 0 : 255;
        }
        return out;
    }

    /**
     * Color Range: `samples` are `{ r, g, b, subtract }`; `fuzziness` is how far from them a colour may be. A `range`
     * of 'highlights', 'midtones' or 'shadows' selects by brightness instead.
     */
    function colorRangeMask(rgba, w, h, { samples = [], fuzziness = 40, range = 'sampled', invert = false } = {}) {
        const mask = new Uint8Array(w * h);
        const soft = Math.max(1, fuzziness);
        const ramp = value => clamp(value, 0, 1);
        const near = (list, p) => {
            let best = Infinity;
            for (const c of list) {
                const dr = rgba[p] - c.r, dg = rgba[p + 1] - c.g, db = rgba[p + 2] - c.b;
                best = Math.min(best, dr * dr + dg * dg + db * db);
            }
            return ramp(1.5 - Math.sqrt(best) / soft);
        };
        const wanted = samples.filter(c => !c.subtract), unwanted = samples.filter(c => c.subtract);
        for (let i = 0; i < mask.length; i++) {
            const p = i * 4;
            let value;
            if (range === 'sampled') value = near(wanted, p) * (1 - near(unwanted, p));
            else {
                const luma = 0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2];
                const bright = ramp((luma - 170) / soft + 0.5), dark = ramp((85 - luma) / soft + 0.5);
                value = range === 'highlights' ? bright : range === 'shadows' ? dark : 1 - Math.max(bright, dark);
            }
            mask[i] = Math.round((invert ? 1 - value : value) * rgba[p + 3]);
        }
        return mask;
    }

    return {
        removeSpecks,
        colorRangeMask,
        createRectSelection,
        createEllipseSelection,
        createPolygonSelection,
        computeSobelEdgeMap,
        snapMagneticPoint,
        traceMagneticSegment,
        paintSelectionBrush,
        magicWandSelect,
        quickSmartSelect,
    };
});
