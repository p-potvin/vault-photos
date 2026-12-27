'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const ColorEngine = require('../renderer/editor/color-engine');
const Layers = require('../renderer/editor/layers');
const DocumentMod = require('../renderer/editor/document');
const HistoryMod = require('../renderer/editor/history');
const Presets = require('../renderer/editor/presets');
const Histogram = require('../renderer/editor/histogram');
const SelectionMod = require('../renderer/editor/selection');
const WebGLEngine = require('../renderer/editor/webgl-engine');
const SelectTools = require('../renderer/editor/tools/select-tools');
const PaintRetouch = require('../renderer/editor/tools/paint-retouch');
const TransformAnnotate = require('../renderer/editor/tools/transform-annotate');

function makeGradientRgba(w = 16, h = 16) {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            data[i] = Math.round((x / Math.max(1, w - 1)) * 255);
            data[i + 1] = Math.round((y / Math.max(1, h - 1)) * 255);
            data[i + 2] = Math.round(((x + y) / Math.max(1, w + h - 2)) * 255);
            data[i + 3] = 255;
        }
    }
    return data;
}

function assertBoundedBytes(arr, label) {
    for (let i = 0; i < arr.length; i++) {
        assert.ok(Number.isFinite(arr[i]) && arr[i] >= 0 && arr[i] <= 255, `${label} pixel ${i} out of bounds: ${arr[i]}`);
    }
}

test('ColorEngine converts between color spaces and parses .cube 3D LUTs', () => {
    const src = new Uint8ClampedArray([200, 100, 50, 255, 20, 180, 240, 255]);
    for (const space of ['display-p3', 'adobe-rgb', 'prophoto-rgb']) {
        const there = ColorEngine.convertBufferColorSpace(src, 'srgb', space);
        const back = ColorEngine.convertBufferColorSpace(there, space, 'srgb');
        assert.equal(back.length, src.length);
        assertBoundedBytes(back, space);
        for (let i = 0; i < src.length; i++) {
            assert.ok(Math.abs(back[i] - src[i]) <= 8, `${space} round-trip drift at ${i}: ${src[i]} -> ${back[i]}`);
        }
    }

    const identityText = Presets.generateIdentityCubeLut(4, 'Identity');
    const lut = Presets.loadCubeLutText(identityText);
    assert.ok(lut);
    assert.equal(lut.size, 4);
    const out = ColorEngine.applyCubeLut(0.25, 0.5, 0.75, lut, 1);
    assert.ok(Math.abs(out[0] - 0.25) < 0.02);
    assert.ok(Math.abs(out[1] - 0.5) < 0.02);
    assert.ok(Math.abs(out[2] - 0.75) < 0.02);
});

test('Layers supports all 16 blend modes, masks, duplicate and merge', () => {
    assert.equal(Layers.BLEND_MODES.length, 16);
    for (const mode of Layers.BLEND_MODES) {
        const out = Layers.blendRgb(mode, 0.6, 0.3, 0.2, 0.2, 0.5, 0.8);
        assert.equal(out.length, 3);
        for (const ch of out) {
            assert.ok(Number.isFinite(ch) && ch >= 0 && ch <= 1, `blend ${mode} out of range: ${ch}`);
        }
    }

    const mask = Layers.createLayerMask(8, 8, 255);
    Layers.paintLayerMask(mask, 4, 4, 2, 1, 0, 1);
    assert.equal(Layers.maskAlphaAt(mask, 4, 4), 0);
    Layers.invertLayerMask(mask);
    assert.equal(Layers.maskAlphaAt(mask, 4, 4), 1);
    Layers.featherLayerMask(mask, 1);
    assert.ok(Layers.maskAlphaAt(mask, 4, 4) <= 1);
});

