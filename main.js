'use strict';

const { app, BrowserWindow, Menu, clipboard, ipcMain, dialog, nativeImage, shell } = require('electron');
const { createEditorClipboard } = require('./src/editor/system-clipboard');
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { randomUUID } = require('node:crypto');
const os = require('node:os');
const { Gateway, GatewayError } = require('./src/gateway');
const sfw = require('./src/sfw');
const raggaeOps = require('./src/raggae-ops');
const { Taste } = require('./src/taste');
const { AiBridge } = require('./src/editor/ai-bridge');

let editorFormats = null;
try { editorFormats = require('./src/editor/formats'); } catch (_) { editorFormats = null; }
let editorColorProfile = null;
try { editorColorProfile = require('./src/editor/color-profile'); } catch (_) { editorColorProfile = null; }

const execFileAsync = promisify(execFile);
const TITLE_BAR_HEIGHT = 32;
// The window buttons' strip takes the colour of what sits under it: vaultnoir's light --vwnr-bg, or the grey behind a
// photo (--ui-canvas). It is 1px short of the bar, so the bar's bottom line shows under it. Symbols: --vwnr-text.
const OVERLAY_COLORS = { panel: '#f4f5f7', canvas: '#D9D9DC' };
const OVERLAY_SYMBOLS = '#111318';
if (process.env.VAULT_PHOTOS_TEST_USER_DATA) app.setPath('userData', process.env.VAULT_PHOTOS_TEST_USER_DATA);
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) app.quit();
// photo reads: raggae-read (loopback) first, the gateway (RAGGAE_URL) as the fallback; RAGGAE_READ_URL=off skips it
const readUrl = process.env.RAGGAE_READ_URL ?? 'http://127.0.0.1:8754';
const gateway = new Gateway(process.env.RAGGAE_URL || 'http://127.0.0.1:8750', globalThis.fetch, {
    readOrigin: readUrl && readUrl !== 'off' ? readUrl : null,
});
let settingsQueue = Promise.resolve();
let taste = null;
let galleryRootsPromise;

function galleryRoots() {
    if (!galleryRootsPromise) {
        galleryRootsPromise = gateway.galleryRoots().then(data => {
            const names = { GALLERY_AMD: 'amd', GALLERY_MAIN: 'gallery', GALLERY_CELEBRITIES: 'celebrities', GALLERY_MINIVILLE: 'miniville' };
            const roots = {};
            for (const row of data.items || []) {
                if (names[row.name] && row.value) roots[path.win32.normalize(row.value).toLowerCase()] = names[row.name];
            }
            return roots;
        }).catch(error => {
            galleryRootsPromise = null;
            throw error;
        });
    }
    return galleryRootsPromise;
}

// The settings as last read or saved: the SFW switch below reads them on every photo read.
let currentSettings = null;

async function loadSettings() {
    try {
        currentSettings = JSON.parse(await fs.readFile(path.join(app.getPath('userData'), 'settings.json'), 'utf8'));
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        currentSettings = {};
    }
    return currentSettings;
}

async function settingsNow() {
    return currentSettings || loadSettings();
}

function saveSettings(settings) {
    const marks = s => JSON.stringify([s?.favorites || [], s?.hiddenPhotos || []]);
    const before = marks(currentSettings);
    currentSettings = settings && typeof settings === 'object' ? settings : {};
    if (marks(currentSettings) !== before) taste?.later();
    const operation = settingsQueue.then(async () => {
        const file = path.join(app.getPath('userData'), 'settings.json');
        const temp = `${file}.tmp`;
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(temp, JSON.stringify(settings, null, 2), 'utf8');
        await fs.rename(temp, file);
        return true;
    });
    settingsQueue = operation.catch(error => console.error('Settings save failed:', error));
    return operation;
}

const HIDDEN_IN_SFW = 'Hidden in SFW mode';

/** A photo read as the SFW switch allows it: the library, timeline, filters and places are asked for `sfw=1` (only pictures
 *  their tag-images sidecar calls safe); a person's photos and a photo's details tagged nude are dropped; the NSFW
 *  People galleries are refused. */
