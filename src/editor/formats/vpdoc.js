'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { zipSync, unzipSync, strToU8 } = require('fflate');
const {
    inspectIccBuffer,
    buildStandardIccProfile,
    normalizeColorSpaceName,
    COLOR_SPACES,
} = require('../color-profile');
const { normalizeBlendMode } = require('./blend-modes');
const {
    isPngBuffer,
    encodeRgbaToPng,
    encodeRgba16ToPng,
    decodePngToRgba,
    normalizeMaskRgba,
    ensureLayerRgba,
    ensureMaskRgba,
    compositeDocumentToRgba,
    downscaleRgbaToMax,
} = require('./png-codec');
const { checkSidecarValidity } = require('./imagemagick');

const VPDOC_MIMETYPE = 'application/x-vault-photos-document';
const VPDOC_SCHEMA_VERSION = 1;

// What the editor itself keeps on a layer and on the document, next to what every format has
const LAYER_EXTRAS = ['params', 'textMeta', 'shapeMeta', 'styles'];
const DOCUMENT_EXTRAS = ['name', 'background', 'liveAdjustments', 'activeLayerId'];
const pick = (from, names) => Object.fromEntries(names.filter(name => from[name] !== undefined).map(name => [name, from[name]]));

/** Typed arrays, such as a colour table, survive JSON as base64. */
const TYPED = { Float32Array, Uint8Array, Uint8ClampedArray };
const packTyped = (key, value) => (ArrayBuffer.isView(value) && TYPED[value.constructor.name]
    ? { typed: value.constructor.name, base64: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64') }
    : value);
const unpackTyped = (key, value) => (value && typeof value.base64 === 'string' && Object.hasOwn(TYPED, value.typed)
    ? new TYPED[value.typed](new Uint8Array(Buffer.from(value.base64, 'base64')).buffer)
    : value);

function serializeVpdocLayers(layers, state) {
    if (!Array.isArray(layers)) return [];
    const manifestLayers = [];

    for (const layer of layers) {
        if (!layer) continue;
        const id = layer.id || `layer_${++state.idSeq}`;
        const isGroup = layer.type === 'group' || Array.isArray(layer.children);

        let maskMeta = null;
        if (layer.mask) {
            const maskRgba = ensureMaskRgba(
                layer.mask,
                layer.mask.width || layer.width || 0,
                layer.mask.height || layer.height || 0
            );
            if (maskRgba && layer.mask.width > 0 && layer.mask.height > 0) {
                const maskFile = `masks/mask_${++state.fileSeq}.png`;
                const maskPng = encodeRgbaToPng(maskRgba, layer.mask.width, layer.mask.height);
                state.entries[maskFile] = [
                    new Uint8Array(maskPng.buffer, maskPng.byteOffset, maskPng.byteLength),
                    { level: 0 },
                ];
                maskMeta = {
                    src: maskFile,
                    enabled: layer.mask.enabled !== false,
                    x: Number.isFinite(layer.mask.x) ? Math.round(layer.mask.x) : (layer.x || 0),
                    y: Number.isFinite(layer.mask.y) ? Math.round(layer.mask.y) : (layer.y || 0),
                    width: layer.mask.width,
                    height: layer.mask.height,
                    defaultColor: Number.isFinite(layer.mask.defaultColor) ? layer.mask.defaultColor : 255,
                    invert: Boolean(layer.mask.invert),
                };
            }
        }

        if (isGroup) {
            manifestLayers.push({
                id,
                name: layer.name || 'Group',
                type: 'group',
                visible: layer.visible !== false,
                opacity: Number.isFinite(layer.opacity) ? layer.opacity : 1,
                blendMode: normalizeBlendMode(layer.blendMode || 'pass-through'),
                opened: layer.opened !== false,
                clipping: Boolean(layer.clipping),
                locked: Boolean(layer.locked),
                mask: maskMeta,
                children: serializeVpdocLayers(layer.children || [], state),
                ...pick(layer, LAYER_EXTRAS),
            });
            continue;
        }

        let imageSrc = null;
        let floatSrc = null;
        let hasUint16 = false;
        const rgba = ensureLayerRgba(layer);
        const w = layer.width || 0;
        const h = layer.height || 0;

        if (rgba && w > 0 && h > 0) {
            imageSrc = `layers/layer_${++state.fileSeq}.png`;
            let pngBuf;
            if (layer.uint16Data instanceof Uint16Array && layer.uint16Data.length >= w * h * 4) {
                hasUint16 = true;
                pngBuf = encodeRgba16ToPng(layer.uint16Data, w, h, { iccProfile: state.iccBuf });
            } else {
                pngBuf = encodeRgbaToPng(rgba, w, h, { dpi: state.dpi, iccProfile: state.iccBuf });
            }
            state.entries[imageSrc] = [
                new Uint8Array(pngBuf.buffer, pngBuf.byteOffset, pngBuf.byteLength),
                { level: 0 },
            ];
        }

        if (layer.float32Data instanceof Float32Array && w > 0 && h > 0 && layer.float32Data.length >= w * h * 4) {
            floatSrc = `hdr/layer_${state.fileSeq}.f32`;
            const fBytes = new Uint8Array(layer.float32Data.buffer, layer.float32Data.byteOffset, w * h * 16);
            state.entries[floatSrc] = [fBytes, { level: 6 }];
        }

        manifestLayers.push({
            id,
            name: layer.name || 'Layer',
            type: layer.type || 'raster',
            visible: layer.visible !== false,
            opacity: Number.isFinite(layer.opacity) ? layer.opacity : 1,
            blendMode: normalizeBlendMode(layer.blendMode || 'normal'),
            x: Number.isFinite(layer.x) ? Math.round(layer.x) : 0,
            y: Number.isFinite(layer.y) ? Math.round(layer.y) : 0,
            width: w,
            height: h,
            src: imageSrc,
            floatSrc,
            hasUint16,
            clipping: Boolean(layer.clipping),
            locked: Boolean(layer.locked),
            mask: maskMeta,
            textData: layer.textData || null,
            adjustmentData: layer.adjustmentData || null,
            effects: layer.effects || null,
            metadata: layer.metadata || null,
            ...pick(layer, LAYER_EXTRAS),
        });
    }

    return manifestLayers;
}

function hydrateVpdocLayers(manifestLayers, files, warnings) {
    if (!Array.isArray(manifestLayers)) return [];
    const out = [];

    for (const item of manifestLayers) {
        if (!item) continue;

        let maskObj = undefined;
        if (item.mask && item.mask.src && files[item.mask.src] && isPngBuffer(files[item.mask.src])) {
            const decMask = decodePngToRgba(files[item.mask.src]);
            maskObj = {
                enabled: item.mask.enabled !== false,
                x: Number.isFinite(item.mask.x) ? item.mask.x : 0,
                y: Number.isFinite(item.mask.y) ? item.mask.y : 0,
                width: decMask.width,
                height: decMask.height,
                defaultColor: Number.isFinite(item.mask.defaultColor) ? item.mask.defaultColor : 255,
                invert: Boolean(item.mask.invert),
                rgbaBuffer: normalizeMaskRgba(decMask.rgbaBuffer, decMask.width, decMask.height),
                pngBuffer: Buffer.from(files[item.mask.src]),
            };
        }

        if (item.type === 'group' || Array.isArray(item.children)) {
            const group = {
                id: item.id,
                name: item.name || 'Group',
                type: 'group',
                visible: item.visible !== false,
                opacity: Number.isFinite(item.opacity) ? item.opacity : 1,
                blendMode: normalizeBlendMode(item.blendMode || 'pass-through'),
                opened: item.opened !== false,
                x: 0,
                y: 0,
                width: 0,
                height: 0,
                children: hydrateVpdocLayers(item.children || [], files, warnings),
            };
            if (item.clipping) group.clipping = true;
            if (item.locked) group.locked = true;
            if (maskObj) group.mask = maskObj;
            Object.assign(group, pick(item, LAYER_EXTRAS));
            out.push(group);
            continue;
        }

        let rgbaBuffer = Buffer.alloc(0);
        let pngBuffer = null;
        let uint16Data = null;
        let float32Data = null;
        let width = item.width || 0;
        let height = item.height || 0;

        if (item.src && files[item.src]) {
            if (isPngBuffer(files[item.src])) {
                pngBuffer = Buffer.from(files[item.src]);
                const decoded = decodePngToRgba(pngBuffer);
                width = decoded.width;
                height = decoded.height;
                rgbaBuffer = decoded.rgbaBuffer;
                uint16Data = decoded.uint16Data || null;
            } else {
                warnings.push(`Invalid PNG buffer for .vpdoc layer "${item.name}" (${item.src}).`);
            }
        }

        if (item.floatSrc && files[item.floatSrc] && width > 0 && height > 0) {
            const rawF = files[item.floatSrc];
            const expectedFloats = width * height * 4;
            if (rawF.byteLength >= expectedFloats * 4) {
                float32Data = new Float32Array(expectedFloats);
                Buffer.from(float32Data.buffer).set(rawF.subarray(0, expectedFloats * 4));
            }
        }

        const layer = {
            id: item.id,
            name: item.name || 'Layer',
            type: item.type || 'raster',
            visible: item.visible !== false,
            opacity: Number.isFinite(item.opacity) ? item.opacity : 1,
            blendMode: normalizeBlendMode(item.blendMode || 'normal'),
            x: Number.isFinite(item.x) ? item.x : 0,
            y: Number.isFinite(item.y) ? item.y : 0,
            width,
            height,
            rgbaBuffer,
        };
        if (pngBuffer) layer.pngBuffer = pngBuffer;
        if (uint16Data) layer.uint16Data = uint16Data;
        if (float32Data) layer.float32Data = float32Data;
        if (item.clipping) layer.clipping = true;
        if (item.locked) layer.locked = true;
        if (maskObj) layer.mask = maskObj;
        if (item.textData) layer.textData = item.textData;
        if (item.adjustmentData) layer.adjustmentData = item.adjustmentData;
        if (item.effects) layer.effects = item.effects;
        if (item.metadata) layer.metadata = item.metadata;
        Object.assign(layer, pick(item, LAYER_EXTRAS));

        out.push(layer);
    }

    return out;
}

/**
 * Writes a normalized layered editor document as a native lossless Vault Photos project (`.vpdoc`).
 * Preserves full layer tree, masks, text/adjustment metadata, 16-bit layers, Float32 HDR scene radiance,
 * ICC color profile, selections, guides, and non-destructive history.
 */
async function writeVpdocDocument(doc, outPath = null, options = {}) {
    if (!doc || !doc.width || !doc.height || doc.width <= 0 || doc.height <= 0) {
        throw new Error('Valid document with positive width and height is required');
    }

    const dpi = Math.max(1, Math.round(Number.isFinite(options.dpi) ? options.dpi : (doc.dpi || 72)));
    const colorSpace = normalizeColorSpaceName(options.colorSpace || doc.colorSpace || 'sRGB');
    const iccBuf = doc.iccProfileBase64
        ? Buffer.from(doc.iccProfileBase64, 'base64')
        : buildStandardIccProfile(COLOR_SPACES[colorSpace] ? colorSpace : 'sRGB');

    const entries = {
        mimetype: [strToU8(VPDOC_MIMETYPE), { level: 0 }],
        'color/profile.icc': [new Uint8Array(iccBuf.buffer, iccBuf.byteOffset, iccBuf.byteLength), { level: 6 }],
    };

    const state = {
        idSeq: 0,
        fileSeq: 0,
        dpi,
        iccBuf,
        entries,
    };

    const manifestLayers = serializeVpdocLayers(doc.layers || [], state);

    // Saved selections, one picture each
    const channels = (doc.channels || []).map(({ id, name, width, height, data }, index) => {
        const src = `channels/channel_${index + 1}.png`;
        const png = encodeRgbaToPng(normalizeMaskRgba(data, width, height), width, height);
        entries[src] = [new Uint8Array(png.buffer, png.byteOffset, png.byteLength), { level: 0 }];
        return { id, name, src };
    });

    let hasHdrFloat = false;
    if (doc.hdrFloatData instanceof Float32Array && doc.hdrFloatData.length >= doc.width * doc.height * 4) {
        hasHdrFloat = true;
        const hdrBytes = new Uint8Array(
            doc.hdrFloatData.buffer,
            doc.hdrFloatData.byteOffset,
            doc.width * doc.height * 16
        );
        entries['hdr/scene.f32'] = [hdrBytes, { level: 6 }];
    }

    const bitDepth = doc.bitDepth || (hasHdrFloat ? 32 : 8);

    const manifest = {
        schemaVersion: VPDOC_SCHEMA_VERSION,
        application: 'vault-photos',
        width: doc.width,
        height: doc.height,
        dpi,
        colorSpace,
        bitDepth,
        hasHdrFloat,
        iccSrc: 'color/profile.icc',
        layers: manifestLayers,
        guides: Array.isArray(doc.guides) ? doc.guides : [],
        selections: doc.selections || null,
        channels,
        paths: Array.isArray(doc.paths) ? doc.paths : [],
        history: Array.isArray(doc.history) ? doc.history : [],
        metadata: doc.metadata || {},
        ...pick(doc, DOCUMENT_EXTRAS),
    };

    entries['manifest.json'] = [strToU8(JSON.stringify(manifest, packTyped, 2)), { level: 6 }];

    const mergedRgba = compositeDocumentToRgba(doc);
    const mergedPng = encodeRgbaToPng(mergedRgba, doc.width, doc.height, { dpi, iccProfile: iccBuf });
    entries['preview/merged.png'] = [
        new Uint8Array(mergedPng.buffer, mergedPng.byteOffset, mergedPng.byteLength),
        { level: 0 },
    ];

    const thumb = downscaleRgbaToMax(mergedRgba, doc.width, doc.height, 256);
    const thumbPng = encodeRgbaToPng(thumb.rgbaBuffer, thumb.width, thumb.height);
    entries['Thumbnails/thumbnail.png'] = [
        new Uint8Array(thumbPng.buffer, thumbPng.byteOffset, thumbPng.byteLength),
        { level: 0 },
    ];

    const zipped = zipSync(entries);
    const buffer = Buffer.from(zipped.buffer, zipped.byteOffset, zipped.byteLength);

    let resolvedOut = null;
    if (outPath) {
        resolvedOut = path.resolve(outPath);
        await fs.mkdir(path.dirname(resolvedOut), { recursive: true });
        await fs.writeFile(resolvedOut, buffer);
    }

    return {
        outputPath: resolvedOut,
        buffer,
        format: 'vpdoc',
        bitDepth,
        width: doc.width,
        height: doc.height,
    };
}

/**
 * Reads a Vault Photos native `.vpdoc` file or Buffer into a normalized layered editor document.
 */
async function readVpdocDocument(filePathOrBuffer, options = {}) {
    let rawZip;
    if (typeof filePathOrBuffer === 'string') {
        const resolved = path.resolve(filePathOrBuffer);
        await checkSidecarValidity(resolved, options);
        rawZip = await fs.readFile(resolved);
    } else if (Buffer.isBuffer(filePathOrBuffer) || filePathOrBuffer instanceof Uint8Array) {
        rawZip = filePathOrBuffer;
    } else {
        throw new Error('readVpdocDocument requires a file path or Buffer');
    }

    const files = unzipSync(new Uint8Array(rawZip.buffer, rawZip.byteOffset, rawZip.byteLength));
    const warnings = [];

    if (!files['manifest.json']) {
        throw new Error('Invalid .vpdoc archive: missing manifest.json');
    }

    const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString('utf8'), unpackTyped);
    if (!manifest || !manifest.width || !manifest.height || manifest.width <= 0 || manifest.height <= 0) {
        throw new Error('Invalid .vpdoc manifest dimensions');
    }

    let iccBuf = null;
    if (manifest.iccSrc && files[manifest.iccSrc]) {
        iccBuf = Buffer.from(files[manifest.iccSrc]);
    } else if (files['color/profile.icc']) {
        iccBuf = Buffer.from(files['color/profile.icc']);
    }

    const iccInfo = iccBuf ? inspectIccBuffer(iccBuf) : null;
    let colorSpace = normalizeColorSpaceName(manifest.colorSpace || iccInfo?.colorSpace || 'sRGB');
    if (!COLOR_SPACES[colorSpace]) colorSpace = 'sRGB';
    const iccProfileBase64 = iccBuf
        ? iccBuf.toString('base64')
        : buildStandardIccProfile(colorSpace).toString('base64');

    const layers = hydrateVpdocLayers(manifest.layers || [], files, warnings);

    const channels = [];
    for (const { id, name, src } of Array.isArray(manifest.channels) ? manifest.channels : []) {
        const buffer = files[src] && Buffer.from(files[src]);
        if (!buffer || !isPngBuffer(buffer)) {
            warnings.push(`Missing or invalid saved selection "${name}" (${src}).`);
            continue;
        }
        const { width, height, rgbaBuffer } = decodePngToRgba(buffer);
        const data = new Uint8Array(width * height);
        for (let i = 0; i < data.length; i++) data[i] = rgbaBuffer[i * 4];
        channels.push({ id, name, width, height, data });
    }

    let hdrFloatData = null;
    if (manifest.hasHdrFloat && files['hdr/scene.f32']) {
        const rawHdr = files['hdr/scene.f32'];
        const expectedFloats = manifest.width * manifest.height * 4;
        if (rawHdr.byteLength >= expectedFloats * 4) {
            hdrFloatData = new Float32Array(expectedFloats);
            Buffer.from(hdrFloatData.buffer).set(rawHdr.subarray(0, expectedFloats * 4));
        }
    }

    return {
        width: manifest.width,
        height: manifest.height,
        dpi: manifest.dpi || 72,
        colorSpace,
        iccProfileBase64,
        bitDepth: manifest.bitDepth || (hdrFloatData ? 32 : 8),
        ...(hdrFloatData ? { hdrFloatData } : {}),
        layers,
        guides: Array.isArray(manifest.guides) ? manifest.guides : [],
        selections: manifest.selections || null,
        channels,
        paths: Array.isArray(manifest.paths) ? manifest.paths : [],
        history: Array.isArray(manifest.history) ? manifest.history : [],
        metadata: {
            ...(manifest.metadata || {}),
            format: 'vpdoc',
            schemaVersion: manifest.schemaVersion || 1,
        },
        ...pick(manifest, DOCUMENT_EXTRAS),
        warnings,
    };
}

module.exports = {
    VPDOC_MIMETYPE,
    VPDOC_SCHEMA_VERSION,
    readVpdocDocument,
    writeVpdocDocument,
};
