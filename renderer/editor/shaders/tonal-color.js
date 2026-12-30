'use strict';

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        const ColorEngine = require('../color-engine');
        module.exports = factory(ColorEngine);
    } else {
        root.VaultEditor = root.VaultEditor || {};
        root.VaultEditor.ShadersTonalColor = factory(root.VaultEditor.ColorEngine);
    }
})(typeof window !== 'undefined' ? window : globalThis, function (ColorEngine) {
    const {
        clamp,
        clamp01,
        rgbToHsl,
        hslToRgb,
        rgbToLab,
        labToRgb,
        buildCurveLut,
        applyCubeLut,
        hexToRgb,
    } = ColorEngine;

    const HSL_BAND_NAMES = ['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta'];
    // Band centers in degrees [0..360)
    const HSL_BAND_CENTERS = [0, 30, 60, 120, 180, 240, 275, 315];

    const VERTEX_SHADER_300ES = `#version 300 es
precision highp float;
const vec2 POS[4] = vec2[4](
    vec2(-1.0, -1.0),
    vec2( 1.0, -1.0),
    vec2(-1.0,  1.0),
    vec2( 1.0,  1.0)
);
const vec2 UV[4] = vec2[4](
    vec2(0.0, 0.0),
    vec2(1.0, 0.0),
    vec2(0.0, 1.0),
    vec2(1.0, 1.0)
);
out vec2 vUv;
void main() {
    vUv = UV[gl_VertexID];
    gl_Position = vec4(POS[gl_VertexID], 0.0, 1.0);
}
`;

    const FRAGMENT_TONAL_COLOR_300ES = `#version 300 es
precision highp float;
precision highp sampler3D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uTex;
uniform sampler2D uCurvesTex; // 256x1 RGBA (R=master, G=red, B=green, A=blue)
uniform bool uHasCurves;
uniform sampler3D uLut3D;
uniform bool uHasLut3D;
uniform float uLutIntensity;

uniform float uBrightness;
uniform float uContrast;
uniform float uExposure;
uniform float uGamma;
uniform float uHighlights;
uniform float uShadows;
uniform float uWhites;
uniform float uBlacks;
uniform float uLuminosity;

uniform vec4 uLevelsInOut;   // x=inBlack, y=inWhite, z=outBlack, w=outWhite
uniform float uLevelsGamma;
uniform vec2 uLevelsR;
uniform vec2 uLevelsG;
uniform vec2 uLevelsB;

uniform int uHdrMode;        // 0=none, 1=aces, 2=filmic, 3=reinhard
uniform float uHdrLook;
uniform float uSdrRolloff;

uniform float uWarmth;
uniform float uTint;
uniform float uSaturate;
uniform float uVibrance;
uniform float uHue;

uniform float uGrayscale;
uniform float uSepia;
uniform float uInvert;
uniform float uPosterize;
uniform float uThreshold;

uniform bool uHasDuotone;
uniform vec3 uDuotoneDark;
uniform vec3 uDuotoneLight;
uniform float uDuotoneAmount;

vec3 rgb2hsl(vec3 c) {
    float maxC = max(max(c.r, c.g), c.b);
    float minC = min(min(c.r, c.g), c.b);
    float l = (maxC + minC) * 0.5;
    if (maxC == minC) return vec3(0.0, 0.0, l);
    float d = maxC - minC;
    float s = l > 0.5 ? d / (2.0 - maxC - minC) : d / (maxC + minC);
    float h;
    if (maxC == c.r) h = (c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0);
    else if (maxC == c.g) h = (c.b - c.r) / d + 2.0;
    else h = (c.r - c.g) / d + 4.0;
    return vec3(h / 6.0, s, l);
}

float hue2rgb(float p, float q, float t) {
    if (t < 0.0) t += 1.0;
    if (t > 1.0) t -= 1.0;
    if (t < 1.0 / 6.0) return p + (q - p) * 6.0 * t;
    if (t < 0.5) return q;
    if (t < 2.0 / 3.0) return p + (q - p) * (2.0 / 3.0 - t) * 6.0;
    return p;
}

vec3 hsl2rgb(vec3 hsl) {
    float h = fract(hsl.x);
    float s = clamp(hsl.y, 0.0, 1.0);
    float l = clamp(hsl.z, 0.0, 1.0);
    if (s == 0.0) return vec3(l);
    float q = l < 0.5 ? l * (1.0 + s) : l + s - l * s;
    float p = 2.0 * l - q;
    return vec3(
        hue2rgb(p, q, h + 1.0 / 3.0),
        hue2rgb(p, q, h),
        hue2rgb(p, q, h - 1.0 / 3.0)
    );
}

float applyLevel1(float v, float inB, float inW, float g, float outB, float outW) {
    float norm = clamp((v - inB) / max(0.0001, inW - inB), 0.0, 1.0);
    float gm = pow(norm, 1.0 / max(0.05, g));
    return mix(outB, outW, gm);
}

vec3 acesFilm(vec3 x) {
    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

vec3 uncharted2Tonemap(vec3 x) {
    float A = 0.15, B = 0.50, C = 0.10, D = 0.20, E = 0.02, F = 0.30;
    return ((x * (A * x + C * B) + D * E) / (x * (A * x + B) + D * F)) - E / F;
}

void main() {
    vec4 texel = texture(uTex, vUv);
    vec3 c = texel.rgb;

    // Exposure & Brightness
    c *= uBrightness * exp2(uExposure);

    // HDR tone mapping before clamp
    if (uHdrMode == 1) {
        c = acesFilm(max(vec3(0.0), c));
    } else if (uHdrMode == 2) {
        vec3 curr = uncharted2Tonemap(max(vec3(0.0), c) * 2.0);
        vec3 whiteScale = 1.0 / uncharted2Tonemap(vec3(11.2));
        c = clamp(curr * whiteScale, 0.0, 1.0);
    } else if (uHdrMode == 3) {
        c = max(vec3(0.0), c);
        c = c / (1.0 + c);
    }

    // SDR highlight rolloff
    if (uSdrRolloff > 0.0) {
        float knee = 0.75;
        vec3 over = max(vec3(0.0), c - knee);
        vec3 compressed = knee + (1.0 - knee) * (1.0 - exp(-over / max(0.05, 1.0 - knee)));
        c = mix(c, compressed, uSdrRolloff);
    }

    c = clamp(c, 0.0, 1.0);

    // Contrast
    c = clamp((c - 0.5) * uContrast + 0.5, 0.0, 1.0);

    // Gamma
    if (abs(uGamma - 1.0) > 0.001) {
        c = pow(max(vec3(0.0), c), vec3(1.0 / max(0.05, uGamma)));
    }

    // Highlights, Shadows, Whites, Blacks, HDR Look
    float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
    float hiTerm = uHighlights * luma * luma;
    float shTerm = uShadows * (1.0 - luma) * (1.0 - luma);
    float whTerm = uWhites * pow(luma, 3.0) * 0.6;
    float blTerm = uBlacks * pow(1.0 - luma, 3.0) * 0.6;
    float hdrBoost = uHdrLook * ((1.0 - luma) * (1.0 - luma) * 0.25 - luma * luma * 0.18);
    c = clamp(c + (hiTerm + shTerm) * (80.0 / 255.0) + whTerm + blTerm + hdrBoost, 0.0, 1.0);

    // Luminosity shift
    if (abs(uLuminosity) > 0.001) {
        c = clamp(c + uLuminosity * 0.35, 0.0, 1.0);
    }

    // Levels
    c.r = applyLevel1(c.r, uLevelsR.x, uLevelsR.y, 1.0, 0.0, 1.0);
    c.g = applyLevel1(c.g, uLevelsG.x, uLevelsG.y, 1.0, 0.0, 1.0);
    c.b = applyLevel1(c.b, uLevelsB.x, uLevelsB.y, 1.0, 0.0, 1.0);
    c.r = applyLevel1(c.r, uLevelsInOut.x, uLevelsInOut.y, uLevelsGamma, uLevelsInOut.z, uLevelsInOut.w);
    c.g = applyLevel1(c.g, uLevelsInOut.x, uLevelsInOut.y, uLevelsGamma, uLevelsInOut.z, uLevelsInOut.w);
    c.b = applyLevel1(c.b, uLevelsInOut.x, uLevelsInOut.y, uLevelsGamma, uLevelsInOut.z, uLevelsInOut.w);

    // Tone Curves
    if (uHasCurves) {
        float mr = texture(uCurvesTex, vec2(c.r, 0.5)).r;
        float mg = texture(uCurvesTex, vec2(c.g, 0.5)).r;
        float mb = texture(uCurvesTex, vec2(c.b, 0.5)).r;
        c.r = texture(uCurvesTex, vec2(mr, 0.5)).g;
        c.g = texture(uCurvesTex, vec2(mg, 0.5)).b;
        c.b = texture(uCurvesTex, vec2(mb, 0.5)).a;
    }

    // Warmth & Tint
    c.r = clamp(c.r + uWarmth * (30.0 / 255.0) - uTint * (14.0 / 255.0), 0.0, 1.0);
    c.g = clamp(c.g + uTint * (24.0 / 255.0), 0.0, 1.0);
    c.b = clamp(c.b - uWarmth * (30.0 / 255.0) - uTint * (14.0 / 255.0), 0.0, 1.0);

    // Hue, Saturation, Vibrance
    if (abs(uHue) > 0.01 || abs(uSaturate - 1.0) > 0.001 || abs(uVibrance) > 0.001) {
        vec3 hsl = rgb2hsl(c);
        hsl.x = fract(hsl.x + uHue / 360.0);
        float satBoost = uSaturate;
        if (abs(uVibrance) > 0.001) {
            float maxC = max(max(c.r, c.g), c.b);
            float minC = min(min(c.r, c.g), c.b);
            float curSat = maxC - minC;
            satBoost *= (1.0 + uVibrance * (1.0 - curSat));
        }
        hsl.y = clamp(hsl.y * satBoost, 0.0, 1.0);
        c = hsl2rgb(hsl);
    }

    // 3D LUT
    if (uHasLut3D) {
        vec3 lutCol = texture(uLut3D, (clamp(c, 0.0, 1.0) * (vec3(textureSize(uLut3D, 0)) - 1.0) + 0.5) / vec3(textureSize(uLut3D, 0))).rgb;
        c = mix(c, clamp(lutCol, 0.0, 1.0), uLutIntensity);
    }

    // Grayscale, Sepia, Invert, Duotone, Posterize, Threshold
    if (uGrayscale > 0.0) {
        float g = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c = mix(c, vec3(g), uGrayscale);
    }
    if (uSepia > 0.0) {
        vec3 sep = vec3(
            dot(c, vec3(0.393, 0.769, 0.189)),
            dot(c, vec3(0.349, 0.686, 0.168)),
            dot(c, vec3(0.272, 0.534, 0.131))
        );
        c = mix(c, clamp(sep, 0.0, 1.0), uSepia);
    }
    if (uHasDuotone) {
        float lumD = dot(c, vec3(0.2126, 0.7152, 0.0722));
        vec3 duo = mix(uDuotoneDark, uDuotoneLight, lumD);
        c = mix(c, duo, uDuotoneAmount);
    }
    if (uInvert > 0.0) {
        c = mix(c, 1.0 - c, uInvert);
    }
    if (uPosterize >= 2.0) {
        float lv = floor(uPosterize);
        c = floor(c * (lv - 0.001)) / max(1.0, lv - 1.0);
    }
    if (uThreshold >= 1.0) {
        float lumT = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c = vec3(lumT >= (uThreshold / 255.0) ? 1.0 : 0.0);
    }

    fragColor = vec4(clamp(c, 0.0, 1.0), texel.a);
}
`;

    // ── Deterministic CPU Evaluator (Exact parity + rich 8-band HSL / Lab L*) ─
    function applyLevel1(v, inB, inW, gamma, outB, outW) {
        const norm = clamp01((v - inB) / Math.max(1e-4, inW - inB));
        const gm = gamma !== 1 ? Math.pow(norm, 1 / Math.max(0.05, gamma)) : norm;
        return outB + (outW - outB) * gm;
    }

    function acesTonemap(x) {
        x = Math.max(0, x);
        return clamp01((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14));
    }

    function filmicCurve(x) {
        const A = 0.15, B = 0.50, C = 0.10, D = 0.20, E = 0.02, F = 0.30;
        return ((x * (A * x + C * B) + D * E) / (x * (A * x + B) + D * F)) - E / F;
    }

    function angularDiffDeg(a, b) {
        let d = ((a - b) % 360 + 540) % 360 - 180;
        return Math.abs(d);
    }

    function hasAdvancedCpuOnlyColorOps(p) {
        return !!(
            (p.luminosity && Math.abs(p.luminosity) > 1e-4) ||
            p.hslBands ||
            p.colorBalance ||
            p.channelMixer ||
            p.splitToning ||
            (p.bwMixer && p.bwMixer.enabled)
        );
    }

    function applyTonalColorCpu(srcPixels, width, height, params) {
        const p = params || {};
        const out = new Uint8ClampedArray(srcPixels.length);

        const brightness = Number(p.brightness ?? 1);
        const contrast = Number(p.contrast ?? 1);
        const exposure = Number(p.exposure ?? 0);
        const expMul = brightness * Math.pow(2, exposure);
        const gamma = Number(p.gamma ?? 1);
        const highlights = Number(p.highlights ?? 0);
        const shadows = Number(p.shadows ?? 0);
        const whites = Number(p.whites ?? 0);
        const blacks = Number(p.blacks ?? 0);
        const luminosity = Number(p.luminosity ?? 0);

        const hdrMode = p.hdrToneMap || 'none';
        const hdrLook = Number(p.hdrLook ?? 0);
        const sdrRolloff = Number(p.sdrRolloff ?? 0);
        const filmicWhite = 1 / filmicCurve(11.2);

        const lv = p.levels || null;
        const hasLevels = lv && (
            lv.inBlack !== 0 || lv.inWhite !== 1 || lv.inGamma !== 1 ||
            lv.outBlack !== 0 || lv.outWhite !== 1 ||
            (lv.rInBlack ?? 0) !== 0 || (lv.rInWhite ?? 1) !== 1 ||
            (lv.gInBlack ?? 0) !== 0 || (lv.gInWhite ?? 1) !== 1 ||
            (lv.bInBlack ?? 0) !== 0 || (lv.bInWhite ?? 1) !== 1
        );

        let curveMaster = null, curveR = null, curveG = null, curveB = null;
        if (p.curves) {
            curveMaster = p.curves.rgb ? buildCurveLut(p.curves.rgb) : null;
            curveR = p.curves.r ? buildCurveLut(p.curves.r) : null;
            curveG = p.curves.g ? buildCurveLut(p.curves.g) : null;
            curveB = p.curves.b ? buildCurveLut(p.curves.b) : null;
        }

        const warmth = Number(p.warmth ?? 0);
        const tint = Number(p.tint ?? 0);
        const saturate = Number(p.saturate ?? 1);
        const vibrance = Number(p.vibrance ?? 0);
        const hueDeg = Number(p.hue ?? 0);

        const hslBands = p.hslBands || null;
        const colorBalance = p.colorBalance || null;
        const channelMixer = p.channelMixer || null;
        const splitToning = p.splitToning || null;
        const bwMixer = p.bwMixer && p.bwMixer.enabled ? p.bwMixer : null;

        const grayscale = Number(p.grayscale ?? 0);
        const sepia = Number(p.sepia ?? 0);
        const invert = Number(p.invert ?? 0);
        const posterize = Number(p.posterize ?? 0);
        const threshold = Number(p.threshold ?? 0);
        const lut = p.lut || null;
        const lutIntensity = Number(p.lutIntensity ?? 1);

        let duoDark = null, duoLight = null, duoAmt = 0;
        if (p.duotone && (p.duotone.amount ?? 1) > 0) {
            duoDark = hexToRgb(p.duotone.dark || '#1a1033').map(v => v / 255);
            duoLight = hexToRgb(p.duotone.light || '#f6d365').map(v => v / 255);
            duoAmt = clamp01(p.duotone.amount ?? 1);
        }

        for (let i = 0; i < srcPixels.length; i += 4) {
            const a = srcPixels[i + 3];
            if (a === 0) {
                out[i] = srcPixels[i];
                out[i + 1] = srcPixels[i + 1];
                out[i + 2] = srcPixels[i + 2];
                out[i + 3] = 0;
                continue;
            }
            let r = (srcPixels[i] / 255) * expMul;
            let g = (srcPixels[i + 1] / 255) * expMul;
            let b = (srcPixels[i + 2] / 255) * expMul;

            if (hdrMode === 'aces') {
                r = acesTonemap(r); g = acesTonemap(g); b = acesTonemap(b);
            } else if (hdrMode === 'filmic') {
                r = clamp01(filmicCurve(Math.max(0, r) * 2) * filmicWhite);
                g = clamp01(filmicCurve(Math.max(0, g) * 2) * filmicWhite);
                b = clamp01(filmicCurve(Math.max(0, b) * 2) * filmicWhite);
            } else if (hdrMode === 'reinhard') {
                r = Math.max(0, r) / (1 + Math.max(0, r));
                g = Math.max(0, g) / (1 + Math.max(0, g));
                b = Math.max(0, b) / (1 + Math.max(0, b));
            }

            if (sdrRolloff > 0) {
                const knee = 0.75;
                const roll = c => {
                    if (c <= knee) return c;
                    const comp = knee + (1 - knee) * (1 - Math.exp(-(c - knee) / (1 - knee)));
                    return c + (comp - c) * sdrRolloff;
                };
                r = roll(r); g = roll(g); b = roll(b);
            }

            r = clamp01(r); g = clamp01(g); b = clamp01(b);

            if (contrast !== 1) {
                r = clamp01((r - 0.5) * contrast + 0.5);
                g = clamp01((g - 0.5) * contrast + 0.5);
                b = clamp01((b - 0.5) * contrast + 0.5);
            }

            if (Math.abs(gamma - 1) > 1e-3) {
                const invG = 1 / Math.max(0.05, gamma);
                r = Math.pow(r, invG);
                g = Math.pow(g, invG);
                b = Math.pow(b, invG);
            }

            if (highlights || shadows || whites || blacks || hdrLook) {
                const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                const delta =
                    (highlights * luma * luma + shadows * (1 - luma) * (1 - luma)) * (80 / 255) +
                    whites * Math.pow(luma, 3) * 0.6 +
                    blacks * Math.pow(1 - luma, 3) * 0.6 +
                    hdrLook * ((1 - luma) * (1 - luma) * 0.25 - luma * luma * 0.18);
                r = clamp01(r + delta);
                g = clamp01(g + delta);
                b = clamp01(b + delta);
            }

            if (Math.abs(luminosity) > 1e-4) {
                const lab = rgbToLab(r, g, b);
                lab[0] = clamp(lab[0] + luminosity * 35, 0, 100);
                const rgb = labToRgb(lab[0], lab[1], lab[2]);
                r = rgb[0]; g = rgb[1]; b = rgb[2];
            }

            if (hasLevels) {
                r = applyLevel1(r, lv.rInBlack ?? 0, lv.rInWhite ?? 1, 1, 0, 1);
                g = applyLevel1(g, lv.gInBlack ?? 0, lv.gInWhite ?? 1, 1, 0, 1);
                b = applyLevel1(b, lv.bInBlack ?? 0, lv.bInWhite ?? 1, 1, 0, 1);
                r = applyLevel1(r, lv.inBlack ?? 0, lv.inWhite ?? 1, lv.inGamma ?? 1, lv.outBlack ?? 0, lv.outWhite ?? 1);
                g = applyLevel1(g, lv.inBlack ?? 0, lv.inWhite ?? 1, lv.inGamma ?? 1, lv.outBlack ?? 0, lv.outWhite ?? 1);
                b = applyLevel1(b, lv.inBlack ?? 0, lv.inWhite ?? 1, lv.inGamma ?? 1, lv.outBlack ?? 0, lv.outWhite ?? 1);
            }

            if (curveMaster || curveR || curveG || curveB) {
                if (curveMaster) {
                    r = curveMaster[Math.round(r * 255)];
                    g = curveMaster[Math.round(g * 255)];
                    b = curveMaster[Math.round(b * 255)];
                }
                if (curveR) r = curveR[Math.round(r * 255)];
                if (curveG) g = curveG[Math.round(g * 255)];
                if (curveB) b = curveB[Math.round(b * 255)];
            }

            if (channelMixer) {
                const mr = channelMixer.r || [1, 0, 0];
                const mg = channelMixer.g || [0, 1, 0];
                const mb = channelMixer.b || [0, 0, 1];
                const nr = clamp01(r * mr[0] + g * mr[1] + b * mr[2]);
                const ng = clamp01(r * mg[0] + g * mg[1] + b * mg[2]);
                const nb = clamp01(r * mb[0] + g * mb[1] + b * mb[2]);
                r = nr; g = ng; b = nb;
            }

            if (warmth || tint) {
                r = clamp01(r + warmth * (30 / 255) - tint * (14 / 255));
                g = clamp01(g + tint * (24 / 255));
                b = clamp01(b - warmth * (30 / 255) - tint * (14 / 255));
            }

            if (colorBalance) {
                const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                const shW = Math.pow(1 - luma, 2);
                const hiW = Math.pow(luma, 2);
                const midW = Math.max(0, 1 - Math.abs(luma - 0.5) * 2);
                const sh = colorBalance.shadows || [0, 0, 0];
                const mid = colorBalance.midtones || [0, 0, 0];
                const hi = colorBalance.highlights || [0, 0, 0];
                r = clamp01(r + (sh[0] * shW + mid[0] * midW + hi[0] * hiW) * 0.25);
                g = clamp01(g + (sh[1] * shW + mid[1] * midW + hi[1] * hiW) * 0.25);
                b = clamp01(b + (sh[2] * shW + mid[2] * midW + hi[2] * hiW) * 0.25);
            }

            if (Math.abs(hueDeg) > 0.01 || Math.abs(saturate - 1) > 1e-3 || Math.abs(vibrance) > 1e-3 || hslBands) {
                const hsl = rgbToHsl(r, g, b);
                let h = hsl[0] * 360;
                let s = hsl[1];
                let l = hsl[2];

                if (hslBands && s > 0.01) {
                    let dh = 0, ds = 0, dl = 0;
                    for (let bi = 0; bi < HSL_BAND_NAMES.length; bi++) {
                        const band = hslBands[HSL_BAND_NAMES[bi]];
                        if (!band) continue;
                        const dist = angularDiffDeg(h, HSL_BAND_CENTERS[bi]);
                        const widthDeg = bi <= 2 ? 35 : 50;
                        if (dist < widthDeg) {
                            const w = 0.5 * (1 + Math.cos((Math.PI * dist) / widthDeg));
                            dh += (band.h || 0) * w;
                            ds += (band.s || 0) * w;
                            dl += (band.l || 0) * w;
                        }
                    }
                    h += dh;
                    s = clamp01(s * (1 + ds));
                    l = clamp01(l + dl * 0.35 * s);
                }

                h = ((h + hueDeg) % 360 + 360) % 360;
                let satMul = saturate;
                if (Math.abs(vibrance) > 1e-3) {
                    const curSat = Math.max(r, g, b) - Math.min(r, g, b);
                    satMul *= (1 + vibrance * (1 - curSat));
                }
                s = clamp01(s * satMul);
                const rgb = hslToRgb(h / 360, s, l);
                r = rgb[0]; g = rgb[1]; b = rgb[2];
            }

            if (splitToning) {
                const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                const bal = clamp(Number(splitToning.balance ?? 0), -1, 1) * 0.25;
                const pivot = clamp(0.5 - bal, 0.1, 0.9);
                if (splitToning.shadowSat > 0 && luma < pivot) {
                    const w = ((pivot - luma) / pivot) * clamp01(splitToning.shadowSat);
                    const tc = hslToRgb(((splitToning.shadowHue || 0) % 360) / 360, 1, 0.5);
                    r = clamp01(r + (tc[0] - 0.5) * w * 0.5);
                    g = clamp01(g + (tc[1] - 0.5) * w * 0.5);
                    b = clamp01(b + (tc[2] - 0.5) * w * 0.5);
                }
                if (splitToning.midSat > 0) {
                    const w = Math.max(0, 1 - Math.abs(luma - 0.5) * 2) * clamp01(splitToning.midSat);
                    const tc = hslToRgb(((splitToning.midHue || 0) % 360) / 360, 1, 0.5);
                    r = clamp01(r + (tc[0] - 0.5) * w * 0.4);
                    g = clamp01(g + (tc[1] - 0.5) * w * 0.4);
                    b = clamp01(b + (tc[2] - 0.5) * w * 0.4);
                }
                if (splitToning.highlightSat > 0 && luma > pivot) {
                    const w = ((luma - pivot) / (1 - pivot)) * clamp01(splitToning.highlightSat);
                    const tc = hslToRgb(((splitToning.highlightHue || 0) % 360) / 360, 1, 0.5);
                    r = clamp01(r + (tc[0] - 0.5) * w * 0.5);
                    g = clamp01(g + (tc[1] - 0.5) * w * 0.5);
                    b = clamp01(b + (tc[2] - 0.5) * w * 0.5);
                }
            }

            if (lut) {
                const lrgb = applyCubeLut(r, g, b, lut, lutIntensity);
                r = lrgb[0]; g = lrgb[1]; b = lrgb[2];
            }

            if (bwMixer) {
                const maxC = Math.max(r, g, b), minC = Math.min(r, g, b);
                const grayBase = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                const hsl = rgbToHsl(r, g, b);
                const hDeg = hsl[0] * 360;
                const weights = [
                    [0, bwMixer.r ?? 0.3],
                    [60, bwMixer.y ?? 0.59],
                    [120, bwMixer.g ?? 0.4],
                    [180, bwMixer.c ?? 0.5],
                    [240, bwMixer.b ?? 0.2],
                    [300, bwMixer.m ?? 0.3],
                ];
                let hueAdj = 0;
                for (const [deg, wgt] of weights) {
                    const d = angularDiffDeg(hDeg, deg);
                    if (d < 60) hueAdj += (wgt - 0.4) * (1 - d / 60);
                }
                const bw = clamp01(grayBase + hueAdj * (maxC - minC));
                r = g = b = bw;
            }

            if (grayscale > 0) {
                const gr = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                r = r + (gr - r) * grayscale;
                g = g + (gr - g) * grayscale;
                b = b + (gr - b) * grayscale;
            }

            if (sepia > 0) {
                const sr = clamp01(r * 0.393 + g * 0.769 + b * 0.189);
                const sg = clamp01(r * 0.349 + g * 0.686 + b * 0.168);
                const sb = clamp01(r * 0.272 + g * 0.534 + b * 0.131);
                r = r + (sr - r) * sepia;
                g = g + (sg - g) * sepia;
                b = b + (sb - b) * sepia;
            }

            if (duoDark) {
                const lumD = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                const dr = duoDark[0] + (duoLight[0] - duoDark[0]) * lumD;
                const dg = duoDark[1] + (duoLight[1] - duoDark[1]) * lumD;
                const db = duoDark[2] + (duoLight[2] - duoDark[2]) * lumD;
                r = r + (dr - r) * duoAmt;
                g = g + (dg - g) * duoAmt;
                b = b + (db - b) * duoAmt;
            }

            if (invert > 0) {
                r = r + (1 - 2 * r) * invert;
                g = g + (1 - 2 * g) * invert;
                b = b + (1 - 2 * b) * invert;
            }

            if (posterize >= 2) {
                const lvCount = Math.floor(posterize);
                const denom = Math.max(1, lvCount - 1);
                r = Math.floor(r * (lvCount - 1e-3)) / denom;
                g = Math.floor(g * (lvCount - 1e-3)) / denom;
                b = Math.floor(b * (lvCount - 1e-3)) / denom;
            }

            if (threshold >= 1) {
                const lumT = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                const bit = lumT >= threshold / 255 ? 1 : 0;
                r = g = b = bit;
            }

            out[i] = Math.round(clamp01(r) * 255);
            out[i + 1] = Math.round(clamp01(g) * 255);
            out[i + 2] = Math.round(clamp01(b) * 255);
            out[i + 3] = a;
        }
        return out;
    }

    return {
        HSL_BAND_NAMES,
        HSL_BAND_CENTERS,
        VERTEX_SHADER_300ES,
        FRAGMENT_TONAL_COLOR_300ES,
        hasAdvancedCpuOnlyColorOps,
        applyTonalColorCpu,
    };
});
