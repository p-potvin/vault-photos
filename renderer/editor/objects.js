'use strict';

/**
 * Text and shapes that stay editable. Their layer is only as large as what it shows; `specOf` gives the settings with
 * places in the document, `make` and `change` turn them back into a layer.
 */
(function (root) {
    const VE = root.VaultEditor = root.VaultEditor || {};
    const { Layers } = VE;

    const PLACES = { shape: [['x1', 'y1'], ['x2', 'y2']], text: [['tx', 'ty']] };
    const metaKey = type => (type === 'text' ? 'textMeta' : 'shapeMeta');

    const measure = document.createElement('canvas').getContext('2d');

    function textBox(spec) {
        const { fontSize, strokeWidth, align, tx, ty } = spec;
        measure.font = Layers.fontOf(spec);
        const lines = String(spec.text).split(/\r?\n/);
        const width = Math.max(1, ...lines.map(line => measure.measureText(line).width));
        const left = tx - (align === 'center' ? width / 2 : align === 'right' ? width : 0);
        // Room around the letters: italics and accents reach outside the measured box
        const room = fontSize * 0.35 + strokeWidth;
        return [left - room, ty - fontSize - room, left + width + room, ty + (lines.length - 1) * fontSize * 1.25 + room];
    }

    function shapeBox({ kind, x1, y1, x2, y2, strokeWidth }) {
        const room = strokeWidth / 2 + 2 + (kind === 'arrow' ? Math.max(12, strokeWidth * 3.5) : 0);
        const below = kind === 'callout' ? 16 : 0;
        return [Math.min(x1, x2) - room, Math.min(y1, y2) - room, Math.max(x1, x2) + room, Math.max(y1, y2) + room + below];
    }

    function make(type, spec, { name } = {}) {
        const [left, top, right, bottom] = (type === 'text' ? textBox : shapeBox)(spec);
        const x = Math.floor(left), y = Math.floor(top);
        const local = { ...spec };
        for (const [px, py] of PLACES[type]) { local[px] -= x; local[py] -= y; }
        const create = type === 'text' ? Layers.createTextLayer : Layers.createShapeLayer;
        return create({ name, ...local, x, y, width: Math.ceil(right) - x, height: Math.ceil(bottom) - y });
    }

    function specOf(layer) {
        const spec = { ...layer[metaKey(layer.type)] };
        for (const [px, py] of PLACES[layer.type]) { spec[px] += layer.x || 0; spec[py] += layer.y || 0; }
        return spec;
    }

    /** Give a text or shape layer other settings; its mask stays where it is in the document. */
    function change(layer, changes) {
        const next = make(layer.type, { ...specOf(layer), ...changes });
        const { mask, x: oldX = 0, y: oldY = 0 } = layer;
        const key = metaKey(layer.type);
        Object.assign(layer, { x: next.x, y: next.y, width: next.width, height: next.height, pixels: next.pixels, [key]: next[key] });
        if (layer.type === 'text' && changes.text !== undefined) layer.name = changes.text.split('\n')[0].slice(0, 24) || 'Text';
        if (!mask) return;
        const data = new Uint8Array(next.width * next.height).fill(255);
        for (let row = 0; row < next.height; row++) {
            for (let col = 0; col < next.width; col++) {
                const mx = col + next.x - oldX, my = row + next.y - oldY;
                if (mx >= 0 && my >= 0 && mx < mask.width && my < mask.height) data[row * next.width + col] = mask.data[my * mask.width + mx];
            }
        }
        layer.mask = { ...mask, width: next.width, height: next.height, data };
    }

    /** The topmost visible layer of a type whose box holds a point. */
    function hit(doc, type, { x, y }) {
        const all = layers => [...layers].reverse().flatMap(layer => (!layer.visible ? [] : layer.type === 'group' ? all(layer.children) : [layer]));
        return all(doc.layers).find(layer => layer.type === type &&
            x >= layer.x && y >= layer.y && x < layer.x + layer.width && y < layer.y + layer.height) || null;
    }

    VE.Objects = { make, specOf, change, hit };
})(window);
