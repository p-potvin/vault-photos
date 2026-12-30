'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openEditor } = require('./helpers/editor-app');

const near = (actual, wanted, by = 6) => assert.ok(actual.every((v, i) => Math.abs(v - wanted[i]) <= by), `${actual} is not ${wanted}`);
const put = (page, selector, value) => page.locator(selector).evaluate((input, v) => {
    input.value = v;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
}, String(value));

test('adjust: one step per slider, a look on its own, and settings that become a layer', { timeout: 60000 }, async t => {
    const { page, pixel, steps, layers, settle, errors } = await openEditor(t);
    await page.click('[data-tool="adjust"]');
    await put(page, '#pe-saturate', 0);
    const grey = await pixel(50, 50);
    assert.ok(Math.abs(grey[0] - grey[1]) < 6 && Math.abs(grey[1] - grey[2]) < 6, `grey: ${grey}`);
    assert.deepEqual((await steps()).slice(-1), ['Saturation']);

    await page.locator('#photo-editor-adjustments button', { hasText: 'Make it a layer' }).click();
    assert.equal((await layers())[0], 'Adjustments');
    near(await pixel(50, 50), grey);
    assert.equal(await page.locator('#pe-saturate').inputValue(), '0', 'the panel shows the layer');
    await put(page, '#pe-saturate', 1);
    near(await pixel(50, 50), [255, 0, 0, 255]);

    // The picture below has settings of its own
    await page.locator('#photo-editor-layers .editor-layer__name').last().click();
    assert.equal(await page.locator('#photo-editor-panel .pe-target').first().textContent().then(text => text.startsWith('Whole picture')), true);
    await page.locator('.pe-look', { hasText: 'B&W' }).click();
    await settle();
    const [r, g, b] = await pixel(50, 50);
    assert.ok(Math.abs(r - g) < 8 && Math.abs(g - b) < 8, `black and white: ${[r, g, b]}`);
    await page.keyboard.press('Control+z');
    near(await pixel(50, 50), [255, 0, 0, 255]);
    assert.deepEqual(errors, []);
});

test('the colour table the screen uses gives the colours of the exact calculation', { timeout: 60000 }, async t => {
    const { page, errors } = await openEditor(t);
    const worst = await page.evaluate(() => {
        const { WebGLEngine, Layers, Document } = window.VaultEditor;
        const size = 64, pixels = new Uint8ClampedArray(size * size * 4);
        for (let i = 0; i < size * size; i++) pixels.set([(i * 7) % 256, (i * 13) % 256, (i * 29) % 256, 255], i * 4);
        const Doc = Document.EditorDocument;
        const out = {};
        for (const [name, set] of Object.entries({
            saturation: p => { p.saturate = 0.6; }, curves: p => { p.curves = { rgb: [[0, 0], [90, 60], [170, 200], [255, 255]].map(([x, y]) => ({ x: x / 255, y: y / 255 })) }; },
            hue: p => { p.hue = 40; }, exposure: p => { p.exposure = 0.7; p.contrast = 1.2; },
        })) {
            const doc = new Doc({ width: size, height: size });
            const layer = Layers.createRasterLayer({ name: 'x', width: size, height: size, pixels: pixels.slice() });
            doc.layers = [layer];
            doc.activeLayerId = layer.id;
            set(doc.liveAdjustments);
            const read = exact => {
                const engine = new WebGLEngine.EditorRenderEngine();
                engine.exact = exact;
                const canvas = document.createElement('canvas');
                engine.renderDocumentToCanvas(doc, canvas);
                return canvas.getContext('2d').getImageData(0, 0, size, size).data;
            };
            const a = read(false), b = read(true);
            let sum = 0, most = 0;
            for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); sum += d; most = Math.max(most, d); }
            out[name] = [sum / a.length, most];
        }
        return out;
    });
    for (const [name, [mean, most]] of Object.entries(worst)) assert.ok(mean < 1.5 && most < 24, `${name}: mean ${mean}, most ${most}`);
    assert.deepEqual(errors, []);
});

test('AI: words change the picture, only in the selection; painting over a thing removes it', { timeout: 60000 }, async t => {
    const { app, page, pixel, drag, layers, waitForStep, errors } = await openEditor(t);
    // A Vision that paints everything green, and remembers what it was asked
    await app.evaluate(({ ipcMain, nativeImage }) => {
        global.asked = [];
        for (const channel of ['ai:run', 'ai:status', 'ai:models']) ipcMain.removeHandler(channel);
        ipcMain.handle('ai:status', () => ({ vision: true }));
        ipcMain.handle('ai:models', () => ({ operations: [], models: { categories: { edit: [{ id: 'one' }], face_restore: [{ id: 'CodeFormer' }], upscale: [] } } }));
        ipcMain.handle('ai:run', (_event, { op, inputs }) => {
            global.asked.push([op, inputs.prompt || '', !!inputs.maskDataUrl]);
            const green = Buffer.alloc(200 * 100 * 4);
            for (let i = 0; i < green.length; i += 4) green.set([0, 255, 0, 255], i);
            return { ok: true, engine: 'vision', imageDataUrl: nativeImage.createFromBitmap(green, { width: 200, height: 100 }).toDataURL() };
        });
    });
    await page.keyboard.press('m');
    await drag(0, 0, 50, 100);
    await page.click('[data-tool="ai-tools"]');
    const change = page.locator('[data-ai-action="Change it"]');
    assert.equal(await change.isDisabled(), true, 'no words yet');
    await page.locator('[aria-label="What should change?"]').fill('make it green');
    assert.equal(await page.locator('#photo-editor-ai .pe-note').first().textContent(), 'Changes only what is selected.');
    await change.click();
    await waitForStep('Change it');
    near(await pixel(20, 50), [0, 255, 0, 255]);
    near(await pixel(80, 50), [255, 0, 0, 255]);
    assert.equal((await layers())[0], 'make it green');

    await page.keyboard.press('Control+d');
    await page.keyboard.press('e');
    await page.locator('[aria-label="Retouch tool"]').selectOption('remove');
    await drag(150, 50, 160, 50);
    await waitForStep('Remove object');
    near(await pixel(155, 50), [0, 255, 0, 255]);
    near(await pixel(195, 5), [0, 0, 255, 255]);
    assert.deepEqual(await app.evaluate(() => global.asked), [['image.edit', 'make it green', false], ['inpaint.remove', '', true]]);
    assert.deepEqual(errors, []);
});
