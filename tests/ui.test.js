'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const zlib = require('node:zlib');
const { _electron } = require('playwright');
const AxeBuilder = require('@axe-core/playwright').default;

async function assertAccessible(page) {
    const report = await new AxeBuilder({ page }).setLegacyMode().withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    assert.deepEqual(report.violations.map(item => ({ id: item.id, nodes: item.nodes.map(node => node.target) })), []);
}

function fixturePng() {
    function chunk(type, payload) {
        const name = Buffer.from(type);
        const length = Buffer.alloc(4);
        length.writeUInt32BE(payload.length);
        let crc = 0xffffffff;
        for (const byte of Buffer.concat([name, payload])) {
            crc ^= byte;
            for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
        }
        const checksum = Buffer.alloc(4);
        checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
        return Buffer.concat([length, name, payload, checksum]);
    }
    const header = Buffer.alloc(13);
    header.writeUInt32BE(3, 0); header.writeUInt32BE(3, 4);
    header[8] = 8; header[9] = 6;
    const row = Buffer.from([0, 0, 0, 0, 255, 255, 30, 60, 255, 255, 255, 255, 255]);
    const center = Buffer.from([0, 20, 50, 80, 255, 180, 140, 80, 255, 0, 0, 0, 255]);
    return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
        chunk('IDAT', zlib.deflateSync(Buffer.concat([row, center, row]))), chunk('IEND', Buffer.alloc(0))]);
}

function launchOptions() {
    return process.env.VAULT_PHOTOS_PACKAGED
        ? { executablePath: process.env.VAULT_PHOTOS_PACKAGED }
        : { args: ['.'], cwd: path.join(__dirname, '..') };
}

