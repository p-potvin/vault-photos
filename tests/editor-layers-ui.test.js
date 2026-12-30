'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openEditor } = require('./helpers/editor-app');

const near = (actual, expected, slack = 6) => assert.ok(expected.every((v, i) => Math.abs(actual[i] - v) <= slack), `${actual} is not ${expected}`);

test('the layers panel', async t => {
    const editor = await openEditor(t);
    const { page, errors, settle, pixel, drag, texts, waitForStep, steps, layers } = editor;
    const menu = async (button, command) => { await editor.menu(button, command); await settle(); };
    const names = '#photo-editor-layers .editor-layer__name';
    const row = name => page.locator('#photo-editor-layers .editor-layer', { has: page.locator('.editor-layer__name', { hasText: name }) });
    const rename = async (name, to) => {
        await row(name).locator('.editor-layer__name').dblclick();
        await page.locator('.editor-layer__rename').fill(to);
        await page.keyboard.press('Enter');
        await settle();
    };
    const key = async keys => { await page.keyboard.press(keys); await settle(); };
    const dragRow = async (from, to, part) => {
        const a = await row(from).boundingBox(), b = await row(to).boundingBox();
        await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
        await page.mouse.down();
        await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 3 });
        await page.mouse.move(b.x + b.width / 2, b.y + b.height * part);
        await page.mouse.up();
        await settle();
    };
    /** A green square on a layer of its own, from (x, y) on. */
    const square = async (name, x, y) => {
        await key('Control+Shift+N');
        await page.keyboard.press('m');
        await drag(x, y, x + 40, y + 40);
        await key('Alt+Backspace');
        await key('Control+d');
        await rename(await page.locator('#photo-editor-layers .is-active .editor-layer__name').textContent(), name);
    };

    await page.evaluate(() => { document.querySelector('#photo-editor-layers .editor-layer').focus(); });
    await key('F2');
    await page.locator('.editor-layer__rename').fill('Photo');
    await page.keyboard.press('Enter');
    await square('One', 10, 10);
    await square('Two', 60, 40);
    assert.deepEqual(await layers(), ['Two', 'One', 'Photo']);

    await t.test('groups fold, take layers in by dragging, and move as one', async () => {
        await key('Control+g');
        assert.deepEqual(await layers(), ['Group', 'Two', 'One', 'Photo']);
        await rename('Group', 'Pair');
        await dragRow('One', 'Pair', 0.5);
        assert.deepEqual(await layers(), ['Pair', 'One', 'Two', 'Photo']);
        assert.equal((await steps()).at(-1), 'Reorder layers');
        await row('Pair').locator('.pe-layer-fold').click();
        assert.deepEqual(await layers(), ['Pair', 'Photo']);
        await row('Pair').locator('.pe-layer-fold').click();
        const before = await pixel(15, 15);
        await row('Pair').click();
        await page.keyboard.press('v');
        await drag(120, 20, 130, 20);
        near(await pixel(55, 15), before);
        near(await pixel(15, 15), [255, 0, 0, 255]);
        await key('Control+z');
        await key('Control+Shift+G');
        assert.deepEqual(await layers(), ['One', 'Two', 'Photo']);
    });

    await t.test('order, clipping, lock and masks', async () => {
        await row('One').click();
        await key('Control+[');
        assert.deepEqual(await layers(), ['Two', 'One', 'Photo']);
        await row('Two').click();
        await key('Control+Alt+g');
        near(await pixel(95, 75), [255, 0, 0, 255]); // outside "One", so not shown
        await key('Control+Alt+g');
        await menu('#pe-menu-layer', 'layer-lock');
        assert.equal(await row('Two').locator('[aria-label="Locked"]').count(), 1);
        await menu('#pe-menu-layer', 'layer-lock');
        const shown = await pixel(95, 75);
        await menu('#pe-menu-layer', 'mask-add');
        await menu('#pe-menu-layer', 'mask-invert');
        near(await pixel(95, 75), [255, 0, 0, 255]);
        await menu('#pe-menu-layer', 'mask-enabled');
        near(await pixel(95, 75), shown);
        await menu('#pe-menu-layer', 'mask-delete');
        assert.equal(await row('Two').locator('.pe-layer-mask-badge').count(), 0);
    });

    await t.test('a layer style is one undo step and can be changed again', async () => {
        await row('Two').click({ button: 'right' });
        await page.click('.pe-menu [data-command="layer-style"]');
        await page.getByLabel('Outline', { exact: true }).check();
        await settle();
        near(await pixel(58, 60), [255, 255, 255, 255], 12);
        await page.keyboard.press('Enter');
        await waitForStep('Layer style');
        assert.equal((await steps()).filter(step => step === 'Layer style').length, 1);
        assert.equal(await row('Two').getByRole('button', { name: 'Layer style' }).count(), 1);

        const count = (await steps()).length;
        await row('Two').getByRole('button', { name: 'Layer style' }).click();
        await page.getByLabel('Outline', { exact: true }).uncheck();
        await page.keyboard.press('Escape');
        near(await pixel(58, 60), [255, 255, 255, 255], 12);
        assert.equal((await steps()).length, count);
        await key('Control+z');
        near(await pixel(58, 60), [255, 0, 0, 255]);
        await key('Control+Shift+z');
    });

    await t.test('merging keeps the picture', async () => {
        const look = async () => [await pixel(58, 60), await pixel(80, 60), await pixel(15, 15), await pixel(150, 50)];
        const before = await look();
        await key('Control+e');
        assert.deepEqual(await layers(), ['One', 'Photo']);
        (await look()).forEach((p, i) => near(p, before[i]));
        await key('Control+Shift+E');
        assert.equal((await texts(names)).length, 1);
        (await look()).forEach((p, i) => near(p, before[i]));
    });

    assert.deepEqual(errors, []);
});
