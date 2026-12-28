'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Paths = require('../renderer/editor/paths');
const Transform = require('../renderer/editor/tools/transform');
const { SelectionMask, refineMask } = require('../renderer/editor/selection');
const { createRectSelection, createEllipseSelection, colorRangeMask, removeSpecks } = require('../renderer/editor/tools/select-tools');
const { EditorDocument } = require('../renderer/editor/document');
const { readVpdocDocument, writeVpdocDocument } = require('../src/editor/formats/vpdoc');

const rectangle = (x0, y0, x1, y1) => ({
    closed: true, points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => Paths.corner(x, y)),
});
const difference = (a, b) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / 255;
const area = mask => mask.reduce((sum, v) => sum + v, 0) / 255;

test('a path fills exactly the pixels it covers, with soft partial edges and holes', () => {
    const mask = Paths.fillMask(Paths.createPath('p', [rectangle(2, 3, 8, 7)]), 12, 10);
    assert.deepEqual(mask, createRectSelection(12, 10, 2, 3, 8, 7));
    const half = Paths.fillMask(Paths.createPath('p', [rectangle(2.5, 3, 8, 7)]), 12, 10);
    assert.equal(half[4 * 12 + 2], 128);
    const ring = Paths.fillMask(Paths.createPath('p', [rectangle(1, 1, 11, 9), rectangle(4, 4, 6, 6)]), 12, 10);
    assert.equal(ring[5 * 12 + 5], 0);
    assert.equal(ring[2 * 12 + 2], 255);
    assert.equal(area(Paths.fillMask(Paths.createPath('p', [rectangle(-50, -50, 90, 90)]), 12, 10)), 120);
});

test('a stroke is as wide as asked and stays on the canvas', () => {
    const line = Paths.createPath('p', [{ closed: false, points: [Paths.corner(10, 20), Paths.corner(50, 20)] }]);
    const mask = Paths.strokeMask(line, 60, 40, 6);
    const column = Array.from({ length: 40 }, (_, y) => mask[y * 60 + 30]);
    assert.equal(column.reduce((a, b) => a + b, 0) / 255, 6);
    assert.equal(mask[20 * 60 + 58], 0);
});

test('a selection becomes a path and back with next to nothing lost', () => {
    const circle = new SelectionMask(200, 200, createEllipseSelection(200, 200, 30, 40, 170, 160));
    const subpaths = Paths.fromSelection(circle, 1.5);
    assert.equal(subpaths.length, 1);
    assert.ok(subpaths[0].points.length <= 12, `${subpaths[0].points.length} anchors`);
    const back = Paths.fillMask(Paths.createPath('p', subpaths), 200, 200);
    assert.ok(difference(circle.data, back) < area(circle.data) * 0.02);

    const box = new SelectionMask(200, 200, createRectSelection(200, 200, 20, 30, 120, 90));
    const [square] = Paths.fromSelection(box, 2);
    assert.deepEqual(square.points.map(p => [p.x, p.y]).sort(), [[120, 30], [120, 90], [20, 30], [20, 90]].sort());
    assert.ok(square.points.every(p => p.inX === p.x && p.outY === p.y));

    const ring = new SelectionMask(200, 200, createEllipseSelection(200, 200, 20, 20, 180, 180));
    ring.applyIncoming(createEllipseSelection(200, 200, 70, 70, 130, 130), 'subtract');
    assert.equal(Paths.fromSelection(ring, 2).length, 2);
    const holed = Paths.fillMask(Paths.createPath('p', Paths.fromSelection(ring, 2)), 200, 200);
    assert.equal(holed[100 * 200 + 100], 0);
    assert.equal(Paths.fromSelection(new SelectionMask(20, 20)).length, 0);
});

