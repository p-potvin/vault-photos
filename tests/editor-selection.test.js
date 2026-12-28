'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const Layers = require('../renderer/editor/layers');
const { EditorDocument } = require('../renderer/editor/document');
const { EditorHistory } = require('../renderer/editor/history');
const { SelectionMask } = require('../renderer/editor/selection');
const Clipboard = require('../renderer/editor/clipboard');
const { AiToolsController } = require('../renderer/editor/tools/ai-tools');
const { AiBridge } = require('../src/editor/ai-bridge');
const { createEditorClipboard } = require('../src/editor/system-clipboard');

/** A `w`x`h` selection with the box selected. */
function boxed(w, h, x, y, bw, bh) {
    const s = new SelectionMask(w, h);
    for (let row = y; row < y + bh; row++) s.data.fill(255, row * w + x, row * w + x + bw);
    s._invalidate();
    return s;
}

function solid(w, h, rgba) {
    const pixels = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < pixels.length; i += 4) pixels.set(rgba, i);
    return pixels;
}

const RED = [255, 0, 0, 255];
const count = s => s.data.reduce((n, v) => n + (v >= 128), 0);
const alphaAt = (layer, x, y) => layer.pixels[((y - layer.y) * layer.width + x - layer.x) * 4 + 3];

test('selection edits: expand, contract, border, holes, feather then harden', () => {
    const s = boxed(40, 40, 10, 10, 20, 20);
    s.expand(3);
    assert.deepEqual(s.bounds(128), { x: 7, y: 7, width: 26, height: 26 });
    s.contract(3);
    assert.deepEqual(s.bounds(128), { x: 10, y: 10, width: 20, height: 20 });

    const holed = boxed(40, 40, 10, 10, 20, 20);
    holed.data[20 * 40 + 20] = 0;
    holed.removeHoles();
    assert.equal(count(holed), 400);

    const ring = boxed(40, 40, 10, 10, 20, 20);
    ring.border(4);
    assert.equal(ring.data[20 * 40 + 20], 0, 'the middle is let go');
    assert.ok(ring.data[20 * 40 + 10] >= 128, 'the outline is kept');

    const soft = boxed(40, 40, 10, 10, 20, 20);
    soft.feather(3);
    assert.ok(soft.data[20 * 40 + 9] > 40 && soft.data[20 * 40 + 9] < 215);
    soft.sharpen();
    assert.ok(soft.data.every(v => v === 0 || v === 255));
});

test('a selection follows moves, crops, turns and flips', () => {
    const s = boxed(40, 30, 5, 5, 10, 4);
    s.translate(3, -2);
    assert.deepEqual(s.bounds(), { x: 8, y: 3, width: 10, height: 4 });
    s.reframe(4, 1, 20, 20);
    assert.deepEqual([s.width, s.height, s.bounds()], [20, 20, { x: 4, y: 2, width: 10, height: 4 }]);
    s.rotate90(true);
    assert.deepEqual(s.bounds(), { x: 14, y: 4, width: 4, height: 10 });
    s.flip(true);
    assert.deepEqual(s.bounds(), { x: 2, y: 4, width: 4, height: 10 });
});

test('copy, clear and paste keep places and soft edges on a layer with an offset', () => {
    const layer = Layers.createRasterLayer({ width: 20, height: 20, x: 10, y: 10, pixels: solid(20, 20, RED) });
    const area = boxed(50, 50, 0, 0, 20, 20);
    area.data[15 * 50 + 15] = 128;
    area._invalidate();
    const clip = Clipboard.copyFromLayer(layer, area);
    assert.deepEqual([clip.x, clip.y, clip.width, clip.height], [10, 10, 10, 10]);
    assert.equal(clip.pixels[(5 * 10 + 5) * 4 + 3], 128);
    Clipboard.clearSelected(layer, area);
    assert.equal(alphaAt(layer, 12, 12), 0);
    assert.equal(alphaAt(layer, 15, 15), 127);
    assert.equal(alphaAt(layer, 25, 25), 255);
    assert.deepEqual(Clipboard.pastePosition(clip, 50, 50, { inPlace: true }), { x: 10, y: 10 });
    assert.equal(Clipboard.copyFromLayer(layer, boxed(50, 50, 40, 40, 5, 5)), null, 'nothing there');
});

test('moving selected pixels in several goes never damages what they pass over', () => {
    const doc = new EditorDocument({
        width: 30, height: 10, layers: [Layers.createRasterLayer({ width: 30, height: 10, pixels: solid(30, 10, RED) })],
    });
    const layer = doc.getActiveLayer();
    layer.pixels.set([0, 0, 255, 255], (5 * 30 + 2) * 4);
    const selection = boxed(30, 10, 0, 3, 5, 5);
    const session = new Clipboard.MoveSession(doc, layer, selection);
    session.moveTo(10, 0, selection);
    session.moveTo(20, 0, selection);
    const at = (x, y) => [...doc.findLayer(layer.id).pixels.slice((y * 30 + x) * 4, (y * 30 + x) * 4 + 4)];
    assert.deepEqual(at(22, 5), [0, 0, 255, 255]);
    assert.deepEqual(at(12, 5), RED);
    assert.equal(at(2, 5)[3], 0);
    assert.deepEqual(selection.bounds(), { x: 20, y: 3, width: 5, height: 5 });
});

