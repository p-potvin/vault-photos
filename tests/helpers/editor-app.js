'use strict';

/** The photo editor in the real app, with a mock gateway and a profile of its own, driven by mouse and keyboard. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { _electron } = require('playwright');

/** Opens a 200x100 picture, red on the left half and blue on the right. */
async function openEditor(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-photos-editor-'));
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
            : { args: ['.'], cwd: path.join(__dirname, '..', '..') }),
        env: { ...process.env, RAGGAE_URL: gateway, RAGGAE_READ_URL: gateway, VAULT_PHOTOS_TEST_USER_DATA: dir },
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(8000);
    // Someone moving the mouse on this desktop must not join the drags of a test
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(true));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForLoadState('load');
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));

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
    /** Where a point of the picture is on the page. */
    const at = async (x, y) => {
        const box = await page.locator('#photo-editor-canvas').boundingBox();
        return [box.x + (x / 200) * box.width, box.y + (y / 100) * box.height];
    };
    const holding = async (keys, action) => {
        for (const key of keys) await page.keyboard.down(key);
        await action();
        for (const key of keys) await page.keyboard.up(key);
    };
    const drag = async (x0, y0, x1, y1, keys = []) => {
        await page.mouse.move(...await at(x0, y0));
        await holding(keys, async () => {
            await page.mouse.down();
            await page.mouse.move(...await at((x0 + x1) / 2, (y0 + y1) / 2));
            await page.mouse.move(...await at(x1, y1));
            await page.mouse.up();
        });
    };
    const click = async (x, y, keys = []) => holding(keys, async () => page.mouse.click(...await at(x, y)));
    const texts = async selector => { await settle(); return page.locator(selector).allTextContents(); };
    const menu = async (button, command) => {
        await page.click(button);
        await page.click(`.pe-menu [data-command="${command}"]`);
    };
    /** Dialogs and the AI service answer later: wait until the history says it happened. */
    const waitForStep = label => page.waitForFunction(
        name => document.querySelector('#photo-editor-history [aria-current]')?.textContent === name, label);
    return {
        app, page, errors, settle, pixel, at, drag, click, texts, menu, waitForStep,
        steps: () => texts('#photo-editor-history button'),
        layers: () => texts('#photo-editor-layers .editor-layer__name'),
    };
}

module.exports = { openEditor };
