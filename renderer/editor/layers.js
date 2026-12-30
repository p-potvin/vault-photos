'use strict';

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        const ColorEngine = require('./color-engine');
        module.exports = factory(ColorEngine, () => require('./layer-styles'));
    } else {
        root.VaultEditor = root.VaultEditor || {};
        root.VaultEditor.Layers = factory(root.VaultEditor.ColorEngine, () => root.VaultEditor.LayerStyles);
    }
})(typeof window !== 'undefined' ? window : globalThis, function (ColorEngine, LayerStyles) {
    const { clamp, clamp01, hexToRgb } = ColorEngine;

    /** Only for groups: the layers in it work on what is below the group, as if there were no group. */
    const PASS_THROUGH = 'pass-through';
    const BLEND_MODES = [
        'normal',
        'multiply',
        'screen',
        'overlay',
        'darken',
        'lighten',
        'color-dodge',
        'color-burn',
        'hard-light',
        'soft-light',
        'difference',
        'exclusion',
        'hue',
        'saturation',
        'color',
        'luminosity',
    ];

    let _nextLayerId = 1;
    /** Keep an opened project's ids from colliding with the ones given out next. */
    function reserveLayerId(id) {
        const used = Number(/_(\d+)$/.exec(String(id || ''))?.[1]);
        if (Number.isSafeInteger(used) && used >= _nextLayerId) _nextLayerId = used + 1;
    }

    function nextLayerId(prefix = 'layer') {
        return `${prefix}_${_nextLayerId++}`;
    }

    // ── W3C / Photoshop Non-Separable Blend Helpers (HSL Lum/Sat) ───────────
    function lum(r, g, b) {
        return 0.3 * r + 0.59 * g + 0.11 * b;
    }

    function clipColor(r, g, b) {
        const l = lum(r, g, b);
        const n = Math.min(r, g, b);
        const x = Math.max(r, g, b);
        if (n < 0 && l - n > 1e-7) {
            const k = l / (l - n);
            r = l + (r - l) * k;
            g = l + (g - l) * k;
            b = l + (b - l) * k;
        }
        if (x > 1 && x - l > 1e-7) {
            const k = (1 - l) / (x - l);
            r = l + (r - l) * k;
            g = l + (g - l) * k;
            b = l + (b - l) * k;
        }
        return [clamp01(r), clamp01(g), clamp01(b)];
    }

    function setLum(r, g, b, targetLum) {
        const d = targetLum - lum(r, g, b);
        return clipColor(r + d, g + d, b + d);
    }

    function sat(r, g, b) {
        return Math.max(r, g, b) - Math.min(r, g, b);
    }

    function setSat(r, g, b, s) {
        const arr = [
            { idx: 0, v: r },
            { idx: 1, v: g },
            { idx: 2, v: b },
        ].sort((a, b2) => a.v - b2.v);
        if (arr[2].v > arr[0].v) {
            arr[1].v = ((arr[1].v - arr[0].v) * s) / (arr[2].v - arr[0].v);
            arr[2].v = s;
        } else {
            arr[1].v = 0;
            arr[2].v = 0;
        }
        arr[0].v = 0;
        const out = [0, 0, 0];
        out[arr[0].idx] = arr[0].v;
        out[arr[1].idx] = arr[1].v;
        out[arr[2].idx] = arr[2].v;
        return out;
    }

    function softLightChannel(cb, cs) {
        if (cs <= 0.5) {
            return cb - (1 - 2 * cs) * cb * (1 - cb);
        }
        const d = cb <= 0.25 ? ((16 * cb - 12) * cb + 4) * cb : Math.sqrt(cb);
        return cb + (2 * cs - 1) * (d - cb);
    }

    function blendChannel(mode, cb, cs) {
        switch (mode) {
            case 'multiply': return cb * cs;
            case 'screen': return cb + cs - cb * cs;
            case 'overlay': return cb < 0.5 ? 2 * cb * cs : 1 - 2 * (1 - cb) * (1 - cs);
            case 'darken': return Math.min(cb, cs);
            case 'lighten': return Math.max(cb, cs);
            case 'color-dodge':
                if (cb === 0) return 0;
                if (cs >= 1) return 1;
                return Math.min(1, cb / (1 - cs));
            case 'color-burn':
                if (cb >= 1) return 1;
                if (cs <= 0) return 0;
                return 1 - Math.min(1, (1 - cb) / cs);
            case 'hard-light': return cs < 0.5 ? 2 * cb * cs : 1 - 2 * (1 - cb) * (1 - cs);
            case 'soft-light': return softLightChannel(cb, cs);
            case 'difference': return Math.abs(cb - cs);
            case 'exclusion': return cb + cs - 2 * cb * cs;
            default: return cs;
        }
    }

    function blendRgb(mode, br, bg, bb, sr, sg, sb) {
        if (!mode || mode === 'normal') return [sr, sg, sb];
        if (mode === 'hue') {
            const s = setSat(sr, sg, sb, sat(br, bg, bb));
            return setLum(s[0], s[1], s[2], lum(br, bg, bb));
        }
        if (mode === 'saturation') {
            const s = setSat(br, bg, bb, sat(sr, sg, sb));
            return setLum(s[0], s[1], s[2], lum(br, bg, bb));
        }
        if (mode === 'color') {
            return setLum(sr, sg, sb, lum(br, bg, bb));
        }
        if (mode === 'luminosity') {
            return setLum(br, bg, bb, lum(sr, sg, sb));
        }
        return [
            blendChannel(mode, br, sr),
            blendChannel(mode, bg, sg),
            blendChannel(mode, bb, sb),
        ];
    }

    // ── Default Adjustment Params ───────────────────────────────────────────
    function defaultAdjustmentParams() {
        return {
            // Light & Tone
            brightness: 1,       // 0.5..1.5 (1 = neutral, matches #pe-brightness)
            contrast: 1,         // 0.5..1.5 (1 = neutral, matches #pe-contrast)
            exposure: 0,         // -2..2 EV
            highlights: 0,       // -1..1
            shadows: 0,          // -1..1
            whites: 0,           // -1..1
            blacks: 0,           // -1..1
            gamma: 1,            // 0.2..3.0
            luminosity: 0,       // -1..1 (perceptual Lab L*)
            levels: {
                inBlack: 0, inGamma: 1, inWhite: 1, outBlack: 0, outWhite: 1,
                rInBlack: 0, rInWhite: 1, gInBlack: 0, gInWhite: 1, bInBlack: 0, bInWhite: 1,
            },
            curves: null,        // { rgb: [{x,y}], r: [{x,y}], g: [{x,y}], b: [{x,y}] }
            hdrToneMap: 'none',  // 'none' | 'aces' | 'filmic' | 'reinhard'
            hdrLook: 0,          // 0..1 local contrast HDR look
            sdrRolloff: 0,       // 0..1 highlight rolloff & gamut clamp
            // Color
            warmth: 0,           // -1..1 (matches #pe-warmth)
            tint: 0,             // -1..1
            saturate: 1,         // 0..2 (1 = neutral, matches #pe-saturate)
            vibrance: 0,         // -1..1
            hue: 0,              // -180..180 degrees
            hslBands: null,      // 8 bands: red, orange, yellow, green, aqua, blue, purple, magenta { h, s, l }
            colorBalance: null,  // { shadows: [0,0,0], midtones: [0,0,0], highlights: [0,0,0] }
            channelMixer: null,  // { r: [1,0,0], g: [0,1,0], b: [0,0,1] }
            splitToning: null,   // { shadowHue, shadowSat, midHue, midSat, highlightHue, highlightSat, balance }
            bwMixer: null,       // { enabled: false, r: 0.3, y: 0.59, g: 0.4, c: 0.5, b: 0.2, m: 0.3 }
            grayscale: 0,        // 0..1
            sepia: 0,            // 0..1
            invert: 0,           // 0..1
            posterize: 0,        // 0 (off) or 2..32 levels
            threshold: 0,        // 0 (off) or 1..254
            lut: null,           // parsed .cube LUT object
            lutIntensity: 1,     // 0..1
            preset: 'none',
            presetIntensity: 1,
            // Detail, Denoise & Blur
            sharpen: 0,          // 0..3
            lumaSharpen: 0,      // 0..3 (YCbCr luminance-only sharpen)
            highPass: 0,         // 0..10 radius
            clarity: 0,          // -1..1
            texture: 0,          // -1..1
            dehaze: 0,           // -1..1
            denoiseLuma: 0,      // 0..1
            denoiseColor: 0,     // 0..1
            blur: 0,             // 0..50 px Gaussian blur (matches #pe-blur)
            blurMode: 'gaussian', // 'gaussian' | 'box' | 'motion' | 'radial' | 'surface' | 'tilt-shift' | 'bokeh'
            blurAngle: 0,        // degrees for motion / tilt-shift
            blurFocus: 0.5,      // normalized center for radial / tilt-shift / depth bokeh
            depthMap: null,      // optional Uint8Array depth map for lens bokeh
            // Warp & Stylize
            lensDistortion: 0,   // -1..1 barrel/pincushion
            swirl: 0,            // -3.14..3.14 radians
            pinch: 0,            // -1..1 pinch/spherize
            waveAmp: 0,          // 0..50 px
            waveFreq: 4,         // cycles
            polarCoords: 'none', // 'none' | 'rect-to-polar' | 'polar-to-rect'
            perspectiveCorners: null, // [[x0,y0],[x1,y1],[x2,y2],[x3,y3]] normalized
            bezierGrid: null,    // 4x4 control grid
            liquifyMesh: null,   // Float32Array(w * h * 2) displacement dx, dy
            vignette: 0,         // -1..1
            grain: 0,            // 0..1
            chromaticAberration: 0, // -10..10 px
            halftone: 0,         // 0 or dot size 2..24
            pixelate: 0,         // 0 or block size 2..64
            oilPaint: 0,         // 0 or Kuwahara radius 1..6
            emboss: 0,           // 0..1
            edgeDetect: 'none',  // 'none' | 'sobel' | 'canny'
            glitch: 0,           // 0..1
            duotone: null,       // { dark: '#1a1033', light: '#f6d365', amount: 1 }
            frame: null,         // { width: 0, color: '#ffffff', watermark: '' }
        };
    }

    function isNeutralAdjustments(p) {
        if (!p) return true;
        return (
            (!p.preset || p.preset === 'none' || p.presetIntensity === 0) &&
            p.brightness === 1 && p.contrast === 1 && p.exposure === 0 &&
            p.highlights === 0 && p.shadows === 0 && p.whites === 0 && p.blacks === 0 &&
            p.gamma === 1 && p.luminosity === 0 &&
            (!p.levels || (p.levels.inBlack === 0 && p.levels.inGamma === 1 && p.levels.inWhite === 1 &&
                p.levels.outBlack === 0 && p.levels.outWhite === 1 &&
                p.levels.rInBlack === 0 && p.levels.rInWhite === 1 &&
                p.levels.gInBlack === 0 && p.levels.gInWhite === 1 &&
                p.levels.bInBlack === 0 && p.levels.bInWhite === 1)) &&
            !p.curves && p.hdrToneMap === 'none' && p.hdrLook === 0 && p.sdrRolloff === 0 &&
            p.warmth === 0 && p.tint === 0 && p.saturate === 1 && p.vibrance === 0 && p.hue === 0 &&
            !p.hslBands && !p.colorBalance && !p.channelMixer && !p.splitToning &&
            (!p.bwMixer || !p.bwMixer.enabled) &&
            p.grayscale === 0 && p.sepia === 0 && p.invert === 0 &&
            !p.posterize && !p.threshold && !p.lut &&
            p.sharpen === 0 && p.lumaSharpen === 0 && p.highPass === 0 &&
            p.clarity === 0 && p.texture === 0 && p.dehaze === 0 &&
            p.denoiseLuma === 0 && p.denoiseColor === 0 && p.blur === 0 &&
            p.lensDistortion === 0 && p.swirl === 0 && p.pinch === 0 && p.waveAmp === 0 &&
            p.polarCoords === 'none' && !p.perspectiveCorners && !p.bezierGrid && !p.liquifyMesh &&
            p.vignette === 0 && p.grain === 0 && p.chromaticAberration === 0 &&
            !p.halftone && !p.pixelate && !p.oilPaint && p.emboss === 0 &&
            p.edgeDetect === 'none' && p.glitch === 0 && !p.duotone && !(p.frame?.width > 0 || p.frame?.watermark)
        );
    }

    // ── Layer Constructors ──────────────────────────────────────────────────
    function createRasterLayer(opts = {}) {
        const width = Math.max(1, Math.round(opts.width || 1));
        const height = Math.max(1, Math.round(opts.height || 1));
        const pixels = opts.pixels instanceof Uint8ClampedArray
            ? new Uint8ClampedArray(opts.pixels)
            : opts.pixels
                ? new Uint8ClampedArray(opts.pixels)
                : new Uint8ClampedArray(width * height * 4);
        return {
            id: opts.id || nextLayerId('raster'),
            type: 'raster',
            name: opts.name || 'Layer',
            visible: opts.visible !== false,
            opacity: clamp01(opts.opacity ?? 1),
            blendMode: BLEND_MODES.includes(opts.blendMode) ? opts.blendMode : 'normal',
            locked: !!opts.locked,
            clipToBelow: !!opts.clipToBelow,
            styles: opts.styles || null,
            x: Math.round(opts.x || 0),
            y: Math.round(opts.y || 0),
            width,
            height,
            pixels,
            mask: opts.mask ? cloneMask(opts.mask) : null,
        };
    }

    function createAdjustmentLayer(opts = {}) {
        return {
            id: opts.id || nextLayerId('adj'),
            type: 'adjustment',
            name: opts.name || 'Adjustments',
            visible: opts.visible !== false,
            opacity: clamp01(opts.opacity ?? 1),
            blendMode: BLEND_MODES.includes(opts.blendMode) ? opts.blendMode : 'normal',
            locked: !!opts.locked,
            clipToBelow: !!opts.clipToBelow,
            styles: opts.styles || null,
            params: { ...defaultAdjustmentParams(), ...(opts.params || {}) },
            mask: opts.mask ? cloneMask(opts.mask) : null,
        };
    }

    /** The CSS font of a text. In quotes, the names every system has would mean a font that is really called that. */
    function fontOf({ fontStyle = 'normal', fontWeight = '700', fontSize, fontFamily = 'sans-serif' }) {
        const family = /^(sans-serif|serif|monospace|cursive|fantasy|system-ui)$/.test(fontFamily) ? fontFamily : JSON.stringify(fontFamily);
        return `${fontStyle} ${fontWeight} ${fontSize}px ${family}`;
    }

    function createTextLayer(opts = {}) {
        const width = Math.max(1, Math.round(opts.width || 256));
        const height = Math.max(1, Math.round(opts.height || 128));
        const layer = {
            id: opts.id || nextLayerId('text'),
            type: 'text',
            name: opts.name || (opts.text ? String(opts.text).slice(0, 24) : 'Text'),
            visible: opts.visible !== false,
            opacity: clamp01(opts.opacity ?? 1),
            blendMode: BLEND_MODES.includes(opts.blendMode) ? opts.blendMode : 'normal',
            locked: !!opts.locked,
            clipToBelow: !!opts.clipToBelow,
            styles: opts.styles || null,
            x: Math.round(opts.x || 0),
            y: Math.round(opts.y || 0),
            width,
            height,
            textMeta: {
                text: String(opts.text ?? opts.textMeta?.text ?? 'Text'),
                fontFamily: opts.fontFamily || opts.textMeta?.fontFamily || 'sans-serif',
                fontSize: Math.max(6, Number(opts.fontSize || opts.textMeta?.fontSize || 32)),
                fontWeight: opts.fontWeight || opts.textMeta?.fontWeight || '700',
                fontStyle: opts.fontStyle || opts.textMeta?.fontStyle || 'normal',
                color: opts.color || opts.textMeta?.color || '#ffffff',
                strokeColor: opts.strokeColor ?? opts.textMeta?.strokeColor ?? 'rgba(0,0,0,0.65)',
                strokeWidth: Number(opts.strokeWidth ?? opts.textMeta?.strokeWidth ?? 2),
                align: opts.align || opts.textMeta?.align || 'left',
                tx: Number(opts.tx ?? opts.textMeta?.tx ?? 16),
                ty: Number(opts.ty ?? opts.textMeta?.ty ?? 48),
            },
            pixels: opts.pixels ? new Uint8ClampedArray(opts.pixels) : new Uint8ClampedArray(width * height * 4),
            mask: opts.mask ? cloneMask(opts.mask) : null,
        };
        if (!opts.pixels) rasterizeTextLayerInPlace(layer);
        return layer;
    }

    function createShapeLayer(opts = {}) {
        const width = Math.max(1, Math.round(opts.width || 256));
        const height = Math.max(1, Math.round(opts.height || 256));
        const layer = {
            id: opts.id || nextLayerId('shape'),
            type: 'shape',
            name: opts.name || (opts.kind ? opts.kind[0].toUpperCase() + opts.kind.slice(1) : 'Shape'),
            visible: opts.visible !== false,
            opacity: clamp01(opts.opacity ?? 1),
            blendMode: BLEND_MODES.includes(opts.blendMode) ? opts.blendMode : 'normal',
            locked: !!opts.locked,
            clipToBelow: !!opts.clipToBelow,
            styles: opts.styles || null,
            x: Math.round(opts.x || 0),
            y: Math.round(opts.y || 0),
            width,
            height,
            shapeMeta: {
                kind: opts.kind || opts.shapeMeta?.kind || 'arrow',
                x1: Number(opts.x1 ?? opts.shapeMeta?.x1 ?? 16),
                y1: Number(opts.y1 ?? opts.shapeMeta?.y1 ?? 16),
                x2: Number(opts.x2 ?? opts.shapeMeta?.x2 ?? Math.max(32, width - 16)),
                y2: Number(opts.y2 ?? opts.shapeMeta?.y2 ?? Math.max(32, height - 16)),
                strokeColor: opts.strokeColor || opts.shapeMeta?.strokeColor || '#ff3355',
                fillColor: opts.fillColor ?? opts.shapeMeta?.fillColor ?? 'transparent',
                strokeWidth: Math.max(1, Number(opts.strokeWidth ?? opts.shapeMeta?.strokeWidth ?? 4)),
                label: opts.label || opts.shapeMeta?.label || '',
            },
            pixels: opts.pixels ? new Uint8ClampedArray(opts.pixels) : new Uint8ClampedArray(width * height * 4),
            mask: opts.mask ? cloneMask(opts.mask) : null,
        };
        if (!opts.pixels) rasterizeShapeLayerInPlace(layer);
        return layer;
    }

    function createGroupLayer(opts = {}) {
        return {
            id: opts.id || nextLayerId('group'),
            type: 'group',
            name: opts.name || 'Group',
            visible: opts.visible !== false,
            opacity: clamp01(opts.opacity ?? 1),
            blendMode: [PASS_THROUGH, ...BLEND_MODES].includes(opts.blendMode) ? opts.blendMode : 'normal',
            locked: !!opts.locked,
            clipToBelow: !!opts.clipToBelow,
            styles: opts.styles || null,
            expanded: opts.expanded !== false,
            children: Array.isArray(opts.children) ? opts.children.map(child => cloneLayer(child)) : [],
            mask: opts.mask ? cloneMask(opts.mask) : null,
        };
    }

    // ── Vector/Text Software & Canvas2D Rasterizers ─────────────────────────
    function drawSoftwareLine(pixels, w, h, x0, y0, x1, y1, rgba, thickness) {
        const half = Math.max(0.5, thickness * 0.5);
        const minX = Math.max(0, Math.floor(Math.min(x0, x1) - half - 1));
        const maxX = Math.min(w - 1, Math.ceil(Math.max(x0, x1) + half + 1));
        const minY = Math.max(0, Math.floor(Math.min(y0, y1) - half - 1));
        const maxY = Math.min(h - 1, Math.ceil(Math.max(y0, y1) + half + 1));
        const dx = x1 - x0, dy = y1 - y0;
        const len2 = dx * dx + dy * dy;
        for (let py = minY; py <= maxY; py++) {
            for (let px = minX; px <= maxX; px++) {
                const t = len2 > 1e-6 ? clamp01(((px - x0) * dx + (py - y0) * dy) / len2) : 0;
                const cx = x0 + t * dx, cy = y0 + t * dy;
                const dist = Math.hypot(px - cx, py - cy);
                if (dist <= half + 0.5) {
                    const cov = clamp01(half + 0.5 - dist);
                    const idx = (py * w + px) * 4;
                    const sa = (rgba[3] / 255) * cov;
                    const da = pixels[idx + 3] / 255;
                    const oa = sa + da * (1 - sa);
                    if (oa > 0) {
                        pixels[idx] = Math.round((rgba[0] * sa + pixels[idx] * da * (1 - sa)) / oa);
                        pixels[idx + 1] = Math.round((rgba[1] * sa + pixels[idx + 1] * da * (1 - sa)) / oa);
                        pixels[idx + 2] = Math.round((rgba[2] * sa + pixels[idx + 2] * da * (1 - sa)) / oa);
                        pixels[idx + 3] = Math.round(oa * 255);
                    }
                }
            }
        }
    }

    function rasterizeTextLayerInPlace(layer) {
        if (!layer || layer.type !== 'text') return layer;
        const { width, height, textMeta } = layer;
        if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
            const c = document.createElement('canvas');
            c.width = width;
            c.height = height;
            const ctx = c.getContext('2d');
            if (ctx) {
                ctx.clearRect(0, 0, width, height);
                ctx.font = fontOf(textMeta);
                ctx.textAlign = textMeta.align || 'left';
                ctx.fillStyle = textMeta.color || '#ffffff';
                const lines = String(textMeta.text || '').split(/\r?\n/);
                const lh = textMeta.fontSize * 1.25;
                lines.forEach((line, idx) => {
                    const y = textMeta.ty + idx * lh;
                    if (textMeta.strokeWidth > 0 && textMeta.strokeColor) {
                        ctx.strokeStyle = textMeta.strokeColor;
                        ctx.lineWidth = textMeta.strokeWidth;
                        ctx.lineJoin = 'round';
                        ctx.strokeText(line, textMeta.tx, y);
                    }
                    ctx.fillText(line, textMeta.tx, y);
                });
                layer.pixels = new Uint8ClampedArray(ctx.getImageData(0, 0, width, height).data);
                return layer;
            }
        }
        // Headless Node fallback without DOM canvas: stamp deterministic glyph blocks per character
        const buf = new Uint8ClampedArray(width * height * 4);
        const rgb = hexToRgb(textMeta.color || '#ffffff');
        const text = String(textMeta.text || '');
        const charW = Math.max(4, Math.round(textMeta.fontSize * 0.55));
        const charH = Math.max(6, Math.round(textMeta.fontSize * 0.8));
        let cx = Math.round(textMeta.tx);
        const cy = Math.round(textMeta.ty - charH);
        for (let i = 0; i < text.length; i++) {
            if (text[i] !== ' ') {
                for (let y = Math.max(0, cy); y < Math.min(height, cy + charH); y++) {
                    for (let x = Math.max(0, cx); x < Math.min(width, cx + charW - 2); x++) {
                        const idx = (y * width + x) * 4;
                        buf[idx] = rgb[0];
                        buf[idx + 1] = rgb[1];
                        buf[idx + 2] = rgb[2];
                        buf[idx + 3] = 255;
                    }
                }
            }
            cx += charW;
        }
        layer.pixels = buf;
        return layer;
    }

    function rasterizeShapeLayerInPlace(layer) {
        if (!layer || layer.type !== 'shape') return layer;
        const { width, height, shapeMeta } = layer;
        const { kind, x1, y1, x2, y2, strokeColor, fillColor, strokeWidth, label } = shapeMeta;
        if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
            const c = document.createElement('canvas');
            c.width = width;
            c.height = height;
            const ctx = c.getContext('2d');
            if (ctx) {
                ctx.clearRect(0, 0, width, height);
                ctx.strokeStyle = strokeColor || '#ff3355';
                ctx.lineWidth = strokeWidth || 4;
                ctx.lineCap = 'round';
                ctx.lineJoin = 'round';
                const hasFill = fillColor && fillColor !== 'transparent' && fillColor !== 'none';
                if (hasFill) ctx.fillStyle = fillColor;
                const rx = Math.min(x1, x2), ry = Math.min(y1, y2);
                const rw = Math.abs(x2 - x1), rh = Math.abs(y2 - y1);
                if (kind === 'rect' || kind === 'callout') {
                    ctx.beginPath();
                    ctx.rect(rx, ry, rw, rh);
                    if (hasFill) ctx.fill();
                    ctx.stroke();
                    if (kind === 'callout') {
                        ctx.beginPath();
                        ctx.moveTo(rx + Math.min(24, rw * 0.25), ry + rh);
                        ctx.lineTo(rx + Math.min(12, rw * 0.1), ry + rh + 16);
                        ctx.lineTo(rx + Math.min(40, rw * 0.45), ry + rh);
                        if (hasFill) ctx.fill();
                        ctx.stroke();
                        if (label) {
                            ctx.fillStyle = strokeColor || '#111318';
                            ctx.font = '600 14px sans-serif';
                            ctx.fillText(label, rx + 8, ry + Math.min(rh - 6, 20));
                        }
                    }
                } else if (kind === 'ellipse') {
                    ctx.beginPath();
                    ctx.ellipse(rx + rw / 2, ry + rh / 2, Math.max(1, rw / 2), Math.max(1, rh / 2), 0, 0, Math.PI * 2);
                    if (hasFill) ctx.fill();
                    ctx.stroke();
                } else if (kind === 'line') {
                    ctx.beginPath();
                    ctx.moveTo(x1, y1);
                    ctx.lineTo(x2, y2);
                    ctx.stroke();
                } else {
                    // arrow
                    const head = Math.max(12, strokeWidth * 3.5);
                    const angle = Math.atan2(y2 - y1, x2 - x1);
                    ctx.beginPath();
                    ctx.moveTo(x1, y1);
                    ctx.lineTo(x2, y2);
                    ctx.stroke();
                    ctx.fillStyle = strokeColor || '#ff3355';
                    ctx.beginPath();
                    ctx.moveTo(x2, y2);
                    ctx.lineTo(x2 - head * Math.cos(angle - Math.PI / 7), y2 - head * Math.sin(angle - Math.PI / 7));
                    ctx.lineTo(x2 - head * Math.cos(angle + Math.PI / 7), y2 - head * Math.sin(angle + Math.PI / 7));
                    ctx.closePath();
                    ctx.fill();
                }
                layer.pixels = new Uint8ClampedArray(ctx.getImageData(0, 0, width, height).data);
                return layer;
            }
        }
        // Headless Node software rasterizer fallback
        const buf = new Uint8ClampedArray(width * height * 4);
        const rgb = hexToRgb(strokeColor || '#ff3355');
        const rgba = [rgb[0], rgb[1], rgb[2], 255];
        if (kind === 'rect' || kind === 'callout') {
            const rx = Math.min(x1, x2), ry = Math.min(y1, y2), rw = Math.abs(x2 - x1), rh = Math.abs(y2 - y1);
            drawSoftwareLine(buf, width, height, rx, ry, rx + rw, ry, rgba, strokeWidth);
            drawSoftwareLine(buf, width, height, rx + rw, ry, rx + rw, ry + rh, rgba, strokeWidth);
            drawSoftwareLine(buf, width, height, rx + rw, ry + rh, rx, ry + rh, rgba, strokeWidth);
            drawSoftwareLine(buf, width, height, rx, ry + rh, rx, ry, rgba, strokeWidth);
        } else if (kind === 'ellipse') {
            const cx = (x1 + x2) * 0.5, cy = (y1 + y2) * 0.5;
            const rx = Math.max(1, Math.abs(x2 - x1) * 0.5), ry = Math.max(1, Math.abs(y2 - y1) * 0.5);
            const steps = 64;
            for (let i = 0; i < steps; i++) {
                const a0 = (i / steps) * Math.PI * 2, a1 = ((i + 1) / steps) * Math.PI * 2;
                drawSoftwareLine(buf, width, height, cx + Math.cos(a0) * rx, cy + Math.sin(a0) * ry,
                    cx + Math.cos(a1) * rx, cy + Math.sin(a1) * ry, rgba, strokeWidth);
            }
        } else {
            drawSoftwareLine(buf, width, height, x1, y1, x2, y2, rgba, strokeWidth);
            if (kind === 'arrow') {
                const head = Math.max(10, strokeWidth * 3);
                const angle = Math.atan2(y2 - y1, x2 - x1);
                drawSoftwareLine(buf, width, height, x2, y2,
                    x2 - head * Math.cos(angle - Math.PI / 7), y2 - head * Math.sin(angle - Math.PI / 7), rgba, strokeWidth);
                drawSoftwareLine(buf, width, height, x2, y2,
                    x2 - head * Math.cos(angle + Math.PI / 7), y2 - head * Math.sin(angle + Math.PI / 7), rgba, strokeWidth);
            }
        }
        layer.pixels = buf;
        return layer;
    }

    // ── Layer Masks ─────────────────────────────────────────────────────────
    function createLayerMask(width, height, fill = 255) {
        const data = new Uint8Array(width * height);
        data.fill(clamp(Math.round(fill), 0, 255));
        return { width, height, data, enabled: true, inverted: false };
    }

    function sameBytes(a, b) {
        if (a.byteLength !== b.byteLength) return false;
        const aligned = a.byteOffset % 4 === 0 && b.byteOffset % 4 === 0;
        const words = aligned ? a.byteLength >> 2 : 0;
        const wa = new Uint32Array(a.buffer, aligned ? a.byteOffset : 0, words);
        const wb = new Uint32Array(b.buffer, aligned ? b.byteOffset : 0, words);
        for (let i = 0; i < words; i++) if (wa[i] !== wb[i]) return false;
        const ba = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
        const bb = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
        for (let i = words * 4; i < ba.length; i++) if (ba[i] !== bb[i]) return false;
        return true;
    }

    /**
     * Copy a typed array, or return `previous` when it already holds the same values. `previous` must come from
     * an undo snapshot, which nothing writes to.
     */
    function copyOrShare(array, previous = null) {
        if (previous && previous.constructor === array.constructor && sameBytes(array, previous)) return previous;
        return array.slice();
    }

    /** Copy adjustment parameters; pixel-sized arrays stay typed arrays, a LUT is never edited so it is shared. */
    function cloneParams(params, previous = null) {
        const plain = {}, special = {};
        for (const [key, value] of Object.entries(params)) {
            if (ArrayBuffer.isView(value)) special[key] = copyOrShare(value, previous?.[key]);
            else if (key === 'lut') special[key] = value;
            else plain[key] = value;
        }
        return Object.assign(JSON.parse(JSON.stringify(plain)), special);
    }

    function cloneMask(mask, previous = null) {
        if (!mask) return null;
        return {
            width: mask.width,
            height: mask.height,
            data: copyOrShare(mask.data, previous?.data),
            enabled: mask.enabled !== false,
            inverted: !!mask.inverted,
        };
    }

    function invertLayerMask(mask) {
        if (!mask || !mask.data) return mask;
        for (let i = 0; i < mask.data.length; i++) mask.data[i] = 255 - mask.data[i];
        return mask;
    }

    function paintLayerMask(mask, cx, cy, radius, hardness = 0.8, targetValue = 0, opacity = 1) {
        if (!mask || !mask.data) return mask;
        const r = Math.max(0.5, radius);
        const minX = Math.max(0, Math.floor(cx - r - 1));
        const maxX = Math.min(mask.width - 1, Math.ceil(cx + r + 1));
        const minY = Math.max(0, Math.floor(cy - r - 1));
        const maxY = Math.min(mask.height - 1, Math.ceil(cy + r + 1));
        const inner = r * clamp01(hardness);
        for (let y = minY; y <= maxY; y++) {
            for (let x = minX; x <= maxX; x++) {
                const d = Math.hypot(x - cx, y - cy);
                if (d > r) continue;
                const falloff = d <= inner ? 1 : 1 - (d - inner) / Math.max(1e-5, r - inner);
                const strength = clamp01(falloff * opacity);
                const idx = y * mask.width + x;
                mask.data[idx] = Math.round(mask.data[idx] + (targetValue - mask.data[idx]) * strength);
            }
        }
        return mask;
    }

    function featherLayerMask(mask, radius = 2) {
        if (!mask || !mask.data || radius <= 0) return mask;
        const { width, height, data } = mask;
        const r = Math.max(1, Math.min(32, Math.round(radius)));
        const tmp = new Float32Array(width * height);
        // Horizontal box pass
        for (let y = 0; y < height; y++) {
            const row = y * width;
            for (let x = 0; x < width; x++) {
                let sum = 0, cnt = 0;
                for (let k = -r; k <= r; k++) {
                    const sx = clamp(x + k, 0, width - 1);
                    sum += data[row + sx];
                    cnt++;
                }
                tmp[row + x] = sum / cnt;
            }
        }
        // Vertical box pass
        for (let x = 0; x < width; x++) {
            for (let y = 0; y < height; y++) {
                let sum = 0, cnt = 0;
                for (let k = -r; k <= r; k++) {
                    const sy = clamp(y + k, 0, height - 1);
                    sum += tmp[sy * width + x];
                    cnt++;
                }
                data[y * width + x] = Math.round(sum / cnt);
            }
        }
        return mask;
    }

    function maskAlphaAt(mask, lx, ly) {
        if (!mask || mask.enabled === false) return 1;
        if (lx < 0 || ly < 0 || lx >= mask.width || ly >= mask.height) return 0;
        const raw = mask.data[ly * mask.width + lx] / 255;
        return mask.inverted ? 1 - raw : raw;
    }

    // ── Cloning & Rasterizing ───────────────────────────────────────────────
    /** `previous` is the same layer in the last undo snapshot, whose unchanged arrays can be shared. */
    function cloneLayer(layer, newIds = false, previous = null) {
        const copy = {
            ...layer,
            id: newIds ? nextLayerId(layer.type) : layer.id,
            mask: cloneMask(layer.mask, previous?.mask),
        };
        if (layer.pixels) copy.pixels = copyOrShare(layer.pixels, previous?.pixels);
        if (layer.params) copy.params = cloneParams(layer.params, previous?.params);
        if (layer.textMeta) copy.textMeta = { ...layer.textMeta };
        if (layer.shapeMeta) copy.shapeMeta = { ...layer.shapeMeta };
        if (layer.children) {
            copy.children = layer.children.map(ch => cloneLayer(ch, newIds, previous?.children?.find(p => p.id === ch.id)));
        }
        return copy;
    }

    function rasterizeLayer(layer) {
        if (layer.type === 'raster') return layer;
        if (layer.type === 'text') rasterizeTextLayerInPlace(layer);
        if (layer.type === 'shape') rasterizeShapeLayerInPlace(layer);
        if (layer.type === 'text' || layer.type === 'shape') {
            return createRasterLayer({
                id: layer.id,
                name: layer.name,
                visible: layer.visible,
                opacity: layer.opacity,
                blendMode: layer.blendMode,
                locked: layer.locked,
                clipToBelow: layer.clipToBelow,
                styles: layer.styles,
                x: layer.x,
                y: layer.y,
                width: layer.width,
                height: layer.height,
                pixels: layer.pixels,
                mask: layer.mask,
            });
        }
        return layer;
    }

    // ── Compositing (Bottom-to-Top W3C Porter-Duff + Photoshop Blend + Clipping) ─
    function compositeLayerPixelsOnto(dst, docW, docH, srcPixels, srcX, srcY, srcW, srcH, opts = {}) {
        const opacity = clamp01(opts.opacity ?? 1);
        if (opacity <= 0) return dst;
        const mode = opts.blendMode || 'normal';
        const mask = opts.mask || null;
        const clipAlpha = opts.clipAlpha || null; // Uint8Array(docW * docH) from base layer when clipToBelow

        const startX = Math.max(0, srcX);
        const startY = Math.max(0, srcY);
        const endX = Math.min(docW, srcX + srcW);
        const endY = Math.min(docH, srcY + srcH);

        // Nearly every pixel of a photo is opaque and only needs copying, four bytes at once
        const plain = mode === 'normal' && opacity === 1 && !mask && !clipAlpha && srcPixels.byteOffset % 4 === 0 && dst.byteOffset % 4 === 0;
        const src32 = plain ? new Uint32Array(srcPixels.buffer, srcPixels.byteOffset, srcW * srcH) : null;
        const dst32 = plain ? new Uint32Array(dst.buffer, dst.byteOffset, docW * docH) : null;

        for (let dy = startY; dy < endY; dy++) {
            const ly = dy - srcY;
            for (let dx = startX; dx < endX; dx++) {
                const lx = dx - srcX;
                if (plain) {
                    const s = src32[ly * srcW + lx];
                    const alpha = s >>> 24;
                    if (alpha === 0) continue;
                    const d = dy * docW + dx;
                    if (alpha === 255 || dst32[d] >>> 24 === 0) { dst32[d] = s; continue; }
                }
                const sIdx = (ly * srcW + lx) * 4;
                let sa = (srcPixels[sIdx + 3] / 255) * opacity;
                if (sa <= 0) continue;
                if (mask) sa *= maskAlphaAt(mask, lx, ly);
                if (clipAlpha) sa *= clipAlpha[dy * docW + dx] / 255;
                if (sa <= 0) continue;

                const dIdx = (dy * docW + dx) * 4;
                const da = dst[dIdx + 3] / 255;
                const sr = srcPixels[sIdx] / 255;
                const sg = srcPixels[sIdx + 1] / 255;
                const sb = srcPixels[sIdx + 2] / 255;

                if (da <= 0) {
                    dst[dIdx] = Math.round(sr * 255);
                    dst[dIdx + 1] = Math.round(sg * 255);
                    dst[dIdx + 2] = Math.round(sb * 255);
                    dst[dIdx + 3] = Math.round(sa * 255);
                    continue;
                }

                const br = dst[dIdx] / 255;
                const bg = dst[dIdx + 1] / 255;
                const bb = dst[dIdx + 2] / 255;
                const blended = blendRgb(mode, br, bg, bb, sr, sg, sb);

                // W3C Porter-Duff source-over with blend mode:
                // Co = sa * ((1 - da) * Cs + da * B(Cb, Cs)) + (1 - sa) * da * Cb
                const outA = sa + da * (1 - sa);
                const cr = (sa * ((1 - da) * sr + da * blended[0]) + (1 - sa) * da * br) / outA;
                const cg = (sa * ((1 - da) * sg + da * blended[1]) + (1 - sa) * da * bg) / outA;
                const cb2 = (sa * ((1 - da) * sb + da * blended[2]) + (1 - sa) * da * bb) / outA;

                dst[dIdx] = Math.round(clamp01(cr) * 255);
                dst[dIdx + 1] = Math.round(clamp01(cg) * 255);
                dst[dIdx + 2] = Math.round(clamp01(cb2) * 255);
                dst[dIdx + 3] = Math.round(clamp01(outA) * 255);
            }
        }
        return dst;
    }

    function computeLayerDocAlpha(layer, docW, docH) {
        const alpha = new Uint8Array(docW * docH);
        if (!layer.pixels) return alpha;
        const startX = Math.max(0, layer.x || 0);
        const startY = Math.max(0, layer.y || 0);
        const endX = Math.min(docW, (layer.x || 0) + layer.width);
        const endY = Math.min(docH, (layer.y || 0) + layer.height);
        for (let dy = startY; dy < endY; dy++) {
            const ly = dy - (layer.y || 0);
            for (let dx = startX; dx < endX; dx++) {
                const lx = dx - (layer.x || 0);
                const sIdx = (ly * layer.width + lx) * 4;
                let a = (layer.pixels[sIdx + 3] / 255) * clamp01(layer.opacity ?? 1);
                if (layer.mask) a *= maskAlphaAt(layer.mask, lx, ly);
                alpha[dy * docW + dx] = Math.round(clamp01(a) * 255);
            }
        }
        return alpha;
    }

    /**
     * Composite an array of layers (bottom-to-top: index 0 is bottom, last index is top)
     * using an optional `applyAdjustments(rgba, w, h, params)` callback for adjustment layers.
     */
    function compositeStack(layers, docW, docH, applyAdjustmentsFn = null, bgFill = null) {
        const dst = new Uint8ClampedArray(docW * docH * 4);
        if (bgFill && bgFill !== 'transparent') {
            const rgb = bgFill === 'white' ? [255, 255, 255] : bgFill === 'black' ? [0, 0, 0] : hexToRgb(bgFill);
            for (let i = 0; i < dst.length; i += 4) {
                dst[i] = rgb[0];
                dst[i + 1] = rgb[1];
                dst[i + 2] = rgb[2];
                dst[i + 3] = 255;
            }
        }

        return compositeOnto(dst, layers, docW, docH, applyAdjustmentsFn);
    }

    /** Fade from one picture to another, by an opacity and a mask. */
    function fadeTo(dst, next, mask, opacity) {
        for (let i = 0, p = 0; p < dst.length; i++, p += 4) {
            const amount = opacity * (mask ? maskAlphaAt(mask, i % mask.width, Math.floor(i / mask.width)) : 1);
            const from = dst[p + 3] * (1 - amount), to = next[p + 3] * amount, alpha = from + to;
            if (alpha > 0) for (let c = 0; c < 3; c++) dst[p + c] = (dst[p + c] * from + next[p + c] * to) / alpha;
            dst[p + 3] = alpha;
        }
    }

    /** A layer, or a finished group, with its shadow, glow and outline. */
    function compositeStyled(dst, docW, docH, layer, opts) {
        const { below, face } = LayerStyles().render(layer);
        for (const part of below) {
            compositeLayerPixelsOnto(dst, docW, docH, part.pixels, part.x, part.y, part.width, part.height, { opacity: opts.opacity, clipAlpha: opts.clipAlpha });
        }
        compositeLayerPixelsOnto(dst, docW, docH, face.pixels, face.x, face.y, face.width, face.height, { ...opts, mask: null });
    }

    function compositeOnto(dst, layers, docW, docH, applyAdjustmentsFn) {
        let baseClipAlpha = null;
        let baseLayerBuffer = null;
        // What a clipped layer needs from the one below it is only worked out when there is a clipped layer above
        const clippedAbove = i => layers.slice(i + 1).some(l => l && l.visible !== false && l.clipToBelow);

        for (let i = 0; i < layers.length; i++) {
            const layer = layers[i];
            if (!layer || layer.visible === false) continue;

            const clipAlpha = layer.clipToBelow ? baseClipAlpha : null;

            if (layer.type === 'group' && layer.blendMode === PASS_THROUGH && !clipAlpha && !clippedAbove(i) && !LayerStyles().has(layer)) {
                const whole = (layer.opacity ?? 1) >= 1 && !layer.mask;
                const next = compositeOnto(whole ? dst : dst.slice(), layer.children || [], docW, docH, applyAdjustmentsFn);
                if (!whole) fadeTo(dst, next, layer.mask, clamp01(layer.opacity ?? 1));
            } else if (layer.type === 'group') {
                const groupBuf = compositeStack(layer.children || [], docW, docH, applyAdjustmentsFn, null);
                const opts = {
                    opacity: layer.opacity,
                    blendMode: layer.blendMode === PASS_THROUGH ? 'normal' : layer.blendMode,
                    mask: layer.mask,
                    clipAlpha,
                };
                if (LayerStyles().has(layer)) {
                    compositeStyled(dst, docW, docH, { styles: layer.styles, mask: layer.mask, pixels: groupBuf, x: 0, y: 0, width: docW, height: docH }, opts);
                } else compositeLayerPixelsOnto(dst, docW, docH, groupBuf, 0, 0, docW, docH, opts);
                if (!layer.clipToBelow && clippedAbove(i)) {
                    baseClipAlpha = new Uint8Array(docW * docH);
                    for (let p = 0; p < docW * docH; p++) baseClipAlpha[p] = groupBuf[p * 4 + 3];
                    baseLayerBuffer = groupBuf;
                }
            } else if (layer.type === 'adjustment') {
                if (!applyAdjustmentsFn || isNeutralAdjustments(layer.params)) continue;
                const sourceForAdj = (layer.clipToBelow && baseLayerBuffer) ? baseLayerBuffer : dst;
                const adjusted = applyAdjustmentsFn(new Uint8ClampedArray(sourceForAdj), docW, docH, layer.params);
                compositeLayerPixelsOnto(dst, docW, docH, adjusted, 0, 0, docW, docH, {
                    opacity: layer.opacity,
                    blendMode: layer.blendMode,
                    mask: layer.mask,
                    clipAlpha,
                });
            } else {
                if (layer.type === 'text' && !layer.pixels) rasterizeTextLayerInPlace(layer);
                if (layer.type === 'shape' && !layer.pixels) rasterizeShapeLayerInPlace(layer);
                if (!layer.pixels) continue;
                const opts = { opacity: layer.opacity, blendMode: layer.blendMode, mask: layer.mask, clipAlpha };
                if (LayerStyles().has(layer)) compositeStyled(dst, docW, docH, layer, opts);
                else compositeLayerPixelsOnto(dst, docW, docH, layer.pixels, layer.x || 0, layer.y || 0, layer.width, layer.height, opts);
                if (!layer.clipToBelow && clippedAbove(i)) {
                    baseClipAlpha = computeLayerDocAlpha(layer, docW, docH);
                    baseLayerBuffer = new Uint8ClampedArray(dst);
                }
            }
        }
        return dst;
    }

    return {
        BLEND_MODES,
        PASS_THROUGH,
        nextLayerId,
        reserveLayerId,
        blendChannel,
        blendRgb,
        defaultAdjustmentParams,
        isNeutralAdjustments,
        createRasterLayer,
        createAdjustmentLayer,
        createTextLayer,
        createShapeLayer,
        createGroupLayer,
        rasterizeTextLayerInPlace,
        rasterizeShapeLayerInPlace,
        createLayerMask,
        cloneMask,
        invertLayerMask,
        paintLayerMask,
        featherLayerMask,
        maskAlphaAt,
        copyOrShare,
        cloneParams,
        cloneLayer,
        fontOf,
        rasterizeLayer,
        compositeLayerPixelsOnto,
        compositeStack,
    };
});
