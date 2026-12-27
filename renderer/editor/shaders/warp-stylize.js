'use strict';

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        const ColorEngine = require('../color-engine');
        module.exports = factory(ColorEngine);
    } else {
        root.VaultEditor = root.VaultEditor || {};
        root.VaultEditor.ShadersWarpStylize = factory(root.VaultEditor.ColorEngine);
    }
})(typeof window !== 'undefined' ? window : globalThis, function (ColorEngine) {
    const { clamp, clamp01, hexToRgb } = ColorEngine;

    const FRAGMENT_WARP_STYLIZE_300ES = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uTex;
uniform vec2 uResolution;
uniform float uLensDistortion;
uniform float uSwirl;
uniform float uPinch;
uniform float uWaveAmp;
uniform float uWaveFreq;
uniform float uChromaticAberration;
uniform float uVignette;
uniform float uGrain;
uniform float uHalftone;
uniform float uPixelate;
uniform float uEmboss;
uniform int uEdgeMode; // 0=none, 1=sobel
uniform float uGlitch;

float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

vec2 warpCoord(vec2 uv) {
    vec2 p = uv - 0.5;
    float r = length(p);
    if (abs(uLensDistortion) > 0.0001) {
        p *= (1.0 + uLensDistortion * r * r * 2.0);
    }
    if (abs(uPinch) > 0.0001 && r < 0.5 && r > 0.0001) {
        float nr = pow(r * 2.0, 1.0 + uPinch) * 0.5;
        p *= (nr / r);
    }
    if (abs(uSwirl) > 0.0001 && r < 0.5) {
        float pct = (0.5 - r) / 0.5;
        float theta = pct * pct * uSwirl;
        float s = sin(theta), c = cos(theta);
        p = vec2(p.x * c - p.y * s, p.x * s + p.y * c);
    }
    vec2 outUv = p + 0.5;
    if (uWaveAmp > 0.01) {
        outUv.x += (uWaveAmp / max(1.0, uResolution.x)) * sin(outUv.y * 6.2831853 * uWaveFreq);
        outUv.y += (uWaveAmp / max(1.0, uResolution.y)) * cos(outUv.x * 6.2831853 * uWaveFreq);
    }
    if (uPixelate >= 2.0) {
        vec2 blocks = max(vec2(1.0), uResolution / uPixelate);
        outUv = (floor(outUv * blocks) + 0.5) / blocks;
    }
    return clamp(outUv, vec2(0.0), vec2(1.0));
}

void main() {
    vec2 uv = warpCoord(vUv);

    if (uGlitch > 0.001) {
        float band = floor(uv.y * 24.0);
        float shift = (hash12(vec2(band, 7.1)) - 0.5) * 0.08 * uGlitch;
        uv.x = clamp(uv.x + shift, 0.0, 1.0);
    }

    vec4 base = texture(uTex, uv);
    vec3 col = base.rgb;

    if (abs(uChromaticAberration) > 0.01 || uGlitch > 0.001) {
        vec2 dir = uv - 0.5;
        vec2 caShift = dir * (uChromaticAberration / max(1.0, uResolution.x)) + vec2(uGlitch * 0.012, 0.0);
        col.r = texture(uTex, clamp(uv + caShift, 0.0, 1.0)).r;
        col.b = texture(uTex, clamp(uv - caShift, 0.0, 1.0)).b;
    }

    if (uEdgeMode == 1) {
        vec2 t = 1.0 / max(vec2(1.0), uResolution);
        float tl = dot(texture(uTex, clamp(uv + vec2(-t.x, -t.y), 0.0, 1.0)).rgb, vec3(0.299, 0.587, 0.114));
        float tc = dot(texture(uTex, clamp(uv + vec2( 0.0, -t.y), 0.0, 1.0)).rgb, vec3(0.299, 0.587, 0.114));
        float tr = dot(texture(uTex, clamp(uv + vec2( t.x, -t.y), 0.0, 1.0)).rgb, vec3(0.299, 0.587, 0.114));
        float ml = dot(texture(uTex, clamp(uv + vec2(-t.x,  0.0), 0.0, 1.0)).rgb, vec3(0.299, 0.587, 0.114));
        float mr = dot(texture(uTex, clamp(uv + vec2( t.x,  0.0), 0.0, 1.0)).rgb, vec3(0.299, 0.587, 0.114));
        float bl = dot(texture(uTex, clamp(uv + vec2(-t.x,  t.y), 0.0, 1.0)).rgb, vec3(0.299, 0.587, 0.114));
        float bc = dot(texture(uTex, clamp(uv + vec2( 0.0,  t.y), 0.0, 1.0)).rgb, vec3(0.299, 0.587, 0.114));
        float br = dot(texture(uTex, clamp(uv + vec2( t.x,  t.y), 0.0, 1.0)).rgb, vec3(0.299, 0.587, 0.114));
        float gx = -tl - 2.0 * ml - bl + tr + 2.0 * mr + br;
        float gy = -tl - 2.0 * tc - tr + bl + 2.0 * bc + br;
        col = vec3(clamp(length(vec2(gx, gy)), 0.0, 1.0));
    }

    if (uEmboss > 0.001) {
        vec2 t = 1.0 / max(vec2(1.0), uResolution);
        vec3 tl = texture(uTex, clamp(uv - t, 0.0, 1.0)).rgb;
        vec3 br = texture(uTex, clamp(uv + t, 0.0, 1.0)).rgb;
        vec3 emb = clamp(vec3(0.5) + (br - tl) * 2.0, 0.0, 1.0);
        col = mix(col, emb, uEmboss);
    }

    if (uHalftone >= 2.0) {
        vec2 px = uv * uResolution;
        vec2 cell = (floor(px / uHalftone) + 0.5) * uHalftone;
        float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
        float dist = length(px - cell) / (uHalftone * 0.7071);
        float dotMask = smoothstep(1.0 - lum, 1.0 - lum + 0.15, 1.0 - dist);
        col = vec3(1.0 - dotMask);
    }

    if (abs(uVignette) > 0.001) {
        float d = length(vUv - 0.5) * 1.4142;
        float vig = smoothstep(0.25, 1.05, d);
        col = clamp(col + uVignette * vig * 0.65, 0.0, 1.0);
    }

    if (uGrain > 0.001) {
        float n = (hash12(vUv * uResolution) - 0.5) * uGrain * 0.35;
        col = clamp(col + n, 0.0, 1.0);
    }

    fragColor = vec4(col, base.a);
}
`;

    // ── Bilinear Sampler ────────────────────────────────────────────────────
    function sampleBilinear(src, w, h, fx, fy) {
        fx = clamp(fx, 0, w - 1);
        fy = clamp(fy, 0, h - 1);
        const x0 = Math.floor(fx), y0 = Math.floor(fy);
        const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
        const tx = fx - x0, ty = fy - y0;
        const i00 = (y0 * w + x0) * 4, i10 = (y0 * w + x1) * 4;
        const i01 = (y1 * w + x0) * 4, i11 = (y1 * w + x1) * 4;
        const out = [0, 0, 0, 0];
        for (let c = 0; c < 4; c++) {
            const v0 = src[i00 + c] + (src[i10 + c] - src[i00 + c]) * tx;
            const v1 = src[i01 + c] + (src[i11 + c] - src[i01 + c]) * tx;
            out[c] = v0 + (v1 - v0) * ty;
        }
        return out;
    }

    // ── Interactive Liquify Displacement Mesh ───────────────────────────────
    function createLiquifyMesh(width, height) {
        return {
            width,
            height,
            data: new Float32Array(width * height * 2), // [dx, dy] source offset in pixels
        };
    }

    /**
     * Apply a liquify brush stroke step onto a displacement mesh.
     * modes: 'push' | 'bloat' | 'pucker' | 'twirl-cw' | 'twirl-ccw' | 'reconstruct'
     */
    function applyLiquifyBrush(mesh, cx, cy, radius, strength = 0.5, mode = 'push', moveDx = 0, moveDy = 0) {
        if (!mesh || !mesh.data) return mesh;
        const { width, height, data } = mesh;
        const r = Math.max(1, radius);
        const minX = Math.max(0, Math.floor(cx - r));
        const maxX = Math.min(width - 1, Math.ceil(cx + r));
        const minY = Math.max(0, Math.floor(cy - r));
        const maxY = Math.min(height - 1, Math.ceil(cy + r));
        const s = clamp(strength, 0.01, 1);

        for (let y = minY; y <= maxY; y++) {
            for (let x = minX; x <= maxX; x++) {
                const vx = x - cx, vy = y - cy;
                const d = Math.hypot(vx, vy);
                if (d >= r) continue;
                const falloff = Math.pow(1 - d / r, 2);
                const idx = (y * width + x) * 2;
                if (mode === 'push') {
                    // Inverse mapping: pulling pixels toward +move means sampling from -move
                    data[idx] -= moveDx * falloff * s;
                    data[idx + 1] -= moveDy * falloff * s;
                } else if (mode === 'bloat') {
                    data[idx] -= vx * falloff * s * 0.25;
                    data[idx + 1] -= vy * falloff * s * 0.25;
                } else if (mode === 'pucker') {
                    data[idx] += vx * falloff * s * 0.25;
                    data[idx + 1] += vy * falloff * s * 0.25;
                } else if (mode === 'twirl-cw' || mode === 'twirl-ccw') {
                    const dir = mode === 'twirl-cw' ? 1 : -1;
                    const angle = dir * falloff * s * 0.35;
                    const rx = vx * Math.cos(angle) - vy * Math.sin(angle) - vx;
                    const ry = vx * Math.sin(angle) + vy * Math.cos(angle) - vy;
                    data[idx] -= rx;
                    data[idx + 1] -= ry;
                } else if (mode === 'reconstruct') {
                    data[idx] *= (1 - falloff * s);
                    data[idx + 1] *= (1 - falloff * s);
                }
            }
        }
        return mesh;
    }

    // ── 4-Corner Perspective Homography (Unit Square -> Quad) ───────────────
    function solveHomographyUnitToQuad(corners) {
        // corners: [[x0,y0], [x1,y1], [x2,y2], [x3,y3]] for TL, TR, BR, BL in normalized 0..1
        const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = corners;
        const dx1 = x1 - x2, dx2 = x3 - x2, sumX = x0 - x1 + x2 - x3;
        const dy1 = y1 - y2, dy2 = y3 - y2, sumY = y0 - y1 + y2 - y3;
        const det = dx1 * dy2 - dx2 * dy1;
        if (Math.abs(det) < 1e-8) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
        const g = (sumX * dy2 - sumY * dx2) / det;
        const h = (dx1 * sumY - dy1 * sumX) / det;
        const a = x1 - x0 + g * x1;
        const b = x3 - x0 + h * x3;
        const c = x0;
        const d = y1 - y0 + g * y1;
        const e = y3 - y0 + h * y3;
        const f = y0;
        return [a, b, c, d, e, f, g, h, 1];
    }

    // ── 4x4 Cubic Bézier Tensor-Product Grid Evaluator ──────────────────────
    function createDefaultBezierGrid() {
        const grid = [];
        for (let r = 0; r < 4; r++) {
            const row = [];
            for (let c = 0; c < 4; c++) row.push([c / 3, r / 3]);
            grid.push(row);
        }
        return grid;
    }

    function bernstein3(i, t) {
        const it = 1 - t;
        if (i === 0) return it * it * it;
        if (i === 1) return 3 * t * it * it;
        if (i === 2) return 3 * t * t * it;
        return t * t * t;
    }

    function evalBezierGrid(grid, u, v) {
        let sx = 0, sy = 0;
        for (let r = 0; r < 4; r++) {
            const bv = bernstein3(r, v);
            for (let c = 0; c < 4; c++) {
                const w = bv * bernstein3(c, u);
                sx += grid[r][c][0] * w;
                sy += grid[r][c][1] * w;
            }
        }
        return [sx, sy];
    }

    function hash2d(x, y) {
        const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
        return n - Math.floor(n);
    }

    // ── Oil Paint / Kuwahara 4-Quadrant Filter ──────────────────────────────
    function kuwaharaPixels(src, w, h, radius) {
        const r = clamp(Math.round(radius), 1, 6);
        const out = new Uint8ClampedArray(src.length);
        const quads = [
            [-r, 0, -r, 0],
            [0, r, -r, 0],
            [-r, 0, 0, r],
            [0, r, 0, r],
        ];
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                let bestVar = Infinity;
                let bestR = 0, bestG = 0, bestB = 0;
                for (let q = 0; q < 4; q++) {
                    const [x0, x1, y0, y1] = quads[q];
                    let sr = 0, sg = 0, sb = 0, sl = 0, sl2 = 0, cnt = 0;
                    for (let dy = y0; dy <= y1; dy++) {
                        const sy = clamp(y + dy, 0, h - 1);
                        for (let dx = x0; dx <= x1; dx++) {
                            const sx = clamp(x + dx, 0, w - 1);
                            const idx = (sy * w + sx) * 4;
                            const pr = src[idx], pg = src[idx + 1], pb = src[idx + 2];
                            const lum = 0.299 * pr + 0.587 * pg + 0.114 * pb;
                            sr += pr; sg += pg; sb += pb;
                            sl += lum; sl2 += lum * lum;
                            cnt++;
                        }
                    }
                    const meanL = sl / cnt;
                    const variance = sl2 / cnt - meanL * meanL;
                    if (variance < bestVar) {
                        bestVar = variance;
                        bestR = sr / cnt; bestG = sg / cnt; bestB = sb / cnt;
                    }
                }
                const dIdx = (y * w + x) * 4;
                out[dIdx] = Math.round(bestR);
                out[dIdx + 1] = Math.round(bestG);
                out[dIdx + 2] = Math.round(bestB);
                out[dIdx + 3] = src[dIdx + 3];
            }
        }
        return out;
    }

    // ── Sobel & Canny Edge Detection ────────────────────────────────────────
    function edgeDetectPixels(src, w, h, mode = 'sobel') {
        const lum = new Float32Array(w * h);
        for (let p = 0; p < w * h; p++) {
            const i = p * 4;
            lum[p] = (0.299 * src[i] + 0.587 * src[i + 1] + 0.114 * src[i + 2]) / 255;
        }
        const mag = new Float32Array(w * h);
        const dir = new Float32Array(w * h);
        for (let y = 0; y < h; y++) {
            const ym = clamp(y - 1, 0, h - 1), yp = clamp(y + 1, 0, h - 1);
            for (let x = 0; x < w; x++) {
                const xm = clamp(x - 1, 0, w - 1), xp = clamp(x + 1, 0, w - 1);
                const tl = lum[ym * w + xm], tc = lum[ym * w + x], tr = lum[ym * w + xp];
                const ml = lum[y * w + xm], mr = lum[y * w + xp];
                const bl = lum[yp * w + xm], bc = lum[yp * w + x], br = lum[yp * w + xp];
                const gx = -tl - 2 * ml - bl + tr + 2 * mr + br;
                const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
                const p = y * w + x;
                mag[p] = Math.hypot(gx, gy);
                dir[p] = Math.atan2(gy, gx);
            }
        }
        const out = new Uint8ClampedArray(src.length);
        if (mode === 'canny') {
            // Non-maximum suppression + double threshold hysteresis
            const nms = new Float32Array(w * h);
            const highThr = 0.22, lowThr = 0.09;
            for (let y = 1; y < h - 1; y++) {
                for (let x = 1; x < w - 1; x++) {
                    const p = y * w + x;
                    const angle = ((dir[p] * 180) / Math.PI + 180) % 180;
                    let n1 = 0, n2 = 0;
                    if (angle < 22.5 || angle >= 157.5) { n1 = mag[p - 1]; n2 = mag[p + 1]; }
                    else if (angle < 67.5) { n1 = mag[(y - 1) * w + x + 1]; n2 = mag[(y + 1) * w + x - 1]; }
                    else if (angle < 112.5) { n1 = mag[(y - 1) * w + x]; n2 = mag[(y + 1) * w + x]; }
                    else { n1 = mag[(y - 1) * w + x - 1]; n2 = mag[(y + 1) * w + x + 1]; }
                    if (mag[p] >= n1 && mag[p] >= n2) nms[p] = mag[p];
                }
            }
            for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                    const p = y * w + x;
                    let strong = nms[p] >= highThr;
                    if (!strong && nms[p] >= lowThr) {
                        for (let dy = -1; dy <= 1 && !strong; dy++) {
                            for (let dx = -1; dx <= 1; dx++) {
                                const np = clamp(y + dy, 0, h - 1) * w + clamp(x + dx, 0, w - 1);
                                if (nms[np] >= highThr) { strong = true; break; }
                            }
                        }
                    }
                    const v = strong ? 255 : 0;
                    const i = p * 4;
                    out[i] = v; out[i + 1] = v; out[i + 2] = v; out[i + 3] = src[i + 3];
                }
            }
            return out;
        }
        for (let p = 0; p < w * h; p++) {
            const v = Math.round(clamp01(mag[p]) * 255);
            const i = p * 4;
            out[i] = v; out[i + 1] = v; out[i + 2] = v; out[i + 3] = src[i + 3];
        }
        return out;
    }

    function hasWarpStylizeOps(p) {
        if (!p) return false;
        return !!(
            p.lensDistortion || p.swirl || p.pinch || p.waveAmp > 0 ||
            (p.polarCoords && p.polarCoords !== 'none') ||
            p.perspectiveCorners || p.bezierGrid || p.liquifyMesh ||
            p.vignette || p.grain > 0 || p.chromaticAberration ||
            p.halftone >= 2 || p.pixelate >= 2 || p.oilPaint >= 1 ||
            p.emboss > 0 || (p.edgeDetect && p.edgeDetect !== 'none') ||
            p.glitch > 0 || (p.frame && (p.frame.width > 0 || p.frame.watermark))
        );
    }

    function hasCpuOnlyWarpOps(p) {
        if (!p) return false;
        return !!(
            (p.polarCoords && p.polarCoords !== 'none') ||
            p.perspectiveCorners || p.bezierGrid || p.liquifyMesh ||
            p.oilPaint >= 1 || p.edgeDetect === 'canny' ||
            (p.frame && (p.frame.width > 0 || p.frame.watermark))
        );
    }

    function applyWarpStylizeCpu(srcPixels, w, h, params) {
        const p = params || {};
        if (!hasWarpStylizeOps(p)) return new Uint8ClampedArray(srcPixels);
        let cur = new Uint8ClampedArray(srcPixels);

        const hasGeom = !!(
            p.lensDistortion || p.swirl || p.pinch || p.waveAmp > 0 ||
            (p.polarCoords && p.polarCoords !== 'none') ||
            p.perspectiveCorners || p.bezierGrid || p.liquifyMesh ||
            p.pixelate >= 2 || p.chromaticAberration || p.glitch > 0
        );

        if (hasGeom) {
            const hom = p.perspectiveCorners ? solveHomographyUnitToQuad(p.perspectiveCorners) : null;
            const lMesh = p.liquifyMesh || null;
            const warped = new Uint8ClampedArray(cur.length);

            for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                    let u = w > 1 ? x / (w - 1) : 0.5;
                    let v = h > 1 ? y / (h - 1) : 0.5;

                    if (p.polarCoords === 'rect-to-polar') {
                        const dx = u - 0.5, dy = v - 0.5;
                        const r = Math.hypot(dx, dy) * 2;
                        const theta = (Math.atan2(dy, dx) + Math.PI) / (2 * Math.PI);
                        u = clamp01(theta);
                        v = clamp01(r);
                    } else if (p.polarCoords === 'polar-to-rect') {
                        const theta = u * 2 * Math.PI - Math.PI;
                        const r = v * 0.5;
                        u = clamp01(0.5 + r * Math.cos(theta));
                        v = clamp01(0.5 + r * Math.sin(theta));
                    }

                    if (hom) {
                        const denom = Math.max(1e-6, hom[6] * u + hom[7] * v + hom[8]);
                        u = (hom[0] * u + hom[1] * v + hom[2]) / denom;
                        v = (hom[3] * u + hom[4] * v + hom[5]) / denom;
                    }

                    if (p.bezierGrid) {
                        const bp = evalBezierGrid(p.bezierGrid, clamp01(u), clamp01(v));
                        u = bp[0]; v = bp[1];
                    }

                    let px = u - 0.5, py = v - 0.5;
                    const r = Math.hypot(px, py);
                    if (p.lensDistortion) {
                        const f = 1 + p.lensDistortion * r * r * 2;
                        px *= f; py *= f;
                    }
                    if (p.pinch && r < 0.5 && r > 1e-5) {
                        const nr = Math.pow(r * 2, 1 + p.pinch) * 0.5;
                        px *= nr / r; py *= nr / r;
                    }
                    if (p.swirl && r < 0.5) {
                        const pct = (0.5 - r) / 0.5;
                        const theta = pct * pct * p.swirl;
                        const cs = Math.cos(theta), sn = Math.sin(theta);
                        const rx = px * cs - py * sn;
                        const ry = px * sn + py * cs;
                        px = rx; py = ry;
                    }
                    u = px + 0.5;
                    v = py + 0.5;

                    if ((p.waveAmp || 0) > 0.01) {
                        const freq = Number(p.waveFreq || 4);
                        u += (p.waveAmp / Math.max(1, w)) * Math.sin(v * Math.PI * 2 * freq);
                        v += (p.waveAmp / Math.max(1, h)) * Math.cos(u * Math.PI * 2 * freq);
                    }

                    if ((p.glitch || 0) > 0.001) {
                        const band = Math.floor(v * 24);
                        u += (hash2d(band, 7.1) - 0.5) * 0.08 * p.glitch;
                    }

                    let fx = u * Math.max(0, w - 1);
                    let fy = v * Math.max(0, h - 1);

                    if (lMesh && lMesh.data && lMesh.width === w && lMesh.height === h) {
                        const mIdx = (y * w + x) * 2;
                        fx += lMesh.data[mIdx];
                        fy += lMesh.data[mIdx + 1];
                    }

                    if ((p.pixelate || 0) >= 2) {
                        const blk = p.pixelate;
                        fx = Math.floor(fx / blk) * blk + blk * 0.5;
                        fy = Math.floor(fy / blk) * blk + blk * 0.5;
                    }

                    const dIdx = (y * w + x) * 4;
                    const sCol = sampleBilinear(cur, w, h, fx, fy);

                    if (Math.abs(p.chromaticAberration || 0) > 0.01 || (p.glitch || 0) > 0.001) {
                        const ca = Number(p.chromaticAberration || 0);
                        const dirX = u - 0.5, dirY = v - 0.5;
                        const shX = dirX * ca + (p.glitch || 0) * w * 0.012;
                        const shY = dirY * ca;
                        const rCol = sampleBilinear(cur, w, h, fx + shX, fy + shY);
                        const bCol = sampleBilinear(cur, w, h, fx - shX, fy - shY);
                        warped[dIdx] = Math.round(rCol[0]);
                        warped[dIdx + 1] = Math.round(sCol[1]);
                        warped[dIdx + 2] = Math.round(bCol[2]);
                        warped[dIdx + 3] = Math.round(sCol[3]);
                    } else {
                        warped[dIdx] = Math.round(sCol[0]);
                        warped[dIdx + 1] = Math.round(sCol[1]);
                        warped[dIdx + 2] = Math.round(sCol[2]);
                        warped[dIdx + 3] = Math.round(sCol[3]);
                    }
                }
            }
            cur = warped;
        }

        if ((p.oilPaint || 0) >= 1) {
            cur = kuwaharaPixels(cur, w, h, p.oilPaint);
        }

        if (p.edgeDetect && p.edgeDetect !== 'none') {
            cur = edgeDetectPixels(cur, w, h, p.edgeDetect);
        }

        if ((p.emboss || 0) > 0.001) {
            const base = new Uint8ClampedArray(cur);
            const amt = clamp01(p.emboss);
            for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                    const i = (y * w + x) * 4;
                    const tl = (clamp(y - 1, 0, h - 1) * w + clamp(x - 1, 0, w - 1)) * 4;
                    const br = (clamp(y + 1, 0, h - 1) * w + clamp(x + 1, 0, w - 1)) * 4;
                    for (let c = 0; c < 3; c++) {
                        const emb = clamp(128 + (base[br + c] - base[tl + c]) * 2, 0, 255);
                        cur[i + c] = Math.round(base[i + c] + (emb - base[i + c]) * amt);
                    }
                }
            }
        }

        if ((p.halftone || 0) >= 2) {
            const dot = p.halftone;
            for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                    const cx = (Math.floor(x / dot) + 0.5) * dot;
                    const cy = (Math.floor(y / dot) + 0.5) * dot;
                    const i = (y * w + x) * 4;
                    const lum = (0.2126 * cur[i] + 0.7152 * cur[i + 1] + 0.0722 * cur[i + 2]) / 255;
                    const dist = Math.hypot(x - cx, y - cy) / (dot * 0.7071);
                    const ink = dist <= (1 - lum) ? 0 : 255;
                    cur[i] = ink; cur[i + 1] = ink; cur[i + 2] = ink;
                }
            }
        }

        if (Math.abs(p.vignette || 0) > 1e-3 || (p.grain || 0) > 1e-3) {
            const vig = Number(p.vignette || 0);
            const grain = Number(p.grain || 0);
            for (let y = 0; y < h; y++) {
                const v = h > 1 ? y / (h - 1) - 0.5 : 0;
                for (let x = 0; x < w; x++) {
                    const u = w > 1 ? x / (w - 1) - 0.5 : 0;
                    const i = (y * w + x) * 4;
                    let delta = 0;
                    if (vig) {
                        const d = Math.hypot(u, v) * 1.4142;
                        const t = clamp01((d - 0.25) / 0.8);
                        const smooth = t * t * (3 - 2 * t);
                        delta += vig * smooth * 0.65 * 255;
                    }
                    if (grain > 0) {
                        delta += (hash2d(x, y) - 0.5) * grain * 0.35 * 255;
                    }
                    cur[i] = Math.round(clamp(cur[i] + delta, 0, 255));
                    cur[i + 1] = Math.round(clamp(cur[i + 1] + delta, 0, 255));
                    cur[i + 2] = Math.round(clamp(cur[i + 2] + delta, 0, 255));
                }
            }
        }

        if (p.frame && (p.frame.width > 0 || p.frame.watermark)) {
            const fw = Math.max(0, Math.round(p.frame.width || 0));
            const frgb = hexToRgb(p.frame.color || '#ffffff');
            if (fw > 0) {
                for (let y = 0; y < h; y++) {
                    for (let x = 0; x < w; x++) {
                        if (x < fw || x >= w - fw || y < fw || y >= h - fw) {
                            const i = (y * w + x) * 4;
                            cur[i] = frgb[0]; cur[i + 1] = frgb[1]; cur[i + 2] = frgb[2]; cur[i + 3] = 255;
                        }
                    }
                }
            }
            if (p.frame.watermark && typeof document !== 'undefined') {
                const c = document.createElement('canvas');
                c.width = w; c.height = h;
                const ctx = c.getContext('2d');
                if (ctx) {
                    const imgData = new ImageData(new Uint8ClampedArray(cur), w, h);
                    ctx.putImageData(imgData, 0, 0);
                    const fontSize = Math.max(12, Math.round(Math.min(w, h) * 0.035));
                    ctx.font = `600 ${fontSize}px sans-serif`;
                    ctx.textAlign = 'right';
                    ctx.fillStyle = 'rgba(255,255,255,0.72)';
                    ctx.strokeStyle = 'rgba(0,0,0,0.45)';
                    ctx.lineWidth = Math.max(1.5, fontSize / 10);
                    const pad = fw + Math.max(10, fontSize * 0.6);
                    ctx.strokeText(p.frame.watermark, w - pad, h - pad);
                    ctx.fillText(p.frame.watermark, w - pad, h - pad);
                    cur = new Uint8ClampedArray(ctx.getImageData(0, 0, w, h).data);
                }
            }
        }

        return cur;
    }

    return {
        FRAGMENT_WARP_STYLIZE_300ES,
        sampleBilinear,
        createLiquifyMesh,
        applyLiquifyBrush,
        solveHomographyUnitToQuad,
        createDefaultBezierGrid,
        evalBezierGrid,
        kuwaharaPixels,
        edgeDetectPixels,
        hasWarpStylizeOps,
        hasCpuOnlyWarpOps,
        applyWarpStylizeCpu,
    };
});