test('EditorDocument resize, canvas 9-anchor, crop, rotate, flip and format round-trip', () => {
    assert.ok(DocumentMod.NEW_CANVAS_PRESETS.length >= 5);
    assert.equal(DocumentMod.ANCHORS_9.length, 9);

    const w = 12, h = 10;
    const pixels = makeGradientRgba(w, h);
    const doc = new DocumentMod.EditorDocument({
        name: 'Test',
        width: w,
        height: h,
        layers: [Layers.createRasterLayer({ name: 'Photo', width: w, height: h, pixels })],
    });

    for (const method of ['nearest', 'bilinear', 'bicubic', 'lanczos']) {
        const r = DocumentMod.resizePixels(pixels, w, h, 24, 20, method);
        assert.equal(r.length, 24 * 20 * 4);
        assertBoundedBytes(r, method);
    }

    const copy = doc.clone();
    copy.resizeCanvas(20, 16, 'se', [255, 0, 0, 255]);
    assert.equal(copy.width, 20);
    assert.equal(copy.height, 16);

    copy.crop(2, 2, 8, 6);
    assert.equal(copy.width, 8);
    assert.equal(copy.height, 6);

    copy.rotate90(true);
    assert.equal(copy.width, 6);
    assert.equal(copy.height, 8);

    copy.flip(true);
    const fmt = copy.toFormatDocument(null);
    const restored = DocumentMod.EditorDocument.fromFormatDocument(fmt);
    assert.equal(restored.width, 6);
    assert.equal(restored.height, 8);
    assert.ok(restored.layers.length >= 1);
});

test('EditorHistory enforces 100-step bound, undo/redo, dropLast, goTo and dirty flag', () => {
    const hist = new HistoryMod.EditorHistory(100);
    let state = { v: 0 };
    hist.reset('Open');
    assert.equal(hist.isDirty(), false);

    for (let i = 1; i <= 120; i++) {
        hist.push(state, `Step ${i}`);
        state = { v: i };
    }
    assert.equal(hist.undoStack.length, 100);
    assert.equal(hist.isDirty(), true);

    const undone = hist.undo(state);
    assert.equal(undone.v, 119);
    const redone = hist.redo(undone);
    assert.equal(redone.v, 120);

    hist.push(redone, 'Cancelled');
    const dropped = hist.dropLast();
    assert.equal(dropped.v, 120);

    const jumped = hist.goTo(0, redone);
    assert.equal(jumped.v, 21);
    assert.equal(hist.steps()[0].current, true);
});

test('Presets, Histogram and WebGLEngine CPU filter suite produce valid distinct output', () => {
    assert.ok(Presets.EXPRESS_PRESETS.length >= 12);
    const w = 16, h = 16;
    const base = makeGradientRgba(w, h);
    const hist = Histogram.computeHistogram(base, w, h);
    assert.equal(hist.r.length, 256);
    assert.equal(hist.luma.length, 256);

    const auto = Presets.analyzeAutoEnhance(base, w, h);
    assert.ok(typeof auto.exposure === 'number');

    const neutral = Layers.defaultAdjustmentParams();
    const outNeutral = WebGLEngine.applyAdjustmentsCpu(base, w, h, neutral);
    assert.deepEqual(outNeutral, base);

    for (const [label, patch] of [
        ['exposure', { exposure: 0.8 }],
        ['sharpen', { sharpen: 1.0 }],
        ['lumaSharpen', { lumaSharpen: 1.0 }],
        ['blur', { blur: 2, blurMode: 'gaussian' }],
        ['denoise', { denoiseLuma: 0.5, denoiseColor: 0.5 }],
        ['vignette', { vignette: 0.7 }],
        ['swirl', { swirl: 0.8 }],
        ['pixelate', { pixelate: 4 }],
        ['posterize', { posterize: 4 }],
        ['edgeDetect', { edgeDetect: 1 }],
        ['preset-vivid', { preset: 'vivid', presetIntensity: 1 }],
    ]) {
        const out = WebGLEngine.applyAdjustmentsCpu(base, w, h, { ...neutral, ...patch });
        assert.equal(out.length, base.length, label);
        assertBoundedBytes(out, label);
        assert.notDeepEqual(out, base, `${label} should modify pixels`);
    }
});

test('SelectionMask and SelectTools handle shapes, wand, smart select and booleans', () => {
    const w = 20, h = 20;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            const inside = x >= 5 && x < 15 && y >= 5 && y < 15;
            rgba[i] = inside ? 220 : 20;
            rgba[i + 1] = inside ? 40 : 20;
            rgba[i + 2] = inside ? 40 : 20;
            rgba[i + 3] = 255;
        }
    }

    const sel = new SelectionMod.SelectionMask(w, h);
    const rect = SelectTools.createRectSelection(w, h, 2, 2, 10, 10);
    sel.applyIncoming(rect, 'replace');
    assert.equal(sel.hasSelection(), true);

    const ell = SelectTools.createEllipseSelection(w, h, 6, 6, 14, 14);
    sel.applyIncoming(ell, 'add');
    assert.ok(sel.data[10 * w + 10] > 0);

    sel.invert();
    assert.equal(sel.data[10 * w + 10], 0);

    const wand = SelectTools.magicWandSelect(rgba, w, h, 10, 10, { tolerance: 20, contiguous: true });
    assert.equal(wand[10 * w + 10], 255);
    assert.equal(wand[0], 0);

    const smart = SelectTools.quickSmartSelect(rgba, w, h, [{ x: 10, y: 10 }], { tolerance: 25 });
    assert.ok(smart[10 * w + 10] > 128);
    assert.equal(smart[0], 0);
});

