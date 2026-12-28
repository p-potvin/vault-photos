'use strict';

/** Selections, clipboard and moving, driven with the mouse and keyboard in the real app (mock gateway, own profile). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { _electron } = require('playwright');
const AxeBuilder = require('@axe-core/playwright').default;

test('selections can be made, edited, cut, copied, pasted and moved', { timeout: 90000 }, async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-photos-select-'));
    const server = http.createServer((_req, res) => { res.writeHead(404); res.end(); });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const gateway = `http://127.0.0.1:${server.address().port}`;
    let app;
    t.after(async () => {
        // Not close(): it would wait on the unsaved-changes question
        const closed = app?.waitForEvent('close');
        await app?.evaluate(({ app: main }) => main.exit(0)).catch(() => {});
        await closed;
        server.closeAllConnections();
        server.close();
        await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });
    app = await _electron.launch({
        ...(process.env.VAULT_PHOTOS_PACKAGED
            ? { executablePath: process.env.VAULT_PHOTOS_PACKAGED }
            : { args: ['.'], cwd: path.join(__dirname, '..') }),
        env: { ...process.env, RAGGAE_URL: gateway, RAGGAE_READ_URL: gateway, VAULT_PHOTOS_TEST_USER_DATA: dir },
    });
    const page = await app.firstWindow();
    // The window opens on a real desktop: someone moving the mouse there must not join the drags below
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(true));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForLoadState('load');
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));

    // A 200x100 picture: red on the left half, blue on the right
    await page.evaluate(() => {
        const c = document.createElement('canvas');
        c.width = 200; c.height = 100;
        const g = c.getContext('2d');
        g.fillStyle = '#ff0000'; g.fillRect(0, 0, 100, 100);
        g.fillStyle = '#0000ff'; g.fillRect(100, 0, 100, 100);
        window.sanitizePath = () => c.toDataURL();
        window.photoBoxes = async () => [];
        window.openPhotoEditor({ path: 'halves.png', name: 'halves.png' });
    });
    await page.waitForFunction(() => document.getElementById('photo-editor-canvas').width === 200);

    const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const pixel = async (x, y) => {
        await settle();
        return page.locator('#photo-editor-canvas').evaluate((c, p) => [...c.getContext('2d').getImageData(p[0], p[1], 1, 1).data], [x, y]);
    };
    const at = async (x, y) => {
        const box = await page.locator('#photo-editor-canvas').boundingBox();
        return [box.x + (x / 200) * box.width, box.y + (y / 100) * box.height];
    };
    const drag = async (x0, y0, x1, y1, keys = []) => {
        await page.mouse.move(...await at(x0, y0));
        for (const key of keys) await page.keyboard.down(key);
        await page.mouse.down();
        await page.mouse.move(...await at((x0 + x1) / 2, (y0 + y1) / 2));
        await page.mouse.move(...await at(x1, y1));
        await page.mouse.up();
        for (const key of keys) await page.keyboard.up(key);
    };
    const texts = async selector => { await settle(); return page.locator(selector).allTextContents(); };
    const steps = () => texts('#photo-editor-history button');
    const layers = () => texts('#photo-editor-layers .editor-layer__name');
    const menu = async (button, command) => {
        await page.click(button);
        await page.click(`.pe-menu [data-command="${command}"]`);
    };
    const RED = [255, 0, 0, 255], BLUE = [0, 0, 255, 255], NOTHING = [0, 0, 0, 0];

    // A selection alone is an undo step, but nothing to save
    await page.keyboard.press('m');
    await drag(20, 20, 60, 60);
    assert.deepEqual(await steps(), ['Open', 'Rectangle']);
    assert.equal(await page.locator('#photo-editor-dirty').isVisible(), false);

    // Cut, then paste in place: the picture is whole again, on two layers
    await page.keyboard.press('Control+x');
    assert.deepEqual(await pixel(40, 40), NOTHING);
    assert.deepEqual(await pixel(10, 10), RED);
    assert.equal(await page.locator('#photo-editor-dirty').isVisible(), true);
    await page.keyboard.press('Control+Shift+V');
    await page.waitForFunction(() => document.querySelectorAll('#photo-editor-layers .editor-layer').length === 2);
    assert.deepEqual(await pixel(40, 40), RED);
    assert.deepEqual(await layers(), ['Pasted', 'Photo']);
    assert.equal(await page.locator('#photo-editor-layer-size').textContent(), '40×40');

    // The pasted layer moves with the mouse and the arrows; undo brings back every step, the selection too
    await drag(40, 40, 140, 40);
    await settle();
    assert.deepEqual(await pixel(140, 40), RED);
    assert.deepEqual(await pixel(40, 40), NOTHING);
    await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Shift+ArrowDown');
    await settle();
    assert.deepEqual(await pixel(140, 25), BLUE);
    assert.deepEqual(await pixel(140, 75), RED);
    assert.equal((await steps()).filter(step => step === 'Move layer').length, 2, 'a run of arrow presses is one step');
    for (let i = 0; i < 4; i++) await page.keyboard.press('Control+z');
    assert.deepEqual(await layers(), ['Photo']);
    assert.deepEqual(await pixel(40, 40), RED);
    assert.equal(await page.locator('#photo-editor-dirty').isVisible(), false, 'back at the selection step');

    // The selection came back with undo: selected pixels move as a piece, twice, without harming what is under them
    await page.keyboard.press('v');
    await drag(40, 40, 140, 40);
    await drag(140, 40, 140, 70);
    assert.deepEqual(await pixel(40, 40), NOTHING);
    assert.deepEqual(await pixel(140, 25), BLUE, 'the first stop is as it was');
    assert.deepEqual(await pixel(140, 70), RED);
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');

    // Layer via copy, and shift / alt while selecting
    await page.keyboard.press('Control+j');
    assert.deepEqual(await layers(), ['Photo copy', 'Photo']);
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+d');
    await page.keyboard.press('m');
    if (await page.locator('[aria-label="Selection mode"]').inputValue() !== 'rect') await page.keyboard.press('m');
    await drag(110, 10, 130, 30);
    await drag(150, 10, 170, 30, ['Shift']);
    await drag(150, 10, 160, 30, ['Alt']);
    await page.keyboard.press('Delete');
    assert.deepEqual(await pixel(120, 20), NOTHING, 'first area');
    assert.deepEqual(await pixel(140, 20), BLUE, 'between them');
    assert.deepEqual(await pixel(155, 20), BLUE, 'taken away with Alt');
    assert.deepEqual(await pixel(165, 20), NOTHING, 'added with Shift');
    await page.keyboard.press('Control+z');

    // The menus: feather with a number, inverse, select all, quick mask
    await page.keyboard.press('Control+d');
    await drag(20, 20, 80, 80);
    await menu('#pe-menu-select', 'feather');
    await page.locator('dialog[open] input[type="number"]').fill('6');
    await page.locator('dialog[open] button[type="submit"]').click();
    await page.waitForFunction(() => document.querySelector('#photo-editor-history [aria-current="step"]').textContent === 'Feather');
    await page.keyboard.press('Delete');
    assert.equal((await pixel(50, 50))[3], 0);
    const edge = (await pixel(20, 50))[3];
    assert.ok(edge > 90 && edge < 165, `half erased on the outline: ${edge}`);
    await page.keyboard.press('Control+z');
    await menu('#pe-menu-select', 'sharpen-edge');
    await page.keyboard.press('Control+Shift+I');
    await page.keyboard.press('Delete');
    assert.deepEqual(await pixel(50, 50), RED);
    assert.deepEqual(await pixel(150, 50), NOTHING);
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+d');

    await page.keyboard.press('q');
    await drag(20, 50, 80, 50);         // a red stroke masks this part
    await page.keyboard.press('q');
    await page.keyboard.press('Delete');
    assert.deepEqual(await pixel(50, 50), RED, 'masked, so kept');
    assert.deepEqual(await pixel(150, 80), NOTHING);
    await page.keyboard.press('Control+z');

    // Esc during a drag puts everything back; a click drops the selection
    await page.keyboard.press('Control+d');
    await page.keyboard.press('v');
    const before = await steps();
    await page.mouse.move(...await at(50, 50));
    await page.mouse.down();
    await page.mouse.move(...await at(90, 60));
    await settle();
    await page.keyboard.press('Escape');
    await page.mouse.up();
    assert.deepEqual(await pixel(5, 5), RED);
    assert.deepEqual((await steps()).length <= before.length, true);

    // Saving while Compare shows the original still saves the edited picture
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Alt+Backspace');
    const filled = await pixel(150, 50);
    assert.notDeepEqual(filled, BLUE);
    await page.click('#pe-act-compare');
    assert.deepEqual(await pixel(150, 50), BLUE, 'Compare shows the original');
    await app.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler('file:save');
        ipcMain.handle('file:save', (_event, data) => { globalThis.savedPicture = data.dataUrl; return { success: true, outputPath: 'x' }; });
    });
    await page.click('#photo-editor-save');
    await page.waitForFunction(() => document.getElementById('photo-editor-dirty').hidden);
    const saved = await app.evaluate(() => globalThis.savedPicture);
    assert.deepEqual(await page.evaluate(async src => {
        const image = new Image(); image.src = src; await image.decode();
        const c = document.createElement('canvas'); c.width = 200; c.height = 100;
        c.getContext('2d').drawImage(image, 0, 0);
        return [...c.getContext('2d').getImageData(150, 50, 1, 1).data];
    }, saved), filled);
    await page.click('#pe-act-compare');

    // The overlay stays the size of the viewport at any zoom
    await page.locator('#photo-editor-zoom').evaluate(input => { input.value = 30; input.dispatchEvent(new Event('input')); });
    assert.equal(await page.locator('#photo-editor-overlay').evaluate(o => o.width <= Math.ceil(o.parentElement.clientWidth * devicePixelRatio)), true);

    // Menus: keyboard and accessibility, in both languages
    for (const language of ['en', 'qc']) {
        await page.evaluate(value => window.setLanguage(value), language);
        for (const button of ['#pe-menu-edit', '#pe-menu-select']) {
            await page.click(button);
            await page.keyboard.press('ArrowDown');
            const report = await new AxeBuilder({ page }).setLegacyMode().withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
            assert.deepEqual(report.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) })), []);
            if (process.env.VAULT_PHOTOS_SCREENSHOT_DIR) {
                await page.screenshot({ path: path.join(process.env.VAULT_PHOTOS_SCREENSHOT_DIR, `editor-${button.slice(9)}-${language}.png`) });
            }
            await page.keyboard.press('Escape');
            assert.equal(await page.locator('.pe-menu').count(), 0);
            assert.equal(await page.locator(button).evaluate(b => b === document.activeElement), true);
        }
    }
    assert.deepEqual(errors, []);
});
