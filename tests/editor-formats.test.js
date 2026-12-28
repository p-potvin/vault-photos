'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { zipSync, strToU8 } = require('fflate');

const formats = require('../src/editor/formats');
const { runMagick } = require('../src/editor/formats/imagemagick');

let tmpRoot;

before(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'vp-editor-formats-test-'));
});

after(async () => {
    if (tmpRoot) {
        await fs.rm(tmpRoot, { recursive: true, force: true });
    }
});

function createSolidRgba(width, height, r, g, b, a = 255) {
    const buf = Buffer.alloc(width * height * 4);
    for (let i = 0; i < buf.length; i += 4) {
        buf[i] = r;
        buf[i + 1] = g;
        buf[i + 2] = b;
        buf[i + 3] = a;
    }
    return buf;
}

function getPixel(rgba, width, x, y) {
    const idx = (y * width + x) * 4;
    return [rgba[idx], rgba[idx + 1], rgba[idx + 2], rgba[idx + 3]];
}

function createSampleLayeredDoc(width = 64, height = 48) {
    const bgRgba = createSolidRgba(width, height, 30, 60, 180, 255);
    const patchW = 24;
    const patchH = 20;
    const patchRgba = createSolidRgba(patchW, patchH, 240, 80, 40, 255);

    // Mask: left half opaque (255), right half masked out (0)
    const maskRgba = Buffer.alloc(patchW * patchH * 4);
    for (let y = 0; y < patchH; y++) {
        for (let x = 0; x < patchW; x++) {
            const v = x < patchW / 2 ? 255 : 0;
            const o = (y * patchW + x) * 4;
            maskRgba[o] = v;
            maskRgba[o + 1] = v;
            maskRgba[o + 2] = v;
            maskRgba[o + 3] = 255;
        }
    }

    const topDotW = 12;
    const topDotH = 12;
    const topDotRgba = createSolidRgba(topDotW, topDotH, 40, 220, 100, 200);

    return {
        width,
        height,
        dpi: 144,
        colorSpace: 'sRGB',
        iccProfileBase64: formats.buildStandardIccProfile('sRGB').toString('base64'),
        bitDepth: 8,
        layers: [
            {
                id: 'layer_bg',
                name: 'Background Blue',
                type: 'raster',
                visible: true,
                opacity: 1,
                blendMode: 'normal',
                x: 0,
                y: 0,
                width,
                height,
                rgbaBuffer: bgRgba,
            },
            {
                id: 'group_fx',
                name: 'Foreground Group',
                type: 'group',
                visible: true,
                opacity: 1,
                blendMode: 'pass-through',
                opened: true,
                children: [
                    {
                        id: 'layer_masked_patch',
                        name: 'Masked Coral Patch',
                        type: 'raster',
                        visible: true,
                        opacity: 1,
                        blendMode: 'normal',
                        x: 10,
                        y: 8,
                        width: patchW,
                        height: patchH,
                        rgbaBuffer: patchRgba,
                        mask: {
                            enabled: true,
                            x: 10,
                            y: 8,
                            width: patchW,
                            height: patchH,
                            defaultColor: 255,
                            rgbaBuffer: maskRgba,
                        },
                    },
                    {
                        id: 'layer_green_dot',
                        name: 'Mint Accent',
                        type: 'text',
                        visible: true,
                        opacity: 0.75,
                        blendMode: 'screen',
                        x: 40,
                        y: 24,
                        width: topDotW,
                        height: topDotH,
                        rgbaBuffer: topDotRgba,
                        textData: {
                            text: 'Hello Vault',
                            fontName: 'ArialMT',
                            fontSize: 18,
                        },
                    },
                ],
            },
        ],
        guides: [{ location: 24, direction: 'horizontal' }],
        history: [{ id: 'step_1', label: 'Open Document' }],
        warnings: [],
    };
}

/**
 * Helper that builds a real standards-compliant GIMP XCF binary (v003 32-bit RLE or v011 64-bit Zlib)
 * for deterministic multi-tile testing (cross-checked with ImageMagick `magick identify`).
 */
