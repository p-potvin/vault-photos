'use strict';

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        const ColorEngine = require('../color-engine');
        module.exports = factory(ColorEngine);
    } else {
        root.VaultEditor = root.VaultEditor || {};
        root.VaultEditor.ShadersDetailBlur = factory(root.VaultEditor.ColorEngine);
    }
})(typeof window !== 'undefined' ? window : globalThis, function (ColorEngine) {
    const { clamp, clamp01, rgbToYCbCr, ycbcrToRgb } = ColorEngine;

    const FRAGMENT_GAUSSIAN_BLUR_300ES = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uTex;
uniform vec2 uDirection; // (1/w, 0) or (0, 1/h)
uniform float uSigma;

void main() {
    if (uSigma <= 0.01) {
        fragColor = texture(uTex, vUv);
        return;
    }
    int radius = min(24, max(1, int(ceil(uSigma * 2.5))));
    vec4 acc = vec4(0.0);
    float wSum = 0.0;
    float twoSigma2 = 2.0 * uSigma * uSigma;
    for (int k = -24; k <= 24; k++) {
        if (k < -radius || k > radius) continue;
        float fk = float(k);
        float w = exp(-(fk * fk) / max(0.001, twoSigma2));
        vec2 sampleUv = clamp(vUv + uDirection * fk, vec2(0.0), vec2(1.0));
        acc += texture(uTex, sampleUv) * w;
        wSum += w;
    }
    fragColor = acc / max(0.0001, wSum);
}
`;

    const FRAGMENT_DETAIL_SHARPEN_300ES = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uTex;
uniform vec2 uTexelSize;
uniform float uSharpen;
uniform float uLumaSharpen;
uniform float uClarity;
uniform float uTexture;
uniform float uDehaze;

void main() {
    vec4 center = texture(uTex, vUv);
    vec3 c = center.rgb;
    vec3 n = texture(uTex, clamp(vUv + vec2(0.0, -uTexelSize.y), 0.0, 1.0)).rgb;
    vec3 s = texture(uTex, clamp(vUv + vec2(0.0,  uTexelSize.y), 0.0, 1.0)).rgb;
    vec3 w = texture(uTex, clamp(vUv + vec2(-uTexelSize.x, 0.0), 0.0, 1.0)).rgb;
    vec3 e = texture(uTex, clamp(vUv + vec2( uTexelSize.x, 0.0), 0.0, 1.0)).rgb;
    vec3 avg = (n + s + w + e) * 0.25;
    vec3 detail = c - avg;

    if (uSharpen > 0.0) {
        c += detail * uSharpen;
    }
    if (uLumaSharpen > 0.0) {
        float lumaDetail = dot(detail, vec3(0.2126, 0.7152, 0.0722));
        c += vec3(lumaDetail * uLumaSharpen);
    }
    if (abs(uTexture) > 0.001) {
        c += detail * uTexture * 0.85;
    }
    if (abs(uClarity) > 0.001) {
        vec3 n2 = texture(uTex, clamp(vUv + vec2(0.0, -uTexelSize.y * 3.0), 0.0, 1.0)).rgb;
        vec3 s2 = texture(uTex, clamp(vUv + vec2(0.0,  uTexelSize.y * 3.0), 0.0, 1.0)).rgb;
        vec3 w2 = texture(uTex, clamp(vUv + vec2(-uTexelSize.x * 3.0, 0.0), 0.0, 1.0)).rgb;
        vec3 e2 = texture(uTex, clamp(vUv + vec2( uTexelSize.x * 3.0, 0.0), 0.0, 1.0)).rgb;
        vec3 broad = (n2 + s2 + w2 + e2) * 0.25;
        float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
        float midMask = 1.0 - abs(lum - 0.5) * 1.6;
        c += (c - broad) * uClarity * max(0.15, midMask);
    }
    if (abs(uDehaze) > 0.001) {
        float darkCh = min(min(c.r, c.g), c.b);
        float t = clamp(1.0 - uDehaze * 0.75 * darkCh, 0.15, 1.8);
        c = (c - (1.0 - t) * 0.88) / max(0.15, t);
    }

    fragColor = vec4(clamp(c, 0.0, 1.0), center.a);
}
`;

    // ── Separable Gaussian Blur on CPU (fast Float32 horizontal + vertical) ──
    function gaussianBlurPixels(src, w, h, sigma) {
        if (sigma <= 0.01) return new Uint8ClampedArray(src);
        const radius = Math.min(24, Math.max(1, Math.ceil(sigma * 2.5)));
        const kernel = new Float32Array(radius * 2 + 1);
        const twoSigma2 = 2 * sigma * sigma;
        let wSum = 0;
        for (let k = -radius; k <= radius; k++) {
            const wt = Math.exp(-(k * k) / Math.max(1e-4, twoSigma2));
            kernel[k + radius] = wt;
            wSum += wt;
        }
        for (let i = 0; i < kernel.length; i++) kernel[i] /= wSum;

        const tmp = new Float32Array(w * h * 4);
        for (let y = 0; y < h; y++) {
            const row = y * w;
            for (let x = 0; x < w; x++) {
                let r = 0, g = 0, b = 0, a = 0;
                for (let k = -radius; k <= radius; k++) {
                    const sx = clamp(x + k, 0, w - 1);
                    const sIdx = (row + sx) * 4;
                    const wt = kernel[k + radius];
                    r += src[sIdx] * wt;
                    g += src[sIdx + 1] * wt;
                    b += src[sIdx + 2] * wt;
                    a += src[sIdx + 3] * wt;
                }
                const dIdx = (row + x) * 4;
                tmp[dIdx] = r; tmp[dIdx + 1] = g; tmp[dIdx + 2] = b; tmp[dIdx + 3] = a;
            }
        }

        const out = new Uint8ClampedArray(w * h * 4);
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                let r = 0, g = 0, b = 0, a = 0;
                for (let k = -radius; k <= radius; k++) {
                    const sy = clamp(y + k, 0, h - 1);
                    const sIdx = (sy * w + x) * 4;
                    const wt = kernel[k + radius];
                    r += tmp[sIdx] * wt;
                    g += tmp[sIdx + 1] * wt;
                    b += tmp[sIdx + 2] * wt;
                    a += tmp[sIdx + 3] * wt;
                }
                const dIdx = (y * w + x) * 4;
                out[dIdx] = Math.round(r);
                out[dIdx + 1] = Math.round(g);
                out[dIdx + 2] = Math.round(b);
                out[dIdx + 3] = Math.round(a);
            }
        }
        return out;
    }

    function boxBlurPixels(src, w, h, radius) {
        const r = Math.min(32, Math.max(1, Math.round(radius)));
        const tmp = new Float32Array(w * h * 4);
        for (let y = 0; y < h; y++) {
            const row = y * w;
            for (let x = 0; x < w; x++) {
                let cr = 0, cg = 0, cb = 0, ca = 0, cnt = 0;
                for (let k = -r; k <= r; k++) {
                    const sx = clamp(x + k, 0, w - 1);
                    const sIdx = (row + sx) * 4;
                    cr += src[sIdx]; cg += src[sIdx + 1]; cb += src[sIdx + 2]; ca += src[sIdx + 3];
                    cnt++;
                }
                const dIdx = (row + x) * 4;
                tmp[dIdx] = cr / cnt; tmp[dIdx + 1] = cg / cnt; tmp[dIdx + 2] = cb / cnt; tmp[dIdx + 3] = ca / cnt;
            }
        }
        const out = new Uint8ClampedArray(w * h * 4);
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                let cr = 0, cg = 0, cb = 0, ca = 0, cnt = 0;
                for (let k = -r; k <= r; k++) {
                    const sy = clamp(y + k, 0, h - 1);
                    const sIdx = (sy * w + x) * 4;
                    cr += tmp[sIdx]; cg += tmp[sIdx + 1]; cb += tmp[sIdx + 2]; ca += tmp[sIdx + 3];
                    cnt++;
                }
                const dIdx = (y * w + x) * 4;
                out[dIdx] = Math.round(cr / cnt);
                out[dIdx + 1] = Math.round(cg / cnt);
                out[dIdx + 2] = Math.round(cb / cnt);
                out[dIdx + 3] = Math.round(ca / cnt);
            }
        }
        return out;
    }

    function motionBlurPixels(src, w, h, distance, angleDeg = 0) {
        const samples = Math.min(31, Math.max(3, Math.round(distance * 2) | 1));
        const rad = (angleDeg * Math.PI) / 180;
        const dx = Math.cos(rad) * distance;
        const dy = Math.sin(rad) * distance;
        const out = new Uint8ClampedArray(src.length);
        const half = (samples - 1) / 2;
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                let cr = 0, cg = 0, cb = 0, ca = 0;
                for (let s = 0; s < samples; s++) {
                    const t = half > 0 ? (s - half) / half : 0;
                    const sx = clamp(Math.round(x + dx * t), 0, w - 1);
                    const sy = clamp(Math.round(y + dy * t), 0, h - 1);
                    const idx = (sy * w + sx) * 4;
                    cr += src[idx]; cg += src[idx + 1]; cb += src[idx + 2]; ca += src[idx + 3];
                }
                const dIdx = (y * w + x) * 4;
                out[dIdx] = Math.round(cr / samples);
                out[dIdx + 1] = Math.round(cg / samples);
                out[dIdx + 2] = Math.round(cb / samples);
                out[dIdx + 3] = Math.round(ca / samples);
            }
        }
        return out;
    }

    function radialBlurPixels(src, w, h, amount, centerNorm = 0.5) {
        const cx = w * centerNorm, cy = h * centerNorm;
        const samples = 11;
        const strength = clamp(amount / 50, 0.01, 0.6);
        const out = new Uint8ClampedArray(src.length);
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const vx = x - cx, vy = y - cy;
                let cr = 0, cg = 0, cb = 0, ca = 0;
                for (let s = 0; s < samples; s++) {
                    const t = 1 - strength * (s / (samples - 1));
                    const sx = clamp(Math.round(cx + vx * t), 0, w - 1);
                    const sy = clamp(Math.round(cy + vy * t), 0, h - 1);
                    const idx = (sy * w + sx) * 4;
                    cr += src[idx]; cg += src[idx + 1]; cb += src[idx + 2]; ca += src[idx + 3];
                }
                const dIdx = (y * w + x) * 4;
                out[dIdx] = Math.round(cr / samples);
                out[dIdx + 1] = Math.round(cg / samples);
                out[dIdx + 2] = Math.round(cb / samples);
                out[dIdx + 3] = Math.round(ca / samples);
            }
        }
        return out;
    }

    function surfaceBlurPixels(src, w, h, radius, threshold = 36) {
        const r = Math.min(8, Math.max(1, Math.round(radius)));
        const out = new Uint8ClampedArray(src.length);
        const thr = Math.max(4, threshold);
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const cIdx = (y * w + x) * 4;
                const r0 = src[cIdx], g0 = src[cIdx + 1], b0 = src[cIdx + 2];
                let sr = 0, sg = 0, sb = 0, wr = 0, wg = 0, wb = 0;
                for (let dy = -r; dy <= r; dy++) {
                    const sy = clamp(y + dy, 0, h - 1);
                    for (let dx = -r; dx <= r; dx++) {
                        const sx = clamp(x + dx, 0, w - 1);
                        const idx = (sy * w + sx) * 4;
                        const wtr = Math.max(0, 1 - Math.abs(src[idx] - r0) / (2.5 * thr));
                        const wtg = Math.max(0, 1 - Math.abs(src[idx + 1] - g0) / (2.5 * thr));
                        const wtb = Math.max(0, 1 - Math.abs(src[idx + 2] - b0) / (2.5 * thr));
                        sr += src[idx] * wtr; wr += wtr;
                        sg += src[idx + 1] * wtg; wg += wtg;
                        sb += src[idx + 2] * wtb; wb += wtb;
                    }
                }
                out[cIdx] = Math.round(sr / Math.max(1e-4, wr));
                out[cIdx + 1] = Math.round(sg / Math.max(1e-4, wg));
                out[cIdx + 2] = Math.round(sb / Math.max(1e-4, wb));
                out[cIdx + 3] = src[cIdx + 3];
            }
        }
        return out;
    }

    function tiltShiftOrBokehPixels(src, w, h, radius, mode, focus = 0.5, angleDeg = 0, depthMap = null) {
        const blurred = gaussianBlurPixels(src, w, h, radius);
        const out = new Uint8ClampedArray(src.length);
        const rad = (angleDeg * Math.PI) / 180;
        const nx = -Math.sin(rad), ny = Math.cos(rad);
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const pIdx = y * w + x;
                let coc = 0;
                if (mode === 'bokeh' && depthMap && depthMap.length === w * h) {
                    const dNorm = depthMap[pIdx] / 255;
                    coc = clamp01(Math.abs(dNorm - focus) * 2.2);
                } else {
                    const u = x / Math.max(1, w - 1) - 0.5;
                    const v = y / Math.max(1, h - 1) - (focus - 0.5);
                    const dist = Math.abs(u * nx + v * ny);
                    coc = clamp01((dist - 0.12) / 0.28);
                }
                const i = pIdx * 4;
                // Bokeh specular boost on bright highlights in blurred buffer
                const bLum = (blurred[i] * 0.2126 + blurred[i + 1] * 0.7152 + blurred[i + 2] * 0.0722) / 255;
                const specBoost = mode === 'bokeh' && bLum > 0.8 ? 1 + (bLum - 0.8) * 0.6 * coc : 1;
                out[i] = Math.round(clamp(src[i] + (blurred[i] * specBoost - src[i]) * coc, 0, 255));
                out[i + 1] = Math.round(clamp(src[i + 1] + (blurred[i + 1] * specBoost - src[i + 1]) * coc, 0, 255));
                out[i + 2] = Math.round(clamp(src[i + 2] + (blurred[i + 2] * specBoost - src[i + 2]) * coc, 0, 255));
                out[i + 3] = src[i + 3];
            }
        }
        return out;
    }

    // ── Bilateral Luminance & Chroma Denoise ────────────────────────────────
    function denoisePixels(src, w, h, lumaStrength, colorStrength) {
        const out = new Uint8ClampedArray(src.length);
        const yBuf = new Float32Array(w * h);
        const cbBuf = new Float32Array(w * h);
        const crBuf = new Float32Array(w * h);
        for (let p = 0; p < w * h; p++) {
            const i = p * 4;
            const ycc = rgbToYCbCr(src[i] / 255, src[i + 1] / 255, src[i + 2] / 255);
            yBuf[p] = ycc[0]; cbBuf[p] = ycc[1]; crBuf[p] = ycc[2];
        }
        const radius = (lumaStrength > 0.5 || colorStrength > 0.5) ? 2 : 1;
        const sigmaL = Math.max(0.015, lumaStrength * 0.14);
        const sigmaC = Math.max(0.02, colorStrength * 0.25);

        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const p0 = y * w + x;
                const y0 = yBuf[p0], cb0 = cbBuf[p0], cr0 = crBuf[p0];
                let sumY = 0, wY = 0, sumCb = 0, sumCr = 0, wC = 0;
                for (let dy = -radius; dy <= radius; dy++) {
                    const sy = clamp(y + dy, 0, h - 1);
                    for (let dx = -radius; dx <= radius; dx++) {
                        const sx = clamp(x + dx, 0, w - 1);
                        const p = sy * w + sx;
                        const sp = Math.exp(-(dx * dx + dy * dy) / (2 * radius * radius));
                        if (lumaStrength > 0) {
                            const dyVal = yBuf[p] - y0;
                            const wy = sp * Math.exp(-(dyVal * dyVal) / (2 * sigmaL * sigmaL));
                            sumY += yBuf[p] * wy;
                            wY += wy;
                        }
                        if (colorStrength > 0) {
                            const dcVal = Math.hypot(cbBuf[p] - cb0, crBuf[p] - cr0);
                            const wc = sp * Math.exp(-(dcVal * dcVal) / (2 * sigmaC * sigmaC));
                            sumCb += cbBuf[p] * wc;
                            sumCr += crBuf[p] * wc;
                            wC += wc;
                        }
                    }
                }
                const ny = lumaStrength > 0 ? y0 + (sumY / Math.max(1e-5, wY) - y0) * clamp01(lumaStrength) : y0;
                const ncb = colorStrength > 0 ? cb0 + (sumCb / Math.max(1e-5, wC) - cb0) * clamp01(colorStrength) : cb0;
                const ncr = colorStrength > 0 ? cr0 + (sumCr / Math.max(1e-5, wC) - cr0) * clamp01(colorStrength) : cr0;
                const rgb = ycbcrToRgb(ny, ncb, ncr);
                const i = p0 * 4;
                out[i] = Math.round(rgb[0] * 255);
                out[i + 1] = Math.round(rgb[1] * 255);
                out[i + 2] = Math.round(rgb[2] * 255);
                out[i + 3] = src[i + 3];
            }
        }
        return out;
    }

    function hasDetailBlurOps(p) {
        if (!p) return false;
        return !!(
            p.blur > 0 || p.denoiseLuma > 0 || p.denoiseColor > 0 ||
            p.sharpen > 0 || p.lumaSharpen > 0 || p.highPass > 0 ||
            Math.abs(p.clarity || 0) > 1e-3 || Math.abs(p.texture || 0) > 1e-3 || Math.abs(p.dehaze || 0) > 1e-3
        );
    }

    function applyDetailBlurCpu(srcPixels, w, h, params) {
        const p = params || {};
        if (!hasDetailBlurOps(p)) return new Uint8ClampedArray(srcPixels);
        let cur = new Uint8ClampedArray(srcPixels);

        // 1. Denoise first so sharpening doesn't amplify noise
        if ((p.denoiseLuma || 0) > 0 || (p.denoiseColor || 0) > 0) {
            cur = denoisePixels(cur, w, h, Number(p.denoiseLuma || 0), Number(p.denoiseColor || 0));
        }

        // 2. Blur modes
        const blur = Number(p.blur || 0);
        if (blur > 0) {
            const mode = p.blurMode || 'gaussian';
            if (mode === 'box') cur = boxBlurPixels(cur, w, h, blur);
            else if (mode === 'motion') cur = motionBlurPixels(cur, w, h, blur, Number(p.blurAngle || 0));
            else if (mode === 'radial') cur = radialBlurPixels(cur, w, h, blur, Number(p.blurFocus ?? 0.5));
            else if (mode === 'surface') cur = surfaceBlurPixels(cur, w, h, blur);
            else if (mode === 'tilt-shift' || mode === 'bokeh') {
                cur = tiltShiftOrBokehPixels(cur, w, h, blur, mode, Number(p.blurFocus ?? 0.5), Number(p.blurAngle || 0), p.depthMap);
            } else {
                cur = gaussianBlurPixels(cur, w, h, blur);
            }
        }

        // 3. Sharpen, Luma Sharpen, High-Pass, Clarity, Texture, Dehaze
        const sharpen = Number(p.sharpen || 0);
        const lumaSharpen = Number(p.lumaSharpen || 0);
        const highPass = Number(p.highPass || 0);
        const clarity = Number(p.clarity || 0);
        const texture = Number(p.texture || 0);
        const dehaze = Number(p.dehaze || 0);

        if (sharpen > 0 || lumaSharpen > 0 || highPass > 0 || Math.abs(clarity) > 1e-3 || Math.abs(texture) > 1e-3 || Math.abs(dehaze) > 1e-3) {
            const base = new Uint8ClampedArray(cur);
            const broadBlur = (Math.abs(clarity) > 1e-3 || highPass > 0)
                ? gaussianBlurPixels(base, w, h, highPass > 0 ? highPass : 2.5)
                : null;

            for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                    const i = (y * w + x) * 4;
                    const up = (clamp(y - 1, 0, h - 1) * w + x) * 4;
                    const dn = (clamp(y + 1, 0, h - 1) * w + x) * 4;
                    const lf = (y * w + clamp(x - 1, 0, w - 1)) * 4;
                    const rt = (y * w + clamp(x + 1, 0, w - 1)) * 4;

                    let r = base[i] / 255;
                    let g = base[i + 1] / 255;
                    let b = base[i + 2] / 255;

                    const avgR = (base[up] + base[dn] + base[lf] + base[rt]) / (4 * 255);
                    const avgG = (base[up + 1] + base[dn + 1] + base[lf + 1] + base[rt + 1]) / (4 * 255);
                    const avgB = (base[up + 2] + base[dn + 2] + base[lf + 2] + base[rt + 2]) / (4 * 255);

                    const detR = r - avgR;
                    const detG = g - avgG;
                    const detB = b - avgB;

                    if (sharpen > 0) {
                        r += detR * sharpen;
                        g += detG * sharpen;
                        b += detB * sharpen;
                    }

                    if (lumaSharpen > 0) {
                        const ycc = rgbToYCbCr(r, g, b);
                        const avgY = 0.2126 * avgR + 0.7152 * avgG + 0.0722 * avgB;
                        const newY = clamp01(ycc[0] + (ycc[0] - avgY) * lumaSharpen);
                        const lrgb = ycbcrToRgb(newY, ycc[1], ycc[2]);
                        r = lrgb[0]; g = lrgb[1]; b = lrgb[2];
                    }

                    if (Math.abs(texture) > 1e-3) {
                        r += detR * texture * 0.85;
                        g += detG * texture * 0.85;
                        b += detB * texture * 0.85;
                    }

                    if (Math.abs(clarity) > 1e-3 && broadBlur) {
                        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                        const midMask = Math.max(0.15, 1 - Math.abs(lum - 0.5) * 1.6);
                        r += (r - broadBlur[i] / 255) * clarity * midMask;
                        g += (g - broadBlur[i + 1] / 255) * clarity * midMask;
                        b += (b - broadBlur[i + 2] / 255) * clarity * midMask;
                    }

                    if (highPass > 0 && broadBlur) {
                        // Overlay high-pass boost: original + (original - blurred)
                        r += (base[i] / 255 - broadBlur[i] / 255) * 1.25;
                        g += (base[i + 1] / 255 - broadBlur[i + 1] / 255) * 1.25;
                        b += (base[i + 2] / 255 - broadBlur[i + 2] / 255) * 1.25;
                    }

                    if (Math.abs(dehaze) > 1e-3) {
                        const darkCh = Math.min(r, g, b);
                        const t = clamp(1 - dehaze * 0.75 * darkCh, 0.15, 1.8);
                        r = (r - (1 - t) * 0.88) / Math.max(0.15, t);
                        g = (g - (1 - t) * 0.88) / Math.max(0.15, t);
                        b = (b - (1 - t) * 0.88) / Math.max(0.15, t);
                    }

                    cur[i] = Math.round(clamp01(r) * 255);
                    cur[i + 1] = Math.round(clamp01(g) * 255);
                    cur[i + 2] = Math.round(clamp01(b) * 255);
                }
            }
        }
        return cur;
    }

    return {
        FRAGMENT_GAUSSIAN_BLUR_300ES,
        FRAGMENT_DETAIL_SHARPEN_300ES,
        gaussianBlurPixels,
        boxBlurPixels,
        motionBlurPixels,
        radialBlurPixels,
        surfaceBlurPixels,
        tiltShiftOrBokehPixels,
        denoisePixels,
        hasDetailBlurOps,
        applyDetailBlurCpu,
    };
});
