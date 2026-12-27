'use strict';

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        const ColorEngine = require('./color-engine');
        module.exports = factory(ColorEngine);
    } else {
        root.VaultEditor = root.VaultEditor || {};
        root.VaultEditor.Histogram = factory(root.VaultEditor.ColorEngine);
    }
})(typeof window !== 'undefined' ? window : globalThis, function (ColorEngine) {
    const { clamp, clamp01, buildCurveLut } = ColorEngine;

    /**
     * Compute 256-bin RGB + BT.709 Luminance histogram and shadow/highlight clipping stats.
     */
    function computeHistogram(pixels, width, height) {
        const r = new Uint32Array(256);
        const g = new Uint32Array(256);
        const b = new Uint32Array(256);
        const luma = new Uint32Array(256);
        let visiblePixels = 0;
        let clippedShadows = 0;
        let clippedHighlights = 0;
        let lumaSum = 0;

        const len = Math.min(pixels.length, width * height * 4);
        for (let i = 0; i < len; i += 4) {
            if (pixels[i + 3] === 0) continue;
            visiblePixels++;
            const rv = pixels[i];
            const gv = pixels[i + 1];
            const bv = pixels[i + 2];
            r[rv]++;
            g[gv]++;
            b[bv]++;
            const lv = clamp(Math.round(0.2126 * rv + 0.7152 * gv + 0.0722 * bv), 0, 255);
            luma[lv]++;
            lumaSum += lv;
            if (rv <= 1 && gv <= 1 && bv <= 1) clippedShadows++;
            if (rv >= 254 && gv >= 254 && bv >= 254) clippedHighlights++;
        }

        // Ignore extremal bins 0 & 255 for vertical auto-scaling so clipped spikes don't flatten the chart
        let peak = 1;
        for (let i = 1; i < 255; i++) {
            peak = Math.max(peak, r[i], g[i], b[i], luma[i]);
        }
        let maxAll = peak;
        maxAll = Math.max(maxAll, r[0], g[0], b[0], luma[0], r[255], g[255], b[255]);

        let median = 128;
        if (visiblePixels > 0) {
            const half = visiblePixels * 0.5;
            let acc = 0;
            for (let i = 0; i < 256; i++) {
                acc += luma[i];
                if (acc >= half) {
                    median = i;
                    break;
                }
            }
        }

        return {
            r,
            g,
            b,
            luma,
            peak,
            maxAll,
            visiblePixels,
            meanLuma: visiblePixels ? lumaSum / visiblePixels : 0,
            medianLuma: median,
            clippedShadows,
            clippedHighlights,
            shadowClipRatio: visiblePixels ? clippedShadows / visiblePixels : 0,
            highlightClipRatio: visiblePixels ? clippedHighlights / visiblePixels : 0,
        };
    }

    function findPercentileBounds(bins, total, clipPct = 0.005) {
        if (!total) return { low: 0, high: 1 };
        const loTarget = total * clipPct;
        const hiTarget = total * (1 - clipPct);
        let acc = 0;
        let lowBin = 0;
        let highBin = 255;
        for (let i = 0; i < 256; i++) {
            acc += bins[i];
            if (acc <= loTarget) lowBin = i;
            if (acc < hiTarget) highBin = Math.min(255, i + 1);
        }
        if (highBin <= lowBin + 4) {
            lowBin = 0;
            highBin = 255;
        }
        return { low: Number((lowBin / 255).toFixed(3)), high: Number((highBin / 255).toFixed(3)) };
    }

    /**
     * Compute Auto-Levels parameters from a computed histogram.
     */
    function autoLevelsFromHistogram(hist, clipPct = 0.005) {
        if (!hist || !hist.visiblePixels) {
            return {
                inBlack: 0, inGamma: 1, inWhite: 1, outBlack: 0, outWhite: 1,
                rInBlack: 0, rInWhite: 1, gInBlack: 0, gInWhite: 1, bInBlack: 0, bInWhite: 1,
            };
        }
        const tot = hist.visiblePixels;
        const lumB = findPercentileBounds(hist.luma, tot, clipPct);
        const rB = findPercentileBounds(hist.r, tot, clipPct);
        const gB = findPercentileBounds(hist.g, tot, clipPct);
        const bB = findPercentileBounds(hist.b, tot, clipPct);
        const midNorm = clamp((hist.medianLuma / 255 - lumB.low) / Math.max(0.05, lumB.high - lumB.low), 0.15, 0.85);
        const gamma = clamp(Math.log(0.5) / Math.log(midNorm), 0.5, 2.0);

        return {
            inBlack: lumB.low,
            inWhite: lumB.high,
            inGamma: Number((1 / gamma).toFixed(2)),
            outBlack: 0,
            outWhite: 1,
            rInBlack: rB.low,
            rInWhite: rB.high,
            gInBlack: gB.low,
            gInWhite: gB.high,
            bInBlack: bB.low,
            bInWhite: bB.high,
        };
    }

    /**
     * Render RGB + Luminance histogram to a 2D canvas element.
     */
    function renderHistogramToCanvas(canvas, hist, opts = {}) {
        if (!canvas || !hist) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const w = canvas.width;
        const h = canvas.height;
        ctx.clearRect(0, 0, w, h);

        const peak = Math.max(1, hist.peak);
        const mode = opts.channel || 'rgb'; // 'rgb' | 'luma' | 'r' | 'g' | 'b'

        const drawChannel = (bins, fillStyle, strokeStyle) => {
            ctx.beginPath();
            ctx.moveTo(0, h);
            for (let i = 0; i < 256; i++) {
                const x = (i / 255) * w;
                const norm = Math.min(1, bins[i] / peak);
                const y = h - norm * (h - 4);
                ctx.lineTo(x, y);
            }
            ctx.lineTo(w, h);
            ctx.closePath();
            if (fillStyle) {
                ctx.fillStyle = fillStyle;
                ctx.fill();
            }
            if (strokeStyle) {
                ctx.strokeStyle = strokeStyle;
                ctx.lineWidth = 1.2;
                ctx.stroke();
            }
        };

        if (mode === 'rgb') {
            drawChannel(hist.r, 'rgba(220, 62, 62, 0.22)', 'rgba(220, 62, 62, 0.72)');
            drawChannel(hist.g, 'rgba(46, 160, 67, 0.22)', 'rgba(46, 160, 67, 0.72)');
            drawChannel(hist.b, 'rgba(56, 132, 244, 0.22)', 'rgba(56, 132, 244, 0.72)');
            drawChannel(hist.luma, 'rgba(80, 84, 96, 0.16)', 'rgba(40, 44, 52, 0.65)');
        } else if (mode === 'r') {
            drawChannel(hist.r, 'rgba(220, 62, 62, 0.30)', 'rgba(220, 62, 62, 0.9)');
        } else if (mode === 'g') {
            drawChannel(hist.g, 'rgba(46, 160, 67, 0.30)', 'rgba(46, 160, 67, 0.9)');
        } else if (mode === 'b') {
            drawChannel(hist.b, 'rgba(56, 132, 244, 0.30)', 'rgba(56, 132, 244, 0.9)');
        } else {
            drawChannel(hist.luma, 'rgba(90, 94, 108, 0.28)', 'rgba(30, 34, 42, 0.85)');
        }
    }

    // ── Tone Curve Control Point Helpers ────────────────────────────────────
    function defaultCurvePoints() {
        return [{ x: 0, y: 0 }, { x: 1, y: 1 }];
    }

    function normalizeCurvePoints(points) {
        if (!Array.isArray(points) || points.length < 2) return defaultCurvePoints();
        return points
            .map(p => ({ x: Number(clamp01(p.x).toFixed(4)), y: Number(clamp01(p.y).toFixed(4)) }))
            .sort((a, b) => a.x - b.x);
    }

    function addOrUpdateCurvePoint(points, x, y, index = -1) {
        const pts = normalizeCurvePoints(points).map(p => ({ ...p }));
        const nx = Number(clamp01(x).toFixed(4));
        const ny = Number(clamp01(y).toFixed(4));
        if (index >= 0 && index < pts.length) {
            if (index === 0) pts[0] = { x: 0, y: ny };
            else if (index === pts.length - 1) pts[pts.length - 1] = { x: 1, y: ny };
            else {
                const minX = pts[index - 1].x + 0.01;
                const maxX = pts[index + 1].x - 0.01;
                pts[index] = { x: clamp(nx, minX, maxX), y: ny };
            }
            return pts;
        }
        const hitIdx = pts.findIndex(p => Math.abs(p.x - nx) < 0.025);
        if (hitIdx !== -1) {
            return addOrUpdateCurvePoint(pts, nx, ny, hitIdx);
        }
        pts.push({ x: nx, y: ny });
        return pts.sort((a, b) => a.x - b.x);
    }

    function removeCurvePoint(points, index) {
        const pts = normalizeCurvePoints(points);
        if (pts.length <= 2 || index <= 0 || index >= pts.length - 1) return pts;
        return pts.filter((_, i) => i !== index);
    }

    function renderCurveEditorToCanvas(canvas, points, hist = null, channel = 'rgb') {
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const w = canvas.width;
        const h = canvas.height;
        ctx.clearRect(0, 0, w, h);

        if (hist) {
            renderHistogramToCanvas(canvas, hist, { channel });
        }

        // Quarter grid lines
        ctx.save();
        ctx.strokeStyle = 'rgba(120, 124, 136, 0.25)';
        ctx.lineWidth = 1;
        for (let g = 1; g <= 3; g++) {
            const gx = (g / 4) * w;
            const gy = (g / 4) * h;
            ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, h); ctx.stroke();
            ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(w, gy); ctx.stroke();
        }
        // Diagonal baseline
        ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.moveTo(0, h); ctx.lineTo(w, 0); ctx.stroke();
        ctx.restore();

        // Spline LUT curve
        const lut = buildCurveLut(points);
        const strokeMap = {
            rgb: '#5b3df5',
            r: '#dc3e3e',
            g: '#2ea043',
            b: '#3884f4',
        };
        ctx.save();
        ctx.strokeStyle = strokeMap[channel] || strokeMap.rgb;
        ctx.lineWidth = 2;
        ctx.beginPath();
        for (let i = 0; i < 256; i++) {
            const cx = (i / 255) * w;
            const cy = (1 - lut[i]) * h;
            if (i === 0) ctx.moveTo(cx, cy);
            else ctx.lineTo(cx, cy);
        }
        ctx.stroke();

        const pts = normalizeCurvePoints(points);
        for (const pt of pts) {
            const px = pt.x * w;
            const py = (1 - pt.y) * h;
            ctx.fillStyle = '#ffffff';
            ctx.strokeStyle = strokeMap[channel] || strokeMap.rgb;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(px, py, 4, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
        }
        ctx.restore();
    }

    return {
        computeHistogram,
        autoLevelsFromHistogram,
        renderHistogramToCanvas,
        defaultCurvePoints,
        normalizeCurvePoints,
        addOrUpdateCurvePoint,
        removeCurvePoint,
        renderCurveEditorToCanvas,
    };
});
