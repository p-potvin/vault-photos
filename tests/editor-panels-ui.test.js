'use strict';

/** The editor's tool rail and options column: names, when the column shows, and our own tooltips. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { openEditor } = require('./helpers/editor-app');

test('the options column shows only for a tool that has options, also with the layers hidden', { timeout: 60000 }, async t => {
    const { page, settle, at, errors } = await openEditor(t);
    const column = page.locator('#photo-editor-panel');
    const middle = async () => { await settle(); return (await at(100, 50)).map(Math.round); };

    assert.equal(await column.isVisible(), false, 'Hand has no options');
    for (const tool of await page.locator('.photo-tool[data-tool]').evaluateAll(all => all.map(b => b.dataset.tool)
        .filter(name => !['fit-screen', 'rotate', 'flip', 'ai-upscale', 'ai-denoise', 'ai-edge'].includes(name)))) {
        await page.click(`[data-tool="${tool}"]`);
        const options = !['move', 'move-layer'].includes(tool);
        assert.equal(await column.isVisible(), options, tool);
        if (options) assert.equal(await page.locator('#photo-editor-tool-name').textContent(), await page.locator(`[data-tool="${tool}"]`).getAttribute('aria-label'));
        assert.equal(await column.evaluate(c => c.scrollWidth <= c.clientWidth), true, `${tool}: nothing sticks out`);
    }

    // Effects: one column, each group under the one before it
    await page.click('[data-tool="effects"]');
    const groups = await page.locator('#photo-editor-effects > *').evaluateAll(all => all.map(g => g.getBoundingClientRect()).map(r => [r.left, r.top]));
    for (let i = 1; i < groups.length; i++) assert.ok(groups[i][0] === groups[0][0] && groups[i][1] > groups[i - 1][1], `group ${i} is below`);

    // the button hides layers and history only
    await page.click('#photo-editor-panels');
    assert.equal(await page.locator('#photo-editor-side').isVisible(), false);
    assert.equal(await column.isVisible(), true, 'still there for Effects');
    await page.click('[data-tool="move"]');
    assert.equal(await column.isVisible(), false);

    // zoomed in, the photo keeps its place when the column comes and goes
    await page.locator('#photo-editor-zoom').evaluate(z => { z.value = '3'; z.dispatchEvent(new Event('input')); });
    const before = await middle();
    await page.click('[data-tool="draw"]');
    const after = await middle();
    assert.ok(Math.abs(after[0] - before[0]) <= 1, `${before} -> ${after}`);
    await page.keyboard.press('Control+t');            // a mode brings its own options
    assert.equal(await column.isVisible(), true);
    assert.deepEqual(errors, []);
});

test('tooltips are ours: name and key beside the rail, the title is given back afterwards', { timeout: 60000 }, async t => {
    const { page } = await openEditor(t);
    const hand = page.locator('[data-tool="move"]');
    await hand.hover();
    await page.waitForSelector('.vp-tip:popover-open');
    assert.equal(await page.locator('.vp-tip').evaluate(tip => `${tip.firstChild.data}|${tip.querySelector('kbd').textContent}`), 'Hand|H');
    assert.equal(await page.locator('[title]:hover').count(), 0, 'nothing for the system to draw');
    const [tip, button] = await Promise.all([page.locator('.vp-tip').boundingBox(), hand.boundingBox()]);
    assert.ok(tip.x >= button.x + button.width && Math.abs(tip.y + tip.height / 2 - button.y - button.height / 2) < 2);
    // a title that changes while it is shown is shown changed
    await page.locator('#photo-editor-panels').hover();
    await page.waitForFunction(() => document.querySelector('.vp-tip').textContent.startsWith('Hide layers'));
    await page.keyboard.press('Backslash');
    await page.waitForFunction(() => document.getElementById('photo-editor-panels').getAttribute('aria-label').startsWith('Show layers'));
    await page.mouse.move(600, 300);
    await page.waitForSelector('.vp-tip', { state: 'hidden' });
    assert.equal(await hand.getAttribute('title'), 'Hand (H)');
    assert.equal(await page.locator('#photo-editor-panels').getAttribute('title'), 'Show layers and history (\\)');
});
