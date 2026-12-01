'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { Gateway, gatewayUrl, GatewayError } = require('../src/gateway');
const { boxesForPerson, frameImage, zoomAt, mapBox } = require('../src/framing');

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
    assert.equal(zoomed.scale, 100);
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
