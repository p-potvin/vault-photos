'use strict';

const CANONICAL_BLEND_MODES = new Set([
    'normal',
    'pass-through',
    'dissolve',
    'darken',
    'multiply',
    'color-burn',
    'linear-burn',
    'darker-color',
    'lighten',
    'screen',
    'color-dodge',
    'linear-dodge',
    'lighter-color',
    'overlay',
    'soft-light',
    'hard-light',
    'vivid-light',
    'linear-light',
    'pin-light',
    'hard-mix',
    'difference',
    'exclusion',
    'subtract',
    'divide',
    'hue',
    'saturation',
    'color',
    'luminosity',
]);

const ALIAS_TO_CANONICAL = new Map([
    ['normal', 'normal'],
    ['src-over', 'normal'],
    ['source-over', 'normal'],
    ['pass through', 'pass-through'],
    ['passthrough', 'pass-through'],
    ['pass-through', 'pass-through'],
    ['dissolve', 'dissolve'],
    ['darken', 'darken'],
    ['darken_only', 'darken'],
    ['multiply', 'multiply'],
    ['mult', 'multiply'],
    ['color burn', 'color-burn'],
    ['color-burn', 'color-burn'],
    ['color_burn', 'color-burn'],
    ['burn', 'color-burn'],
    ['linear burn', 'linear-burn'],
    ['linear-burn', 'linear-burn'],
    ['linear_burn', 'linear-burn'],
    ['darker color', 'darker-color'],
    ['darker-color', 'darker-color'],
    ['darkercolor', 'darker-color'],
    ['lighten', 'lighten'],
    ['lighten_only', 'lighten'],
    ['screen', 'screen'],
    ['color dodge', 'color-dodge'],
    ['color-dodge', 'color-dodge'],
    ['color_dodge', 'color-dodge'],
    ['dodge', 'color-dodge'],
    ['linear dodge', 'linear-dodge'],
    ['linear-dodge', 'linear-dodge'],
    ['linear_dodge', 'linear-dodge'],
    ['linear dodge (add)', 'linear-dodge'],
    ['add', 'linear-dodge'],
    ['addition', 'linear-dodge'],
    ['plus', 'linear-dodge'],
    ['lighter', 'linear-dodge'],
    ['lighter color', 'lighter-color'],
    ['lighter-color', 'lighter-color'],
    ['lightercolor', 'lighter-color'],
    ['overlay', 'overlay'],
    ['soft light', 'soft-light'],
    ['soft-light', 'soft-light'],
    ['soft_light', 'soft-light'],
    ['soft_light_svg', 'soft-light'],
    ['soft_light_pegtop_delphi', 'soft-light'],
    ['soft_light_ifs_illusions', 'soft-light'],
    ['hard light', 'hard-light'],
    ['hard-light', 'hard-light'],
    ['hard_light', 'hard-light'],
    ['vivid light', 'vivid-light'],
    ['vivid-light', 'vivid-light'],
    ['vivid_light', 'vivid-light'],
    ['linear light', 'linear-light'],
    ['linear-light', 'linear-light'],
    ['linear_light', 'linear-light'],
    ['pin light', 'pin-light'],
    ['pin-light', 'pin-light'],
    ['pin_light', 'pin-light'],
    ['hard mix', 'hard-mix'],
    ['hard-mix', 'hard-mix'],
    ['hard_mix', 'hard-mix'],
    ['hard_mix_photoshop', 'hard-mix'],
    ['difference', 'difference'],
    ['diff', 'difference'],
    ['exclusion', 'exclusion'],
    ['subtract', 'subtract'],
    ['subtraction', 'subtract'],
    ['divide', 'divide'],
    ['div', 'divide'],
    ['hue', 'hue'],
    ['hue_hsv', 'hue'],
    ['saturation', 'saturation'],
    ['saturation_hsv', 'saturation'],
    ['color', 'color'],
    ['color_hsy', 'color'],
    ['luminosity', 'luminosity'],
    ['luminize', 'luminosity'],
    ['value', 'luminosity'],
    ['lightness', 'luminosity'],
]);

function normalizeBlendMode(mode) {
    if (!mode || typeof mode !== 'string') return 'normal';
    const cleaned = mode.trim().toLowerCase().replace(/^svg:/, '').replace(/^krita:/, '');
    if (CANONICAL_BLEND_MODES.has(cleaned)) return cleaned;
    if (ALIAS_TO_CANONICAL.has(cleaned)) return ALIAS_TO_CANONICAL.get(cleaned);
    const hyphenated = cleaned.replace(/[\s_]+/g, '-');
    if (CANONICAL_BLEND_MODES.has(hyphenated)) return hyphenated;
    if (ALIAS_TO_CANONICAL.has(hyphenated)) return ALIAS_TO_CANONICAL.get(hyphenated);
    return 'normal';
}

