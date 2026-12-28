'use strict';

/** Free Transform, Select and Mask, Color Range, saved selections, object selection and the pen, in the real app. */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const AxeBuilder = require('@axe-core/playwright').default;
const { openEditor } = require('./helpers/editor-app');

const RED = [255, 0, 0, 255], BLUE = [0, 0, 255, 255], NOTHING = [0, 0, 0, 0];

// Each test has an app of its own, so they can run side by side
describe('editor modes', { concurrency: 3 }, () => {
    test('layers, selected pixels and selections can be transformed', { timeout: 90000 }, async t => {
        const { page, errors, pixel, drag, steps, layers, menu, click, texts } = await openEditor(t);
        const size = async () => (await texts('#photo-editor-layer-size'))[0];
        const title = () => page.locator('#photo-editor-tool-name').textContent();
        const field = name => page.locator(`#photo-editor-tool-options [aria-label="${name}"]`);

        // Selected pixels, by a corner: Shift frees the proportions; Esc puts everything back
        await page.keyboard.press('m');
        await drag(20, 20, 60, 60);
        await page.keyboard.press('Control+t');
        assert.equal(await title(), 'Free transform');
        await drag(60, 60, 140, 80, ['Shift']);
        assert.deepEqual([await field('Width (%)').inputValue(), await field('Height (%)').inputValue()], ['300', '150']);
        assert.deepEqual(await pixel(130, 70), RED);
        assert.deepEqual(await pixel(150, 70), BLUE);
        await page.keyboard.press('Escape');
        assert.deepEqual(await pixel(130, 70), BLUE);
        assert.deepEqual(await steps(), ['Open', 'Rectangle']);
        assert.equal(await title(), 'Select');

        // Moved and applied: one step, and the selection went along (Delete empties the new place)
        await page.keyboard.press('Control+t');
        await drag(40, 40, 140, 40);
        await page.keyboard.press('Shift+ArrowDown');
        await page.keyboard.press('Enter');
        assert.deepEqual(await steps(), ['Open', 'Rectangle', 'Free transform']);
        assert.deepEqual(await pixel(40, 40), NOTHING);
        assert.deepEqual(await pixel(140, 65), RED);
        await page.keyboard.press('Delete');
        assert.deepEqual(await pixel(140, 65), NOTHING);
        assert.deepEqual(await pixel(140, 25), BLUE);
        for (let i = 0; i < 2; i++) await page.keyboard.press('Control+z');
        assert.deepEqual(await pixel(40, 40), RED);

        // Numbers, a turn, and a click elsewhere in the editor, which applies
        await page.keyboard.press('Control+j');
        await page.keyboard.press('Control+t');
        await field('Width (%)').fill('200');
        await field('Width (%)').press('Enter');
        await page.keyboard.press('Enter');
        assert.equal(await size(), '80×40');
        await page.keyboard.press('Control+t');
        await page.getByRole('button', { name: 'Rotate right' }).click();
        await page.click('#pe-layer-dup');
        assert.deepEqual((await steps()).slice(-3), ['Free transform', 'Free transform', 'Duplicate layer']);
        assert.equal(await size(), '40×80');
        assert.equal((await layers()).length, 3);

        // Nothing changed: no step. Undo during a transform cancels it.
        const before = (await steps()).length;
        await page.keyboard.press('Control+t');
        await page.keyboard.press('Enter');
        assert.equal((await steps()).length, before);
        await page.keyboard.press('Control+t');
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('Control+z');
        assert.equal(await title(), 'Select');
        assert.equal((await steps()).length, before);

        // What goes over the edge is kept, also by a transform that ends where it began
        await page.keyboard.press('Control+t');
        for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowDown');
        await page.keyboard.press('Enter');
        assert.equal(await size(), '40×80');
        await page.keyboard.press('Control+t');
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('ArrowLeft');
        await page.keyboard.press('Enter');
        assert.equal(await size(), '40×80');
        assert.equal((await steps()).length, before + 1);
        await page.keyboard.press('Control+z');

        // Transform selection changes the outline only
        for (let i = 0; i < 4; i++) await page.keyboard.press('Control+z');
        assert.deepEqual(await layers(), ['Photo']);
        await menu('#pe-menu-select', 'transform-selection');
        await drag(60, 60, 80, 80);
        await page.keyboard.press('Enter');
        assert.deepEqual(await steps(), ['Open', 'Rectangle', 'Transform selection']);
        assert.equal(await page.locator('#photo-editor-dirty').isVisible(), false);
        await page.keyboard.press('Delete');
        assert.deepEqual([await pixel(75, 75), await pixel(85, 85)], [NOTHING, RED]);

        // The Hand tool must not pan while a transform has the canvas
        await page.keyboard.press('Control+d');
        await page.keyboard.press('h');
        await page.keyboard.press('Control+t');
        await drag(150, 50, 170, 50);
        await page.keyboard.press('Enter');
        assert.deepEqual(await pixel(10, 50), NOTHING);
        await click(10, 10);
        assert.deepEqual(errors, []);
    });

    test('edges are refined, colors and objects selected, and selections saved', { timeout: 90000 }, async t => {
        const { app, page, errors, pixel, drag, click, steps, layers, menu, texts, settle, waitForStep } = await openEditor(t);
        const slide = (name, value) => page.locator(`#photo-editor-tool-options [aria-label="${name}"]`).evaluate((input, v) => {
            input.value = v;
            input.dispatchEvent(new Event('input', { bubbles: true }));
        }, String(value));
        const choose = (name, value) => page.locator(`#photo-editor-tool-options [aria-label="${name}"]`).selectOption(value);
        const overlay = () => page.locator('#photo-editor-overlay').evaluate(c => c.toDataURL());

        // A rough selection of the red half: the edge radius finds the real edge
        await page.keyboard.press('m');
        await drag(-10, -10, 106, 110);
        await page.keyboard.press('Control+Alt+r');
        const plain = await overlay();
        await slide('Edge radius', 12);
        await settle();
        assert.notEqual(await overlay(), plain, 'the preview follows the slider');
        await choose('View', 'mask');
        await settle();
        await choose('Output to', 'layer');
        await page.keyboard.press('Enter');
        assert.deepEqual(await layers(), ['Photo copy', 'Photo']);
        assert.equal((await steps()).at(-1), 'Select and Mask');
        await page.click('#photo-editor-layers li:nth-child(2)');
        await page.click('#pe-layer-del');
        assert.deepEqual([await pixel(97, 50), await pixel(103, 50)], [RED, NOTHING]);
        for (let i = 0; i < 2; i++) await page.keyboard.press('Control+z');

        // Color range: a click picks a color, Esc leaves without a step
        await page.keyboard.press('Control+d');
        await menu('#pe-menu-select', 'color-range');
        await click(150, 50);
        await page.keyboard.press('Escape');
        assert.equal((await steps()).at(-1), 'Deselect');
        await menu('#pe-menu-select', 'color-range');
        await click(150, 50);
        await page.keyboard.press('Enter');
        assert.equal((await steps()).at(-1), 'Color range');

        // Save it, drop it, load it: from the list, then out of another selection
        await menu('#pe-menu-select', 'save-selection');
        await page.locator('dialog[open] input').fill('Blue side');
        await page.keyboard.press('Enter');
        await waitForStep('Save selection');
        assert.deepEqual(await texts('#photo-editor-saved-list span'), ['Blue side']);
        await page.keyboard.press('Control+d');
        await page.click('.editor-saved__load');
        await page.keyboard.press('Delete');
        assert.deepEqual([await pixel(150, 50), await pixel(50, 50)], [NOTHING, RED]);
        await page.keyboard.press('Control+z');
        await page.keyboard.press('Control+a');
        await menu('#pe-menu-select', 'load-selection');
        await page.locator('dialog[open] select').nth(1).selectOption('subtract');
        await page.getByRole('button', { name: 'Confirm' }).click();
        await waitForStep('Load selection');
        await page.keyboard.press('Delete');
        assert.deepEqual([await pixel(150, 50), await pixel(50, 50)], [BLUE, NOTHING]);
        await page.keyboard.press('Control+z');

        // Object selection, with the Vision service played by the test
        const calls = await app.evaluateHandle(({ ipcMain, nativeImage }) => {
            const seen = [];
            ipcMain.removeHandler('ai:run');
            ipcMain.handle('ai:run', (_event, { op, inputs }) => {
                seen.push({ op, points: inputs.points, box: inputs.box, image: inputs.imageDataUrl });
                if (op === 'detect.objects') return { ok: true, engine: 'vision', detections: [
                        { label: 'dog', confidence: 0.9, bbox: [20, 20, 60, 60], polygons: [[[20, 20], [60, 20], [60, 60], [20, 60]]] },
                        { label: 'cat', confidence: 0.8, bbox: [170, 70, 190, 90] },
                    ] };
                const [x0, y0, x1, y1] = inputs.box || [120, 30, 160, 70];
                const bitmap = Buffer.alloc(200 * 100 * 4, 255);
                for (let y = 0; y < 100; y++) {
                    for (let x = 0; x < 200; x++) if (x < x0 || x >= x1 || y < y0 || y >= y1) bitmap.fill(0, (y * 200 + x) * 4, (y * 200 + x) * 4 + 3);
                }
                return { ok: true, engine: 'vision', maskDataUrl: nativeImage.createFromBitmap(bitmap, { width: 200, height: 100 }).toDataURL() };
            });
            return seen;
        });
        await page.keyboard.press('Control+d');
        await choose('Selection mode', 'object');
        await click(140, 50);
        await waitForStep('Object selection');
        await page.getByRole('button', { name: 'Find objects' }).click();
        await page.getByRole('button', { name: 'dog', exact: true }).click({ modifiers: ['Shift'] });
        await page.getByRole('button', { name: 'cat', exact: true }).click({ modifiers: ['Shift'] });
        await page.waitForFunction(() => !document.querySelector('.editor-viewport.is-working'));
        assert.equal((await steps()).filter(step => step === 'Object selection').length, 3);
        await page.keyboard.press('Delete');
        assert.deepEqual([await pixel(140, 50), await pixel(40, 40), await pixel(180, 80), await pixel(80, 50)], [NOTHING, NOTHING, NOTHING, RED]);
        const seen = await calls.jsonValue();
        assert.deepEqual(seen.map(call => call.op), ['segment.points', 'detect.objects', 'segment.box']);
        assert.deepEqual(seen[0].points[0].map(Math.round), [140, 50]);
        assert.ok(seen.every(call => call.image === seen[0].image), 'the same picture is sent every time');
        assert.deepEqual(errors, []);
    });

    test('the pen draws, edits, strokes and selects paths', { timeout: 90000 }, async t => {
        const { page, errors, pixel, drag, click, steps, menu, texts, waitForStep } = await openEditor(t);

        // Four corners and a click on the first one
        await page.keyboard.press('p');
        for (const [x, y] of [[20, 20], [60, 20], [60, 60], [20, 60], [20, 20]]) await click(x, y);
        assert.deepEqual(await steps(), ['Open', 'Pen', 'Pen', 'Pen', 'Pen', 'Close path']);
        assert.deepEqual(await texts('#photo-editor-saved-list span'), ['Path 1']);

        // Move an anchor with Ctrl, add one on a side and take it away again
        await drag(60, 60, 80, 60, ['Control']);
        await click(40, 20);
        assert.equal((await steps()).at(-1), 'Add anchor');
        await click(40, 20);
        assert.equal((await steps()).at(-1), 'Delete anchor');

        await page.keyboard.press('Control+Enter');
        assert.equal((await steps()).at(-1), 'Selection from path');
        await page.keyboard.press('Control+x');
        assert.deepEqual([await pixel(70, 55), await pixel(75, 30)], [NOTHING, RED]);
        await page.keyboard.press('Control+z');

        // From a selection, on another path; then a stroke along it, only inside a selection
        await page.keyboard.press('m');
        await drag(120, 20, 180, 80);
        await menu('#pe-menu-select', 'selection-to-path');
        await page.keyboard.press('Enter');
        await waitForStep('Path from selection');
        assert.equal(await page.locator('#photo-editor-tool-name').textContent(), 'Pen');
        await menu('#pe-menu-edit', 'stroke-path');
        await page.locator('dialog[open] input[type="number"]').fill('6');
        await page.locator('dialog[open] input[type="color"]').fill('#00ff00');
        await page.locator('dialog[open] input[type="number"]').press('Enter');
        await waitForStep('Stroke path');
        assert.deepEqual([await pixel(121, 50), await pixel(118, 50), await pixel(125, 50)], [[0, 255, 0, 255], [0, 255, 0, 255], BLUE]);

        // A drag makes a curve; Esc ends the line, a second Esc leaves the pen; undo takes the anchors back
        await page.getByRole('button', { name: 'New path' }).click();
        await drag(30, 80, 50, 70);
        await click(90, 80);
        assert.deepEqual(await texts('#photo-editor-saved-list span'), ['Path 1', 'Path 2', 'Path 3']);
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('#photo-editor-tool-name').textContent(), 'Pen');
        await page.keyboard.press('Control+z');
        await page.keyboard.press('Control+z');
        assert.deepEqual(await texts('#photo-editor-saved-list span'), ['Path 1', 'Path 2']);
        await page.click('[aria-label="Delete Path 1"]');
        assert.deepEqual(await texts('#photo-editor-saved-list span'), ['Path 2']);
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('#photo-editor-tool-name').textContent(), 'Hand');
        assert.deepEqual(errors, []);
    });

    test('a project saved from the app opens again with its masks, selections and paths', { timeout: 90000 }, async t => {
        const { app, page, errors, pixel, drag, click, menu, layers, texts, waitForStep } = await openEditor(t);
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-photos-project-'));
        t.after(() => fs.promises.rm(dir, { recursive: true, force: true }));
        const file = path.join(dir, 'work.vpdoc');
        await app.evaluate(({ dialog }, filePath) => {
            dialog.showSaveDialog = async () => ({ canceled: false, filePath });
            dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
        }, file);
        await page.keyboard.press('m');
        await drag(20, 20, 60, 60);
        await menu('#pe-menu-select', 'save-selection');
        await page.keyboard.press('Enter');
        await waitForStep('Save selection');
        await menu('#pe-menu-select', 'to-mask');
        await page.keyboard.press('p');
        for (const [x, y] of [[110, 20], [180, 20], [180, 80], [110, 20]]) await click(x, y);
        assert.deepEqual([await pixel(40, 40), await pixel(80, 40)], [RED, NOTHING]);

        await page.click('#pe-act-save-proj');
        await page.waitForFunction(() => document.getElementById('photo-editor-dirty').hidden);
        await page.click('#pe-act-open');
        await waitForStep('Open');
        assert.deepEqual([await pixel(40, 40), await pixel(80, 40)], [RED, NOTHING]);
        assert.deepEqual(await layers(), ['Photo']);
        assert.deepEqual(await texts('#photo-editor-saved-list span'), ['Selection 1', 'Path 1']);
        await page.keyboard.press('Control+Enter');
        await waitForStep('Selection from path');
        assert.deepEqual(errors, []);
    });

    test('the new panels are accessible and translated', { timeout: 90000 }, async t => {
        const { page, errors, drag, menu, waitForStep } = await openEditor(t);
        await page.keyboard.press('m');
        await drag(20, 20, 60, 60);
        await menu('#pe-menu-select', 'save-selection');
        await page.keyboard.press('Enter');
        await waitForStep('Save selection');
        const panels = {
            transform: () => page.keyboard.press('Control+t'),
            refine: () => page.keyboard.press('Control+Alt+r'),
            color: () => menu('#pe-menu-select', 'color-range'),
            object: () => page.locator('[data-tool="select"]').click().then(() => page.locator('#photo-editor-tool-options select').first().selectOption('object')),
            pen: () => page.keyboard.press('p'),
        };
        const words = {};
        for (const language of ['en', 'qc']) {
            await page.evaluate(value => window.setLanguage(value), language);
            words[language] = new Set();
            for (const [name, open] of Object.entries(panels)) {
                await open();
                const report = await new AxeBuilder({ page }).setLegacyMode().withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
                assert.deepEqual(report.violations.map(v => ({ name, id: v.id, nodes: v.nodes.map(n => n.target) })), []);
                const found = await page.evaluate(() => ['#photo-editor-tool-name', '#photo-editor-tool-hint', '#photo-editor-tool-options', '#photo-editor-saved']
                    .flatMap(selector => [...document.querySelectorAll(`${selector}, ${selector} *`)])
                    .flatMap(node => [...[...node.childNodes].filter(child => child.nodeType === 3).map(child => child.data), node.title, node.getAttribute('aria-label')])
                    .filter(text => /[a-z]{2}/i.test(text || '')));
                for (const text of found) words[language].add(text.trim());
                if (process.env.VAULT_PHOTOS_SCREENSHOT_DIR) {
                    await page.screenshot({ path: path.join(process.env.VAULT_PHOTOS_SCREENSHOT_DIR, `editor-mode-${name}-${language}.png`) });
                }
                if (await page.locator('#photo-editor-tool-options').getByRole('button', { name: language === 'en' ? 'Cancel' : 'Annuler', exact: true }).isVisible()) await page.keyboard.press('Escape');
            }
        }
        const same = [...words.en].filter(text => words.qc.has(text));
        assert.deepEqual(same.sort(), ['0 px', 'Angle (°)', 'Ctrl+Enter', 'Ellipse', 'Lasso', 'Rectangle', 'Selection 1']);
        assert.deepEqual(errors, []);
    });
});