test('library and people navigation run in the standalone Electron shell', { timeout: 60000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-photos-test-'));
    const id = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
    const image = path.join(dir, 'test.png');
    const unsupported = path.join(dir, 'unsupported.tiff');
    const png = fixturePng();
    fs.writeFileSync(image, png);
    fs.writeFileSync(unsupported, 'not a supported image');
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ photoRoots: [dir], photosSfw: false })); // NSFW: covers the People and Performers galleries
    const photo = { vw_id: id, path: image, taken: '2026-01-01T10:00:00', width: 3, height: 3 };
    const calls = [];
    let conversions = 0;
    let failRecognition = false;
    let photoDetailUnavailable = false;
    let recognitionBody;
    let sawSlow;
    const slowRequest = new Promise(resolve => { sawSlow = resolve; });
    const server = http.createServer((req, res) => {
        const url = new URL(req.url, 'http://localhost');
        calls.push(`${req.method} ${url.pathname}`);
        if (url.pathname === '/v1/img') {
            if (!url.searchParams.has('w') && url.searchParams.get('path') === unsupported) conversions++;
            res.writeHead(200, { 'content-type': 'image/png' }); res.end(png); return;
        }
        let body;
        if (url.pathname === '/v1/photos/library') body = { items: [photo, { ...photo, path: unsupported }], next: null };
        else if (url.pathname === '/v1/identities') {
            body = { items: [{ id: 1, name: url.searchParams.get('gallery') === 'gallery' ? 'Other person' : 'Test person', sample_count: 1 }], count: 1 };
            if (url.searchParams.get('q') === 'slow') {
                sawSlow();
                setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); }, 700);
                return;
            }
        }
        else if (url.pathname === '/v1/photos/person/amd/1') body = { items: [{ ...photo, bbox: '[0,0,1,1]', crop_id: 1 }], total: 1 };
        else if (url.pathname === `/v1/photos/${id}`) {
            if (photoDetailUnavailable) { res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ detail: 'date not indexed' })); return; }
            body = { ...photo, people: [{ gallery: 'F:\\amd', identity_id: 1, crop_id: 1, name: 'Test person', bbox: [0, 0, 1, 1] }] };
        }
        else if (url.pathname === '/v1/settings') body = { items: [{ name: 'GALLERY_AMD', value: 'F:\\amd' }] };
        else if (url.pathname === '/v1/media/by-path') body = { vw_id: id, identities: [{ name: 'Test person', crops: 1 }] };
        else if (url.pathname === '/v1/identities/amd/1/requests') body = { ok: true };
        else if (url.pathname === '/v1/faces/who') {
            if (failRecognition) { res.writeHead(503, { 'content-type': 'application/json' }); res.end(JSON.stringify({ detail: 'unavailable' })); return; }
            const chunks = [];
            req.on('data', chunk => chunks.push(chunk));
            req.on('end', () => {
                recognitionBody = Buffer.concat(chunks);
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ faces: [{ bbox: [0, 0, 1, 1], best: { match: true, identity: 'test_person', name: 'Test person' } },
                    { bbox: [1, 1, 2, 2], best: null }] }));
            });
            return;
        }
        else { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
    });

    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    let app;
    try {
        app = await _electron.launch({
            ...launchOptions(),
            env: { ...process.env, RAGGAE_URL: `http://127.0.0.1:${server.address().port}`, RAGGAE_READ_URL: `http://127.0.0.1:${server.address().port}`, VAULT_PHOTOS_TEST_USER_DATA: dir },
        });

        const page = await app.firstWindow();
        await page.emulateMedia({ reducedMotion: 'reduce' });
        // the first load's scripts and pictures must finish before the reload, or the reload aborts them (requestfailed)
        await page.waitForLoadState('load');
        await page.waitForFunction(() => { const tiles = [...document.querySelectorAll('.pl-tile')]; return tiles.length > 1 && tiles.every(t => t.classList.contains('is-loaded')); });
        const errors = [];
        const startupConsole = [];
        const startupRequests = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('console', message => { if (message.type() === 'error') startupConsole.push(message.text()); });
        page.on('requestfailed', request => startupRequests.push(request.url()));
        await page.reload();
        await page.waitForSelector('.pl-tile.is-loaded');
        assert.deepEqual(startupConsole.filter(message => !message.includes('fonts.googleapis.com')), []);
        assert.deepEqual(startupRequests.filter(url => !url.includes('fonts.googleapis.com')), []);
        // the theme and its fonts are there, in the packaged app too (VAULT_PHOTOS_PACKAGED)
        assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--vwnr-bg').trim()), '#f4f5f7', "vaultnoir's light set");
        assert.deepEqual(await page.evaluate(async () => (await Promise.all(['14px "Inter Tight"', '12px "Geist Mono"'].map(font => document.fonts.load(font)))).map(faces => faces.length > 0)), [true, true]);
        await assertAccessible(page);
        await page.locator('.pl-tile').first().focus();
        await page.keyboard.press('ArrowRight');
        assert.equal(await page.locator('.pl-tile').nth(1).evaluate(element => document.activeElement === element), true);
        if (process.env.VAULT_PHOTOS_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.VAULT_PHOTOS_SCREENSHOT_DIR, 'photos-library.png') });
        await page.click('[data-key="people"]');
        await page.waitForSelector('.pl-person');
        await page.fill('#pl-search', 'slow');
        await slowRequest;
        await page.selectOption('#pl-gallery', 'gallery');
        await page.fill('#pl-search', '');
        await page.waitForFunction(() => document.querySelector('.pl-person__name')?.textContent === 'Other person');
        await page.waitForTimeout(800);
        assert.equal(await page.locator('.pl-person__name').first().textContent(), 'Other person');
        await page.selectOption('#pl-gallery', 'amd');
        await page.waitForFunction(() => document.querySelector('.pl-person__name')?.textContent === 'Test person');
        await page.click('.pl-person');
        await page.waitForSelector('.pl-tile');
        assert.equal(await page.locator('#pl-title').textContent(), 'Test person');
        await page.locator('.pl-tile').click();
        photoDetailUnavailable = true;
        await page.click('#pl-info-btn');
        await page.waitForFunction(() => document.getElementById('pl-info-content').textContent.includes('date not indexed'));
        assert.match(await page.locator('#pl-info-content').textContent(), /Test person/);
        photoDetailUnavailable = false;
        await page.getByRole('button', { name: 'Retry' }).click();
        await page.waitForSelector('#pl-info [data-g="amd"]');
        await page.click('#pl-info [data-g="amd"]');
        await page.waitForFunction(() => document.getElementById('app-status').textContent.includes('Sent to'));
        assert.ok(calls.includes('POST /v1/identities/amd/1/requests'));
        await page.click('#pl-info-btn');
        await page.locator('.pl-tile').dblclick();
        await page.waitForSelector('#image-viewer-modal.active');
        await page.waitForFunction(() => document.getElementById('iv-img-element').naturalWidth > 0);
        await page.waitForFunction(() => {
            const image = document.getElementById('iv-img-element').getBoundingClientRect();
            const viewport = document.querySelector('.iv-main-container').getBoundingClientRect();
            return Math.abs(image.left + image.width / 6 - (viewport.left + viewport.width / 2)) < 2 &&
                Math.abs(image.top + image.height / 6 - (viewport.top + viewport.height / 2)) < 2;
        });
        await assertAccessible(page);
        // 0.6.0: the picture can be dragged from anywhere on the stage, not only its middle half
        const stage = await page.locator('.iv-main-container').boundingBox();
        const dragFrom = { x: stage.x + stage.width / 2, y: stage.y + stage.height * 0.08 };
        const offset = () => page.locator('#iv-img-wrapper').evaluate(element => element.style.transform.match(/translate\((-?[\d.]+)px, (-?[\d.]+)px\)/).slice(1).map(Number));
        const offsetBefore = await offset();
        await page.mouse.move(dragFrom.x, dragFrom.y);
        await page.mouse.down();
        await page.mouse.move(dragFrom.x + 40, dragFrom.y + 30, { steps: 4 });
        await page.mouse.up();
        const offsetAfter = await offset();
        assert.deepEqual([offsetAfter[0] - offsetBefore[0], offsetAfter[1] - offsetBefore[1]], [40, 30]);
        await page.mouse.move(dragFrom.x, dragFrom.y);
        await page.mouse.down();
        await page.mouse.move(dragFrom.x - 40, dragFrom.y - 30, { steps: 4 });
        await page.mouse.up();
        await page.click('#iv-btn-more');
        assert.equal(await page.locator('#iv-btn-more').getAttribute('aria-expanded'), 'true');
        if (process.env.VAULT_PHOTOS_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.VAULT_PHOTOS_SCREENSHOT_DIR, 'photos-viewer.png') });
        await assertAccessible(page);
        // names on the faces, over the picture and without moving it; People is the gallery until another is picked
        assert.deepEqual(await page.locator('#iv-gallery option').allTextContents(), ['People', 'Performers', 'Celebrities']);
        assert.equal(await page.locator('#iv-gallery').inputValue(), 'amd');
        const viewBefore = await page.locator('#iv-img-wrapper').evaluate(element => element.style.transform);
        await page.click('#iv-recognize');
        await page.waitForFunction(() => document.getElementById('iv-recognition-status').textContent === 'Recognized: Test person + 1 unknown');
        assert.deepEqual([...recognitionBody.subarray(0, 2)], [0xff, 0xd8]);
        assert.deepEqual(await page.locator('.iv-face span').allTextContents(), ['Test person', 'Unknown']);
        assert.equal(await page.locator('#iv-img-wrapper').evaluate(element => element.style.transform), viewBefore, 'the picture stays where it was');
        assert.equal(await page.locator('#iv-more.is-open').count(), 0, 'the menu gets out of the way');
        const lies = await page.evaluate(() => {
            const face = document.querySelector('.iv-face').getBoundingClientRect(), image = document.getElementById('iv-img-element').getBoundingClientRect();
            return [face.left - image.left, face.top - image.top, face.width - image.width / 3, face.height - image.height / 3].map(Math.abs);
        });
        assert.ok(lies.every(off => off < 1.5), `the box lies on the face: ${lies}`);
        if (process.env.VAULT_PHOTOS_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.VAULT_PHOTOS_SCREENSHOT_DIR, 'photos-names.png') });
        await page.click('#iv-btn-more');
        await page.click('#iv-recognize');            // Hide names
        assert.equal(await page.locator('.iv-face').count(), 0);
        failRecognition = true;
        await page.click('#iv-recognize');
        await page.waitForFunction(() => document.getElementById('iv-recognition-status').textContent.includes('Retry'));
        failRecognition = false;
        await page.selectOption('#iv-gallery', 'celebrities');
        await page.waitForTimeout(100);
        assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).recognizeGallery, 'celebrities', 'the choice is kept');
        await page.selectOption('#iv-gallery', 'amd');
        const viewerScale = await page.locator('#iv-img-wrapper').evaluate(element => getComputedStyle(element).transform);
        assert.notEqual(viewerScale, 'none');
        const anchorBefore = await page.locator('#iv-img-wrapper').evaluate(element => {
            const viewport = element.parentElement.getBoundingClientRect();
            const rect = element.getBoundingClientRect();
            const x = viewport.left + viewport.width / 2 + 10;
            const y = viewport.top + viewport.height / 2 + 10;
            return { x, y, imageX: (x - rect.left) / rect.width, imageY: (y - rect.top) / rect.height };
        });
        await page.locator('.iv-main-container').evaluate((element, point) => {
            element.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, clientX: point.x, clientY: point.y, bubbles: true, cancelable: true }));
        }, anchorBefore);
        await page.waitForTimeout(20);
        const anchorAfter = await page.locator('#iv-img-wrapper').evaluate((element, point) => {
            const rect = element.getBoundingClientRect();
            return { imageX: (point.x - rect.left) / rect.width, imageY: (point.y - rect.top) / rect.height };
        }, anchorBefore);
        assert.ok(Math.abs(anchorBefore.imageX - anchorAfter.imageX) < 0.01);
        assert.ok(Math.abs(anchorBefore.imageY - anchorAfter.imageY) < 0.01);
        await page.click('#iv-btn-open-editor');
        await page.waitForFunction(() => document.getElementById('photo-editor-modal').style.display === 'flex');
        await page.waitForFunction(() => document.getElementById('photo-editor-canvas').width === 3);
        await page.waitForFunction(() => {
            const canvas = document.getElementById('photo-editor-canvas');
            const image = canvas.getBoundingClientRect();
            const viewport = canvas.parentElement.getBoundingClientRect();
            return Math.abs(image.left + image.width / 6 - (viewport.left + viewport.width / 2)) < 2 &&
                Math.abs(image.top + image.height / 6 - (viewport.top + viewport.height / 2)) < 2;
        });
        await assertAccessible(page);
        await page.waitForFunction(() => document.getElementById('font-select').options.length > 1, null, { timeout: 15000 });
        const installedFont = await page.locator('#font-select option').nth(1).getAttribute('value');
        await page.click('[data-tool="text"]');
        assert.equal(await page.locator('#font-search').isVisible(), true);
        await page.fill('#font-search', installedFont);
        await page.selectOption('#font-select', installedFont);
        if (process.env.VAULT_PHOTOS_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.VAULT_PHOTOS_SCREENSHOT_DIR, 'photos-editor.png') });
        await page.click('[data-tool="adjust"]');
        const pixels = () => page.locator('#photo-editor-canvas').evaluate(canvas => [...canvas.getContext('2d').getImageData(0, 0, 3, 3).data]);
        const before = await pixels();
        await page.locator('#pe-brightness').evaluate(element => { element.value = 0.5; element.dispatchEvent(new Event('input')); });
        const after = await pixels();
        assert.notDeepEqual(after, before);
        for (const [effect, value] of [['exposure', 1], ['blur', 2], ['sharpen', 1], ['highlights', .5], ['shadows', .5], ['warmth', .5]]) {
            const baseline = await pixels();
            await page.locator(`#pe-${effect}`).evaluate((element, v) => { element.value = v; element.dispatchEvent(new Event('input')); }, value);
            assert.notDeepEqual(await pixels(), baseline, `${effect} changes the photo`);
            await page.locator(`#pe-${effect}`).evaluate(element => { element.value = 0; element.dispatchEvent(new Event('input')); });
        }
        await page.locator('#pe-exposure').evaluate(element => { element.value = 1; element.dispatchEvent(new Event('input')); });
        await page.locator('#photo-editor-zoom').evaluate(element => { element.value = 20; element.dispatchEvent(new Event('input')); });
        assert.equal(await page.locator('#photo-editor-zoom-val').textContent(), '2000%');
        await page.locator('#photo-editor-zoom').evaluate(element => { element.value = 100; element.dispatchEvent(new Event('input')); });
        assert.equal(await page.locator('#photo-editor-zoom-val').textContent(), '3000%', 'zoom stops at 3000%');
        // 0.6.0: undo / redo, Esc keeps the editor open, and leaving with unsaved edits asks first
        assert.equal(await page.locator('#photo-editor-undo').isDisabled(), false);
        assert.equal(await page.locator('#photo-editor-dirty').isVisible(), true);
        const edited = await pixels();
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('#photo-editor-modal').evaluate(modal => modal.style.display), 'flex');
        await page.keyboard.press('Control+z');
        assert.notDeepEqual(await pixels(), edited);
        assert.equal(await page.locator('#pe-exposure').inputValue(), '0');
        await page.click('#photo-editor-redo');
        assert.deepEqual(await pixels(), edited);
        assert.equal(await page.locator('#pe-exposure').inputValue(), '1');
        // 0.7.0: the History panel names each step and jumps to any of them; \\ hides the panels
        const history = page.locator('#photo-editor-history button');
        assert.equal(await history.first().textContent(), 'Open');
        assert.equal(await page.locator('#photo-editor-history [aria-current="step"]').textContent(), 'Exposure');
        await history.first().click();
        assert.deepEqual(await pixels(), before);
        await history.last().click();
        assert.deepEqual(await pixels(), edited);
        await page.waitForFunction(() => document.getElementById('photo-editor-layer-size').textContent === '3×3');
        await page.keyboard.press('Backslash');
        assert.equal(await page.locator('#photo-editor-side').isVisible(), false);
        await page.keyboard.press('Backslash');
        assert.equal(await page.locator('#photo-editor-side').isVisible(), true);
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
        await page.waitForSelector('dialog.vp-confirm');
        assert.match(await page.locator('dialog.vp-confirm').textContent(), /Close Vault Photos without saving/);
        await page.getByRole('button', { name: 'Keep editing' }).click();
        await page.click('#photo-editor-close');
        await page.waitForSelector('dialog.vp-confirm');
        await page.getByRole('button', { name: 'Keep editing' }).click();
        assert.equal(await page.locator('#photo-editor-modal').evaluate(modal => modal.style.display), 'flex');
        await page.click('#photo-editor-save');
        await page.waitForFunction(() => document.getElementById('app-status').textContent.startsWith('Saved copy:'));
        assert.ok(fs.existsSync(path.join(dir, 'test_edited.png')));
        assert.equal(await page.locator('#photo-editor-dirty').isVisible(), false, 'saved: nothing to warn about');
        await page.click('[data-tool="rotate"]');
        await page.click('#photo-editor-close');
        await page.getByRole('button', { name: 'Discard changes' }).click();
        await page.waitForFunction(() => document.getElementById('photo-editor-modal').style.display === 'none');
        await page.click('#pl-back-people');
        await page.waitForSelector('.pl-person');
        // Settings hold what the old header did (folders, language), plus the pointer marker sizes
        await page.click('#open-settings');
        await page.waitForSelector('dialog.vp-settings');
        if (process.env.VAULT_PHOTOS_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.VAULT_PHOTOS_SCREENSHOT_DIR, 'photos-settings.png') });
        await assertAccessible(page);
        await page.locator('#iv-indicator-size').evaluate(element => { element.value = 24; element.dispatchEvent(new Event('input')); });
        await page.locator('#editor-indicator-size').evaluate(element => { element.value = 32; element.dispatchEvent(new Event('input')); });
        await page.waitForTimeout(100);
        const saved = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
        assert.equal(saved.viewerIndicatorSize, 24);
        assert.equal(saved.editorIndicatorSize, 32);
        await page.click('[data-lang="qc"]');
        await page.waitForFunction(() => document.documentElement.lang === 'fr-CA');
        await page.click('#settings-title');
        assert.equal(await page.locator('dialog.vp-settings').count(), 1, 'a click inside leaves it open');
        await page.mouse.click(5, 300);
        await page.waitForFunction(() => !document.querySelector('dialog.vp-settings'));
        // our own tooltip, and none for the system to draw
        await page.hover('#open-settings');
        await page.waitForSelector('.vp-tip:popover-open');
        assert.match(await page.locator('.vp-tip').innerText(), /Paramètres\s*Ctrl\+,/);
        assert.equal(await page.locator('#open-settings').getAttribute('title'), null);
        await page.mouse.move(500, 300);
        await page.waitForSelector('.vp-tip', { state: 'hidden' });
        assert.equal(await page.locator('#open-settings').getAttribute('title'), 'Paramètres (Ctrl+,)');
        await page.waitForFunction(() => document.querySelector('[data-key="library"] .pl-side__name').textContent === 'Bibliothèque');
        await assertAccessible(page);
        if (process.env.VAULT_PHOTOS_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.VAULT_PHOTOS_SCREENSHOT_DIR, 'photos-qc.png') });
        await page.setViewportSize({ width: 800, height: 700 });
        await page.click('#navigation-drawer');
        assert.equal(await page.locator('#navigation-drawer').getAttribute('aria-expanded'), 'true');
        await page.click('[data-key="library"]');
        await page.waitForSelector('.pl-tile');
        assert.equal(await page.locator('#navigation-drawer').getAttribute('aria-expanded'), 'false');
        await page.locator('.pl-tile').nth(1).dblclick();
        await page.waitForFunction(() => document.getElementById('iv-img-element').src.startsWith('data:image/'));
        assert.equal(conversions, 1);
        await page.click('#iv-btn-close');
        await page.locator('.pl-tile').first().click();
        await page.click('#navigation-drawer');
        await page.click('#pl-new-album');
        await page.locator('dialog input').fill('Test album');
        await page.locator('dialog input').press('Enter');
        await page.waitForSelector('.pl-side__item[data-key^="album:"]');
        await page.locator('.pl-side__item[data-key^="album:"]').click();
        await page.waitForSelector('.pl-tile');
        assert.equal(await page.locator('.pl-tile').count(), 1);
        await page.locator('.pl-tile').click();
        photoDetailUnavailable = true;
        await page.click('#pl-info-btn');
        await page.waitForFunction(() => document.getElementById('pl-info-content').textContent.includes('date not indexed'));
        assert.match(await page.locator('#pl-info-content').textContent(), /Test person/);
        photoDetailUnavailable = false;
        await page.locator('#pl-info-content button').last().click();
        await page.waitForSelector('#pl-info [data-g="amd"]');
        assert.match((await page.locator('#pl-info-content').innerText()).toLowerCase(), /janvier/);
        await assertAccessible(page);
        assert.ok(calls.includes('GET /v1/media/by-path'));
        assert.deepEqual(errors, []);
        await app.close();
        app = await _electron.launch({
            ...launchOptions(),
            env: { ...process.env, RAGGAE_URL: `http://127.0.0.1:${server.address().port}`, RAGGAE_READ_URL: `http://127.0.0.1:${server.address().port}`, VAULT_PHOTOS_TEST_USER_DATA: dir },
        });
        const reopened = await app.firstWindow();
        await reopened.waitForSelector('.pl-tile');
        await reopened.locator('.pl-tile').first().dblclick();
        await reopened.waitForSelector('#image-viewer-modal.active');
        await reopened.waitForFunction(() => document.getElementById('iv-stats-lbl').textContent.includes('Dimensions'));
        await reopened.waitForFunction(() => {
            const image = document.getElementById('iv-img-element').getBoundingClientRect();
            const viewport = document.querySelector('.iv-main-container').getBoundingClientRect();
            return Math.abs(image.left + image.width / 6 - (viewport.left + viewport.width / 2)) < 2;
        });
        assert.equal(await reopened.locator('#image-viewer-modal .cursor-indicator').evaluate(e => e.style.getPropertyValue('--indicator-size')), '24px');
        await reopened.click('#iv-btn-open-editor');
        assert.equal(await reopened.locator('#photo-editor-modal .cursor-indicator').evaluate(e => e.style.getPropertyValue('--indicator-size')), '32px');
        await reopened.waitForFunction(() => document.getElementById('photo-editor-canvas').width === 3);
        await assertAccessible(reopened);
        if (process.env.VAULT_PHOTOS_SCREENSHOT_DIR) await reopened.screenshot({ path: path.join(process.env.VAULT_PHOTOS_SCREENSHOT_DIR, 'photos-editor-qc.png') });
    } finally {
        if (app) await app.close();
        await new Promise(resolve => server.close(resolve));
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('SFW asks for safe photos only and hides the NSFW galleries; filters and the viewer info panel', { timeout: 60000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-photos-sfw-'));
    const photos = path.join(dir, 'photos');           // not the profile folder: Electron writes its caches there
    const hidden = path.join(photos, 'Hidden');
    const family = path.join(photos, 'Family');
    fs.mkdirSync(hidden, { recursive: true });
    fs.mkdirSync(family);
    const png = fixturePng();
    const shown = path.join(family, 'shown.png');
    const secret = path.join(hidden, 'secret.png');
    fs.writeFileSync(shown, png);
    fs.writeFileSync(secret, png);
    const extra = path.join(family, 'extra.png');
    fs.writeFileSync(extra, png);
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ photoRoots: [photos] }));
    const items = [
        { vw_id: '01ARZ3NDEKTSV4RRFFQ69G5FA1', path: shown, taken: '2025-06-01T10:00:00', taken_from: 'exif', width: 3, height: 3 },
        // tagged nude: the servers leave it out of `sfw=1` reads
        { vw_id: '01ARZ3NDEKTSV4RRFFQ69G5FA2', path: secret, taken: '2025-05-01T10:00:00', taken_from: 'exif', width: 3, height: 3 },
        { vw_id: '01ARZ3NDEKTSV4RRFFQ69G5FA3', path: extra, taken: '2025-04-01T10:00:00', taken_from: 'file', width: 3, height: 3 },
    ];
    const queries = [];
    const server = http.createServer((req, res) => {
        const url = new URL(req.url, 'http://localhost');
        queries.push({ route: url.pathname, query: Object.fromEntries(url.searchParams) });
        let body;
        if (url.pathname === '/v1/img') { res.writeHead(200, { 'content-type': 'image/png' }); res.end(png); return; }
        if (url.pathname === '/v1/photos/library') {
            const model = url.searchParams.get('model');
            const safe = items.filter(item => url.searchParams.get('sfw') !== '1' || item.path !== secret);
            body = { items: model ? safe.slice(0, 1) : safe, next: null };
        } else if (url.pathname === '/v1/photos/facets') {
            body = { total: 2, cameras: [{ make: 'Canon', model: 'EOS R6', count: 1 }, { make: 'Apple', model: 'iPhone 12', count: 1 }],
                lenses: [{ lens: 'RF 35mm', count: 1 }], gps: { with: 1, without: 1 }, years: [{ year: '2025', count: 2 }] };
        } else if (url.pathname === '/v1/photos/search' || url.pathname === '/v1/photos/similar') {
            body = { items: items.filter(item => url.searchParams.get('sfw') === '0' || item.path !== secret).map(item => ({ ...item, score: 0.7 })).reverse() };
        } else if (url.pathname === '/v1/photos/places') {
            const sfwOnly = url.searchParams.get('sfw') === '1';
            body = {
                places: [
                    { place_id: 6077243, place: 'Montréal', region: 'Quebec', country: 'Canada', cc: 'CA', count: sfwOnly ? 1 : 2, lat: 45.5, lon: -73.57, cover: shown, cover_id: items[0].vw_id },
                    { place_id: 6075357, place: 'Laval', region: 'Quebec', country: 'Canada', cc: 'CA', count: 3, lat: 45.57, lon: -73.69, cover: extra, cover_id: items[2].vw_id },
                    { place_id: 2988507, place: 'Paris', region: 'Île-de-France', country: 'France', cc: 'FR', count: 1, lat: 48.86, lon: 2.35, cover: shown, cover_id: items[0].vw_id },
                ],
                countries: [{ cc: 'CA', country: 'Canada', count: sfwOnly ? 2 : 3 }, { cc: 'FR', country: 'France', count: 1 }],
                unnamed: 0, no_position: 1,
            };
        } else if (url.pathname === '/v1/media/by-path') body = { vw_id: items[0].vw_id, identities: [] };
        else if (url.pathname === `/v1/photos/${items[0].vw_id}`) {
            body = { ...items[0], lat: 45.501712, lon: -73.567253, place: 'Montréal', region: 'Quebec', country: 'Canada', make: 'Canon', model: 'EOS R6', lens: 'RF 35mm', iso: 200, fnumber: 2.8, exposure: '1/250', focal: 35, people: [] };
        } else if (url.pathname === '/v1/identities') body = { items: [{ id: 1, name: 'Famous person' }], count: 1 };
        else { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    let app;
    try {
        app = await _electron.launch({ ...launchOptions(), env: { ...process.env, RAGGAE_URL: origin, RAGGAE_READ_URL: origin, VAULT_PHOTOS_TEST_USER_DATA: dir } });
        const page = await app.firstWindow();
        await page.emulateMedia({ reducedMotion: 'reduce' });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.waitForSelector('.pl-tile.is-loaded');
        assert.equal(await page.evaluate(() => window.photosSfw()), true, 'SFW is the default');
        assert.equal(await page.locator('#content-mode').count(), 0, 'the switch lives in Settings only');
        assert.equal(await page.locator('.pl-tile').count(), 2);
        const library = queries.find(q => q.route === '/v1/photos/library');
        assert.equal(library.query.sfw, '1', 'SFW asks the servers for safe photos only');
        assert.equal(queries.find(q => q.route === '/v1/photos/facets').query.sfw, '1');
        assert.deepEqual(await page.locator('.pl-side__name').allTextContents(), ['Library', 'Places', 'People', 'Family', 'Hidden'], 'no folder setup');

        // Ask: in the server's order, safe photos only; Hide takes one out until it is shown again
        await page.fill('#pl-ask', 'red car');
        await page.press('#pl-ask', 'Enter');
        await page.waitForSelector('#pl-back-library');
        await page.waitForSelector('.pl-tile[data-i="1"]');
        assert.deepEqual(await page.evaluate(() => window.photosLibraryState.items.map(i => i.name)), ['extra.png', 'shown.png']);
        assert.deepEqual(queries.find(q => q.route === '/v1/photos/search').query, { q: 'red car', limit: '120', sfw: '1' });
        await page.locator('.pl-tile').first().click();
        await page.click('#pl-selbar [data-act="similar"]');
        await page.waitForFunction(() => document.getElementById('pl-title').textContent === 'More like this');
        await page.waitForSelector('.pl-tile[data-i="1"]');
        assert.equal(queries.find(q => q.route === '/v1/photos/similar').query.sfw, '1');
        await page.locator('.pl-tile').first().click();
        await page.click('#pl-selbar [data-act="hide"]');
        await page.waitForSelector('.pl-side__item[data-key="hidden"]');
        await page.click('#pl-back-library');
        await page.waitForSelector('.pl-tile.is-loaded');
        assert.equal(await page.locator('.pl-tile').count(), 1);
        await page.click('.pl-side__item[data-key="hidden"]');
        await page.waitForFunction(() => document.getElementById('pl-title').textContent === 'Hidden' && document.querySelector('.pl-empty'));
        assert.equal(await page.locator('.pl-tile').count(), 0, 'no safe tag in its sidecar: not listed in SFW');
        await page.evaluate(async () => { await window.setHiddenPhotos(window.appSettings.hiddenPhotos, false); });
        await page.click('.pl-side__item[data-key="library"]');
        await page.waitForSelector('.pl-tile[data-i="1"]');

        // filters: facets fill the chips; picking a camera narrows the read
        await page.waitForSelector('#pl-f-camera option:nth-child(3)', { state: 'attached' });
        await page.selectOption('#pl-f-camera', { label: 'Canon EOS R6 (1)' });
        await page.waitForFunction(() => document.getElementById('pl-f-clear'));
        const libraryWith = async (test) => {
            for (let i = 0; i < 100 && !queries.some(q => q.route === '/v1/photos/library' && test(q.query)); i++) await page.waitForTimeout(50);
            return queries.filter(q => q.route === '/v1/photos/library' && test(q.query)).at(-1)?.query || {};
        };
        const narrowed = await libraryWith(q => q.model);
        assert.equal(narrowed.make, 'Canon');
        assert.equal(narrowed.model, 'EOS R6');
        await page.waitForFunction(() => document.querySelectorAll('.pl-tile').length === 1, null, { timeout: 5000 });
        await assertAccessible(page);
        await page.click('#pl-f-clear');
        await page.waitForFunction(() => !document.getElementById('pl-f-clear') && document.querySelectorAll('.pl-tile').length === 2);

        // the viewer's info panel
        await page.locator('.pl-tile').first().dblclick();
        await page.waitForSelector('#image-viewer-modal.active');
        await page.keyboard.press('i');
        await page.waitForFunction(() => document.getElementById('iv-info-content').textContent.includes('EOS R6'));
        const info = await page.locator('#iv-info-content').innerText();
        for (const text of ['Canon EOS R6', 'RF 35mm', '200', 'ƒ/2.8', '1/250 s', '35 mm', 'from the camera', 'Montréal, Quebec, Canada']) assert.ok(info.includes(text), text);
        assert.ok(!info.includes('45.50'), 'the place name, not the coordinates');
        assert.equal(await page.locator('#iv-gallery option[value="amd"]').evaluate(o => o.disabled), true, 'no NSFW recognition in SFW');
        await assertAccessible(page);
        await page.click('#iv-btn-close');

        // Places: the SFW-scoped read, grouped by country, a map; a place filters the library
        await page.click('[data-key="places"]');
        await page.waitForSelector('.pl-place');
        const places = queries.filter(q => q.route === '/v1/photos/places').at(-1).query;
        assert.equal(places.sfw, '1', 'SFW asks for the places of safe photos only');
        assert.deepEqual(await page.locator('.pl-places__cc span:first-child').allTextContents(), ['Canada', 'France']);
        assert.deepEqual(await page.locator('.pl-place__name').allTextContents(), ['Montréal', 'Laval', 'Paris']);
        await page.waitForSelector('.pl-map__dot');
        assert.ok(await page.locator('.pl-map__land path').count() > 150, 'the bundled world outline');
        assert.equal(await page.locator('.pl-map__land path.has-photos').count(), 2, 'Canada and France shaded');
        await assertAccessible(page);
        // zoomed out to the whole world, Montréal and Laval (15 km apart) share a dot
        for (let i = 0; i < 8; i++) await page.click('[data-z="out"]');
        await page.waitForFunction(() => document.querySelectorAll('.pl-map__dot').length === 2);
        assert.match(await page.locator('.pl-map__dot.is-cluster').getAttribute('aria-label'), /2 places \(Laval, Montréal\): 4 photos/);
        assert.equal(await page.locator('.pl-map__dot.is-cluster .pl-map__n').textContent(), '4',
            'the dot counts photos (Montréal 1 + Laval 3), not places (2)');
        await page.locator('.pl-place', { hasText: 'Laval' }).click();
        const byPlace = await libraryWith(q => q.place);
        assert.equal(byPlace.place, '6075357');
        assert.equal(byPlace.sfw, '1');
        await page.waitForSelector('.pl-chip[data-unset="place"]');
        assert.match(await page.locator('.pl-chip').innerText(), /Laval, Quebec, Canada/);
        await page.click('.pl-chip[data-unset="place"]');
        await page.waitForFunction(() => !document.querySelector('.pl-chip'));
        await page.click('[data-key="places"]');
        await page.waitForSelector('.pl-places__cc');
        await page.locator('.pl-places__cc', { hasText: 'France' }).click();
        assert.equal((await libraryWith(q => q.country)).country, 'FR');
        await page.click('#pl-f-clear');
        await page.waitForFunction(() => !document.querySelector('.pl-chip'));

        // People: only the SFW gallery
        await page.click('[data-key="people"]');
        await page.waitForSelector('.pl-person');
        assert.deepEqual(await page.locator('#pl-gallery option').evaluateAll(o => o.map(x => x.value)), ['celebrities']);
        assert.equal(queries.filter(q => q.route === '/v1/identities').at(-1).query.gallery, 'celebrities');

        // NSFW: everything comes back
        await page.click('[data-key="library"]');
        await page.click('#open-settings');
        await page.waitForSelector('dialog.pl-dialog');
        assert.match(await page.locator('dialog.pl-dialog').innerText(), /tagged safe/);
        assert.equal(await page.locator('dialog [data-add]').count(), 0, 'no folders to pick');
        await assertAccessible(page);
        await page.click('[data-mode="nsfw"]');
        await page.click('dialog [data-close]');
        await page.waitForFunction(() => document.querySelectorAll('.pl-tile').length === 3);
        assert.equal(queries.filter(q => q.route === '/v1/photos/library').at(-1).query.sfw, undefined);
        await page.click('[data-key="places"]');
        await page.waitForSelector('.pl-place');
        assert.equal(queries.filter(q => q.route === '/v1/photos/places').at(-1).query.sfw, undefined, 'NSFW: every place');
        assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).photosSfw, false);
        assert.deepEqual(errors, []);
    } finally {
        if (app) await app.close();
        await new Promise(resolve => server.close(resolve));
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('offline library scans local folders and retains date navigation', { timeout: 60000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-photos-offline-'));
    const nested = path.join(dir, 'nested');
    fs.mkdirSync(nested);
    const image = path.join(dir, 'offline.png');
    const nestedImage = path.join(nested, 'nested.png');
    fs.writeFileSync(image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'));
    fs.writeFileSync(nestedImage, fs.readFileSync(image));
    fs.utimesSync(image, new Date('2026-12-10T12:00:00Z'), new Date('2026-12-10T12:00:00Z'));
    fs.utimesSync(nestedImage, new Date('2026-11-10T12:00:00Z'), new Date('2026-11-10T12:00:00Z'));
    // SFW offline reads the tag-images sidecars too: tagged safe is shown, nude or not tagged yet is not
    const tagged = (file, flag) => fs.writeFileSync(`${file}.json`, JSON.stringify({ image: { NSFW: flag, tags: [] } }));
    tagged(image, 'non-nude');
    tagged(nestedImage, null);
    fs.writeFileSync(path.join(dir, 'untagged.png'), fs.readFileSync(image));
    fs.writeFileSync(path.join(dir, 'nude.png'), fs.readFileSync(image));
    tagged(path.join(dir, 'nude.png'), 'nude');
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ photoRoots: [dir, nested] }));
    const server = http.createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    await new Promise(resolve => server.close(resolve));
    let app;
    try {
        app = await _electron.launch({
            ...launchOptions(),
            env: { ...process.env, RAGGAE_URL: `http://127.0.0.1:${port}`, RAGGAE_READ_URL: `http://127.0.0.1:${port}`, VAULT_PHOTOS_TEST_USER_DATA: dir },
        });
        const page = await app.firstWindow();
        await page.waitForSelector('.pl-tile');
        assert.match(await page.locator('#pl-note').textContent(), /offline/i);
        assert.equal(await page.locator('[data-key="places"]').count(), 0, 'no Places view without the catalog');
        assert.equal(await page.locator('.pl-tile').count(), 2, 'overlapping roots scan each file once; SFW drops the nude and the untagged');
        await page.click('[data-zoom="years"]');
        await page.waitForSelector('[data-period="2026"]');
        await page.click('[data-period="2026"]');
        await page.waitForSelector('[data-period="2026-12"]');
        await page.click('[data-period="2026-12"]');
        await page.waitForTimeout(1500);
        assert.equal(await page.locator('.pl-tile').count(), 1, 'offline month navigation filters the scanned items');
    } finally {
        if (app) await app.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
