'use strict';

/**
 * Layer styles: a drop shadow, inner shadow, glow, colour overlay and outline that follow the shape of a layer, as in
 * Photoshop. A layer keeps them in `styles`, an object that is replaced as a whole when something changes, so copies
 * of the layer can share it. Lengths are in pixels of the document.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(() => require('./selection'));
    else {
        root.VaultEditor = root.VaultEditor || {};
        root.VaultEditor.LayerStyles = factory(() => root.VaultEditor.Selection);
    }
})(typeof window !== 'undefined' ? window : globalThis, function (selection) {
    const DEFAULTS = {
        shadow: { color: '#000000', opacity: 0.5, angle: 120, distance: 10, size: 12 },
        innerShadow: { color: '#000000', opacity: 0.5, angle: 120, distance: 6, size: 8 },
        glow: { color: '#ffffbe', opacity: 0.6, size: 16 },
        overlay: { color: '#ff0000', opacity: 1 },
        stroke: { color: '#ffffff', opacity: 1, width: 4, position: 'outside' },
    };
    const LENGTHS = ['distance', 'size', 'width'];

    const has = layer => !!layer?.styles && Object.keys(DEFAULTS).some(name => layer.styles[name]);

    const rgbOf = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) || 0);

    /** Light comes from `angle`, so what it throws goes the other way. */
    const thrown = ({ angle, distance }) => {
        const turn = (angle * Math.PI) / 180;
        return [Math.round(-Math.cos(turn) * distance), Math.round(Math.sin(turn) * distance)];
    };

    function scaled(styles, k) {
        if (!styles) return styles;
        return Object.fromEntries(Object.entries(styles).map(([name, style]) => [name, style && {
            ...style, ...Object.fromEntries(LENGTHS.filter(key => style[key] !== undefined).map(key => [key, style[key] * k])),
        }]));
    }

    function shifted(alpha, width, height, dx, dy, outside = 0) {
        const out = new Uint8Array(width * height).fill(outside);
        for (let y = Math.max(0, dy); y < Math.min(height, height + dy); y++) {
            const from = (y - dy) * width;
            const left = Math.max(0, dx), right = Math.min(width, width + dx);
            if (right > left) out.set(alpha.subarray(from + left - dx, from + right - dx), y * width + left);
        }
        return out;
    }

    function colored(alpha, width, height, { color, opacity }) {
        const [r, g, b] = rgbOf(color);
        const pixels = new Uint8ClampedArray(width * height * 4);
        for (let i = 0; i < alpha.length; i++) {
            if (!alpha[i]) continue;
            const p = i * 4;
            pixels[p] = r;
            pixels[p + 1] = g;
            pixels[p + 2] = b;
            pixels[p + 3] = alpha[i] * opacity;
        }
        return pixels;
    }

    /** The outline is mixed into the picture itself: drawn over it, a soft edge would let the background through. */
    function addStroke(pixels, alpha, width, height, { color, opacity, width: thick, position }) {
        const { morphAlpha } = selection();
        const outward = position === 'outside' ? thick : position === 'center' ? thick / 2 : 0;
        const inward = thick - outward;
        const rgb = rgbOf(color);
        const outer = outward ? morphAlpha(alpha, width, height, Math.max(1, outward), true) : alpha;
        const inner = inward ? morphAlpha(alpha, width, height, Math.max(1, inward), false, false) : alpha;
        for (let i = 0; i < alpha.length; i++) {
            const own = alpha[i], added = (outer[i] - own) * opacity, p = i * 4;
            const covered = own ? ((own - inner[i]) / own) * opacity : 0;
            if (added <= 0 && covered <= 0) continue;
            const total = own + added;
            for (let c = 0; c < 3; c++) {
                const inside = pixels[p + c] + (rgb[c] - pixels[p + c]) * covered;
                pixels[p + c] = (inside * own + rgb[c] * added) / total;
            }
            pixels[p + 3] = total;
        }
    }

    function draw({ styles, pixels: source, width: w, height: h, x = 0, y = 0, mask }) {
        const { blurAlpha1D, morphAlpha } = selection();
        const { shadow, innerShadow, glow, overlay, stroke } = styles;
        const room = Math.ceil(Math.max(
            shadow ? shadow.distance + shadow.size * 1.6 : 0, glow ? glow.size * 1.8 : 0, stroke && stroke.position !== 'inside' ? stroke.width : 0)) + 2;
        const width = w + 2 * room, height = h + 2 * room;
        const pixels = new Uint8ClampedArray(width * height * 4);
        const alpha = new Uint8Array(width * height);
        for (let row = 0; row < h; row++) {
            const to = (row + room) * width + room;
            pixels.set(source.subarray(row * w * 4, (row + 1) * w * 4), to * 4);
            for (let col = 0; col < w; col++) {
                const at = row * w + col;
                let a = source[at * 4 + 3];
                if (a && mask && mask.enabled !== false) a = (a * (mask.inverted ? 255 - mask.data[at] : mask.data[at])) / 255;
                alpha[to + col] = Math.round(a);
                pixels[(to + col) * 4 + 3] = alpha[to + col];
            }
        }
        const place = { x: x - room, y: y - room, width, height };
        const below = [];
        if (shadow) below.push({ ...place, pixels: colored(blurAlpha1D(shifted(alpha, width, height, ...thrown(shadow)), width, height, shadow.size / 2), width, height, shadow) });
        if (glow) {
            const wide = morphAlpha(alpha, width, height, Math.max(1, glow.size / 3), true);
            below.push({ ...place, pixels: colored(blurAlpha1D(wide, width, height, glow.size / 3), width, height, glow) });
        }
        const mix = (i, [r, g, b], amount) => {
            const p = i * 4;
            pixels[p] += (r - pixels[p]) * amount;
            pixels[p + 1] += (g - pixels[p + 1]) * amount;
            pixels[p + 2] += (b - pixels[p + 2]) * amount;
        };
        if (overlay) {
            const rgb = rgbOf(overlay.color);
            for (let i = 0; i < alpha.length; i++) if (alpha[i]) mix(i, rgb, overlay.opacity);
        }
        if (innerShadow) {
            const rgb = rgbOf(innerShadow.color);
            const lit = blurAlpha1D(shifted(alpha, width, height, ...thrown(innerShadow)), width, height, innerShadow.size / 2);
            for (let i = 0; i < alpha.length; i++) if (alpha[i]) mix(i, rgb, (1 - lit[i] / 255) * innerShadow.opacity);
        }
        if (stroke) addStroke(pixels, alpha, width, height, stroke);
        return { below, face: { ...place, pixels } };
    }

    /** Cheap next to the blurs, and it sees every change, also those a brush makes in place. */
    function fingerprint({ pixels, mask }) {
        const mixIn = (hash, bytes) => {
            const words = bytes.byteOffset % 4 ? new Uint32Array(bytes.slice().buffer, 0, bytes.length >> 2) : new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.length >> 2);
            for (let i = 0; i < words.length; i++) hash = Math.imul(hash ^ words[i], 16777619);
            for (let i = words.length * 4; i < bytes.length; i++) hash = Math.imul(hash ^ bytes[i], 16777619);
            return hash;
        };
        const hash = mixIn(2166136261, pixels);
        return mask ? `${mixIn(hash, mask.data)}:${mask.enabled}:${mask.inverted}` : String(hash);
    }

    const drawn = new WeakMap();    // layer -> { key, x, y, parts }

    /** What to put on the canvas for a layer with styles: pictures for below it, then the layer itself, its mask included. */
    function render(layer) {
        const key = `${layer.width}x${layer.height}:${JSON.stringify(layer.styles)}:${fingerprint(layer)}`;
        const x = layer.x || 0, y = layer.y || 0;
        let known = drawn.get(layer);
        if (known?.key !== key) {
            known = { key, x, y, parts: draw(layer) };
            drawn.set(layer, known);
        }
        const move = part => ({ ...part, x: part.x + x - known.x, y: part.y + y - known.y });
        return { below: known.parts.below.map(move), face: move(known.parts.face) };
    }

    return { DEFAULTS, has, scaled, render };
});