function buildTestXcfBuffer(options = {}) {
    const {
        version = 3,
        width = 96,
        height = 80,
        compression = 1, // 1 = RLE, 2 = Zlib
        precision = 150, // 150 = u8 gamma, 250 = u16 gamma
        iccProfile = null,
        layersTopToBottom = [],
    } = options;

    const ptrSize = version >= 11 ? 8 : 4;
    const chunks = [];
    let cursor = 0;

    function pushBuf(b) {
        chunks.push(b);
        cursor += b.length;
    }
    function u32(v) {
        const b = Buffer.alloc(4);
        b.writeUInt32BE(v >>> 0, 0);
        return b;
    }
    function i32(v) {
        const b = Buffer.alloc(4);
        b.writeInt32BE(v, 0);
        return b;
    }
    function ptrBuf(v) {
        if (ptrSize === 8) {
            const b = Buffer.alloc(8);
            b.writeUInt32BE(Math.floor(v / 0x100000000), 0);
            b.writeUInt32BE(v >>> 0, 4);
            return b;
        }
        return u32(v);
    }
    function xcfStr(s) {
        if (!s) return u32(0);
        const utf = Buffer.from(`${s}\0`, 'utf8');
        return Buffer.concat([u32(utf.length), utf]);
    }
    function prop(type, payload) {
        return Buffer.concat([u32(type), u32(payload.length), payload]);
    }

    function encodeXcfRlePlane(planeBytes) {
        // Encode arbitrary plane using valid XCF RLE long-literal (opcode 128) chunks
        const out = [];
        let p = 0;
        while (p < planeBytes.length) {
            const step = Math.min(4096, planeBytes.length - p);
            const hdr = Buffer.alloc(3);
            hdr[0] = 128;
            hdr.writeUInt16BE(step, 1);
            out.push(hdr, planeBytes.subarray(p, p + step));
            p += step;
        }
        return Buffer.concat(out);
    }

    function encodeTilesForBuffer(pixelBytes, lw, lh, bpp) {
        const cols = Math.ceil(lw / 64);
        const rows = Math.ceil(lh / 64);
        const encodedTiles = [];
        for (let ty = 0; ty < rows; ty++) {
            for (let tx = 0; tx < cols; tx++) {
                const x0 = tx * 64;
                const y0 = ty * 64;
                const tw = Math.min(64, lw - x0);
                const th = Math.min(64, lh - y0);
                const rawTile = Buffer.alloc(tw * th * bpp);
                for (let py = 0; py < th; py++) {
                    for (let px = 0; px < tw; px++) {
                        const sOff = ((y0 + py) * lw + (x0 + px)) * bpp;
                        const dOff = (py * tw + px) * bpp;
                        pixelBytes.copy(rawTile, dOff, sOff, sOff + bpp);
                    }
                }
                if (compression === 0) {
                    encodedTiles.push(rawTile);
                } else if (compression === 2) {
                    encodedTiles.push(zlib.deflateSync(rawTile));
                } else {
                    const planes = [];
                    const tilePixels = tw * th;
                    for (let b = 0; b < bpp; b++) {
                        const plane = Buffer.alloc(tilePixels);
                        for (let k = 0; k < tilePixels; k++) {
                            plane[k] = rawTile[k * bpp + b];
                        }
                        planes.push(encodeXcfRlePlane(plane));
                    }
                    encodedTiles.push(Buffer.concat(planes));
                }
            }
        }
        return encodedTiles;
    }

    // 1. Magic + Header
    const magic = version === 0
        ? Buffer.from('gimp xcf file\0', 'ascii')
        : Buffer.from(`gimp xcf v${String(version).padStart(3, '0')}\0`, 'ascii');
    pushBuf(magic);
    pushBuf(u32(width));
    pushBuf(u32(height));
    pushBuf(u32(0)); // RGB base_type
    if (version >= 4) {
        pushBuf(u32(precision));
    }

    // 2. Image properties
    pushBuf(prop(17, Buffer.from([compression]))); // PROP_COMPRESSION
    const resBuf = Buffer.alloc(8);
    resBuf.writeFloatBE(300, 0);
    resBuf.writeFloatBE(300, 4);
    pushBuf(prop(19, resBuf)); // PROP_RESOLUTION = 300 DPI
    if (iccProfile) {
        const parasite = Buffer.concat([
            xcfStr('icc-profile'),
            u32(1),
            u32(iccProfile.length),
            iccProfile,
        ]);
        pushBuf(prop(21, parasite));
    }
    pushBuf(prop(0, Buffer.alloc(0))); // PROP_END

    // Reserve layer pointer table + zero terminator + channel zero terminator
    const layerTableOffset = cursor;
    const layerPtrPlaceholders = [];
    for (let i = 0; i < layersTopToBottom.length; i++) {
        const ph = Buffer.alloc(ptrSize);
        layerPtrPlaceholders.push(ph);
        pushBuf(ph);
    }
    pushBuf(ptrBuf(0)); // end of layers
    pushBuf(ptrBuf(0)); // end of channels
    void layerTableOffset;

    const bps = precision === 250 ? 2 : 1;

    function writeHierarchyBlock(pixelBytes, lw, lh, bpp) {
        const hOffset = cursor;
        pushBuf(u32(lw));
        pushBuf(u32(lh));
        pushBuf(u32(bpp));
        const levelPtrPh = Buffer.alloc(ptrSize);
        pushBuf(levelPtrPh);
        pushBuf(ptrBuf(0)); // end of levels

        const levelOffset = cursor;
        ptrBuf(levelOffset).copy(levelPtrPh);

        const encodedTiles = lw > 0 && lh > 0 ? encodeTilesForBuffer(pixelBytes, lw, lh, bpp) : [];
        pushBuf(u32(lw));
        pushBuf(u32(lh));
        const tilePhs = encodedTiles.map(() => {
            const ph = Buffer.alloc(ptrSize);
            pushBuf(ph);
            return ph;
        });
        pushBuf(ptrBuf(0)); // end of tiles

        for (let t = 0; t < encodedTiles.length; t++) {
            ptrBuf(cursor).copy(tilePhs[t]);
            pushBuf(encodedTiles[t]);
        }
        return hOffset;
    }

    for (let i = 0; i < layersTopToBottom.length; i++) {
        const spec = layersTopToBottom[i];
        ptrBuf(cursor).copy(layerPtrPlaceholders[i]);

        const lw = spec.isGroup ? 0 : spec.width;
        const lh = spec.isGroup ? 0 : spec.height;
        pushBuf(u32(lw));
        pushBuf(u32(lh));
        pushBuf(u32(1)); // RGBA layer type
        pushBuf(xcfStr(spec.name));

        // Layer properties
        pushBuf(prop(6, u32(Math.round((spec.opacity ?? 1) * 255)))); // PROP_OPACITY
        pushBuf(prop(7, u32(spec.visible === false ? 0 : 1))); // PROP_VISIBLE
        pushBuf(prop(15, Buffer.concat([i32(spec.x || 0), i32(spec.y || 0)]))); // PROP_OFFSETS
        pushBuf(prop(21, u32(spec.modeId ?? 28))); // PROP_MODE
        if (spec.maskBytes) {
            pushBuf(prop(11, u32(spec.applyMask === false ? 0 : 1))); // PROP_APPLY_MASK
        }
        if (spec.isGroup) {
            pushBuf(prop(29, Buffer.alloc(0))); // PROP_GROUP_ITEM
            pushBuf(prop(31, u32(1))); // expanded
        }
        if (Array.isArray(spec.itemPath)) {
            pushBuf(prop(30, Buffer.concat(spec.itemPath.map(idx => u32(idx)))));
        }
        pushBuf(prop(0, Buffer.alloc(0))); // PROP_END

        const hPtrPh = Buffer.alloc(ptrSize);
        const mPtrPh = Buffer.alloc(ptrSize);
        pushBuf(hPtrPh);
        pushBuf(mPtrPh);

        const bpp = 4 * bps;
        const dummyPixels = spec.pixelBytes || Buffer.alloc(Math.max(1, lw) * Math.max(1, lh) * bpp);
        const hOffset = writeHierarchyBlock(dummyPixels, Math.max(1, lw), Math.max(1, lh), bpp);
        ptrBuf(hOffset).copy(hPtrPh);

        if (spec.maskBytes) {
            const maskChanOffset = cursor;
            ptrBuf(maskChanOffset).copy(mPtrPh);
            pushBuf(u32(lw));
            pushBuf(u32(lh));
            pushBuf(xcfStr(`${spec.name} mask`));
            pushBuf(prop(0, Buffer.alloc(0)));
            const mhPtrPh = Buffer.alloc(ptrSize);
            pushBuf(mhPtrPh);
            const mhOffset = writeHierarchyBlock(spec.maskBytes, lw, lh, bps);
            ptrBuf(mhOffset).copy(mhPtrPh);
        } else {
            ptrBuf(0).copy(mPtrPh);
        }
    }

    return Buffer.concat(chunks);
}