async function photoGet(route, params) {
    const safeOnly = sfw.isSfw(await settingsNow());
    const scoped = safeOnly ? { ...params, sfw: 1 } : params;
    if (route === '/v1/photos/library') return gateway.library(scoped);
    if (route === '/v1/photos/timeline') return gateway.timeline(scoped);
    if (route === '/v1/photos/facets') return gateway.facets(scoped);
    if (route === '/v1/photos/places') return gateway.places(scoped);
    // both keep to pictures tagged safe unless told `sfw=0`
    if (route === '/v1/photos/search') return gateway.search({ ...params, sfw: safeOnly ? 1 : 0 });
    if (route === '/v1/photos/similar') return gateway.similar({ ...params, sfw: safeOnly ? 1 : 0 });
    if (route === '/v1/identities') {
        if (sfw.galleryHidden(params.gallery, await settingsNow())) throw new GatewayError(HIDDEN_IN_SFW, 403, true);
        return gateway.identities(params.gallery, params);
    }
    if (route === '/v1/media/by-path') return gateway.mediaByPath(params.path);
    let match = /^\/v1\/photos\/person\/([a-z]+)\/(\d+)$/.exec(route);
    if (match) {
        if (sfw.galleryHidden(match[1], await settingsNow())) throw new GatewayError(HIDDEN_IN_SFW, 403, true);
        const page = await gateway.personPhotos(match[1], Number(match[2]), params);
        if (safeOnly && page?.items) {
            const flags = await Promise.all(page.items.map(item => sfw.nsfwOfFile(item.path)));
            page.items = page.items.filter((_, i) => flags[i] !== 1);
        }
        return page;
    }
    match = /^\/v1\/photos\/([0-9A-HJKMNP-TV-Z]{26})$/.exec(route);
    if (match) return gateway.photo(match[1]).then(async photo => {
        if (safeOnly && (photo.nsfw === 1 || (photo.nsfw === undefined && await sfw.nsfwOfFile(photo.path) === 1))) {
            throw new GatewayError(HIDDEN_IN_SFW, 403, true);
        }
        if (!photo.people?.length) return photo;
        try {
            const roots = await galleryRoots();
            photo.people = photo.people.map(person => ({
                ...person, gallery_path: person.gallery,
                gallery: roots[path.win32.normalize(person.gallery || '').toLowerCase()] || null,
            }));
        } catch (error) {
            if (!(error instanceof GatewayError)) throw error;
            photo.people = photo.people.map(person => ({ ...person, gallery_path: person.gallery, gallery: null }));
            photo.gallery_mapping_error = error.message;
        }
        return photo;
    });
    throw new Error('Unsupported gateway route');
}

