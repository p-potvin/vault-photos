'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Layers = require('../renderer/editor/layers');
const { EditorDocument } = require('../renderer/editor/document');
const { exportDocument, importDocument } = require('../src/editor/formats');

const paint = (width, height, [r, g, b, a = 255], box = [0, 0, width, height]) => {
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let y = box[1]; y < box[3]; y++) for (let x = box[0]; x < box[2]; x++) pixels.set([r, g, b, a], (y * width + x) * 4);
    return pixels;
};
const square = opts => Layers.createRasterLayer({ name: 'Square', width: 40, height: 40, pixels: paint(40, 40, [255, 0, 0], [15, 15, 25, 25]), ...opts });
const at = (pixels, x, y) => [...pixels.slice((y * 40 + x) * 4, (y * 40 + x) * 4 + 4)];
const show = layers => Layers.compositeStack(layers, 40, 40, null, 'white');

function documentOf(...layers) {
    const doc = new EditorDocument({ width: 40, height: 40 });
    doc.layers = layers;
    doc.activeLayerId = layers[layers.length - 1].id;
    return doc;
}

test('layer styles follow the shape of the layer', () => {
    const outline = show([square({ styles: { stroke: { color: '#0000ff', opacity: 1, width: 3, position: 'outside' } } })]);
    assert.deepEqual(at(outline, 13, 20), [0, 0, 255, 255]);
    assert.deepEqual(at(outline, 20, 20), [255, 0, 0, 255]);
    assert.deepEqual(at(outline, 11, 20), [255, 255, 255, 255]);
    const inside = show([square({ styles: { stroke: { color: '#0000ff', opacity: 1, width: 3, position: 'inside' } } })]);
    assert.deepEqual(at(inside, 16, 20), [0, 0, 255, 255]);
    assert.deepEqual(at(inside, 13, 20), [255, 255, 255, 255]);
    // Light from the top left: the shadow falls to the bottom right
    const shadow = show([square({ styles: { shadow: { color: '#000000', opacity: 0.5, angle: 135, distance: 6, size: 0 } } })]);
    assert.ok(Math.abs(at(shadow, 27, 27)[0] - 128) < 3);
    assert.deepEqual(at(shadow, 13, 13), [255, 255, 255, 255]);
    assert.deepEqual(at(show([square({ styles: { overlay: { color: '#00ff00', opacity: 1 } } })]), 20, 20), [0, 255, 0, 255]);
    assert.ok(at(show([square({ styles: { glow: { color: '#0000ff', opacity: 1, size: 6 } } })]), 13, 20)[0] < 200);
    // What the mask hides has no outline either
    const layer = square({ styles: { stroke: { color: '#0000ff', opacity: 1, width: 3, position: 'outside' } } });
    layer.mask = { width: 40, height: 40, data: new Uint8Array(1600), enabled: true, inverted: false };
    assert.deepEqual(at(show([layer]), 13, 20), [255, 255, 255, 255]);
    // Moving it, and painting on it in place, are both seen
    layer.mask = null;
    layer.x = 5;
    assert.deepEqual(at(show([layer]), 18, 20), [0, 0, 255, 255]);
    layer.pixels.fill(0);
    assert.deepEqual(at(show([layer]), 18, 20), [255, 255, 255, 255]);
});

test('groups: grouping changes nothing, fades as one, and layers go in and out', () => {
    const base = square({ name: 'Base', pixels: paint(40, 40, [200, 100, 50]) });
    const dark = square({ name: 'Dark', blendMode: 'multiply', pixels: paint(40, 40, [128, 128, 128]) });
    const doc = documentOf(base, dark);
    const before = at(show(doc.layers), 20, 20);
    const group = doc.groupLayer(dark.id);
    assert.deepEqual(at(show(doc.layers), 20, 20), before, 'multiply still sees what is below the group');
    group.opacity = 0.5;
    const half = at(show(doc.layers), 20, 20);
    assert.ok(half.every((v, i) => Math.abs(v - (before[i] + [200, 100, 50, 255][i]) / 2) <= 1), `${half}`);
    group.opacity = 1;

    assert.equal(doc.canPlace(group.id, dark.id, 'above'), false, 'not into itself');
    assert.equal(doc.placeLayer(base.id, group.id, 'into'), true);
    assert.deepEqual(group.children.map(l => l.name), ['Dark', 'Base']);
    assert.equal(doc.placeLayer(base.id, dark.id, 'below'), true);
    assert.deepEqual(group.children.map(l => l.name), ['Base', 'Dark']);
    assert.deepEqual(at(show(doc.layers), 20, 20), before);
    const merged = documentOf(...doc.layers.map(l => Layers.cloneLayer(l)));
    merged.mergeGroup(group.id);
    assert.equal(merged.layers[0].type, 'raster');
    assert.deepEqual(at(show(merged.layers), 20, 20), before);
    doc.activeLayerId = group.id;
    assert.equal(doc.ungroup(), true);
    assert.deepEqual(doc.layers.map(l => l.name), ['Base', 'Dark']);
});

test('styles, groups and clipping survive a project file and a Photoshop file', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-photos-layers-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const styles = {
        shadow: { color: '#102030', opacity: 0.5, angle: 45, distance: 7, size: 9 },
        stroke: { color: '#0000ff', opacity: 1, width: 3, position: 'inside' },
    };
    const inner = square({ styles });
    const doc = documentOf(square({ name: 'Base', pixels: paint(40, 40, [255, 255, 255]) }), inner, square({ name: 'Clipped', clipToBelow: true }));
    doc.groupLayer(inner.id).styles = { overlay: { color: '#00ff00', opacity: 0.25 } };
    for (const extension of ['vpdoc', 'psd']) {
        const file = path.join(dir, `layers.${extension}`);
        await exportDocument(doc.toFormatDocument(), file);
        const read = await importDocument(file);
        const back = EditorDocument.fromFormatDocument(read.doc || read);
        const group = back.layers[1];
        assert.equal(group.type, 'group', extension);
        assert.equal(group.blendMode, 'pass-through', extension);
        assert.equal(back.layers[2].clipToBelow, true, extension);
        const near = (a, b) => assert.ok(Math.abs(a - b) < 0.01, `${extension}: ${a} ${b}`);
        near(group.styles.overlay.opacity, 0.25);
        for (const [name, style] of Object.entries(styles)) {
            for (const [key, value] of Object.entries(style)) {
                if (typeof value === 'number') near(group.children[0].styles[name][key], value);
                else assert.equal(group.children[0].styles[name][key], value, extension);
            }
        }
    }
});