test('format catalog, dialog filters, read-only guardrails, and sidecar validity enforcement', async () => {
    const catalog = formats.listSupportedFormats();
    assert.ok(catalog.length >= 16);

    const xcfEntry = formats.getFormatForPath('artwork.xcf');
    const kraEntry = formats.getFormatForPath('painting.kra');
    const psdEntry = formats.getFormatForPath('layout.psb');
    assert.equal(xcfEntry.canImport, true);
    assert.equal(xcfEntry.canExport, false);
    assert.equal(kraEntry.canImport, true);
    assert.equal(kraEntry.canExport, false);
    assert.equal(psdEntry.layeredExport, true);

    const exportFilters = formats.buildFileDialogFilters('export');
    const allExportExts = exportFilters[0].extensions;
    assert.ok(!allExportExts.includes('xcf'));
    assert.ok(!allExportExts.includes('kra'));
    assert.ok(allExportExts.includes('psd'));
    assert.ok(allExportExts.includes('ora'));
    assert.ok(allExportExts.includes('vpdoc'));
    assert.ok(allExportExts.includes('avif'));
    assert.ok(allExportExts.includes('jxl'));

    const doc = createSampleLayeredDoc(16, 16);
    await assert.rejects(
        formats.exportDocument(doc, path.join(tmpRoot, 'readonly.xcf')),
        (err) => err.code === 'READ_ONLY_FORMAT'
    );
    await assert.rejects(
        formats.exportDocument(doc, path.join(tmpRoot, 'readonly.kra')),
        (err) => err.code === 'READ_ONLY_FORMAT'
    );
    await assert.rejects(
        formats.exportDocument(doc, path.join(tmpRoot, 'readonly.svg')),
        (err) => err.code === 'READ_ONLY_FORMAT'
    );
    await assert.rejects(
        formats.exportDocument(doc, path.join(tmpRoot, 'unknown.xyz')),
        (err) => err.code === 'UNSUPPORTED_FORMAT'
    );
    await assert.rejects(
        formats.exportDocument({ width: 0, height: 10, layers: [] }, path.join(tmpRoot, 'zero.png')),
        /positive width and height/
    );

    // Media sidecar validity flag (`isValid: false` skipped without spawning ImageMagick)
    const badFile = path.join(tmpRoot, 'corrupt_photo.png');
    await fs.writeFile(badFile, 'not a valid png');
    await fs.writeFile(
        `${badFile}.json`,
        JSON.stringify({
            isValid: false,
            isValidReason: 'truncated_idat',
            isValidCheckedAt: new Date(Date.now() + 60_000).toISOString(),
        }),
        'utf8'
    );
    await assert.rejects(
        formats.importDocument(badFile),
        (err) => err.code === 'INVALID_MEDIA_SIDECAR' && /truncated_idat/.test(err.message)
    );
});

test('PSD and PSB layered round-trip preserves groups, blend modes, offsets, masks, text metadata, DPI, and Display P3 ICC', async () => {
    const doc = createSampleLayeredDoc(64, 48);
    formats.assignColorProfile(doc, 'Display P3');

    const psdPath = path.join(tmpRoot, 'roundtrip.psd');
    const psbPath = path.join(tmpRoot, 'roundtrip.psb');

    const psdWriteRes = await formats.exportDocument(doc, psdPath);
    assert.equal(psdWriteRes.format, 'psd');

    const psbWriteRes = await formats.exportDocument(doc, psbPath);
    assert.equal(psbWriteRes.format, 'psb');
    const psbHeader = await fs.readFile(psbPath);
    assert.equal(psbHeader.toString('ascii', 0, 4), '8BPS');
    assert.equal(psbHeader.readUInt16BE(4), 2, 'PSB header version must be 2');

    // Extensionless magic-byte sniffing for PSD
    const noExtPsd = path.join(tmpRoot, 'magic_sniffed_psd_file');
    await fs.copyFile(psdPath, noExtPsd);
    const sniffedDoc = await formats.importDocument(noExtPsd);
    assert.equal(sniffedDoc.sourceFormat, 'psd');
    assert.equal(sniffedDoc.layers.length, 2);

    for (const targetPath of [psdPath, psbPath]) {
        const imported = await formats.importDocument(targetPath);
        assert.equal(imported.width, 64);
        assert.equal(imported.height, 48);
        assert.equal(imported.dpi, 144);
        assert.equal(imported.colorSpace, 'Display P3');
        assert.equal(imported.layers.length, 2);

        const [bg, group] = imported.layers;
        assert.equal(bg.name, 'Background Blue');
        assert.deepEqual(getPixel(bg.rgbaBuffer, bg.width, 2, 2), [30, 60, 180, 255]);

        assert.equal(group.type, 'group');
        assert.equal(group.blendMode, 'pass-through');
        assert.equal(group.children.length, 2);

        const [maskedPatch, textLayer] = group.children;
        assert.equal(maskedPatch.x, 10);
        assert.equal(maskedPatch.y, 8);
        assert.ok(maskedPatch.mask, 'layer mask should round-trip in PSD/PSB');
        assert.equal(maskedPatch.mask.rgbaBuffer[0], 255, 'left half of mask is opaque');
        assert.equal(maskedPatch.mask.rgbaBuffer[(0 * 24 + 20) * 4], 0, 'right half of mask is transparent');

        assert.equal(textLayer.type, 'text');
        assert.equal(textLayer.blendMode, 'screen');
        assert.equal(textLayer.textData.text, 'Hello Vault');
        assert.ok(Math.abs(textLayer.opacity - 0.75) < 0.01);

        // Verify composite matches original document composite
        const expectedFlat = formats.compositeDocumentToRgba(doc);
        const actualFlat = formats.compositeDocumentToRgba(imported);
        // Inside unmasked left half of patch (x=14, y=12) -> coral [240, 80, 40, 255]
        assert.deepEqual(getPixel(actualFlat, 64, 14, 12), [240, 80, 40, 255]);
        // Inside masked-out right half of patch (x=28, y=12) -> background blue [30, 60, 180, 255]
        assert.deepEqual(getPixel(actualFlat, 64, 28, 12), [30, 60, 180, 255]);
        assert.deepEqual(getPixel(actualFlat, 64, 44, 28), getPixel(expectedFlat, 64, 44, 28));
    }
});

