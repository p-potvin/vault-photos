'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Gateway, gatewayUrl, GatewayError, READ_BACKOFF_MS } = require('../src/gateway');
const { boxesForPerson, frameImage, zoomAt, mapBox } = require('../src/framing');
const { Taste, addView, build } = require('../src/taste');

test('SFW is the default: the tag-images sidecar decides, and the NSFW galleries are hidden', async () => {
    const sfw = require('../src/sfw');
    assert.equal(sfw.isSfw({}), true);
    assert.equal(sfw.isSfw({ photosSfw: false }), false);
    assert.equal(sfw.galleryHidden('amd', {}), true);
    assert.equal(sfw.galleryHidden('celebrities', {}), false);
    assert.equal(sfw.galleryHidden('gallery', { photosSfw: false }), false);
    // vault-raggae photos.nsfw_of
    assert.equal(sfw.nsfwOf({ NSFW: 'nude', tags: [] }), 1);
    assert.equal(sfw.nsfwOf({ NSFW: 'non-nude', tags: [] }), 0);
    assert.equal(sfw.nsfwOf({ NSFW: null, tags: [] }), 0, 'nobody in it');
    assert.equal(sfw.nsfwOf({ NSFW: null, tags: [], details: { nsfw_detections: [{ class: 'BUTTOCKS_EXPOSED', score: 0.4 }] } }), 1, 'uncertain');
    assert.equal(sfw.nsfwOf({ NSFW: 'nude' }), null, 'never tagged');
    assert.equal(sfw.nsfwOf(undefined), null);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-photos-sidecar-'));
    try {
        const write = (name, body) => fs.writeFileSync(path.join(dir, name), typeof body === 'string' ? body : JSON.stringify(body));
        write('a.jpg', 'x'); write('a.jpg.json', { image: { NSFW: 'nude', tags: [] } });
        write('b.png', 'x'); write('b.json', { image: { NSFW: 'non-nude', tags: [] } });        // stem form
        write('c.jpg', 'x'); write('c.mp4', 'x'); write('c.json', { image: { NSFW: 'non-nude', tags: [] } }); // ambiguous stem
        write('d.heic', 'x'); write('d.heic.json', 'not json');
        assert.equal(await sfw.nsfwOfFile(path.join(dir, 'a.jpg')), 1);
        assert.equal(await sfw.nsfwOfFile(path.join(dir, 'b.png')), 0);
        assert.equal(await sfw.nsfwOfFile(path.join(dir, 'c.jpg')), null, 'a stem sidecar shared with a video belongs to neither');
        assert.equal(await sfw.nsfwOfFile(path.join(dir, 'd.heic')), null);
        assert.equal(await sfw.nsfwOfFile(path.join(dir, 'missing.jpg')), null);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('only loopback and tailnet origins are accepted', () => {
    assert.equal(gatewayUrl('http://127.0.0.1:8750'), 'http://127.0.0.1:8750');
    assert.equal(gatewayUrl('http://100.71.101.21:8750'), 'http://100.71.101.21:8750');
    assert.equal(gatewayUrl('http://[fd7a:115c:a1e0::1]:8750'), 'http://[fd7a:115c:a1e0::1]:8750');
    for (const url of ['http://example.com', 'http://100.128.0.1', 'http://127.0.0.1/path', 'http://user@localhost']) {
        assert.throws(() => gatewayUrl(url));
    }
});

test('recognition uses one selected gallery and propagates gateway failures', async () => {
    let request;
    const gateway = new Gateway('http://localhost:8750', async (url, options) => {
        request = { url, options };
        return { ok: false, status: 503, json: async () => ({ detail: 'gallery unavailable' }) };
    });
    await assert.rejects(gateway.recognize('amd', Buffer.from('image')), e =>
        e instanceof GatewayError && e.status === 503 && e.message === 'gallery unavailable');
    assert.equal(request.url.pathname, '/v1/faces/who');
    assert.equal(request.url.searchParams.get('gallery'), 'amd');
    assert.equal(request.options.redirect, 'error');
    assert.equal(request.options.headers['content-type'], 'application/octet-stream');
    assert.throws(() => gateway.recognize('unknown', Buffer.from('image')));
});

test('identity corrections are sent to the gateway with a canonical gallery', async () => {
    let request;
    const gateway = new Gateway('http://localhost:8750', async (url, options) => {
        request = { url, options };
        return { ok: true, json: async () => ({ ok: true }) };
    });
    await gateway.requestIdentity('amd', 42, { op: 'remove_crop', crop_id: 17 });
    assert.equal(request.url.pathname, '/v1/identities/amd/42/requests');
    assert.equal(request.options.headers['content-type'], 'application/json');
    assert.deepEqual(JSON.parse(request.options.body), { op: 'remove_crop', crop_id: 17 });
    assert.throws(() => gateway.requestIdentity('amd', 42, { op: 'delete' }));
});

test('unsupported local image formats use a bounded gateway conversion', async () => {
    let requested;
    const gateway = new Gateway('http://localhost:8750', async url => {
        requested = url;
        return new Response(Buffer.from('converted'), { headers: { 'content-type': 'image/webp' } });
    });
    assert.equal(await gateway.image('F:\\photos\\image.heic'), 'data:image/webp;base64,Y29udmVydGVk');
    assert.equal(requested.searchParams.get('path'), 'F:\\photos\\image.heic');
    const bad = new Gateway('http://localhost:8750', async () => new Response('bad', { headers: { 'content-type': 'text/html' } }));
    await assert.rejects(bad.image('F:\\photos\\image.heic'), /unsupported image type/);
});

test('framing uses selected boxes, all boxes, or the full photo', () => {
    const people = [{ gallery: 'amd', identity_id: 1, bbox: [100, 100, 200, 200] },
        { gallery: 'amd', identity_id: 2, bbox: [500, 300, 600, 400] }];
    assert.deepEqual(boxesForPerson(people, { gallery: 'amd', id: 1 }), [[100, 100, 200, 200]]);
    assert.equal(boxesForPerson(people, null).length, 2);
    const full = frameImage({ width: 1000, height: 500 }, { width: 500, height: 500 });
    assert.deepEqual(full, { scale: 0.5, x: 0, y: 125 });
    const selected = frameImage({ width: 1000, height: 500 }, { width: 500, height: 500 }, [people[0].bbox]);
    assert.ok(selected.scale > full.scale);
    assert.equal(selected.x + 150 * selected.scale, 250);
    assert.deepEqual(boxesForPerson([{ gallery: 'G:\\Gallery', identity_id: 1, bbox: [1, 2, 3, 4] }],
        { gallery: 'amd', galleryPath: 'G:\\Gallery', id: 1 }), [[1, 2, 3, 4]]);
});

test('wheel zoom keeps the pointer anchored and clamps at 10000 percent', () => {
    const previous = { scale: 2, x: 10, y: 20 };
    const point = { x: 30, y: 60 };
    const zoomed = zoomAt(previous, point, 1000);
    assert.equal(zoomed.scale, 30);
    assert.equal((point.x - zoomed.x) / zoomed.scale, (point.x - previous.x) / previous.scale);
    assert.equal((point.y - zoomed.y) / zoomed.scale, (point.y - previous.y) / previous.scale);
});

test('recognition boxes map from prepared image pixels to the original', () => {
    assert.deepEqual(mapBox([10, 20, 200, 300], { width: 1600, height: 800 },
        { width: 4000, height: 2000 }), [25, 50, 500, 750]);
    assert.throws(() => mapBox([1, 2], { width: 1, height: 1 }, { width: 2, height: 2 }));
});

test('virtual folder migration merges legacy data and enforces move and item types', () => {
    const existingId = 'vf_existing';
    const context = {
        window: {
            appSettings: {
                virtualFolders: {
                    version: 2,
                    folders: [{ id: existingId, name: 'Trips', type: 'album', parentId: null }],
                    items: { [existingId]: ['C:\\photos\\one.jpg'] },
                },
                folders: [
                    { name: 'Trips', parent: 'root', type: 'album' },
                    { name: '2026', parent: 'root/Trips', type: 'album' },
                ],
                folderContents: {
                    'root/Trips': ['C:\\photos\\one.jpg', 'C:\\photos\\two.jpg'],
                    'root/Trips/2026': ['C:\\photos\\three.jpg'],
                },
            },
        },
        localStorage: { getItem: () => null, setItem: () => {} },
        console,
        Math,
        Date,
    };
    context.window.window = context.window;
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'virtual-folders.js'), 'utf8'), context);
    const vf = context.window.vf;
    vf.migrateLegacy();
    assert.deepEqual([...context.window.appSettings.virtualFolders.items[existingId]],
        ['C:\\photos\\one.jpg', 'C:\\photos\\two.jpg']);
    const child = vf.byName('2026', existingId, 'album');
    assert.ok(child);
    assert.equal(vf.itemsOf(child.id)[0], 'C:\\photos\\three.jpg');
    assert.equal(context.window.appSettings.folders, undefined);

    const duplicate = vf.create({ name: 'Duplicate', type: 'album' }).folder;
    const target = vf.create({ name: 'Target', type: 'album' }).folder;
    const same = vf.create({ name: 'Duplicate', type: 'album', parentId: target.id });
    assert.equal(same.ok, true);
    const duplicateMove = vf.move(duplicate.id, target.id);
    assert.equal(duplicateMove.ok, false);

    const album = vf.create({ name: 'Types', type: 'album' }).folder;
    context.window.allItems = [{ path: 'C:\\photos\\known.jpg', type: 'image' }];
    assert.deepEqual(
        JSON.parse(JSON.stringify(vf.addItems(album.id, [
            'C:\\photos\\known.jpg',
            'C:\\photos\\missing.png',
            'C:\\notes\\readme.txt',
        ]))),
        { added: 2, rejected: 1 }
    );
});