test('PaintRetouch and TransformAnnotate mutate pixels and compute geometry accurately', () => {
    const w = 16, h = 16;
    const pixels = makeGradientRgba(w, h);
    const before = new Uint8ClampedArray(pixels);
    const layer = Layers.createRasterLayer({ name: 'Paint', width: w, height: h, pixels });
    PaintRetouch.stampBrushDab(layer, 8, 8, { size: 6, color: '#00ff00', hardness: 1, opacity: 1 });
    assert.notDeepEqual(layer.pixels, before);

    const sampled = TransformAnnotate.sampleEyedropper(layer.pixels, w, h, 8, 8, 1);
    assert.equal(sampled.hex.toLowerCase(), '#00ff00');

    const gradLayer = Layers.createRasterLayer({ name: 'Grad', width: w, height: h });
    PaintRetouch.renderGradientFill(gradLayer, 0, 0, 15, 15, { colorA: '#000000', colorB: '#ffffff' });
    assert.ok(gradLayer.pixels[(15 * w + 15) * 4] > gradLayer.pixels[0]);

    const redeye = new Uint8ClampedArray(8 * 8 * 4);
    for (let i = 0; i < redeye.length; i += 4) { redeye[i] = 240; redeye[i + 1] = 20; redeye[i + 2] = 20; redeye[i + 3] = 255; }
    const eyeLayer = Layers.createRasterLayer({ name: 'Eye', width: 8, height: 8, pixels: redeye });
    PaintRetouch.redEyeReduceRect(eyeLayer, 0, 0, 7, 7);
    assert.ok(eyeLayer.pixels[(4 * 8 + 4) * 4] < 200);

    const constrained = TransformAnnotate.constrainCropRect(0, 0, 100, 100, '16:9', 200, 200);
    assert.ok(Math.abs(constrained.width / constrained.height - 16 / 9) < 0.05);
});