test('GIMP XCF pure-JS layered reader decodes v003 32-bit RLE multi-tile + masks AND v011 64-bit Zlib 16-bit groups + ICC', async () => {
    // 1. Multi-tile 96x80 v003 RLE XCF (crosses 64x64 tile boundary in X and Y)
    const bgPixels = createSolidRgba(96, 80, 20, 40, 100, 255);
    const fgW = 40, fgH = 36;
    const fgPixels = createSolidRgba(fgW, fgH, 220, 180, 20, 255);
    const fgMask = Buffer.alloc(fgW * fgH);
    for (let y = 0; y < fgH; y++) {
        for (let x = 0; x < fgW; x++) {
            fgMask[y * fgW + x] = x < 20 ? 255 : 0;
        }
    }

    const xcfV3Buf = buildTestXcfBuffer({
        version: 3,
        width: 96,
        height: 80,
        compression: 1, // RLE
        layersTopToBottom: [
            {
                name: 'Top Masked Gold',
                width: fgW,
                height: fgH,
                x: 50,
                y: 40,
                opacity: 1,
                visible: true,
                modeId: 28, // normal
                pixelBytes: fgPixels,
                maskBytes: fgMask,
                applyMask: true,
            },
            {
                name: 'Bottom Navy',
                width: 96,
                height: 80,
                x: 0,
                y: 0,
                opacity: 1,
                visible: true,
                modeId: 28,
                pixelBytes: bgPixels,
            },
        ],
    });

    const xcfV3Path = path.join(tmpRoot, 'multi_tile_v3.xcf');
    await fs.writeFile(xcfV3Path, xcfV3Buf);

    // Cross-verify our XCF fixture with ImageMagick `magick identify` to prove binary compliance!
    const { stdout: imIdentify } = await runMagick(['identify', '-format', '%m %wx%h\n', `${xcfV3Path}[0]`]);
    assert.match(imIdentify.trim(), /^XCF 96x80/);

    const importedV3 = await formats.importDocument(xcfV3Path);
    assert.equal(importedV3.width, 96);
    assert.equal(importedV3.height, 80);
    assert.equal(importedV3.dpi, 300);
    assert.equal(importedV3.layers.length, 2);
    // Top-to-bottom XCF order must be reversed to bottom-to-top normalized order!
    assert.equal(importedV3.layers[0].name, 'Bottom Navy');
    assert.equal(importedV3.layers[1].name, 'Top Masked Gold');
    assert.equal(importedV3.layers[1].x, 50);
    assert.equal(importedV3.layers[1].y, 40);
    assert.ok(importedV3.layers[1].mask);

    const flatV3 = formats.compositeDocumentToRgba(importedV3);
    // Tile (1, 1) quadrant pixel at (90, 75) -> Bottom Navy [20, 40, 100, 255] (since x=90 is in masked-out half of Top Gold!)
    assert.deepEqual(getPixel(flatV3, 96, 90, 75), [20, 40, 100, 255]);
    // Unmasked half of Top Gold at (60, 68) -> [220, 180, 20, 255]
    assert.deepEqual(getPixel(flatV3, 96, 60, 68), [220, 180, 20, 255]);

    // 2. GIMP 2.10+ v011 64-bit pointer, 16-bit precision (250), Zlib tiles (compression=2), nested group + Display P3 ICC parasite
    const u16Bg = Buffer.alloc(32 * 32 * 8);
    for (let i = 0; i < 32 * 32; i++) {
        u16Bg.writeUInt16BE(10 * 257, i * 8);
        u16Bg.writeUInt16BE(200 * 257, i * 8 + 2);
        u16Bg.writeUInt16BE(90 * 257, i * 8 + 4);
        u16Bg.writeUInt16BE(65535, i * 8 + 6);
    }
    const u16Child = Buffer.alloc(16 * 16 * 8);
    for (let i = 0; i < 16 * 16; i++) {
        u16Child.writeUInt16BE(250 * 257, i * 8);
        u16Child.writeUInt16BE(30 * 257, i * 8 + 2);
        u16Child.writeUInt16BE(120 * 257, i * 8 + 4);
        u16Child.writeUInt16BE(65535, i * 8 + 6);
    }

    const xcfV11Buf = buildTestXcfBuffer({
        version: 11,
        width: 32,
        height: 32,
        compression: 2, // Zlib
        precision: 250, // 16-bit gamma
        iccProfile: formats.buildStandardIccProfile('Display P3'),
        layersTopToBottom: [
            {
                name: 'FX Folder',
                isGroup: true,
                itemPath: [0],
                modeId: 61, // GIMP_LAYER_MODE_PASS_THROUGH
                opacity: 1,
                visible: true,
            },
            {
                name: 'Grouped Magenta',
                width: 16,
                height: 16,
                x: 8,
                y: 8,
                itemPath: [0, 0],
                modeId: 30, // GIMP_LAYER_MODE_MULTIPLY
                opacity: 1,
                visible: true,
                pixelBytes: u16Child,
            },
            {
                name: 'Base Emerald',
                width: 32,
                height: 32,
                x: 0,
                y: 0,
                itemPath: [1],
                modeId: 28,
                opacity: 1,
                visible: true,
                pixelBytes: u16Bg,
            },
        ],
    });

    const xcfV11Path = path.join(tmpRoot, 'gimp210_v11_zlib.xcf');
    await fs.writeFile(xcfV11Path, xcfV11Buf);

    const importedV11 = await formats.importDocument(xcfV11Path);
    assert.equal(importedV11.bitDepth, 16);
    assert.equal(importedV11.colorSpace, 'Display P3');
    assert.equal(importedV11.layers.length, 2);
    assert.equal(importedV11.layers[0].name, 'Base Emerald');
    assert.equal(importedV11.layers[1].type, 'group');
    assert.equal(importedV11.layers[1].name, 'FX Folder');
    assert.equal(importedV11.layers[1].children.length, 1);
    assert.equal(importedV11.layers[1].children[0].name, 'Grouped Magenta');
    assert.equal(importedV11.layers[1].children[0].blendMode, 'multiply');
    assert.deepEqual(getPixel(importedV11.layers[1].children[0].rgbaBuffer, 16, 4, 4), [250, 30, 120, 255]);
});

