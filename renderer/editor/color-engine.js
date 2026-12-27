'use strict';

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.VaultEditor = root.VaultEditor || {};
        root.VaultEditor.ColorEngine = factory();
    }
})(typeof window !== 'undefined' ? window : globalThis, function () {
    const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
    const clamp01 = v => (v < 0 ? 0 : v > 1 ? 1 : v);

    // ── Transfer curves (encode: linear -> display, decode: display -> linear) ──
    function srgbDecode(c) {
        c = clamp01(c);
        return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    }

    function srgbEncode(c) {
        c = clamp01(c);
        return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
    }

    function adobeDecode(c) {
        return Math.pow(clamp01(c), 563 / 256);
    }

    function adobeEncode(c) {
        return Math.pow(clamp01(c), 256 / 563);
    }

    function prophotoDecode(c) {
        c = clamp01(c);
        return c < 16 / 512 ? c / 16 : Math.pow(c, 1.8);
    }

    function prophotoEncode(c) {
        c = clamp01(c);
        return c < 1 / 512 ? c * 16 : Math.pow(c, 1 / 1.8);
    }

    // D65-adapted 3x3 linear RGB <-> CIE XYZ (D65) matrices (Bradford-adapted for ProPhoto D50->D65)
    const COLOR_SPACES = {
        'srgb': {
            id: 'srgb',
            name: 'sRGB IEC61966-2.1',
            decode: srgbDecode,
            encode: srgbEncode,
            toXYZ: [
                0.4124564, 0.3575761, 0.1804375,
                0.2126729, 0.7151522, 0.0721750,
                0.0193339, 0.1191920, 0.9503041,
            ],
            fromXYZ: [
                 3.2404542, -1.5371385, -0.4985314,
                -0.9692660,  1.8760108,  0.0415560,
                 0.0556434, -0.2040259,  1.0572252,
            ],
        },
        'display-p3': {
            id: 'display-p3',
            name: 'Display P3',
            decode: srgbDecode,
            encode: srgbEncode,
            toXYZ: [
                0.4865709, 0.2656677, 0.1982173,
                0.2289746, 0.6917385, 0.0792869,
                0.0000000, 0.0451134, 1.0439444,
            ],
            fromXYZ: [
                 2.4934969, -0.9313836, -0.4027108,
                -0.8294890,  1.7626641,  0.0236247,
                 0.0358458, -0.0761724,  0.9568845,
            ],
        },
        'adobe-rgb': {
            id: 'adobe-rgb',
            name: 'Adobe RGB (1998)',
            decode: adobeDecode,
            encode: adobeEncode,
            toXYZ: [
                0.5767309, 0.1855540, 0.1881852,
                0.2973769, 0.6273491, 0.0752741,
                0.0270343, 0.0706872, 0.9911085,
            ],
            fromXYZ: [
                 2.0413690, -0.5649464, -0.3446944,
                -0.9692660,  1.8760108,  0.0415560,
                 0.0134474, -0.1183897,  1.0154096,
            ],
        },
        'prophoto-rgb': {
            id: 'prophoto-rgb',
            name: 'ProPhoto RGB',
            decode: prophotoDecode,
            encode: prophotoEncode,
            toXYZ: [
                0.7976749, 0.1351917, 0.0413781,
                0.2880403, 0.7118741, 0.0001131,
                0.0000000, 0.0000000, 1.0890578,
            ],
            fromXYZ: [
                 1.3459433, -0.2556075, -0.0511118,
                -0.5445989,  1.5081673,  0.0205351,
                 0.0000000,  0.0000000,  0.9182249,
            ],
        },
    };

    function getSpace(id) {
        return COLOR_SPACES[id] || COLOR_SPACES['srgb'];
    }

    function mulMat3Vec3(m, x, y, z) {
        return [
            m[0] * x + m[1] * y + m[2] * z,
            m[3] * x + m[4] * y + m[5] * z,
            m[6] * x + m[7] * y + m[8] * z,
        ];
    }

    function mulMat3(a, b) {
        const out = new Array(9);
        for (let r = 0; r < 3; r++) {
            for (let c = 0; c < 3; c++) {
                out[r * 3 + c] =
                    a[r * 3 + 0] * b[0 * 3 + c] +
                    a[r * 3 + 1] * b[1 * 3 + c] +
                    a[r * 3 + 2] * b[2 * 3 + c];
            }
        }
        return out;
    }

    function convertColorTriplet(r, g, b, fromSpaceId, toSpaceId) {
        if (fromSpaceId === toSpaceId) return [r, g, b];
        const src = getSpace(fromSpaceId);
        const dst = getSpace(toSpaceId);
        const lr = src.decode(r);
        const lg = src.decode(g);
        const lb = src.decode(b);
        const xyz = mulMat3Vec3(src.toXYZ, lr, lg, lb);
        const lDst = mulMat3Vec3(dst.fromXYZ, xyz[0], xyz[1], xyz[2]);
        return [
            dst.encode(clamp01(lDst[0])),
            dst.encode(clamp01(lDst[1])),
            dst.encode(clamp01(lDst[2])),
        ];
    }

    function convertBufferColorSpace(pixels, fromSpaceId, toSpaceId) {
        const out = new Uint8ClampedArray(pixels.length);
        if (fromSpaceId === toSpaceId) {
            out.set(pixels);
            return out;
        }
        const src = getSpace(fromSpaceId);
        const dst = getSpace(toSpaceId);
        const mat = mulMat3(dst.fromXYZ, src.toXYZ);
        const decLut = new Float32Array(256);
        for (let i = 0; i < 256; i++) decLut[i] = src.decode(i / 255);
        for (let i = 0; i < pixels.length; i += 4) {
            const lr = decLut[pixels[i]];
            const lg = decLut[pixels[i + 1]];
            const lb = decLut[pixels[i + 2]];
            const dr = mat[0] * lr + mat[1] * lg + mat[2] * lb;
            const dg = mat[3] * lr + mat[4] * lg + mat[5] * lb;
            const db = mat[6] * lr + mat[7] * lg + mat[8] * lb;
            out[i] = Math.round(dst.encode(clamp01(dr)) * 255);
            out[i + 1] = Math.round(dst.encode(clamp01(dg)) * 255);
            out[i + 2] = Math.round(dst.encode(clamp01(db)) * 255);
            out[i + 3] = pixels[i + 3];
        }
        return out;
    }

    function computeGamutWarning(pixels, fromSpaceId, proofSpaceId, tolerance = 0.004) {
        const src = getSpace(fromSpaceId);
        const dst = getSpace(proofSpaceId);
        const mat = mulMat3(dst.fromXYZ, src.toXYZ);
        const decLut = new Float32Array(256);
        for (let i = 0; i < 256; i++) decLut[i] = src.decode(i / 255);
        const overlay = new Uint8ClampedArray(pixels.length);
        let outOfGamutCount = 0;
        let visibleCount = 0;
        for (let i = 0; i < pixels.length; i += 4) {
            const a = pixels[i + 3];
            if (a === 0) continue;
            visibleCount++;
            const lr = decLut[pixels[i]];
            const lg = decLut[pixels[i + 1]];
            const lb = decLut[pixels[i + 2]];
            const dr = mat[0] * lr + mat[1] * lg + mat[2] * lb;
            const dg = mat[3] * lr + mat[4] * lg + mat[5] * lb;
            const db = mat[6] * lr + mat[7] * lg + mat[8] * lb;
            const oog = dr < -tolerance || dr > 1 + tolerance ||
                dg < -tolerance || dg > 1 + tolerance ||
                db < -tolerance || db > 1 + tolerance;
            if (oog) {
                outOfGamutCount++;
                overlay[i] = 255;
                overlay[i + 1] = 0;
                overlay[i + 2] = 210;
                overlay[i + 3] = 190;
            } else {
                overlay[i] = pixels[i];
                overlay[i + 1] = pixels[i + 1];
                overlay[i + 2] = pixels[i + 2];
                overlay[i + 3] = a;
            }
        }
        return {
            outOfGamutCount,
            totalPixels: visibleCount,
            ratio: visibleCount > 0 ? outOfGamutCount / visibleCount : 0,
            overlay,
        };
    }

    // ── RGB <-> HSL (0..1) ──────────────────────────────────────────────────
    function rgbToHsl(r, g, b) {
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        const l = (max + min) * 0.5;
        if (max === min) return [0, 0, l];
        const d = max - min;
        const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        let h;
        if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
        else if (max === g) h = (b - r) / d + 2;
        else h = (r - g) / d + 4;
        return [h / 6, s, l];
    }

    function hue2rgb(p, q, t) {
        if (t < 0) t += 1;
        if (t > 1) t -= 1;
        if (t < 1 / 6) return p + (q - p) * 6 * t;
        if (t < 1 / 2) return q;
        if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
        return p;
    }

    function hslToRgb(h, s, l) {
        h = ((h % 1) + 1) % 1;
        s = clamp01(s);
        l = clamp01(l);
        if (s === 0) return [l, l, l];
        const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
        const p = 2 * l - q;
        return [
            hue2rgb(p, q, h + 1 / 3),
            hue2rgb(p, q, h),
            hue2rgb(p, q, h - 1 / 3),
        ];
    }

    // ── RGB <-> CIE L*a*b* (D65, L: 0..100, a/b: -128..127) ─────────────────
    function rgbToLab(r, g, b) {
        const lr = srgbDecode(r), lg = srgbDecode(g), lb = srgbDecode(b);
        const x = (lr * 0.4124564 + lg * 0.3575761 + lb * 0.1804375) / 0.95047;
        const y = (lr * 0.2126729 + lg * 0.7151522 + lb * 0.0721750) / 1.00000;
        const z = (lr * 0.0193339 + lg * 0.1191920 + lb * 0.9503041) / 1.08883;
        const f = t => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
        const fx = f(x), fy = f(y), fz = f(z);
        return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
    }

    function labToRgb(L, a, b) {
        const fy = (L + 16) / 116;
        const fx = a / 500 + fy;
        const fz = fy - b / 200;
        const finv = t => {
            const t3 = t * t * t;
            return t3 > 0.008856 ? t3 : (t - 16 / 116) / 7.787;
        };
        const x = 0.95047 * finv(fx);
        const y = 1.00000 * finv(fy);
        const z = 1.08883 * finv(fz);
        const lr =  3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
        const lg = -0.9692660 * x + 1.8760108 * y + 0.0415560 * z;
        const lb =  0.0556434 * x - 0.2040259 * y + 1.0572252 * z;
        return [srgbEncode(lr), srgbEncode(lg), srgbEncode(lb)];
    }

    // ── RGB <-> YCbCr (BT.709, 0..1 / -0.5..0.5) ────────────────────────────
    function rgbToYCbCr(r, g, b) {
        const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const cb = (b - y) / 1.8556;
        const cr = (r - y) / 1.5748;
        return [y, cb, cr];
    }

    function ycbcrToRgb(y, cb, cr) {
        const r = y + 1.5748 * cr;
        const b = y + 1.8556 * cb;
        const g = (y - 0.2126 * r - 0.0722 * b) / 0.7152;
        return [clamp01(r), clamp01(g), clamp01(b)];
    }

    // ── White balance solver from sampled neutral pixel (0..255) ────────────
    function whiteBalanceFromPixel(r255, g255, b255) {
        const r = Math.max(1, r255) / 255;
        const g = Math.max(1, g255) / 255;
        const b = Math.max(1, b255) / 255;
        // Estimate warmth (-1..1) from blue/red ratio and tint (-1..1) from green/(r+b)
        const warmth = clamp(Math.log2(b / r) * 0.45, -1, 1);
        const avgRB = (r + b) * 0.5;
        const tint = clamp(Math.log2(g / Math.max(0.01, avgRB)) * 0.5, -1, 1);
        return { warmth: Number(warmth.toFixed(3)), tint: Number(tint.toFixed(3)) };
    }

    // ── Monotone Cubic Hermite Spline -> 256-entry LUT (0..1) ───────────────
    function buildCurveLut(points) {
        const lut = new Float32Array(256);
        if (!Array.isArray(points) || points.length < 2) {
            for (let i = 0; i < 256; i++) lut[i] = i / 255;
            return lut;
        }
        const pts = points
            .map(p => ({ x: clamp01(Number(p.x ?? p[0] ?? 0)), y: clamp01(Number(p.y ?? p[1] ?? 0)) }))
            .sort((a, b) => a.x - b.x);
        // Deduplicate identical x coordinates
        const uniq = [pts[0]];
        for (let i = 1; i < pts.length; i++) {
            if (pts[i].x - uniq[uniq.length - 1].x > 1e-5) uniq.push(pts[i]);
            else uniq[uniq.length - 1] = pts[i];
        }
        const n = uniq.length;
        if (n === 1) {
            lut.fill(uniq[0].y);
            return lut;
        }
        const xs = uniq.map(p => p.x);
        const ys = uniq.map(p => p.y);
        const dxs = new Float64Array(n - 1);
        const ms = new Float64Array(n - 1);
        for (let i = 0; i < n - 1; i++) {
            dxs[i] = xs[i + 1] - xs[i];
            ms[i] = (ys[i + 1] - ys[i]) / dxs[i];
        }
        const c1s = new Float64Array(n);
        c1s[0] = ms[0];
        for (let i = 0; i < n - 2; i++) {
            const m = ms[i], mNext = ms[i + 1];
            if (m * mNext <= 0) {
                c1s[i + 1] = 0;
            } else {
                const dx = dxs[i], dxNext = dxs[i + 1], common = dx + dxNext;
                c1s[i + 1] = (3 * common) / ((common + dxNext) / m + (common + dx) / mNext);
            }
        }
        c1s[n - 1] = ms[n - 2];

        const c2s = new Float64Array(n - 1);
        const c3s = new Float64Array(n - 1);
        for (let i = 0; i < n - 1; i++) {
            const c1 = c1s[i], m = ms[i], invDx = 1 / dxs[i], common = c1 + c1s[i + 1] - m - m;
            c2s[i] = (m - c1 - common) * invDx;
            c3s[i] = common * invDx * invDx;
        }

        for (let i = 0; i < 256; i++) {
            const x = i / 255;
            if (x <= xs[0]) { lut[i] = ys[0]; continue; }
            if (x >= xs[n - 1]) { lut[i] = ys[n - 1]; continue; }
            let lo = 0, hi = n - 2;
            while (lo <= hi) {
                const mid = (lo + hi) >> 1;
                if (xs[mid] <= x && x <= xs[mid + 1]) { lo = mid; break; }
                if (xs[mid] < x) lo = mid + 1;
                else hi = mid - 1;
            }
            const seg = clamp(lo, 0, n - 2);
            const diff = x - xs[seg];
            lut[i] = clamp01(ys[seg] + c1s[seg] * diff + c2s[seg] * diff * diff + c3s[seg] * diff * diff * diff);
        }
        return lut;
    }

    // ── .cube 3D LUT Parser & Trilinear Interpolator ────────────────────────
    function parseCubeLut(text) {
        if (typeof text !== 'string' || !text.trim()) throw new Error('Empty .cube LUT');
        let title = 'Custom LUT';
        let size = 0;
        let domainMin = [0, 0, 0];
        let domainMax = [1, 1, 1];
        const values = [];
        const lines = text.split(/\r?\n/);
        for (const raw of lines) {
            const line = raw.trim();
            if (!line || line.startsWith('#')) continue;
            if (/^TITLE\b/i.test(line)) {
                const m = line.match(/^TITLE\s+"?([^"]*)"?$/i);
                if (m) title = m[1].trim() || title;
                continue;
            }
            if (/^LUT_3D_SIZE\b/i.test(line)) {
                const parts = line.split(/\s+/);
                size = parseInt(parts[1], 10);
                if (!Number.isInteger(size) || size < 2 || size > 256) {
                    throw new Error(`Invalid LUT_3D_SIZE: ${parts[1]}`);
                }
                continue;
            }
            if (/^LUT_1D_SIZE\b/i.test(line)) {
                throw new Error('Only 3D .cube LUTs (LUT_3D_SIZE) are supported');
            }
            if (/^DOMAIN_MIN\b/i.test(line)) {
                const p = line.split(/\s+/).slice(1).map(Number);
                if (p.length === 3 && p.every(Number.isFinite)) domainMin = p;
                continue;
            }
            if (/^DOMAIN_MAX\b/i.test(line)) {
                const p = line.split(/\s+/).slice(1).map(Number);
                if (p.length === 3 && p.every(Number.isFinite)) domainMax = p;
                continue;
            }
            if (/^[+-]?\d/.test(line) || line.startsWith('.')) {
                const nums = line.split(/\s+/).map(Number);
                if (nums.length >= 3 && Number.isFinite(nums[0]) && Number.isFinite(nums[1]) && Number.isFinite(nums[2])) {
                    values.push(nums[0], nums[1], nums[2]);
                }
            }
        }
        if (!size) throw new Error('Missing LUT_3D_SIZE in .cube file');
        const expected = size * size * size * 3;
        if (values.length < expected) {
            throw new Error(`Incomplete .cube LUT data (${values.length / 3} of ${size ** 3} entries)`);
        }
        return {
            title,
            size,
            domainMin,
            domainMax,
            data: new Float32Array(values.slice(0, expected)),
        };
    }

    function applyCubeLut(r, g, b, lut, intensity = 1) {
        if (!lut || !lut.data || !lut.size) return [r, g, b];
        const N = lut.size;
        const dMin = lut.domainMin || [0, 0, 0];
        const dMax = lut.domainMax || [1, 1, 1];
        const nr = clamp01((r - dMin[0]) / Math.max(1e-6, dMax[0] - dMin[0])) * (N - 1);
        const ng = clamp01((g - dMin[1]) / Math.max(1e-6, dMax[1] - dMin[1])) * (N - 1);
        const nb = clamp01((b - dMin[2]) / Math.max(1e-6, dMax[2] - dMin[2])) * (N - 1);

        const r0 = Math.min(N - 1, Math.floor(nr)), r1 = Math.min(N - 1, r0 + 1), fr = nr - r0;
        const g0 = Math.min(N - 1, Math.floor(ng)), g1 = Math.min(N - 1, g0 + 1), fg = ng - g0;
        const b0 = Math.min(N - 1, Math.floor(nb)), b1 = Math.min(N - 1, b0 + 1), fb = nb - b0;

        // Adobe .cube ordering: Red changes fastest, then Green, then Blue
        const idx = (ri, gi, bi) => ((bi * N + gi) * N + ri) * 3;
        const d = lut.data;
        const out = [0, 0, 0];
        for (let c = 0; c < 3; c++) {
            const c000 = d[idx(r0, g0, b0) + c], c100 = d[idx(r1, g0, b0) + c];
            const c010 = d[idx(r0, g1, b0) + c], c110 = d[idx(r1, g1, b0) + c];
            const c001 = d[idx(r0, g0, b1) + c], c101 = d[idx(r1, g0, b1) + c];
            const c011 = d[idx(r0, g1, b1) + c], c111 = d[idx(r1, g1, b1) + c];
            const c00 = c000 + (c100 - c000) * fr;
            const c10 = c010 + (c110 - c010) * fr;
            const c01 = c001 + (c101 - c001) * fr;
            const c11 = c011 + (c111 - c011) * fr;
            const c0 = c00 + (c10 - c00) * fg;
            const c1 = c01 + (c11 - c01) * fg;
            out[c] = clamp01(c0 + (c1 - c0) * fb);
        }
        const t = clamp01(intensity);
        return [
            r + (out[0] - r) * t,
            g + (out[1] - g) * t,
            b + (out[2] - b) * t,
        ];
    }

    function rgbToHex(r255, g255, b255) {
        return '#' + [r255, g255, b255]
            .map(v => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0'))
            .join('');
    }

    function hexToRgb(hex) {
        const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex || '').trim());
        if (!m) return [0, 0, 0];
        let s = m[1];
        if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
        const n = parseInt(s, 16);
        return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }

    return {
        COLOR_SPACES,
        clamp,
        clamp01,
        srgbDecode,
        srgbEncode,
        adobeDecode,
        adobeEncode,
        prophotoDecode,
        prophotoEncode,
        getSpace,
        convertColorTriplet,
        convertBufferColorSpace,
        computeGamutWarning,
        rgbToHsl,
        hslToRgb,
        rgbToLab,
        labToRgb,
        rgbToYCbCr,
        ycbcrToRgb,
        whiteBalanceFromPixel,
        buildCurveLut,
        parseCubeLut,
        applyCubeLut,
        rgbToHex,
        hexToRgb,
    };
});