test('history shares what a step leaves alone, keeps to its budget, and selections are not unsaved work', () => {
    const cloneState = (s, previous) => ({ doc: s.doc.clone(previous?.doc), selection: s.selection.clone(previous?.selection) });
    const layer = () => Layers.createRasterLayer({ width: 100, height: 100, pixels: solid(100, 100, RED) });
    const state = { doc: new EditorDocument({ width: 100, height: 100, layers: [layer(), layer()] }), selection: new SelectionMask(100, 100) };
    const history = new EditorHistory(100, cloneState);
    history.reset?.('Open');
    history.push(state, 'Select', { content: false });
    state.selection.selectAll();
    assert.equal(history.isDirty(), false);
    history.push(state, 'Paint');
    state.doc.layers[0].pixels = solid(100, 100, [0, 0, 0, 255]);
    assert.equal(history.isDirty(), true);
    history.push(state, 'Paint');
    const [first, second, third] = history.undoStack.map(entry => entry.state);
    assert.equal(first.doc.layers[1].pixels, second.doc.layers[1].pixels, 'unchanged layer stored once');
    assert.notEqual(second.doc.layers[0].pixels, third.doc.layers[0].pixels);
    assert.ok(history.byteSize() < 40000 * 3 + 10000 * 2 + 5000, `${history.byteSize()} bytes`);

    const back = history.undo(history.undo(state));
    assert.equal(history.isDirty(), false);
    back.doc.layers[0].pixels.fill(7);
    assert.notEqual(second.doc.layers[0].pixels[0], 7, 'working copies are private');

    const small = new EditorHistory(100, cloneState, 100000);
    for (let i = 0; i < 6; i++) {
        small.push(state, `Paint ${i}`);
        state.doc.layers[0].pixels = solid(100, 100, [i, 0, 0, 255]);
    }
    assert.ok(small.undoStack.length < 6 && small.canUndo());
});

test('the clipboard bridge knows its own picture from one copied elsewhere', () => {
    const image = (bytes, width = bytes.length, height = 1) => ({ isEmpty: () => !bytes.length, getSize: () => ({ width, height }), toBitmap: () => bytes, toPNG: () => bytes });
    const nativeImage = { createFromBuffer: bytes => image(bytes), createEmpty: () => image(Buffer.alloc(0)) };
    let held = nativeImage.createEmpty();
    const bridge = createEditorClipboard({ clipboard: { writeImage: i => { held = i; }, readImage: () => held }, nativeImage });
    assert.equal(bridge.read(), null);
    bridge.write(new Uint8Array([1, 2, 3]));
    assert.deepEqual(bridge.read(), { own: true });
    held = image(Buffer.from([1, 2, 3]), 1, 3);
    assert.equal(bridge.read().own, false, 'same bytes, another shape');
    held = image(Buffer.from([9]));
    assert.deepEqual(bridge.read(), { own: false, png: Buffer.from([9]) });
});

function visionStub(t, answer) {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-photos-bridge-'));
    t.after(() => fs.rmSync(workdir, { recursive: true, force: true }));
    const runs = [];
    const bridge = new AiBridge({
        workdir,
        fetchImpl: async (url, init = {}) => {
            if (String(url).endsWith('/run')) runs.push(JSON.parse(init.body));
            return answer(String(url), init);
        },
    });
    let fallbacks = 0;
    bridge._cliFallback = async () => { fallbacks++; throw new Error('no tool'); };
    return { bridge, runs, fallbacks: () => fallbacks };
}

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('AiBridge sends fidelity to face restore only and shows service errors instead of a basic filter', async t => {
    const refuse = async () => new Response('{"detail":"model exploded"}', { status: 500, headers: { 'content-type': 'application/json' } });
    const { bridge, runs, fallbacks } = visionStub(t, refuse);
    for (const op of ['enhance.detail', 'face.restore']) {
        const answer = await bridge.runOperation(op, { imageDataUrl: PNG, fidelity: 0.7 }).catch(error => ({ error: error.message }));
        assert.ok(answer.error, `${op} reports the failure`);
    }
    const sent = op => 'fidelity' in runs.find(run => run.op === op && !run.job_id.endsWith('-up')).inputs; // -up: the other service
    assert.equal(sent('enhance.detail'), false);
    assert.equal(sent('face.restore'), true);
    assert.equal(fallbacks(), 0);
});

test('AiBridge uses the local tools only when the service is unreachable, and refuses job IDs that are paths', async t => {
    const { bridge, fallbacks } = visionStub(t, async () => { throw new TypeError('fetch failed'); });
    await bridge.runOperation('enhance.detail', { imageDataUrl: PNG }).catch(() => {});
    assert.equal(fallbacks(), 1);
    const answer = await bridge.runOperation('enhance.detail', { imageDataUrl: PNG, jobId: '../../x' }).catch(error => ({ error: error.message }));
    assert.match(answer.error, /Invalid job ID/);
});

test('AI jobs can be cancelled by the id the service got', async () => {
    let finish, cancelled;
    const api = {
        aiRun: ({ inputs }) => new Promise(resolve => { finish = () => resolve({ error: 'stopped', cancelled: true, jobId: inputs.jobId }); api.sent = inputs.jobId; }),
        aiCancel: async id => { cancelled = id; finish(); },
    };
    const controller = new AiToolsController(api);
    const job = controller._invokeOp('enhance.detail', {});
    await controller.cancelActiveJob();
    await assert.rejects(job, error => error.cancelled === true);
    assert.equal(cancelled, api.sent);
});

test('the installer names an icon that the repository has', () => {
    const root = path.join(__dirname, '..');
    const { build } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    assert.ok(fs.existsSync(path.join(root, build.win.icon)), build.win.icon);
    assert.ok(build.files.includes(build.win.icon), 'the window uses it too');
    const page = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    for (const [, src] of page.matchAll(/(?:src|href)="(assets\/[^"]+)"/g)) assert.ok(build.files.includes(src), `${src} is packaged`);
});