function registerIpc() {
    taste = new Taste({ dir: app.getPath('userData'), gateway, settings: settingsNow });
    ipcMain.handle('photo:viewed', (_event, photo) => taste.viewed(photo));
    ipcMain.handle('settings:get', loadSettings);
    ipcMain.handle('settings:save', (_event, settings) => saveSettings(settings));
    ipcMain.handle('gateway:get', async (_event, route, params = {}) => {
        try { return await photoGet(route, params); }
        catch (error) {
            if (error instanceof GatewayError && !error.status) return null;
            return { error: error.message, status: error.status };
        }
    });
    // the Hidden list comes from the settings, not from a scoped read: SFW keeps what its sidecar calls safe
    ipcMain.handle('photos:allowed', async (_event, files) => {
        const list = (Array.isArray(files) ? files : []).filter(file => typeof file === 'string');
        if (!sfw.isSfw(await settingsNow())) return list;
        const flags = await Promise.all(list.map(file => sfw.nsfwOfFile(file)));
        return list.filter((_, i) => flags[i] === 0);
    });
    ipcMain.handle('gateway:request', async (_event, gallery, id, request) => {
        if (sfw.galleryHidden(gallery, await settingsNow())) return { error: HIDDEN_IN_SFW };
        try { return await gateway.requestIdentity(gallery, id, request); }
        catch (error) { return { error: error.message }; }
    });
    ipcMain.handle('gateway:recognize', async (_event, gallery, pixels) => {
        if (!(pixels instanceof Uint8Array) || !pixels.length || pixels.length > 15 * 1024 * 1024) {
            throw new Error('Recognition image must be between 1 byte and 15 MiB');
        }
        if (sfw.galleryHidden(gallery, await settingsNow())) throw new Error(HIDDEN_IN_SFW);
        return gateway.recognize(gallery, Buffer.from(pixels));
    });
    ipcMain.handle('gateway:image', (_event, file) => gateway.image(file));
    ipcMain.handle('folder:choose', async () => {
        const result = await dialog.showOpenDialog({ properties: ['openDirectory', 'multiSelections'] });
        return result.canceled ? null : result.filePaths;
    });
    ipcMain.handle('photo:choose', async () => {
        const result = await dialog.showOpenDialog({
            properties: ['openFile'],
            filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'heic', 'heif', 'avif', 'tif', 'tiff'] }],
        });
        return result.canceled ? null : result.filePaths[0];
    });
    ipcMain.handle('folder:list', async (_event, roots) => {
        const folders = [];
        for (const root of roots) {
            try {
                for (const entry of await fs.readdir(root, { withFileTypes: true })) {
                    const folder = path.join(root, entry.name);
                    if (entry.isDirectory() && !entry.name.startsWith('.') && !entry.name.startsWith('$')) {
                        folders.push({ name: entry.name, path: folder });
                    }
                }
            } catch (error) { console.error(`Cannot list ${root}:`, error); }
        }
        return folders.sort((a, b) => a.name.localeCompare(b.name));
    });
    ipcMain.handle('folder:scan', async (_event, roots, showAll) => {
        // SFW: only pictures their tag-images sidecar calls safe, as the servers' `sfw=1`
        const safeOnly = sfw.isSfw(await settingsNow());
        const items = [], errors = [], pending = [...roots];
        let hidden = 0;
        const visited = new Set();
        const extensions = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.heic', '.heif', '.avif', '.tiff', '.tif']);
        const excluded = new Set(['crops', 'yolotraining', 'loras_datasets', 'tubelab', '3d reconstruction', '3dgs-rooms-reconstruction', 'catalogs', 'vaultwares-studio-jobs']);
        while (pending.length) {
            const dir = pending.pop();
            try {
                let canonical;
                try { canonical = await fs.realpath(dir); }
                catch (_) { canonical = path.resolve(dir); }
                const visitKey = process.platform === 'win32' ? canonical.toLowerCase() : canonical;
                if (visited.has(visitKey)) continue;
                visited.add(visitKey);
                for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
                    if (entry.name.startsWith('$') || (entry.name.startsWith('.') && (!showAll || entry.name === '.git'))) continue;
                    const file = path.join(dir, entry.name);
                    if (entry.isDirectory()) {
                        const name = entry.name.toLowerCase();
                        if (showAll || (!excluded.has(name) && !name.startsWith('comfyui'))) {
                            pending.push(file);
                        }
                    }
                    else if (entry.isFile() && extensions.has(path.extname(entry.name).toLowerCase())) {
                        try {
                            if (safeOnly && await sfw.nsfwOfFile(file) !== 0) { hidden++; continue; }
                            const stat = await fs.stat(file);
                            items.push({ path: file, name: entry.name, type: 'image', mtime: stat.mtimeMs });
                        } catch (error) { errors.push(`${file}: ${error.message}`); }
                    }
                }
            } catch (error) { errors.push(`${dir}: ${error.message}`); }
        }
        return { items, errors, hidden };
    });
    ipcMain.handle('file:show', (_event, file) => shell.showItemInFolder(path.resolve(file)));
    async function deleteFiles(files) {
        const targets = files.map(file => path.resolve(file));
        try {
            const results = await raggaeOps.recycle(targets);
            return targets.map((target, index) => {
                const result = results.find(item => path.resolve(item.path || target) === target) || results[index];
                return result?.ok
                    ? { path: target, success: true }
                    : { path: target, success: false, error: result?.error || 'Media operation failed' };
            });
        } catch (error) {
            if (!error.unavailable) throw error;
            return Promise.all(targets.map(async target => {
                try {
                    await shell.trashItem(target);
                    return { path: target, success: true, warning: 'Moved locally; associated files and the catalog may need updating.' };
                } catch (localError) {
                    return { path: target, success: false, error: localError.message };
                }
            }));
        }
    }
    ipcMain.handle('file:delete', async (_event, file) => {
        const [result] = await deleteFiles([file]);
        if (!result.success) throw new Error(result.error);
        return result;
    });
    ipcMain.handle('file:delete-many', async (_event, files) => {
        if (!Array.isArray(files) || !files.length || files.some(file => typeof file !== 'string')) {
            throw new Error('Invalid delete batch');
        }
        return deleteFiles(files);
    });
    ipcMain.handle('file:save', async (_event, { originalPath, dataUrl }) => {
        const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
        if (!match || !path.isAbsolute(originalPath || '')) throw new Error('Invalid image or path');
        const dir = path.dirname(originalPath);
        const base = path.basename(originalPath, path.extname(originalPath));
        for (let n = 1; n < 10000; n++) {
            const outputPath = path.join(dir, `${base}_edited${n === 1 ? '' : `_${n}`}.png`);
            try {
                await fs.writeFile(outputPath, Buffer.from(match[1], 'base64'), { flag: 'wx' });
                return { success: true, outputPath };
            } catch (error) { if (error.code !== 'EEXIST') throw error; }
        }
        throw new Error('No available output name');
    });
    ipcMain.handle('image:enhance', async (_event, file, operation) => {
        try {
            if (!path.isAbsolute(file || '') || !['upscale', 'denoise', 'edge'].includes(operation)) throw new Error('Invalid enhancement request');
            await fs.access(file);
            const dir = path.join(path.dirname(file), '.enhanced');
            await fs.mkdir(dir, { recursive: true });
            const output = path.join(dir, `${randomUUID()}.png`);
            // `[0]` reads only the first frame, so an animated GIF yields one PNG instead of output-0.png, output-1.png, ...
            if (operation === 'denoise') {
                await execFileAsync('magick', [`${file}[0]`, '-statistic', 'Median', '3', output], { windowsHide: true, timeout: 120000 });
            } else if (operation === 'edge') {
                await execFileAsync('magick', [`${file}[0]`, '-edge', '1', output], { windowsHide: true, timeout: 120000 });
            } else {
                const cli = process.env.VW_CLI || path.join(os.homedir(), 'Desktop', 'Github Repos', 'vault-commander', 'cli');
                const tool = path.join(cli, 'utils', 'realesrgan-ncnn-vulkan.exe');
                const models = path.join(cli, 'utils', 'models', 'upscalers');
                const names = await fs.readdir(models);
                const model = names.includes('realesrgan-x4plus.param') && names.includes('realesrgan-x4plus.bin')
                    ? 'realesrgan-x4plus'
                    : names.filter(name => name.endsWith('.param')).map(name => name.slice(0, -6))
                        .find(name => names.includes(`${name}.bin`));
                if (!model) throw new Error('No Real-ESRGAN model found');
                await execFileAsync(tool, ['-i', file, '-o', output, '-n', model, '-g', '0', '-m', models], { windowsHide: true, timeout: 120000 });
            }
            const stat = await fs.stat(output);
            if (!stat.size) throw new Error('Enhancement produced an empty image');
            return { success: true, path: output };
        } catch (error) {
            return { success: false, error: error.message };
        }
    });
    ipcMain.handle('fonts:list', async () => {
        if (process.platform !== 'win32') {
            // fontconfig elsewhere (Linux test runs); Windows asks System.Drawing below
            const { stdout } = await execFileAsync('fc-list', [':', 'family'], { maxBuffer: 4 * 1024 * 1024 });
            return [...new Set(stdout.split('\n').map(line => line.split(',')[0].trim()).filter(Boolean))].sort();
        }
        const script = 'Add-Type -AssemblyName System.Drawing; [System.Drawing.FontFamily]::Families | ForEach-Object { $_.Name } | ConvertTo-Json -Compress';
        const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
            { windowsHide: true, maxBuffer: 1024 * 1024 });
        const names = JSON.parse(stdout);
        return Array.isArray(names) ? names : [names];
    });

    // ── Editor Multi-Format Import/Export, Color Profile & AI Vision Bridge ─
    const aiBridge = new AiBridge();
    const editorClipboard = createEditorClipboard({
        // Tests run on the operator's desktop: they get a clipboard of their own
        clipboard: process.env.VAULT_PHOTOS_TEST_USER_DATA ? null : clipboard,
        nativeImage,
    });
    ipcMain.handle('editor:clipboard-write', (_event, png) => editorClipboard.write(png));
    ipcMain.handle('editor:clipboard-read', () => editorClipboard.read());
    ipcMain.handle('editor:formats', () => (editorFormats ? editorFormats.listSupportedFormats() : []));
    ipcMain.handle('editor:open-dialog', async (_event, opts = {}) => {
        const filters = editorFormats
            ? editorFormats.buildFileDialogFilters('import')
            : [{ name: 'Images & Documents', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'tif', 'tiff', 'avif', 'psd', 'ora', 'xcf', 'kra', 'vpdoc'] }];
        const result = await dialog.showOpenDialog({
            title: opts.title || 'Open Image or Project',
            properties: ['openFile'],
            filters,
        });
        if (result.canceled || !result.filePaths.length) return { canceled: true };
        const filePath = result.filePaths[0];
        if (!editorFormats) throw new Error('Format codecs unavailable');
        const doc = await editorFormats.importDocument(filePath, opts);
        return { canceled: false, filePath, doc };
    });
    ipcMain.handle('editor:read-file', async (_event, filePath, opts = {}) => {
        if (!filePath || !path.isAbsolute(filePath)) throw new Error('Invalid file path');
        if (!editorFormats) throw new Error('Format codecs unavailable');
        const doc = await editorFormats.importDocument(filePath, opts);
        return { ok: true, filePath, doc };
    });
    ipcMain.handle('editor:export-dialog', async (_event, { doc, defaultPath, options = {} } = {}) => {
        const ext = options.format ? String(options.format).replace(/^\./, '').toLowerCase() : 'png';
        const filters = editorFormats
            ? editorFormats.buildFileDialogFilters('export')
            : [{ name: ext.toUpperCase(), extensions: [ext] }];
        // Put the requested format filter first so save dialog defaults to the chosen extension
        const matchingIdx = filters.findIndex(f => f.extensions.includes(ext) && f.extensions.length <= 2);
        const orderedFilters = matchingIdx > 0
            ? [filters[matchingIdx], ...filters.filter((_, i) => i !== matchingIdx)]
            : filters;
        const result = await dialog.showSaveDialog({
            title: options.title || 'Export Image or Project',
            defaultPath: defaultPath || `untitled.${ext}`,
            filters: orderedFilters,
        });
        if (result.canceled || !result.filePath) return { canceled: true };
        if (editorFormats) {
            await editorFormats.exportDocument(doc, result.filePath, options);
        } else if (options.dataUrl) {
            const m = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=]+)$/i.exec(options.dataUrl);
            if (!m) throw new Error('Invalid fallback dataUrl');
            await fs.writeFile(result.filePath, Buffer.from(m[1], 'base64'));
        } else {
            throw new Error('Format codecs unavailable');
        }
        return { canceled: false, outputPath: result.filePath };
    });
    ipcMain.handle('editor:export-file', async (_event, { doc, outputPath, options = {} } = {}) => {
        if (!outputPath || !path.isAbsolute(outputPath)) throw new Error('Invalid output path');
        if (!editorFormats) throw new Error('Format codecs unavailable');
        return editorFormats.exportDocument(doc, outputPath, options);
    });
    ipcMain.handle('editor:load-lut-dialog', async () => {
        const result = await dialog.showOpenDialog({
            title: 'Load 3D LUT (.cube)',
            properties: ['openFile'],
            filters: [{ name: '3D LUT (.cube)', extensions: ['cube'] }],
        });
        if (result.canceled || !result.filePaths.length) return { canceled: true };
        const filePath = result.filePaths[0];
        const text = await fs.readFile(filePath, 'utf8');
        return { canceled: false, filePath, name: path.basename(filePath, path.extname(filePath)), text };
    });
    ipcMain.handle('editor:color-profile', async (_event, action, payload = {}) => {
        if (!editorColorProfile) return { error: 'Color profile engine unavailable' };
        if (action === 'list') return editorColorProfile.listColorProfiles();
        if (action === 'inspect' && payload.filePath) return editorColorProfile.inspectFileColorProfile(payload.filePath);
        return { ok: true };
    });
    ipcMain.handle('ai:status', () => aiBridge.status());
    ipcMain.handle('ai:models', () => aiBridge.listModels());
    ipcMain.handle('ai:run', async (event, { op, inputs } = {}) => {
        try {
            return await aiBridge.runOperation(op, inputs, {
                onProgress: progress => {
                    if (!event.sender.isDestroyed()) event.sender.send('ai:progress', progress);
                },
            });
        } catch (error) {
            return { ok: false, error: error.message, cancelled: !!error.cancelled };
        }
    });
    ipcMain.handle('ai:cancel', (_event, jobId) => aiBridge.cancelJob(jobId));
    ipcMain.handle('ai:unload', () => aiBridge.unloadAll());
}