test('photo reads go to raggae-read first and fall back to the gateway for a minute', async () => {
    let clock = 0;
    const calls = [];
    let readUp = true;
    const gateway = new Gateway('http://127.0.0.1:8750', async url => {
        calls.push(`${url.port}${url.pathname}`);
        if (url.port === '8754') {
            if (!readUp) throw new TypeError('fetch failed');
            if (url.pathname === '/v1/photos/01HZZZZZZZZZZZZZZZZZZZZZZZ') {
                return Response.json({ detail: 'no such picture (or its date was not read yet)' }, { status: 404 });
            }
            if (url.pathname.startsWith('/v1/photos/person/')) return new Response('', { status: 404 });
            if (url.searchParams.get('by') === 'week') return Response.json({ detail: 'by: year, month or day' }, { status: 400 });
        }
        return Response.json({ from: url.port, items: [] });
    }, { readOrigin: 'http://127.0.0.1:8754', now: () => clock });

    assert.equal((await gateway.library({ roots: 'F:\\Photos' })).from, '8754');
    await assert.rejects(gateway.timeline({ by: 'week' }), e => e.status === 400);
    await assert.rejects(gateway.photo('01HZZZZZZZZZZZZZZZZZZZZZZZ'), e => e.status === 404);
    assert.equal((await gateway.library({})).from, '8754', 'answered errors do not start the back-off');

    assert.equal((await gateway.personPhotos('amd', 3, {})).from, '8750', 'a route raggae-read lacks');
    calls.length = 0;
    assert.equal((await gateway.library({})).from, '8750');
    assert.deepEqual(calls, ['8750/v1/photos/library'], 'raggae-read is skipped during the back-off');

    clock += READ_BACKOFF_MS;
    readUp = false;
    assert.equal((await gateway.timeline({})).from, '8750', 'down: the gateway answers');
    clock += READ_BACKOFF_MS;
    readUp = true;
    assert.equal((await gateway.timeline({})).from, '8754', 'tried again after the back-off');

    const plain = new Gateway('http://127.0.0.1:8750', async url => Response.json({ from: url.port }));
    assert.equal((await plain.library({})).from, '8750', 'no read origin: the gateway only');
    assert.throws(() => new Gateway('http://127.0.0.1:8750', fetch, { readOrigin: 'http://example.com:8754' }));
});
test('places: read from raggae-read, clustered on a screen grid, dots sized by the square root of the count', async () => {
    const urls = [];
    const gateway = new Gateway('http://127.0.0.1:8750', async url => { urls.push(url); return Response.json({ places: [] }); },
        { readOrigin: 'http://127.0.0.1:8754' });
    await gateway.places({ roots: 'F:\\Photos', sfw: 1 });
    assert.equal(urls[0].port, '8754');
    assert.equal(urls[0].pathname, '/v1/photos/places');
    assert.equal(urls[0].searchParams.get('sfw'), '1');

    const { cluster, radius, project, fitView } = require('../renderer/places');
    assert.deepEqual(project(0, 0), [1800, 900], 'equirectangular: lat / lon map linearly');
    assert.deepEqual(project(90, -180), [0, 0]);
    const places = [
        { place: 'Montréal', cc: 'CA', lat: 45.5, lon: -73.57, count: 10 },
        { place: 'Laval', cc: 'CA', lat: 45.57, lon: -73.69, count: 4 },
        { place: 'Paris', cc: 'FR', lat: 48.86, lon: 2.35, count: 3 },
        { place: 'Nowhere', cc: 'XX', lat: null, lon: null, count: 9 },
    ];
    const world = cluster(places, 1000 / 3600);         // the whole world 1000 px across
    assert.deepEqual(world.map(c => [c.count, c.places.map(p => p.place)]), [[14, ['Montréal', 'Laval']], [3, ['Paris']]]);
    assert.ok(Math.abs(world[0].x - project(45.52, -73.604)[0]) < 0.5, 'count-weighted mean position');
    const close = cluster(places, 1000 / 50);           // 5 degrees across: the towns split
    assert.equal(close.length, 3);
    assert.equal(radius(10, 10), 18);
    assert.ok(Math.abs(radius(1, 4) - (5 + 13 * 0.5)) < 1e-9, 'square root: a quarter of the count, half the size');
    const { dotCount } = require('../renderer/places');
    assert.equal(dotCount(14, 'en'), '14', 'a dot shows its photo count');
    assert.equal(dotCount(1234, 'en'), '1.2K', 'large counts stay short enough to fit a dot');
    const v = fitView(places, 2);
    assert.ok(v.x < project(0, -73.69)[0] && v.x + v.w > project(0, 2.35)[0], 'the first view shows every place');

    const world110 = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'world-110m.js'), 'utf8');
    assert.ok(world110.length < 300 * 1024, 'the outline stays small');
    const sandbox = { window: {} };
    vm.runInNewContext(world110, sandbox);
    assert.ok(sandbox.window.WORLD_110M.countries.some(c => c.iso === 'CA' && c.d.startsWith('M')));
    assert.ok(sandbox.window.WORLD_110M.countries.some(c => c.iso === 'FR'), 'France has a code (ISO_A2 is -99 in the source)');
});