const CANONICAL_TO_PSD = {
    'normal': 'normal',
    'pass-through': 'pass through',
    'dissolve': 'dissolve',
    'darken': 'darken',
    'multiply': 'multiply',
    'color-burn': 'color burn',
    'linear-burn': 'linear burn',
    'darker-color': 'darker color',
    'lighten': 'lighten',
    'screen': 'screen',
    'color-dodge': 'color dodge',
    'linear-dodge': 'linear dodge',
    'lighter-color': 'lighter color',
    'overlay': 'overlay',
    'soft-light': 'soft light',
    'hard-light': 'hard light',
    'vivid-light': 'vivid light',
    'linear-light': 'linear light',
    'pin-light': 'pin light',
    'hard-mix': 'hard mix',
    'difference': 'difference',
    'exclusion': 'exclusion',
    'subtract': 'subtract',
    'divide': 'divide',
    'hue': 'hue',
    'saturation': 'saturation',
    'color': 'color',
    'luminosity': 'luminosity',
};

function toPsdBlendMode(mode, isGroup = false) {
    const norm = normalizeBlendMode(mode);
    if (!isGroup && norm === 'pass-through') return 'normal';
    return CANONICAL_TO_PSD[norm] || 'normal';
}

// GIMP GimpLayerMode enum (Legacy 0..27 and GIMP 2.10/3.0 28..61)
const GIMP_MODE_MAP = {
    0: 'normal',       // GIMP_LAYER_MODE_NORMAL_LEGACY
    1: 'dissolve',     // GIMP_LAYER_MODE_DISSOLVE
    2: 'normal',       // GIMP_LAYER_MODE_BEHIND_LEGACY
    3: 'multiply',     // GIMP_LAYER_MODE_MULTIPLY_LEGACY
    4: 'screen',       // GIMP_LAYER_MODE_SCREEN_LEGACY
    5: 'overlay',      // GIMP_LAYER_MODE_OVERLAY_LEGACY
    6: 'difference',   // GIMP_LAYER_MODE_DIFFERENCE_LEGACY
    7: 'linear-dodge', // GIMP_LAYER_MODE_ADDITION_LEGACY
    8: 'subtract',     // GIMP_LAYER_MODE_SUBTRACT_LEGACY
    9: 'darken',       // GIMP_LAYER_MODE_DARKEN_ONLY_LEGACY
    10: 'lighten',     // GIMP_LAYER_MODE_LIGHTEN_ONLY_LEGACY
    11: 'hue',         // GIMP_LAYER_MODE_HSV_HUE_LEGACY
    12: 'saturation',  // GIMP_LAYER_MODE_HSV_SATURATION_LEGACY
    13: 'color',       // GIMP_LAYER_MODE_HSL_COLOR_LEGACY
    14: 'luminosity',  // GIMP_LAYER_MODE_HSV_VALUE_LEGACY
    15: 'divide',      // GIMP_LAYER_MODE_DIVIDE_LEGACY
    16: 'color-dodge', // GIMP_LAYER_MODE_DODGE_LEGACY
    17: 'color-burn',  // GIMP_LAYER_MODE_BURN_LEGACY
    18: 'hard-light',  // GIMP_LAYER_MODE_HARDLIGHT_LEGACY
    19: 'soft-light',  // GIMP_LAYER_MODE_SOFTLIGHT_LEGACY
    20: 'vivid-light', // GIMP_LAYER_MODE_GRAIN_EXTRACT_LEGACY (approx)
    21: 'linear-light',// GIMP_LAYER_MODE_GRAIN_MERGE_LEGACY (approx)
    22: 'normal',      // GIMP_LAYER_MODE_COLOR_ERASE_LEGACY
    23: 'overlay',     // GIMP_LAYER_MODE_OVERLAY
    24: 'hue',         // GIMP_LAYER_MODE_LCH_HUE
    25: 'saturation',  // GIMP_LAYER_MODE_LCH_CHROMA
    26: 'color',       // GIMP_LAYER_MODE_LCH_COLOR
    27: 'luminosity',  // GIMP_LAYER_MODE_LCH_LIGHTNESS
    28: 'normal',      // GIMP_LAYER_MODE_NORMAL
    29: 'normal',      // GIMP_LAYER_MODE_BEHIND
    30: 'multiply',    // GIMP_LAYER_MODE_MULTIPLY
    31: 'screen',      // GIMP_LAYER_MODE_SCREEN
    32: 'difference',  // GIMP_LAYER_MODE_DIFFERENCE
    33: 'linear-dodge',// GIMP_LAYER_MODE_ADDITION
    34: 'subtract',    // GIMP_LAYER_MODE_SUBTRACT
    35: 'darken',      // GIMP_LAYER_MODE_DARKEN_ONLY
    36: 'lighten',     // GIMP_LAYER_MODE_LIGHTEN_ONLY
    37: 'hue',         // GIMP_LAYER_MODE_HSV_HUE
    38: 'saturation',  // GIMP_LAYER_MODE_HSV_SATURATION
    39: 'color',       // GIMP_LAYER_MODE_HSL_COLOR
    40: 'luminosity',  // GIMP_LAYER_MODE_HSV_VALUE
    41: 'divide',      // GIMP_LAYER_MODE_DIVIDE
    42: 'color-dodge', // GIMP_LAYER_MODE_DODGE
    43: 'color-burn',  // GIMP_LAYER_MODE_BURN
    44: 'hard-light',  // GIMP_LAYER_MODE_HARDLIGHT
    45: 'soft-light',  // GIMP_LAYER_MODE_SOFTLIGHT
    46: 'subtract',    // GIMP_LAYER_MODE_GRAIN_EXTRACT
    47: 'linear-light',// GIMP_LAYER_MODE_GRAIN_MERGE
    48: 'vivid-light', // GIMP_LAYER_MODE_VIVID_LIGHT
    49: 'pin-light',   // GIMP_LAYER_MODE_PIN_LIGHT
    50: 'linear-light',// GIMP_LAYER_MODE_LINEAR_LIGHT
    51: 'hard-mix',    // GIMP_LAYER_MODE_HARD_MIX
    52: 'exclusion',   // GIMP_LAYER_MODE_EXCLUSION
    53: 'linear-burn', // GIMP_LAYER_MODE_LINEAR_BURN
    54: 'darker-color',// GIMP_LAYER_MODE_LUMA_DARKEN_ONLY
    55: 'lighter-color',// GIMP_LAYER_MODE_LUMA_LIGHTEN_ONLY
    56: 'luminosity',  // GIMP_LAYER_MODE_LUMINANCE
    61: 'pass-through',// GIMP_LAYER_MODE_PASS_THROUGH
};