if (hasSingleInstanceLock) {
    app.on('second-instance', () => {
        for (const window of BrowserWindow.getAllWindows()) {
            if (window.isMinimized()) window.restore();
            window.focus();
        }
    });
    // Tests drive the real app on someone's desktop: its window opens off the screen and never takes the focus.
    // Chromium must not take a window nobody sees for an idle one. VAULT_PHOTOS_TEST_SHOW=1 shows it.
    const offScreen = !!process.env.VAULT_PHOTOS_TEST_USER_DATA && !process.env.VAULT_PHOTOS_TEST_SHOW;
    if (offScreen) app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
    app.whenReady().then(() => {
        registerIpc();
        // No Windows title bar and no menu bar (michael, Tue 15 Dec 2026): the photo gets the height. The native
        // minimize / maximize / close buttons stay, drawn over the top-right corner (TITLE_BAR_HEIGHT, see app.css).
        Menu.setApplicationMenu(null);
        const window = new BrowserWindow({
            width: 1440, height: 900, minWidth: 620, minHeight: 450,
            // Not maximizable: some desktops maximize every new window, which would bring it back on the screen
            ...(offScreen && { x: -20000, y: -20000, show: false, skipTaskbar: true, maximizable: false }),
            title: 'Vault Photos',
            backgroundColor: OVERLAY_COLORS.panel,
            titleBarStyle: 'hidden',
            titleBarOverlay: { color: OVERLAY_COLORS.panel, symbolColor: OVERLAY_SYMBOLS, height: TITLE_BAR_HEIGHT - 1 },
            icon: path.join(__dirname, 'assets', 'icon.ico'),
            webPreferences: {
                preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true,
                backgroundThrottling: !offScreen,
            },
        });
        if (offScreen) window.showInactive();
        window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        window.webContents.on('will-navigate', event => event.preventDefault());
        // The editor holds unsaved edits: its beforeunload handler keeps the window open, and the editor's own
        // Keep editing / Discard / Save copy question runs; Discard or a saved copy closes through app:close.
        window.webContents.on('will-prevent-unload', () => window.webContents.send('app:close-requested'));
        ipcMain.on('app:close', event => { if (event.sender === window.webContents) window.close(); });
        const setOverlay = surface => {
            try { window.setTitleBarOverlay?.({ color: OVERLAY_COLORS[surface], symbolColor: OVERLAY_SYMBOLS, height: TITLE_BAR_HEIGHT - 1 }); } catch { /* no overlay on this platform */ }
        };
        ipcMain.on('window:overlay', (event, surface) => {
            if (event.sender !== window.webContents || typeof surface !== 'string' || !Object.hasOwn(OVERLAY_COLORS, surface)) return;
            setOverlay(surface);
        });
        // A reload drops whatever view set the strip's colour, so start again from the panels.
        window.webContents.on('did-finish-load', () => setOverlay('panel'));
        // Keyboard reload and developer tools went with the menu; keep them for development.
        window.webContents.on('before-input-event', (event, input) => {
            if (input.type !== 'keyDown') return;
            if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) {
                window.webContents.toggleDevTools(); event.preventDefault();
            }
        });
        window.loadFile('index.html');
        taste.later();
    });
    app.on('window-all-closed', () => app.quit());
}