test('Krita .kra reader decodes VERSION 2 64x64 LZF tiles, PNG layers, transparency masks, groups, and mergedimage.png fallback', async () => {
    // Verify pure-JS LibLZF round-trip on structured & high-entropy data first
    const pattern = Buffer.alloc(16384);
    for (let i = 0; i < pattern.length; i++) {
        pattern[i] = (i % 19 < 12) ? (i & 3) * 60 : ((i * 73 + 17) & 0xff);
    }
    const compressedLzf = formats.lzfCompress(pattern);
    assert.ok(compressedLzf.length < pattern.length);
    const decompressedLzf = formats.lzfDecompress(compressedLzf, pattern.length);
    assert.deepEqual(decompressedLzf, pattern);

    // 1. Multi-tile 100x70 Krita .kra archive with LZF BGRA tiles + PNG layer + group + Display P3 ICC
    const canvasW = 100, canvasH = 70;
    const baseRgba = createSolidRgba(canvasW, canvasH, 25, 110, 210, 255);
    const baseTiles = formats.encodeKritaTileStream(baseRgba, canvasW, canvasH, {
        compression: 'LZF',
        kisCompressor2: true,
    });

    const topPatchRgba = createSolidRgba(30, 24, 245, 190, 15, 255);
    const topPatchPng = formats.encodeRgbaToPng(topPatchRgba, 30, 24);

    // 1-byte ALPHA Krita transparency mask (left 15px visible=255, right 15px hidden=0)
    const maskTileAlpha = Buffer.alloc(64 * 64, 0);
    for (let y = 0; y < 24; y++) {
        for (let x = 0; x < 15; x++) {
            maskTileAlpha[y * 64 + x] = 255;
        }
    }
    const compressedMask = formats.lzfCompress(maskTileAlpha);
    const maskPayload = Buffer.concat([Buffer.from([1]), compressedMask]);
    const maskStream = Buffer.concat([
        Buffer.from(`VERSION 2\nTILEWIDTH 64\nTILEHEIGHT 64\nPIXELSIZE 1\nDATA 1\n0,0,LZF,${maskPayload.length}\n`, 'ascii'),
        maskPayload,
    ]);

    const mainDocXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE DOC PUBLIC '-//KDE//DTD krita 2.0//EN' 'http://www.calligra.org/DTD/krita-2.0.dtd'>
<DOC xmlns="http://www.calligra.org/DTD/krita">
  <IMAGE name="TestPainting" width="${canvasW}" height="${canvasH}" x-res="300" y-res="300" colorspacename="RGBA" profile="Display P3">
    <layers>
      <layer name="Top Group" nodetype="grouplayer" visible="1" opacity="255" compositeop="normal" passthrough="1">
        <layers>
          <layer name="PNG Gold Patch" nodetype="paintlayer" filename="layer3" x="20" y="15" visible="1" opacity="255" compositeop="normal">
            <masks>
              <mask name="Half Mask" nodetype="transparencymask" filename="mask1" x="20" y="15" visible="1" />
            </masks>
          </layer>
        </layers>
      </layer>
      <layer name="LZF Base Sky" nodetype="paintlayer" filename="layer2" x="0" y="0" visible="1" opacity="255" compositeop="normal" />
    </layers>
  </IMAGE>
</DOC>`;

    const p3Icc = formats.buildStandardIccProfile('Display P3');
    const kraZip = zipSync({
        mimetype: [strToU8('application/x-krita'), { level: 0 }],
        'maindoc.xml': strToU8(mainDocXml),
        'TestPainting/annotations/icc': new Uint8Array(p3Icc),
        'TestPainting/layers/layer2': new Uint8Array(baseTiles),
        'TestPainting/layers/layer3': new Uint8Array(topPatchPng),
        'TestPainting/layers/mask1': new Uint8Array(maskStream),
    });

    const kraPath = path.join(tmpRoot, 'krita_lzf_and_png.kra');
    await fs.writeFile(kraPath, Buffer.from(kraZip));

    const importedKra = await formats.importDocument(kraPath);
    assert.equal(importedKra.width, canvasW);
    assert.equal(importedKra.height, canvasH);
    assert.equal(importedKra.dpi, 300);
    assert.equal(importedKra.colorSpace, 'Display P3');
    assert.equal(importedKra.layers.length, 2);
    assert.equal(importedKra.layers[0].name, 'LZF Base Sky');
    assert.equal(importedKra.layers[1].type, 'group');
    assert.equal(importedKra.layers[1].children[0].name, 'PNG Gold Patch');

    // Verify BGRA -> RGBA conversion across 64x64 tile boundary at (85, 65)
    assert.deepEqual(getPixel(importedKra.layers[0].rgbaBuffer, canvasW, 85, 65), [25, 110, 210, 255]);

    const flatKra = formats.compositeDocumentToRgba(importedKra);
    // Unmasked left half of PNG Gold Patch at (25, 20) -> [245, 190, 15, 255]
    assert.deepEqual(getPixel(flatKra, canvasW, 25, 20), [245, 190, 15, 255]);
    // Masked-out right half at (42, 20) -> Base Sky [25, 110, 210, 255]
    assert.deepEqual(getPixel(flatKra, canvasW, 42, 20), [25, 110, 210, 255]);

    // 2. Fallback to mergedimage.png when layers have no raster tiles (e.g. vector-only / missing layer data)
    const fallbackRgba = createSolidRgba(40, 30, 180, 45, 95, 255);
    const fallbackPng = formats.encodeRgbaToPng(fallbackRgba, 40, 30);
    const vectorOnlyXml = `<?xml version="1.0" encoding="UTF-8"?>
<DOC><IMAGE name="VecOnly" width="40" height="30" colorspacename="RGBA"><layers>
  <layer name="Vector Shape" nodetype="shapelayer" filename="missing_shape" visible="1" opacity="255" />
</layers></IMAGE></DOC>`;
    const fallbackKraZip = zipSync({
        mimetype: [strToU8('application/x-krita'), { level: 0 }],
        'maindoc.xml': strToU8(vectorOnlyXml),
        'mergedimage.png': new Uint8Array(fallbackPng),
    });
    const fallbackKraPath = path.join(tmpRoot, 'fallback_merged.kra');
    await fs.writeFile(fallbackKraPath, Buffer.from(fallbackKraZip));

    const importedFallback = await formats.importDocument(fallbackKraPath);
    assert.equal(importedFallback.width, 40);
    assert.equal(importedFallback.height, 30);
    assert.equal(importedFallback.layers.length, 1);
    assert.deepEqual(getPixel(importedFallback.layers[0].rgbaBuffer, 40, 10, 10), [180, 45, 95, 255]);
    assert.ok(importedFallback.warnings.some(w => /mergedimage\.png fallback/i.test(w)));
});

test('OpenRaster (.ora) round-trip validates uncompressed first-entry mimetype, thumbnail <=256px, groups, masks, and ICC', async () => {
    // Use 320x200 canvas so Thumbnails/thumbnail.png downscaling to <= 256px is explicitly exercised!
    const doc = createSampleLayeredDoc(320, 200);
    formats.assignColorProfile(doc, 'Display P3');

    const oraPath = path.join(tmpRoot, 'project.ora');
    await formats.exportDocument(doc, oraPath);

    const rawOra = await fs.readFile(oraPath);
    // ZIP Local File Header: PK\x03\x04, compression method at offset 8..9 (uint16LE) MUST be 0 (Store), filename at offset 30 MUST be 'mimetype'
    assert.equal(rawOra.toString('ascii', 0, 4), 'PK\x03\x04');
    assert.equal(rawOra.readUInt16LE(8), 0, 'OpenRaster mimetype entry must use ZIP compression method 0 (uncompressed)');
    const fnLen = rawOra.readUInt16LE(26);
    const extraLen = rawOra.readUInt16LE(28);
    assert.equal(rawOra.toString('ascii', 30, 30 + fnLen), 'mimetype');
    assert.equal(
        rawOra.toString('ascii', 30 + fnLen + extraLen, 30 + fnLen + extraLen + 16),
        'image/openraster'
    );

    // Check thumbnail dimensions inside the archive
    const { unzipSync } = require('fflate');
    const oraEntries = unzipSync(new Uint8Array(rawOra));
    assert.ok(oraEntries['mergedimage.png']);
    assert.ok(oraEntries['Thumbnails/thumbnail.png']);
    const thumbDecoded = formats.decodePngToRgba(oraEntries['Thumbnails/thumbnail.png']);
    assert.equal(thumbDecoded.width, 256);
    assert.equal(thumbDecoded.height, 160);

    const imported = await formats.importDocument(oraPath);
    assert.equal(imported.width, 320);
    assert.equal(imported.height, 200);
    assert.equal(imported.dpi, 144);
    assert.equal(imported.colorSpace, 'Display P3');
    assert.equal(imported.layers.length, 2);
    assert.equal(imported.layers[0].name, 'Background Blue');
    assert.equal(imported.layers[1].type, 'group');
    assert.equal(imported.layers[1].children.length, 2);
    assert.equal(imported.layers[1].children[1].blendMode, 'screen');

    const origFlat = formats.compositeDocumentToRgba(doc);
    const roundFlat = formats.compositeDocumentToRgba(imported);
    assert.deepEqual(roundFlat, origFlat, 'OpenRaster pixel composite should round-trip losslessly');
});

test('Vault Photos native .vpdoc round-trip preserves layers, 16-bit samples, >1.0 HDR Float32 radiance, guides, and history', async () => {
    const doc = createSampleLayeredDoc(48, 32);
    // Attach 16-bit samples on background layer
    const u16Samples = new Uint16Array(48 * 32 * 4);
    for (let i = 0; i < u16Samples.length; i += 4) {
        u16Samples[i] = 12345;
        u16Samples[i + 1] = 23456;
        u16Samples[i + 2] = 54321;
        u16Samples[i + 3] = 65535;
    }
    doc.layers[0].uint16Data = u16Samples;

    // Attach >1.0 HDR Float32 scene radiance
    const hdr = new Float32Array(48 * 32 * 4);
    for (let i = 0; i < hdr.length; i += 4) {
        hdr[i] = 4.75;   // > 1.0 super-white highlight
        hdr[i + 1] = 2.125;
        hdr[i + 2] = 0.375;
        hdr[i + 3] = 1.0;
    }
    doc.hdrFloatData = hdr;
    doc.bitDepth = 32;

    const vpdocPath = path.join(tmpRoot, 'lossless_scene.vpdoc');
    await formats.exportDocument(doc, vpdocPath);

    const imported = await formats.importDocument(vpdocPath);
    assert.equal(imported.width, 48);
    assert.equal(imported.height, 32);
    assert.equal(imported.bitDepth, 32);
    assert.equal(imported.dpi, 144);
    assert.deepEqual(imported.guides, [{ location: 24, direction: 'horizontal' }]);
    assert.deepEqual(imported.history, [{ id: 'step_1', label: 'Open Document' }]);

    assert.ok(imported.layers[0].uint16Data instanceof Uint16Array);
    assert.equal(imported.layers[0].uint16Data[0], 12345);
    assert.equal(imported.layers[0].uint16Data[1], 23456);
    assert.equal(imported.layers[0].uint16Data[2], 54321);

    assert.ok(imported.hdrFloatData instanceof Float32Array);
    assert.equal(imported.hdrFloatData[0], 4.75);
    assert.equal(imported.hdrFloatData[1], 2.125);
    assert.equal(imported.hdrFloatData[2], 0.375);
});

test('OpenEXR (.exr) and Radiance (.hdr) round-trip preserves >1.0 HDR float highlights and tone-maps 8-bit preview', async () => {
    const w = 32, h = 24;
    const hdrData = new Float32Array(w * h * 4);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const idx = (y * w + x) * 4;
            if (x < w / 2) {
                // Bright HDR sun highlight > 1.0
                hdrData[idx] = 3.5;
                hdrData[idx + 1] = 1.75;
                hdrData[idx + 2] = 0.25;
                hdrData[idx + 3] = 1.0;
            } else {
                // Diffuse midtone
                hdrData[idx] = 0.2;
                hdrData[idx + 1] = 0.4;
                hdrData[idx + 2] = 0.6;
                hdrData[idx + 3] = 1.0;
            }
        }
    }

    const hdrDoc = {
        width: w,
        height: h,
        dpi: 72,
        colorSpace: 'Linear sRGB',
        bitDepth: 32,
        hdrFloatData: hdrData,
        layers: [{
            id: 'layer_1',
            name: 'HDR Scene',
            type: 'raster',
            visible: true,
            opacity: 1,
            blendMode: 'normal',
            x: 0,
            y: 0,
            width: w,
            height: h,
            rgbaBuffer: createSolidRgba(w, h, 128, 128, 128, 255),
        }],
    };

    const exrPath = path.join(tmpRoot, 'sunlight.exr');
    const hdrPath = path.join(tmpRoot, 'sunlight.hdr');
    await formats.exportDocument(hdrDoc, exrPath);
    await formats.exportDocument(hdrDoc, hdrPath);

    const importedExr = await formats.importDocument(exrPath);
    assert.equal(importedExr.bitDepth, 32);
    assert.ok(importedExr.hdrFloatData instanceof Float32Array);
    assert.ok(Math.abs(importedExr.hdrFloatData[0] - 3.5) < 0.01, `EXR should preserve 3.5 float, got ${importedExr.hdrFloatData[0]}`);
    assert.ok(Math.abs(importedExr.hdrFloatData[1] - 1.75) < 0.01);
    const midIdx = (10 * w + 24) * 4;
    assert.ok(Math.abs(importedExr.hdrFloatData[midIdx + 2] - 0.6) < 0.01);
    // 8-bit tone-mapped preview has valid bright pixel without wrapping
    assert.ok(importedExr.layers[0].rgbaBuffer[0] > 200);

    const importedHdr = await formats.importDocument(hdrPath);
    assert.equal(importedHdr.bitDepth, 32);
    assert.ok(importedHdr.hdrFloatData instanceof Float32Array);
    // Radiance RGBE shared-exponent encoding has ~1-2% mantissa precision, still well above 3.3 (> 1.0!)
    assert.ok(importedHdr.hdrFloatData[0] > 3.3 && importedHdr.hdrFloatData[0] < 3.7, `RGBE .hdr peak=${importedHdr.hdrFloatData[0]}`);
});

test('16-bit TIFF, AVIF, JXL, WebP, PNG, JPEG, SVG, and PDF round-trip via ImageMagick Q16-HDRI', async () => {
    // 1. 16-bit TIFF exact precision round-trip
    const w16 = 24, h16 = 16;
    const u16 = new Uint16Array(w16 * h16 * 4);
    for (let i = 0; i < u16.length; i += 4) {
        u16[i] = 12345;     // Not a multiple of 257 (8-bit quantized would be 48*257 = 12336)
        u16[i + 1] = 43210; // 8-bit quantized would be 168*257 = 43176
        u16[i + 2] = 55555;
        u16[i + 3] = 65535;
    }
    const doc16 = {
        width: w16,
        height: h16,
        dpi: 300,
        colorSpace: 'sRGB',
        bitDepth: 16,
        layers: [{
            id: 'layer_1',
            name: '16-bit Master',
            type: 'raster',
            visible: true,
            opacity: 1,
            blendMode: 'normal',
            x: 0,
            y: 0,
            width: w16,
            height: h16,
            rgbaBuffer: createSolidRgba(w16, h16, 48, 168, 216, 255),
            uint16Data: u16,
        }],
    };
    const tiff16Path = path.join(tmpRoot, 'master16.tiff');
    await formats.exportDocument(doc16, tiff16Path, { bitDepth: 16 });
    const importedTiff16 = await formats.importDocument(tiff16Path);
    assert.equal(importedTiff16.bitDepth, 16);
    assert.ok(importedTiff16.layers[0].uint16Data instanceof Uint16Array);
    assert.equal(importedTiff16.layers[0].uint16Data[0], 12345, '16-bit TIFF must preserve sub-8-bit sample 12345');
    assert.equal(importedTiff16.layers[0].uint16Data[1], 43210, '16-bit TIFF must preserve sub-8-bit sample 43210');

    // 2. Next-gen & raster exports with transparency: PNG, WebP, AVIF, JXL, plus opaque JPEG & PDF
    const alphaW = 32, alphaH = 32;
    const alphaRgba = Buffer.alloc(alphaW * alphaH * 4);
    for (let y = 0; y < alphaH; y++) {
        for (let x = 0; x < alphaW; x++) {
            const o = (y * alphaW + x) * 4;
            if (x < 16) {
                alphaRgba[o] = 220;
                alphaRgba[o + 1] = 40;
                alphaRgba[o + 2] = 60;
                alphaRgba[o + 3] = 255;
            } else {
                alphaRgba[o] = 0;
                alphaRgba[o + 1] = 0;
                alphaRgba[o + 2] = 0;
                alphaRgba[o + 3] = 0;
            }
        }
    }
    const alphaDoc = {
        width: alphaW,
        height: alphaH,
        dpi: 96,
        colorSpace: 'sRGB',
        bitDepth: 8,
        layers: [{
            id: 'layer_1',
            name: 'Split Alpha',
            type: 'raster',
            visible: true,
            opacity: 1,
            blendMode: 'normal',
            x: 0,
            y: 0,
            width: alphaW,
            height: alphaH,
            rgbaBuffer: alphaRgba,
        }],
    };

    for (const ext of ['.png', '.webp', '.avif', '.jxl']) {
        const outFile = path.join(tmpRoot, `nextgen_test${ext}`);
        await formats.exportDocument(alphaDoc, outFile, { quality: 95 });
        const reimported = await formats.importDocument(outFile);
        assert.equal(reimported.width, alphaW, `${ext} width`);
        assert.equal(reimported.height, alphaH, `${ext} height`);
        const leftPx = getPixel(reimported.layers[0].rgbaBuffer, alphaW, 4, 16);
        const rightPx = getPixel(reimported.layers[0].rgbaBuffer, alphaW, 26, 16);
        assert.ok(leftPx[0] > 190 && leftPx[1] < 70 && leftPx[3] > 245, `${ext} opaque red pixel: ${leftPx}`);
        assert.ok(rightPx[3] < 10, `${ext} transparent pixel alpha: ${rightPx[3]}`);
    }

    // JPEG flattens transparent half against white background
    const jpgPath = path.join(tmpRoot, 'flattened.jpg');
    await formats.exportDocument(alphaDoc, jpgPath, { quality: 95 });
    const reimportedJpg = await formats.importDocument(jpgPath);
    const jpgRightPx = getPixel(reimportedJpg.layers[0].rgbaBuffer, alphaW, 26, 16);
    assert.ok(jpgRightPx[0] > 245 && jpgRightPx[1] > 245 && jpgRightPx[2] > 245 && jpgRightPx[3] === 255);

    // PDF export (always verified structurally) + re-import (requires Ghostscript delegate for ImageMagick)
    const pdfPath = path.join(tmpRoot, 'document_export.pdf');
    await formats.exportDocument(alphaDoc, pdfPath, { dpi: 72 });
    const pdfBytes = await fs.readFile(pdfPath);
    const pdfLatin1 = pdfBytes.toString('latin1');
    assert.ok(pdfLatin1.startsWith('%PDF-'), 'Exported PDF must start with %PDF- header');
    assert.ok(pdfLatin1.includes(`/MediaBox [0 0 ${alphaW} ${alphaH}]`), 'Exported PDF MediaBox must match document dimensions');
    assert.ok(pdfLatin1.includes('%%EOF'), 'Exported PDF must end with %%EOF marker');

    const pdfSidecarPath = `${pdfPath}.json`;
    await fs.writeFile(pdfSidecarPath, JSON.stringify({ isValid: true, isValidCheckedAt: new Date().toISOString() }), 'utf8');
    const reimportedPdf = await formats.importDocument(pdfPath, { dpi: 72 });
    assert.equal(reimportedPdf.width, alphaW);
    assert.equal(reimportedPdf.height, alphaH);
    const pdfLeftPx = getPixel(reimportedPdf.layers[0].rgbaBuffer, reimportedPdf.width, 4, 16);
    assert.ok(pdfLeftPx[0] > 190 && pdfLeftPx[1] < 70, `Expected opaque red PDF pixel, got ${pdfLeftPx}`);

    // 3. Vector SVG import at configurable DPI with transparency (including HDR float path)
    const svgPath = path.join(tmpRoot, 'vector_badge.svg');
    const svgXml = `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40" viewBox="0 0 80 40">
      <rect x="0" y="0" width="40" height="40" fill="#1090e0"/>
    </svg>`;
    await fs.writeFile(svgPath, svgXml, 'utf8');
    const importedSvg = await formats.importDocument(svgPath, { dpi: 96 });
    assert.ok(importedSvg.width >= 80 && importedSvg.height >= 40);
    const svgLeft = getPixel(importedSvg.layers[0].rgbaBuffer, importedSvg.width, 10, 10);
    const svgRight = getPixel(importedSvg.layers[0].rgbaBuffer, importedSvg.width, importedSvg.width - 5, 10);
    assert.ok(svgLeft[2] > 180 && svgLeft[0] < 50 && svgLeft[3] === 255, `SVG filled rect pixel: ${svgLeft}`);
    assert.equal(svgRight[3], 0, 'SVG background outside shape must remain transparent');

    const importedSvg2x = await formats.importDocument(svgPath, { dpi: 192 });
    assert.equal(importedSvg2x.width, importedSvg.width * 2, 'SVG width should scale with DPI');
    assert.equal(importedSvg2x.height, importedSvg.height * 2, 'SVG height should scale with DPI');

    const importedSvgHdr = await formats.importDocument(svgPath, { dpi: 96, extractHdrFloat: true });
    const svgHdrRight = getPixel(importedSvgHdr.layers[0].rgbaBuffer, importedSvgHdr.width, importedSvgHdr.width - 5, 10);
    assert.equal(svgHdrRight[3], 0, 'SVG HDR float import background must remain transparent');
});

test('ICC color profile conversion (sRGB <-> Display P3 <-> Adobe RGB), soft-proofing gamut check, and LittleCMS parity', async () => {
    for (const space of ['sRGB', 'Display P3', 'Adobe RGB (1998)', 'ProPhoto RGB', 'Linear sRGB']) {
        const icc = formats.buildStandardIccProfile(space);
        const info = formats.inspectIccBuffer(icc);
        assert.ok(info && info.valid, `${space} ICC should be valid`);
        assert.equal(info.colorSpace, space);
    }

    // Pure sRGB red [255, 0, 0] converted to Display P3 has lower R code value (~234) and subtle G (~51) because P3 primaries are wider!
    const srgbRed = Buffer.from([255, 0, 0, 255, 128, 160, 200, 255]);
    const inP3 = formats.convertRgbaBufferColorSpace(srgbRed, 2, 1, 'sRGB', 'Display P3');
    assert.ok(inP3[0] >= 230 && inP3[0] <= 238, `sRGB pure red in Display P3 R=${inP3[0]}`);
    assert.ok(inP3[1] >= 48 && inP3[1] <= 56, `sRGB pure red in Display P3 G=${inP3[1]}`);

    // Parity check with ImageMagick LittleCMS (`-profile`)
    const lcmsRes = await formats.convertRgbaWithMagickLcms(srgbRed, 2, 1, {
        fromProfile: 'sRGB',
        toProfile: 'Display P3',
    });
    for (let i = 0; i < 8; i++) {
        assert.ok(
            Math.abs(inP3[i] - lcmsRes.rgbaBuffer[i]) <= 2,
            `Channel ${i} Bradford matrix (${inP3[i]}) vs LittleCMS (${lcmsRes.rgbaBuffer[i]})`
        );
    }

    // Round-trip Display P3 -> sRGB recovers original sRGB values within <= 1/255
    const backToSrgb = formats.convertRgbaBufferColorSpace(inP3, 2, 1, 'Display P3', 'sRGB');
    for (let i = 0; i < 8; i++) {
        assert.ok(Math.abs(backToSrgb[i] - srgbRed[i]) <= 1, `Round-trip mismatch at byte ${i}`);
    }

    // Soft-proofing out-of-gamut detection: Display P3 [255, 0, 0] is outside sRGB gamut, whereas neutral gray [128, 128, 128] is inside!
    const p3TestPixels = Buffer.from([255, 0, 0, 255, 128, 128, 128, 255]);
    const proof = formats.detectOutOfGamut(p3TestPixels, 2, 1, 'Display P3', 'sRGB');
    assert.equal(proof.outOfGamutCount, 1);
    assert.equal(proof.mask[0], 255);
    assert.equal(proof.mask[1], 0);

    // Exporting an sRGB document with `{ colorSpace: 'Display P3' }` embeds Display P3 ICC and converts pixels without mutating source doc
    const doc = createSampleLayeredDoc(16, 16);
    const p3PngPath = path.join(tmpRoot, 'exported_p3.png');
    await formats.exportDocument(doc, p3PngPath, { colorSpace: 'Display P3' });
    assert.equal(doc.colorSpace, 'sRGB', 'exportDocument must not mutate caller document colorSpace');

    const fileProfileInfo = await formats.inspectFileColorProfile(p3PngPath);
    assert.equal(fileProfileInfo.embedded, true);
    assert.equal(fileProfileInfo.colorSpace, 'Display P3');

    const importedP3 = await formats.importDocument(p3PngPath);
    assert.equal(importedP3.colorSpace, 'Display P3');

    // Converting hdrFloatData between sRGB and Adobe RGB (1998) must transform primaries (not skip non-P3 spaces)
    const hdrColorDoc = {
        width: 1,
        height: 1,
        dpi: 72,
        colorSpace: 'sRGB',
        bitDepth: 32,
        hdrFloatData: new Float32Array([1.0, 0.0, 0.0, 1.0]),
        layers: [{
            id: 'l1',
            name: 'Red',
            type: 'raster',
            visible: true,
            opacity: 1,
            blendMode: 'normal',
            x: 0,
            y: 0,
            width: 1,
            height: 1,
            rgbaBuffer: Buffer.from([255, 0, 0, 255]),
        }],
    };
    formats.convertDocumentColorProfile(hdrColorDoc, 'Adobe RGB (1998)');
    assert.ok(
        hdrColorDoc.hdrFloatData[0] < 0.8 && hdrColorDoc.hdrFloatData[0] > 0.6,
        `sRGB linear red in Adobe RGB should be ~0.715, got ${hdrColorDoc.hdrFloatData[0]}`
    );
    formats.convertDocumentColorProfile(hdrColorDoc, 'sRGB');
    assert.ok(
        Math.abs(hdrColorDoc.hdrFloatData[0] - 1.0) < 0.002 && Math.abs(hdrColorDoc.hdrFloatData[1]) < 0.002,
        `Round-trip Adobe RGB -> sRGB hdrFloatData should recover [1,0,0], got ${Array.from(hdrColorDoc.hdrFloatData)}`
    );
});

test('a project file brings back everything the editor put in it', async () => {
    const { EditorDocument } = require('../renderer/editor/document');
    const Layers = require('../renderer/editor/layers');
    const { readVpdocDocument, writeVpdocDocument } = require('../src/editor/formats/vpdoc');
    const { readPsdDocument, writePsdDocument } = require('../src/editor/formats/psd');
    const pixels = () => new Uint8ClampedArray(8 * 8 * 4).fill(200);
    const size = { width: 8, height: 8 };
    const doc = new EditorDocument({ ...size, background: 'white', name: 'My photo', dpi: 300 });
    const photo = Layers.createRasterLayer({ name: 'Masked', ...size, pixels: pixels(), opacity: 0.5, blendMode: 'multiply' });
    Object.assign(photo, { x: -3, clipToBelow: true, mask: Layers.createLayerMask(8, 8) });
    photo.mask.data.fill(9, 0, 20);
    photo.mask.enabled = false;
    const lut = { size: 2, data: new Float32Array(24).fill(0.25) };
    const adjustment = Layers.createAdjustmentLayer({ name: 'Adjust', params: { exposure: 20, lut } });
    adjustment.mask = Layers.createLayerMask(8, 8);
    adjustment.mask.data.fill(3, 0, 9);
    const text = Layers.createTextLayer({ name: 'T', ...size, pixels: pixels(), textMeta: { text: 'hey', fontSize: 33, color: '#123456' } });
    const shape = Layers.createShapeLayer({ name: 'S', ...size, pixels: pixels(), shapeMeta: { kind: 'ellipse', x1: 1, y1: 1, x2: 6, y2: 6 } });
    doc.layers.push(photo, adjustment, Layers.createGroupLayer({ name: 'G', children: [text, shape] }));
    doc.liveAdjustments.contrast = 17;

    const back = EditorDocument.fromFormatDocument(await readVpdocDocument((await writeVpdocDocument(doc.toFormatDocument())).buffer));
    assert.deepEqual(back, doc);

    // An inverted mask is written the way it looks, also in a PSD
    photo.mask.enabled = photo.mask.inverted = true;
    for (const [write, read] of [[writeVpdocDocument, readVpdocDocument], [writePsdDocument, readPsdDocument]]) {
        const { mask } = EditorDocument.fromFormatDocument(await read((await write(doc.toFormatDocument())).buffer)).layers[1];
        assert.deepEqual([mask.data[0], mask.data[63], mask.inverted], [246, 0, false]);
    }
});