function fromGimpLayerMode(modeId) {
    return GIMP_MODE_MAP[Number(modeId)] || 'normal';
}

function fromKritaCompositeOp(op) {
    return normalizeBlendMode(op);
}

const CANONICAL_TO_ORA = {
    'normal': 'svg:src-over',
    'pass-through': 'svg:src-over',
    'dissolve': 'svg:src-over',
    'darken': 'svg:darken',
    'multiply': 'svg:multiply',
    'color-burn': 'svg:color-burn',
    'linear-burn': 'svg:color-burn',
    'darker-color': 'svg:darken',
    'lighten': 'svg:lighten',
    'screen': 'svg:screen',
    'color-dodge': 'svg:color-dodge',
    'linear-dodge': 'svg:plus',
    'lighter-color': 'svg:lighten',
    'overlay': 'svg:overlay',
    'soft-light': 'svg:soft-light',
    'hard-light': 'svg:hard-light',
    'vivid-light': 'svg:hard-light',
    'linear-light': 'svg:hard-light',
    'pin-light': 'svg:hard-light',
    'hard-mix': 'svg:hard-light',
    'difference': 'svg:difference',
    'exclusion': 'svg:exclusion',
    'subtract': 'krita:subtract',
    'divide': 'krita:divide',
    'hue': 'svg:hue',
    'saturation': 'svg:saturation',
    'color': 'svg:color',
    'luminosity': 'svg:luminosity',
};

function toOraCompositeOp(mode) {
    return CANONICAL_TO_ORA[normalizeBlendMode(mode)] || 'svg:src-over';
}

function fromOraCompositeOp(op) {
    return normalizeBlendMode(op);
}

function lumOf(r, g, b) {
    return 0.3 * r + 0.59 * g + 0.11 * b;
}

function satOf(r, g, b) {
    return Math.max(r, g, b) - Math.min(r, g, b);
}