test('adding an anchor keeps the curve, and anchors, handles and curves can be hit', () => {
    const sub = { closed: false, points: [
        { x: 0, y: 50, inX: 0, inY: 50, outX: 20, outY: 0 }, { x: 100, y: 50, inX: 80, inY: 0, outX: 100, outY: 50 },
    ] };
    const path = Paths.createPath('p', [sub]);
    const before = Paths.fillMask(path, 110, 60);
    const hit = Paths.hitTest(path, 50, 13, 4);
    assert.equal(hit.part, 'curve');
    Paths.splitCurve(sub, hit.index, hit.t);
    assert.equal(sub.points.length, 3);
    assert.ok(difference(before, Paths.fillMask(path, 110, 60)) < 3);
    assert.deepEqual(Paths.hitTest(path, 1, 49, 4), { sub: 0, index: 0, part: 'anchor' });
    assert.equal(Paths.hitTest(path, 50, 55, 3), null);
});

test('a transform keeps the opposite corner, the proportions, or the centre in place', () => {
    const start = Transform.startState({ x: 10, y: 20, width: 100, height: 50 });
    assert.ok(Transform.isIdentity(start));
    const at = (state, handle) => Transform.handleAt(state, Transform.HANDLES[handle]).map(Math.round);
    const grown = Transform.dragState(start, 'se', { x: 110, y: 70 }, { x: 210, y: 120 });
    assert.deepEqual([grown.sx, grown.sy], [2, 2]);
    assert.deepEqual(at(grown, 'nw'), [10, 20]);
    assert.deepEqual(at(grown, 'se'), [210, 120]);
    const free = Transform.dragState(start, 'se', { x: 110, y: 70 }, { x: 160, y: 70 }, { free: true });
    assert.deepEqual([free.sx, free.sy], [1.5, 1]);
    const centred = Transform.dragState(start, 'e', { x: 110, y: 45 }, { x: 120, y: 45 }, { centred: true });
    assert.deepEqual([at(centred, 'w'), at(centred, 'e')], [[0, 45], [120, 45]]);
    const flipped = Transform.dragState(start, 'e', { x: 110, y: 45 }, { x: -40, y: 45 });
    assert.equal(flipped.sx, -0.5);
    const turned = Transform.dragState(start, 'rotate', { x: 160, y: 45 }, { x: 62, y: 145 }, { snap: true });
    assert.equal(Math.round((turned.angle * 180) / Math.PI), 90);
    assert.deepEqual(at(turned, 'nw'), [85, -5]);
    assert.deepEqual(Transform.applyMatrix(Transform.matrixOf(turned), 10, 20).map(Math.round), [85, -5]);
    assert.equal(Transform.hitTest(turned, 60, 90, 4), 'inside');
    assert.equal(Transform.hitTest(turned, 105, 45, 4), 'rotate');
    // Dragging a side of a turned box follows the box's own direction
    const side = Transform.dragState(turned, 'e', { x: 60, y: 95 }, { x: 60, y: 105 });
    assert.equal(Math.round(side.sx * 100), 110);
    const tiny = Transform.dragState(start, 'se', { x: 110, y: 70 }, { x: 10, y: 20 });
    assert.ok(Math.abs(tiny.sy * 50) >= 1);
});

test('colour range follows the samples, the fuzziness and the brightness ranges', () => {
    const rgba = new Uint8ClampedArray([200, 0, 0, 255, 180, 10, 10, 255, 0, 0, 200, 255, 250, 250, 250, 255, 5, 5, 5, 255, 200, 0, 0, 0]);
    const red = { r: 200, g: 0, b: 0 };
    assert.deepEqual([...colorRangeMask(rgba, 6, 1, { samples: [red], fuzziness: 60 })], [255, 255, 0, 0, 0, 0]);
    assert.deepEqual([...colorRangeMask(rgba, 6, 1, { samples: [red], fuzziness: 10 })], [255, 0, 0, 0, 0, 0]);
    assert.deepEqual([...colorRangeMask(rgba, 6, 1, { samples: [red, { r: 180, g: 10, b: 10, subtract: true }], fuzziness: 15 })].slice(0, 2), [255, 0]);
    assert.deepEqual([...colorRangeMask(rgba, 6, 1, { range: 'highlights', fuzziness: 20 })], [0, 0, 0, 255, 0, 0]);
    assert.equal(colorRangeMask(rgba, 6, 1, { range: 'shadows', fuzziness: 20 })[4], 255);
    assert.equal(colorRangeMask(rgba, 6, 1, { fuzziness: 20 }).some(Boolean), false);
    assert.equal(colorRangeMask(rgba, 6, 1, { samples: [red], invert: true })[2], 255);
});

