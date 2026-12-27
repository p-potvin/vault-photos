'use strict';

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        const ColorEngine = require('./color-engine');
        const Layers = require('./layers');
        module.exports = factory(ColorEngine, Layers);
    } else {
        root.VaultEditor = root.VaultEditor || {};
        root.VaultEditor.Presets = factory(root.VaultEditor.ColorEngine, root.VaultEditor.Layers);
    }
})(typeof window !== 'undefined' ? window : globalThis, function (ColorEngine, Layers) {
    const { clamp, clamp01, parseCubeLut } = ColorEngine;
    const { defaultAdjustmentParams } = Layers;

    const EXPRESS_PRESETS = [
        {
            id: 'none',
            name: 'None',
            params: {},
        },
        {
            id: 'vivid',
            name: 'Vivid',
            params: {
                contrast: 1.14,
                saturate: 1.24,
                vibrance: 0.28,
                clarity: 0.22,
                highlights: -0.12,
                shadows: 0.14,
            },
        },
        {
            id: 'matte',
            name: 'Matte',
            params: {
                contrast: 0.92,
                blacks: 0.18,
                shadows: 0.2,
                highlights: -0.15,
                saturate: 0.88,
                curves: {
                    rgb: [
                        { x: 0, y: 0.08 },
                        { x: 0.25, y: 0.26 },
                        { x: 0.75, y: 0.74 },
                        { x: 1, y: 0.94 },
                    ],
                },
            },
        },
        {
            id: 'moody',
            name: 'Moody',
            params: {
                exposure: -0.18,
                contrast: 1.18,
                highlights: -0.28,
                shadows: -0.12,
                saturate: 0.82,
                vibrance: -0.1,
                clarity: 0.25,
                vignette: -0.28,
                warmth: -0.08,
            },
        },
        {
            id: 'cinematic',
            name: 'Cinematic',
            params: {
                contrast: 1.16,
                highlights: -0.2,
                shadows: 0.08,
                saturate: 0.92,
                splitToning: {
                    shadowHue: 195,
                    shadowSat: 0.32,
                    midHue: 35,
                    midSat: 0.08,
                    highlightHue: 38,
                    highlightSat: 0.28,
                    balance: 0.05,
                },
                vignette: -0.2,
            },
        },
        {
            id: 'vintage',
            name: 'Vintage',
            params: {
                warmth: 0.24,
                tint: 0.06,
                contrast: 0.94,
                saturate: 0.82,
                sepia: 0.22,
                blacks: 0.12,
                vignette: -0.24,
                grain: 0.16,
            },
        },
        {
            id: 'film',
            name: 'Film',
            params: {
                contrast: 1.08,
                highlights: -0.18,
                shadows: 0.12,
                warmth: 0.1,
                vibrance: 0.14,
                grain: 0.22,
                curves: {
                    rgb: [
                        { x: 0, y: 0.04 },
                        { x: 0.22, y: 0.2 },
                        { x: 0.78, y: 0.82 },
                        { x: 1, y: 0.97 },
                    ],
                },
            },
        },
        {
            id: 'portrait',
            name: 'Portrait',
            params: {
                exposure: 0.08,
                highlights: -0.16,
                shadows: 0.22,
                warmth: 0.08,
                vibrance: 0.16,
                clarity: -0.12,
                texture: -0.08,
                lumaSharpen: 0.35,
            },
        },
        {
            id: 'bw',
            name: 'B&W',
            params: {
                grayscale: 1,
                contrast: 1.2,
                highlights: -0.1,
                shadows: 0.08,
                clarity: 0.24,
                grain: 0.08,
            },
        },
        {
            id: 'warm',
            name: 'Warm',
            params: {
                warmth: 0.34,
                tint: 0.05,
                vibrance: 0.16,
                contrast: 1.05,
                highlights: -0.06,
            },
        },
        {
            id: 'cool',
            name: 'Cool',
            params: {
                warmth: -0.34,
                tint: -0.05,
                vibrance: 0.12,
                contrast: 1.06,
                clarity: 0.1,
            },
        },
        {
            id: 'high-key',
            name: 'High-key',
            params: {
                exposure: 0.35,
                brightness: 1.08,
                contrast: 0.92,
                shadows: 0.38,
                whites: 0.2,
                saturate: 0.9,
            },
        },
        {
            id: 'low-key',
            name: 'Low-key',
            params: {
                exposure: -0.35,
                contrast: 1.24,
                shadows: -0.26,
                blacks: -0.18,
                highlights: 0.1,
                vignette: -0.32,
            },
        },
    ];

    function getPreset(id) {
        return EXPRESS_PRESETS.find(p => p.id === id) || EXPRESS_PRESETS[0];
    }

    function lerp(a, b, t) {
        return a + (b - a) * t;
    }

    function blendCurves(curves, t) {
        if (!curves) return null;
        const out = {};
        for (const ch of ['rgb', 'r', 'g', 'b']) {
            if (!Array.isArray(curves[ch])) continue;
            out[ch] = curves[ch].map(pt => ({
                x: pt.x,
                y: lerp(pt.x, pt.y, t),
            }));
        }
        return out;
    }

    /**
     * Produce adjustment params with an Express preset blended at `intensity` (0..1).
     */
    function applyPresetParams(baseParams, presetId, intensity = 1) {
        const neutral = defaultAdjustmentParams();
        const out = { ...neutral, ...(baseParams || {}) };
        const preset = getPreset(presetId);
        const t = clamp01(Number(intensity ?? 1));
        out.preset = preset.id;
        out.presetIntensity = t;
        if (!preset || preset.id === 'none' || t <= 0) return out;

        const p = preset.params;
        for (const key of Object.keys(p)) {
            const target = p[key];
            if (typeof target === 'number' && typeof neutral[key] === 'number') {
                out[key] = Number(lerp(neutral[key], target, t).toFixed(4));
            } else if (key === 'curves' && target) {
                out.curves = blendCurves(target, t);
            } else if (key === 'splitToning' && target) {
                out.splitToning = {
                    ...target,
                    shadowSat: Number(((target.shadowSat || 0) * t).toFixed(4)),
                    midSat: Number(((target.midSat || 0) * t).toFixed(4)),
                    highlightSat: Number(((target.highlightSat || 0) * t).toFixed(4)),
                };
            }
        }
        return out;
    }

    /**
     * Analyze an RGBA image buffer and return balanced Auto-Enhance parameters.
     */
    function analyzeAutoEnhance(pixels, width, height) {
        const total = Math.max(1, width * height);
        const lumaBins = new Uint32Array(256);
        let rSum = 0, gSum = 0, bSum = 0, satSum = 0, lumSum = 0;
        let count = 0;

        const stride = Math.max(1, Math.floor(total / 32768));
        for (let idx = 0; idx < total; idx += stride) {
            const i = idx * 4;
            if (pixels[i + 3] < 16) continue;
            const r = pixels[i] / 255;
            const g = pixels[i + 1] / 255;
            const b = pixels[i + 2] / 255;
            const lum = clamp01(0.2126 * r + 0.7152 * g + 0.0722 * b);
            lumaBins[Math.round(lum * 255)]++;
            rSum += r;
            gSum += g;
            bSum += b;
            satSum += Math.max(r, g, b) - Math.min(r, g, b);
            lumSum += lum;
            count++;
        }

        if (!count) return {};

        const meanLum = lumSum / count;
        const meanSat = satSum / count;
        const meanR = rSum / count;
        const meanB = bSum / count;

        let acc = 0;
        let p02 = 0, p98 = 255;
        for (let b = 0; b < 256; b++) {
            acc += lumaBins[b];
            if (acc / count <= 0.02) p02 = b;
            if (acc / count < 0.98) p98 = b + 1;
        }
        const low = p02 / 255;
        const high = Math.min(1, p98 / 255);
        const span = Math.max(0.05, high - low);

        // Target midtone luminance ~0.48, stretch dynamic range gently
        const exposure = clamp(Math.log2(0.48 / Math.max(0.08, meanLum)) * 0.55, -1.0, 1.0);
        const contrast = clamp(1 + (0.82 - span) * 0.45, 0.95, 1.32);
        const shadows = low < 0.08 && meanLum < 0.42 ? clamp((0.45 - meanLum) * 0.8, 0, 0.45) : 0.08;
        const highlights = high > 0.94 ? clamp(-(high - 0.88) * 2.2, -0.45, 0) : -0.06;
        const whites = high < 0.9 ? clamp((0.94 - high) * 0.5, 0, 0.3) : 0;
        const blacks = low > 0.08 ? clamp(-(low - 0.04) * 0.5, -0.25, 0) : 0;
        const vibrance = meanSat < 0.35 ? clamp((0.38 - meanSat) * 0.75, 0.05, 0.32) : 0.06;
        const warmth = clamp((meanB - meanR) * 0.35, -0.2, 0.2);

        return {
            exposure: Number(exposure.toFixed(2)),
            contrast: Number(contrast.toFixed(2)),
            highlights: Number(highlights.toFixed(2)),
            shadows: Number(shadows.toFixed(2)),
            whites: Number(whites.toFixed(2)),
            blacks: Number(blacks.toFixed(2)),
            vibrance: Number(vibrance.toFixed(2)),
            warmth: Number(warmth.toFixed(2)),
            clarity: 0.1,
        };
    }

    function generateIdentityCubeLut(size = 8, title = 'Identity') {
        const n = clamp(Math.round(size), 2, 64);
        const lines = [`TITLE "${title}"`, `LUT_3D_SIZE ${n}`, 'DOMAIN_MIN 0.0 0.0 0.0', 'DOMAIN_MAX 1.0 1.0 1.0'];
        for (let b = 0; b < n; b++) {
            for (let g = 0; g < n; g++) {
                for (let r = 0; r < n; r++) {
                    lines.push(`${(r / (n - 1)).toFixed(6)} ${(g / (n - 1)).toFixed(6)} ${(b / (n - 1)).toFixed(6)}`);
                }
            }
        }
        return lines.join('\n');
    }

    function loadCubeLutText(cubeText) {
        return parseCubeLut(cubeText);
    }

    return {
        EXPRESS_PRESETS,
        getPreset,
        applyPresetParams,
        analyzeAutoEnhance,
        generateIdentityCubeLut,
        loadCubeLutText,
    };
});