function clipColor(r, g, b) {
    const l = lumOf(r, g, b);
    const n = Math.min(r, g, b);
    const x = Math.max(r, g, b);
    if (n < 0 && l - n > 1e-7) {
        r = l + ((r - l) * l) / (l - n);
        g = l + ((g - l) * l) / (l - n);
        b = l + ((b - l) * l) / (l - n);
    }
    if (x > 1 && x - l > 1e-7) {
        r = l + ((r - l) * (1 - l)) / (x - l);
        g = l + ((g - l) * (1 - l)) / (x - l);
        b = l + ((b - l) * (1 - l)) / (x - l);
    }
    return [r, g, b];
}

function setLum(r, g, b, targetLum) {
    const d = targetLum - lumOf(r, g, b);
    return clipColor(r + d, g + d, b + d);
}

function setSat(r, g, b, s) {
    const arr = [
        { i: 0, v: r },
        { i: 1, v: g },
        { i: 2, v: b },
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
    for (const item of arr) out[item.i] = item.v;
    return out;
}

function blendSingleChannel(b, s, mode) {
    switch (mode) {
        case 'darken': return Math.min(b, s);
        case 'multiply': return b * s;
        case 'color-burn': return b === 1 ? 1 : (s === 0 ? 0 : 1 - Math.min(1, (1 - b) / s));
        case 'linear-burn': return Math.max(0, b + s - 1);
        case 'lighten': return Math.max(b, s);
        case 'screen': return b + s - b * s;
        case 'color-dodge': return b === 0 ? 0 : (s === 1 ? 1 : Math.min(1, b / (1 - s)));
        case 'linear-dodge': return Math.min(1, b + s);
        case 'overlay': return b <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s);
        case 'hard-light': return s <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s);
        case 'soft-light': {
            if (s <= 0.5) return b - (1 - 2 * s) * b * (1 - b);
            const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
            return b + (2 * s - 1) * (d - b);
        }
        case 'vivid-light':
            return s <= 0.5
                ? (s === 0 ? 0 : 1 - Math.min(1, (1 - b) / (2 * s)))
                : (s === 1 ? 1 : Math.min(1, b / (2 * (1 - s))));
        case 'linear-light':
            return Math.min(1, Math.max(0, b + 2 * s - 1));
        case 'pin-light':
            return s <= 0.5 ? Math.min(b, 2 * s) : Math.max(b, 2 * s - 1);
        case 'hard-mix':
            return b + s >= 1 ? 1 : 0;
        case 'difference': return Math.abs(b - s);
        case 'exclusion': return b + s - 2 * b * s;
        case 'subtract': return Math.max(0, b - s);
        case 'divide': return s <= 1e-6 ? 1 : Math.min(1, b / s);
        default: return s;
    }
}

/**
 * Blends normalized [0..1] RGB colors `(br, bg, bb)` (backdrop) with `(sr, sg, sb)` (source).
 */
function blendRgbNormalized(br, bg, bb, sr, sg, sb, mode) {
    switch (mode) {
        case 'normal':
        case 'pass-through':
        case 'dissolve':
            return [sr, sg, sb];
        case 'darker-color':
            return lumOf(br, bg, bb) <= lumOf(sr, sg, sb) ? [br, bg, bb] : [sr, sg, sb];
        case 'lighter-color':
            return lumOf(br, bg, bb) >= lumOf(sr, sg, sb) ? [br, bg, bb] : [sr, sg, sb];
        case 'hue': {
            const [r, g, b] = setSat(sr, sg, sb, satOf(br, bg, bb));
            return setLum(r, g, b, lumOf(br, bg, bb));
        }
        case 'saturation': {
            const [r, g, b] = setSat(br, bg, bb, satOf(sr, sg, sb));
            return setLum(r, g, b, lumOf(br, bg, bb));
        }
        case 'color':
            return setLum(sr, sg, sb, lumOf(br, bg, bb));
        case 'luminosity':
            return setLum(br, bg, bb, lumOf(sr, sg, sb));
        default:
            return [
                blendSingleChannel(br, sr, mode),
                blendSingleChannel(bg, sg, mode),
                blendSingleChannel(bb, sb, mode),
            ];
    }
}

module.exports = {
    CANONICAL_BLEND_MODES,
    normalizeBlendMode,
    toPsdBlendMode,
    fromGimpLayerMode,
    fromKritaCompositeOp,
    toOraCompositeOp,
    fromOraCompositeOp,
    blendRgbNormalized,
};