test('Orchestrator contracts: selectionMask, gradient colors, clone snapshot, selection brush and IPC shapes', () => {
    const fs = require('node:fs');
    const path = require('node:path');

    // 1. stampBrushDab respects selectionMask (leaves unselected pixel untouched)
    const layer = Layers.createRasterLayer({ name: 'MaskTest', width: 12, height: 12 });
    const sel = new SelectionMod.SelectionMask(12, 12);
    sel.applyIncoming(SelectTools.createRectSelection(12, 12, 0, 0, 5, 12), 'replace');
    PaintRetouch.stampBrushDab(layer, 6, 6, { size: 12, color: '#ff0000', hardness: 1, opacity: 1, selectionMask: sel });
    assert.equal(layer.pixels[(6 * 12 + 2) * 4], 255, 'inside selection should be painted red');
    assert.equal(layer.pixels[(6 * 12 + 9) * 4], 0, 'outside selection should stay unpainted');

    // 2. renderGradientFill honors startColor / endColor and selectionMask
    const gradLayer = Layers.createRasterLayer({ name: 'Grad', width: 12, height: 4 });
    PaintRetouch.renderGradientFill(gradLayer, 0, 0, 11, 0, { startColor: '#00ff00', endColor: '#0000ff', opacity: 1, selectionMask: sel });
    assert.ok(gradLayer.pixels[1] > 200 && gradLayer.pixels[2] < 40, 'startColor should be green');
    assert.equal(gradLayer.pixels[9 * 4 + 3], 0, 'pixel outside selectionMask should remain transparent');

    // 3. cloneStampDab with immutable snapshot avoids self-sampling feedback
    const srcPx = new Uint8ClampedArray(12 * 4 * 4);
    for (let y = 0; y < 4; y++) {
        for (let x = 0; x < 12; x++) {
            const i = (y * 12 + x) * 4;
            srcPx[i] = x < 4 ? 200 : 10;
            srcPx[i + 3] = 255;
        }
    }
    const cloneLayer = Layers.createRasterLayer({ name: 'Clone', width: 12, height: 4, pixels: srcPx });
    const snap = new Uint8ClampedArray(cloneLayer.pixels);
    PaintRetouch.cloneStampDab(cloneLayer, snap, 12, 4, 6, 1, 2, 1, { size: 4, hardness: 1, opacity: 1 });
    PaintRetouch.cloneStampDab(cloneLayer, snap, 12, 4, 10, 1, 6, 1, { size: 4, hardness: 1, opacity: 1 });
    assert.equal(cloneLayer.pixels[(1 * 12 + 6) * 4], 200, 'first dab clones bright source');
    assert.equal(cloneLayer.pixels[(1 * 12 + 10) * 4], 10, 'second dab reads immutable snapshot, not painted first dab');

    // 4. paintSelectionBrush uses (x0, y0, x1, y1, opts)
    const brushMask = new Uint8Array(20 * 20);
    SelectTools.paintSelectionBrush(brushMask, 20, 20, 14, 14, 14, 14, { radius: 2, hardness: 1, subtract: false });
    assert.equal(brushMask[14 * 20 + 14], 255);
    assert.equal(brushMask[2 * 20 + 2], 0);

    // 5. Static contract check against renderer/photo-editor.js
    const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'photo-editor.js'), 'utf8');
    assert.doesNotMatch(src, /aiController\.(upscale|enhanceDetail|denoise|restoreFaces|estimateDepthBokeh|segmentText)\(/);
    assert.doesNotMatch(src, /\bcolorA\s*:/);
    assert.doesNotMatch(src, /\bselection\s*:\s*sel\b/);
    assert.doesNotMatch(src, /\bselection\s*:\s*selection\s*&&/);
    assert.doesNotMatch(src, /cfg\.mode\s*===\s*'convert'/);
    assert.doesNotMatch(src, /getAdjustments\(\)\.(toneMap|lutStrength)\b/);
    assert.match(src, /getAdjustments\(\)\.hdrToneMap\b/);
    assert.match(src, /lutIntensity\s*:\s*'pe-lut-strength'/);
    assert.match(src, /TransformAnnotate\.drawRulersGridGuides\(octx, doc, zoom\)/);
    assert.match(src, /chosen\.doc/);
    assert.match(src, /out\.outputPath/);
});

test('Background removal defaults to birefnet-lite with rmbg-2.0 selectable; buildMagickEnv preserves Path casing', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const os = require('node:os');
    const { AiBridge, DEFAULT_BG_REMOVE_MODEL } = require('../src/editor/ai-bridge');
    const { buildMagickEnv, findGhostscriptBinDir } = require('../src/editor/formats/imagemagick');

    assert.equal(DEFAULT_BG_REMOVE_MODEL, 'birefnet-lite');

    // Mock vision service capturing POST /run bodies and returning a minimal SSE done event
    const postedBodies = [];
    const tmpOut = path.join(os.tmpdir(), `vp-bg-test-${Date.now()}.png`);
    const onePxPng = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64'
    );
    fs.writeFileSync(tmpOut, onePxPng);

    const mockFetch = async (url, opts = {}) => {
        const pathname = new URL(String(url)).pathname;
        if (pathname === '/run' && opts.method === 'POST') {
            postedBodies.push(JSON.parse(opts.body));
            return { ok: true, json: async () => ({ ok: true }) };
        }
        if (pathname.endsWith('/events')) {
            const sse = `event: done\ndata: ${JSON.stringify({ outputs: { mask: tmpOut } })}\n\n`;
            return {
                ok: true,
                body: (async function* () { yield sse; })(),
            };
        }
        return { ok: false, status: 404, json: async () => ({ error: 'not found' }) };
    };

    try {
        const bridge = new AiBridge({
            visionUrl: 'http://127.0.0.1:7717',
            upscaleUrl: 'http://127.0.0.1:7711',
            conductorUrl: 'http://127.0.0.1:7700',
            fetchImpl: mockFetch,
        });
        const dataUrl = `data:image/png;base64,${onePxPng.toString('base64')}`;

        // Default model must be birefnet-lite
        await bridge.runOperation('background.remove', { imageDataUrl: dataUrl });
        assert.equal(postedBodies[0].op, 'background.remove');
        assert.equal(postedBodies[0].inputs.model, 'birefnet-lite');

        // Explicit rmbg-2.0 override must be preserved
        await bridge.runOperation('background.remove', { imageDataUrl: dataUrl, model: 'rmbg-2.0' });
        assert.equal(postedBodies[1].inputs.model, 'rmbg-2.0');
    } finally {
        fs.rmSync(tmpOut, { force: true });
    }

    // buildMagickEnv must update existing Path key instead of emitting duplicate Path + PATH keys
    const gsBin = findGhostscriptBinDir();
    if (gsBin) {
        const envWithLowerKey = buildMagickEnv({ Path: 'C:\\Windows\\System32' });
        const pathKeys = Object.keys(envWithLowerKey).filter((k) => k.toLowerCase() === 'path');
        assert.deepEqual(pathKeys, ['Path']);
        assert.ok(envWithLowerKey.Path.startsWith(`${gsBin}${path.delimiter}`));
    }
});