test('search and "more like this" go to the gateway itself, not raggae-read', async () => {
    const calls = [];
    const gateway = new Gateway('http://127.0.0.1:8750', async url => { calls.push(url.href); return Response.json({ items: [] }); },
        { readOrigin: 'http://127.0.0.1:8754' });
    await gateway.search({ q: 'beach', sfw: 1 });
    await gateway.similar({ vw_id: '01ARZ3NDEKTSV4RRFFQ69G5FAV', sfw: 0 });
    assert.deepEqual(calls, ['http://127.0.0.1:8750/v1/photos/search?q=beach&sfw=1',
        'http://127.0.0.1:8750/v1/photos/similar?vw_id=01ARZ3NDEKTSV4RRFFQ69G5FAV&sfw=0']);
    assert.throws(() => gateway.similar({ vw_id: '../x' }));
});

test('the taste profile holds safe album photos only, and no path, name or body tag', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-photos-taste-'));
    const album = path.join(dir, 'iCloud Photos');
    const other = path.join(dir, 'Backups');
    fs.mkdirSync(album);
    fs.mkdirSync(other);
    const photo = (folder, name, image) => {
        const file = path.join(folder, `${name}.jpg`);
        if (image) fs.writeFileSync(`${file}.json`, JSON.stringify({ image }));
        return file;
    };
    const safe = photo(album, 'Alice', { NSFW: 'sfw', tags: ['1_person', 'face', 'shoulders'] });
    const unsafe = photo(album, 'unsafe', { NSFW: 'nude', tags: ['multiple_people'] });
    const untagged = photo(album, 'untagged');
    const outside = photo(other, 'outside', { NSFW: 'sfw', tags: ['multiple_people'] });
    const gone = photo(album, 'hidden', { NSFW: 'sfw', tags: ['large_text'] });
    const views = {};
    for (const [file, id] of [[safe, 'A'], [safe, 'A'], [unsafe, 'B'], [untagged, 'C'], [outside, 'D'], [gone, 'E']]) {
        addView(views, { path: file, vw_id: id, taken: '2024-05-01T10:00:00' });
    }
    try {
        const p = await build({ views, favorites: [safe, unsafe, outside], hidden: [gone] });
        assert.deepEqual(p.counts, { items: 2, plays: 3, favorites: 1, not_for_me: 1 });
        assert.deepEqual(Object.keys(p.items), ['A', 'E']);
        assert.deepEqual(Object.keys(p.affinity.keyword), ['portrait']);
        assert.deepEqual(Object.keys(p.affinity.photo_year), ['2024']);
        assert.deepEqual(Object.keys(p.anti_taste.keyword), ['text']);
        assert.ok(!/Alice|iCloud|shoulders|face/.test(JSON.stringify(p)));

        const sent = [];
        const make = origin => new Taste({ dir, settings: async () => ({ favorites: [safe] }),
            gateway: { origin, putTaste: async profile => { sent.push(profile); return { group: 'general' }; } } });
        assert.equal(await make('http://100.71.101.21:8750').send(), null, 'loopback only');
        await make('http://127.0.0.1:8750').send();
        assert.equal(sent.length, 1);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the installer gets every file the stylesheet loads (theme, tokens, fonts)', () => {
    const root = path.join(__dirname, '..');
    const listed = require('../package.json').build.files;
    const loaded = (file) => [...fs.readFileSync(file, 'utf8').matchAll(/url\(["']?([^"')]+)["']?\)/g)]
        .map(match => path.resolve(path.dirname(file), match[1]))
        .flatMap(target => [target, ...(target.endsWith('.css') ? loaded(target) : [])]);
    const files = [...new Set(loaded(path.join(root, 'renderer', 'app.css')))];
    assert.ok(files.some(file => file.endsWith('.woff2')), 'the fonts are packaged locally');
    for (const file of files) {
        const name = path.relative(root, file).replaceAll('\\', '/');
        assert.ok(fs.existsSync(file), `${name} exists (git submodule update --init)`);
        assert.ok(listed.some(entry => entry === name || (entry.endsWith('/**') && name.startsWith(entry.slice(0, -2)))), `${name} is in build.files`);
    }
});
