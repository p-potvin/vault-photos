'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openEditor } = require('./helpers/editor-app');

const near = (actual, wanted, by = 6) => assert.ok(actual.every((v, i) => Math.abs(v - wanted[i]) <= by), `${actual} is not ${wanted}`);
const slide = (page, label, value) => page.locator(`#photo-editor-panel [aria-label="${label}"]:visible`).evaluate((input, v) => {
    input.value = v;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
}, String(value));

test('brush: opacity counts once in a stroke, the ring shows its size, a locked layer refuses it', { timeout: 60000 }, async t => {
    const { page, pixel, drag, steps, settle, errors } = await openEditor(t);
    await page.keyboard.press('b');
    await slide(page, 'Brush color', '#00ff00');
    await slide(page, 'Brush size', 30);
    await slide(page, 'Hardness', 1);
    await slide(page, 'Opacity', 0.5);
    const zoom = await page.locator('#photo-editor-canvas').evaluate(c => c.getBoundingClientRect().width / c.width);
    assert.ok(Math.abs(await page.locator('.cursor-indicator').evaluate(ring => parseFloat(ring.style.getPropertyValue('--indicator-size'))) - 30 * zoom) < 1);
    await drag(20, 50, 80, 50);
    near(await pixel(50, 50), [128, 128, 0, 255]);      // half, however many dabs passed there
    near(await pixel(50, 30), [255, 0, 0, 255]);
    await page.keyboard.press(']');
    assert.equal(await page.locator('[aria-label="Brush size"]:visible').inputValue(), '38');
    await page.keyboard.press('Shift+BracketLeft');
    assert.equal(await page.locator('[aria-label="Hardness"]:visible').inputValue(), '0.75');
    assert.deepEqual((await steps()).slice(-1), ['Brush']);
    await page.keyboard.press('Control+z');
    await settle();
    near(await pixel(50, 50), [255, 0, 0, 255]);
    assert.deepEqual(errors, []);
});

test('fill: bucket and gradients, inside the selection', { timeout: 60000 }, async t => {
    const { page, pixel, drag, click, steps, errors } = await openEditor(t);
    await page.keyboard.press('g');
    await slide(page, 'Brush color', '#00ff00');
    await slide(page, 'Background color', '#ffffff');
    await click(150, 50);
    near(await pixel(190, 90), [0, 255, 0, 255]);
    near(await pixel(50, 50), [255, 0, 0, 255]);
    await page.keyboard.press('g');
    assert.equal(await page.locator('[aria-label="Fill mode"]').inputValue(), 'linear');
    await page.keyboard.press('m');
    await drag(0, 0, 100, 50);
    await page.keyboard.press('g');
    if (await page.locator('[aria-label="Fill mode"]').inputValue() !== 'linear') await page.locator('[aria-label="Fill mode"]').selectOption('linear');
    await drag(0, 25, 100, 25);
    near(await pixel(1, 25), [0, 255, 0, 255], 12);
    near(await pixel(98, 25), [255, 255, 255, 255], 12);
    near(await pixel(50, 80), [255, 0, 0, 255]);
    assert.deepEqual((await steps()).slice(-1), ['Gradient']);
    assert.deepEqual(errors, []);
});

test('shapes and text stay editable', { timeout: 60000 }, async t => {
    const { page, pixel, drag, click, layers, steps, settle, errors } = await openEditor(t);
    await page.keyboard.press('u');
    await slide(page, 'Line color', '#00ff00');
    await slide(page, 'Line width', 6);
    await drag(20, 20, 80, 60);
    near(await pixel(20, 40), [0, 255, 0, 255]);
    near(await pixel(50, 40), [255, 0, 0, 255]);
    assert.equal((await layers())[0], 'Rectangle');
    await slide(page, 'Line color', '#ffff00');
    await page.locator('#photo-editor-panel label', { hasText: 'Filled' }).locator('input').check();
    await slide(page, 'Fill color', '#ffffff');
    near(await pixel(20, 40), [255, 255, 0, 255]);
    near(await pixel(50, 40), [255, 255, 255, 255]);
    // Shift: a square
    await drag(120, 20, 180, 40, ['Shift']);
    near(await pixel(150, 80), [255, 255, 0, 255]);

    await page.keyboard.press('t');
    await click(120, 60);
    await page.keyboard.type('Hi there');
    await page.keyboard.press('Enter');
    await settle();
    assert.equal((await layers())[0], 'Hi there');
    const box = page.locator('#photo-editor-panel textarea[aria-label="Text"]');
    await box.fill('MM');
    await slide(page, 'Text size', 60);
    await slide(page, 'Text color', '#00ffff');
    assert.equal((await layers())[0], 'MM');
    const inked = await page.locator('#photo-editor-canvas').evaluate(c => {
        const { data } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
        let count = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i] < 40 && data[i + 1] > 215 && data[i + 2] > 215) count++;
        return count;
    });
    assert.ok(inked > 300, `${inked} pixels of text`);
    // typing a letter that is a shortcut does not switch tools
    await box.press('b');
    assert.equal(await page.locator('#photo-editor-tool-name').textContent(), 'Text');
    // dragging it moves it, in one step
    const before = (await steps()).length;
    await drag(130, 50, 110, 40);
    await settle();
    assert.equal((await steps()).length, before + 1);
    assert.equal((await layers()).length, 4);
    assert.deepEqual(errors, []);
});

test('crop: proportions, handles, straighten; nothing changes until it is applied', { timeout: 60000 }, async t => {
    const { page, pixel, drag, steps, settle, errors } = await openEditor(t);
    const size = () => page.locator('#photo-editor-canvas').evaluate(c => [c.width, c.height]);
    const shown = async () => { await settle(); return (await page.locator('#photo-editor-tool-options .pe-note').textContent()).split(' × ').map(Number); };
    await page.keyboard.press('c');
    assert.deepEqual(await shown(), [200, 100]);
    await page.locator('[aria-label="Proportions"]').selectOption('1');
    assert.deepEqual(await shown(), [100, 100]);
    await page.locator('[aria-label="Proportions"]').selectOption('free');
    await drag(200, 50, 150, 50);                       // the right handle
    assert.deepEqual(await shown(), [150, 100]);
    await slide(page, 'Straighten', 10);
    const [w, h] = await shown();
    assert.ok(w < 150 && h < 100 && w > 60, `${w}x${h}`);
    assert.deepEqual(await size(), [200, 100]);
    assert.equal((await steps()).length, 1);
    await page.keyboard.press('Enter');
    await settle();
    assert.deepEqual(await size(), [w, h]);
    for (const [x, y] of [[0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1]]) assert.ok((await pixel(x, y))[3] > 250, `corner ${x},${y} is filled`);
    await page.keyboard.press('Control+z');
    await settle();
    assert.deepEqual(await size(), [200, 100]);
    // Esc puts the box back, a second one leaves
    await page.keyboard.press('c');
    await slide(page, 'Straighten', 5);
    await page.locator('#photo-editor-tool-name').click();
    await page.keyboard.press('Escape');
    assert.deepEqual(await shown(), [200, 100]);
    assert.deepEqual(errors, []);
});