test('AiBridge and photo-editor contracts match vision server.py fields, op IDs and output paths', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const os = require('node:os');
    const {
        AiBridge,
        DEFAULT_BG_REMOVE_MODEL,
        DEFAULT_DETECT_MODEL,
        DEFAULT_DEPTH_MODEL,
    } = require('../src/editor/ai-bridge');

    assert.equal(DEFAULT_BG_REMOVE_MODEL, 'birefnet-lite');
    assert.equal(DEFAULT_DETECT_MODEL, 'yolo11m-seg');
    assert.equal(DEFAULT_DEPTH_MODEL, 'depth-anything-v2-small');

    // Static check on renderer/photo-editor.js op IDs & progress handler
    const editorSrc = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'photo-editor.js'), 'utf8');
    assert.match(editorSrc, /'enhance\.denoise'/);
    assert.match(editorSrc, /'face\.restore'/);
    assert.doesNotMatch(editorSrc, /'denoise\.image'/);
    assert.doesNotMatch(editorSrc, /'restore\.faces'/);
    assert.match(editorSrc, /data\?\.pct/);

    // Static check on renderer/editor/tools/ai-tools.js aligned defaults & keys
    const aiToolsSrc = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'editor', 'tools', 'ai-tools.js'), 'utf8');
    assert.match(aiToolsSrc, /'yolo11m-seg'/);
    assert.match(aiToolsSrc, /'depth-anything-v2-small'/);
    assert.match(aiToolsSrc, /inputs\.text\s*=/);
    assert.match(aiToolsSrc, /\bconf\s*:/);
    assert.match(aiToolsSrc, /\brefine_matte\s*:/);
    assert.match(aiToolsSrc, /\boutscale\s*:/);
    assert.match(aiToolsSrc, /\btile_size\s*:/);

    const onePxPng = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64'
    );
    const dataUrl = `data:image/png;base64,${onePxPng.toString('base64')}`;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-contract-'));
    const imgFile = path.join(tmpDir, 'out.png');
    const maskFile = path.join(tmpDir, 'mask.png');
    const depthFile = path.join(tmpDir, 'depth.png');
    const cutoutFile = path.join(tmpDir, 'cutout.png');
    fs.writeFileSync(imgFile, onePxPng);
    fs.writeFileSync(maskFile, onePxPng);
    fs.writeFileSync(depthFile, onePxPng);
    fs.writeFileSync(cutoutFile, onePxPng);

    const posted = [];
    const nextOutputs = [];
    const mockFetch = async (url, opts = {}) => {
        const pathname = new URL(String(url)).pathname;
        if (pathname === '/run' && opts.method === 'POST') {
            posted.push(JSON.parse(opts.body));
            return { ok: true, json: async () => ({ ok: true }) };
        }
        if (pathname.endsWith('/events')) {
            const outputs = nextOutputs.shift() || {};
            const sse = `event: done\ndata: ${JSON.stringify({ outputs })}\n\n`;
            return {
                ok: true,
                body: (async function* () { yield sse; })(),
            };
        }
        return { ok: false, status: 404, json: async () => ({ error: 'not found' }) };
    };

    try {
        const bridge = new AiBridge({
            visionUrl: 'http://127.0.0.1:7717',
            upscaleUrl: 'http://127.0.0.1:7711',
            conductorUrl: 'http://127.0.0.1:7700',
            fetchImpl: mockFetch,
        });

        // 1. background.remove: refineMatte -> refine_matte, image_path + mask_path -> data URLs
        nextOutputs.push({ image_path: imgFile, mask_path: maskFile });
        const bgRes = await bridge.runOperation('background.remove', { imageDataUrl: dataUrl, refineMatte: true });
        assert.equal(posted[0].inputs.model, 'birefnet-lite');
        assert.equal(posted[0].inputs.refine_matte, true);
        assert.equal(posted[0].inputs.refineMatte, undefined);
        assert.ok(bgRes.imageDataUrl.startsWith('data:image/png;base64,'));
        assert.ok(bgRes.maskDataUrl.startsWith('data:image/png;base64,'));

        // 2. segment.text: prompt -> text, caches session_id for follow-up segment.points
        nextOutputs.push({ mask_path: maskFile, cutout_path: cutoutFile, session_id: 'sam-sess-42' });
        const segTextRes = await bridge.runOperation('segment.text', { imageDataUrl: dataUrl, prompt: 'person' });
        assert.equal(posted[1].inputs.text, 'person');
        assert.equal(posted[1].inputs.prompt, undefined);
        assert.ok(segTextRes.imageDataUrl.startsWith('data:image/png;base64,'));
        assert.ok(segTextRes.maskDataUrl.startsWith('data:image/png;base64,'));
        assert.equal(segTextRes.session_id, 'sam-sess-42');

        nextOutputs.push({ mask_path: maskFile });
        await bridge.runOperation('segment.points', { imageDataUrl: dataUrl, points: [[1, 1]], labels: [1] });
        assert.equal(posted[2].inputs.session_id, 'sam-sess-42');

        // 3. detect.objects: confidence -> conf, default model yolo11m-seg
        nextOutputs.push({ mask_path: maskFile, count: 0, detections: [] });
        await bridge.runOperation('detect.objects', { imageDataUrl: dataUrl, confidence: 0.42 });
        assert.equal(posted[3].inputs.conf, 0.42);
        assert.equal(posted[3].inputs.confidence, undefined);
        assert.equal(posted[3].inputs.model, 'yolo11m-seg');

        // 4. upscale.image: scale -> outscale, tile -> tile_size
        nextOutputs.push({ image_path: imgFile });
        const upRes = await bridge.runOperation('upscale.image', { imageDataUrl: dataUrl, scale: 2, tile: 256 });
        assert.equal(posted[4].inputs.outscale, 2);
        assert.equal(posted[4].inputs.tile_size, 256);
        assert.equal(posted[4].inputs.scale, undefined);
        assert.equal(posted[4].inputs.tile, undefined);
        assert.ok(upRes.imageDataUrl.startsWith('data:image/png;base64,'));

        // 5. depth.estimate: default model depth-anything-v2-small, depth_path -> depthDataUrl
        nextOutputs.push({ depth_path: depthFile });
        const depthRes = await bridge.runOperation('depth.estimate', { imageDataUrl: dataUrl });
        assert.equal(posted[5].inputs.model, 'depth-anything-v2-small');
        assert.ok(depthRes.depthDataUrl.startsWith('data:image/png;base64,'));

        // 6. Primary 7717 server error is NOT masked by unreachable fallback 7711
        const errBridge = new AiBridge({
            visionUrl: 'http://127.0.0.1:7717',
            upscaleUrl: 'http://127.0.0.1:7711',
            conductorUrl: 'http://127.0.0.1:7700',
            fetchImpl: async (url, opts = {}) => {
                const u = new URL(String(url));
                if (u.port === '7717' && u.pathname === '/run' && opts.method === 'POST') {
                    return { ok: true, json: async () => ({ ok: true }) };
                }
                if (u.port === '7717' && u.pathname.endsWith('/events')) {
                    const sse = `event: error\ndata: ${JSON.stringify({ message: 'OSError: broken data stream' })}\n\n`;
                    return { ok: true, body: (async function* () { yield sse; })() };
                }
                const connErr = new TypeError('fetch failed');
                connErr.cause = { code: 'ECONNREFUSED' };
                throw connErr;
            },
        });
        await assert.rejects(
            () => errBridge.runOperation('background.remove', { imageDataUrl: dataUrl }),
            /broken data stream/
        );
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