test('specks and pinholes go, real holes and separate parts stay', () => {
    const mask = createRectSelection(100, 100, 10, 10, 60, 90);
    mask[5 * 100 + 5] = 255;            // a speck
    mask[50 * 100 + 30] = 0;            // a pinhole
    for (let y = 20; y < 30; y++) mask.fill(0, y * 100 + 20, y * 100 + 30);     // a hole
    for (let y = 40; y < 50; y++) mask.fill(255, y * 100 + 80, y * 100 + 90);   // a second part
    const clean = removeSpecks(mask, 100, 100);
    assert.deepEqual([clean[505], clean[5030], clean[2525], clean[4585]], [0, 255, 0, 255]);
    assert.equal(removeSpecks(new Uint8Array(100), 10, 10).some(Boolean), false);
});

test('edge detection moves a rough outline onto the real edge', () => {
    const w = 60, h = 40;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) rgba.set(i % w < 30 ? [220, 60, 40, 255] : [30, 60, 160, 255], i * 4);
    const rough = createRectSelection(w, h, 0, 0, 34, h);
    const refined = refineMask(rough, w, h, rgba, { radius: 8 });
    assert.ok(difference(refined, createRectSelection(w, h, 0, 0, 30, h)) < 2);
    assert.deepEqual(refineMask(rough, w, h, rgba, {}), rough);
    assert.ok(Math.abs(area(refineMask(rough, w, h, null, { shift: -3 })) - 31 * h) <= 2);
    assert.ok(refineMask(rough, w, h, null, { feather: 3 })[34] > 60);
});

const savedDoc = () => {
    const doc = new EditorDocument({ width: 40, height: 30, background: 'white' });
    doc.saveChannel('Sky', new SelectionMask(40, 30, createRectSelection(40, 30, 4, 5, 14, 11)));
    doc.addPath([rectangle(4, 5, 14, 11)]);
    return doc;
};

test('saved selections and paths follow the canvas and share memory between undo steps', () => {
    const outline = doc => Paths.fillMask(doc.paths[0], doc.width, doc.height);
    for (const change of [d => d.crop(2, 3, 20, 20), d => d.rotate90(true), d => d.rotate90(false), d => d.flip(true), d => d.flip(false),
        d => d.resizeCanvas(60, 50, 'c'), d => d.resizeImage(80, 60)]) {
        const doc = savedDoc();
        change(doc);
        const { mask } = doc.channels[0];
        assert.deepEqual([mask.width, mask.height], [doc.width, doc.height]);
        assert.ok(difference(mask.data, outline(doc)) < area(mask.data) * 0.15, change.toString());
        assert.ok(area(mask.data) > 50);
    }
    const doc = savedDoc();
    const first = doc.clone(), second = doc.clone(first);
    assert.equal(first.channels[0].mask.data, second.channels[0].mask.data);
    doc.paths[0].subpaths[0].points[0].x = 99;
    assert.equal(first.paths[0].subpaths[0].points[0].x, 4);
    doc.saveChannel('Sky', new SelectionMask(40, 30));
    assert.equal(doc.channels.length, 1);
    assert.equal(doc.addPath().name, 'Path 2');
});

test('a project file keeps saved selections and paths', async () => {
    const doc = savedDoc();
    const { buffer } = await writeVpdocDocument(doc.toFormatDocument());
    const raw = await readVpdocDocument(buffer);
    assert.deepEqual(raw.warnings, []);
    const back = EditorDocument.fromFormatDocument(raw);
    assert.equal(back.channels[0].name, 'Sky');
    assert.deepEqual(back.channels[0].mask.data, doc.channels[0].mask.data);
    assert.deepEqual(back.paths, doc.paths);
    assert.equal(back.getActivePath().name, 'Path 1');
    const plain = await readVpdocDocument((await writeVpdocDocument(new EditorDocument({ width: 4, height: 4 }).toFormatDocument())).buffer);
    assert.deepEqual([plain.channels, plain.paths], [[], []]);
});
