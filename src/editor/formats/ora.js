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
const { toOraCompositeOp, fromOraCompositeOp } = require('./blend-modes');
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
const { escapeXml, parseXmlDocument, findChild } = require('./xml-utils');
const { checkSidecarValidity } = require('./imagemagick');

const ORA_MIMETYPE = 'image/openraster';

function parseOraStackElements(stackNode, ctx) {
    if (!stackNode || !Array.isArray(stackNode.children)) return [];
    // OpenRaster `stack.xml` lists child elements top-to-bottom; reverse to bottom-to-top!
    const reversedChildren = [...stackNode.children].reverse();
    const out = [];

    for (const child of reversedChildren) {
        const tag = (child.tag || '').toLowerCase();
        const attrs = child.attrs || {};

        if (tag === 'stack') {
            const id = `layer_${++ctx.idCount}`;
            const name = attrs.name || `Group ${ctx.idCount}`;
            const visible = attrs.visibility !== 'hidden';
            const opacity = attrs.opacity !== undefined
                ? Math.min(1, Math.max(0, parseFloat(attrs.opacity)))
                : 1;
            const isolation = (attrs.isolation || 'isolate').toLowerCase();
            const rawOp = attrs['composite-op'];
            const blendMode = (!rawOp || rawOp === 'svg:src-over') && isolation === 'auto'
                ? 'pass-through'
                : fromOraCompositeOp(rawOp || 'svg:src-over');

            const group = {
                id,
                name,
                type: 'group',
                visible,
                opacity: Number.isFinite(opacity) ? opacity : 1,
                blendMode,
                opened: true,
                x: parseInt(attrs.x || '0', 10) || 0,
                y: parseInt(attrs.y || '0', 10) || 0,
                width: 0,
                height: 0,
                children: parseOraStackElements(child, ctx),
            };
            out.push(group);
            continue;
        }

        if (tag === 'layer') {
            const id = `layer_${++ctx.idCount}`;
            const name = attrs.name || `Layer ${ctx.idCount}`;
            const visible = attrs.visibility !== 'hidden';
            const opacity = attrs.opacity !== undefined
                ? Math.min(1, Math.max(0, parseFloat(attrs.opacity)))
                : 1;
            const x = parseInt(attrs.x || '0', 10) || 0;
            const y = parseInt(attrs.y || '0', 10) || 0;
            const blendMode = fromOraCompositeOp(attrs['composite-op'] || 'svg:src-over');
            const locked = attrs['edit-locked'] === 'true' || attrs['alpha-preserve'] === 'true';
            const src = (attrs.src || '').replace(/^\/+/, '');

            const entryBytes = src ? ctx.files[src] : null;
            if (!entryBytes || !isPngBuffer(entryBytes)) {
                ctx.warnings.push(`OpenRaster layer "${name}" missing valid PNG payload at "${src}".`);
                continue;
            }

            const decoded = decodePngToRgba(entryBytes);
            if (!ctx.detectedIcc && decoded.iccProfile) {
                ctx.detectedIcc = inspectIccBuffer(decoded.iccProfile);
            }
            if (decoded.bitDepth === 16) {
                ctx.maxBitDepth = 16;
            }

            const layer = {
                id,
                name,
                type: 'raster',
                visible,
                opacity: Number.isFinite(opacity) ? opacity : 1,
                blendMode,
                x,
                y,
                width: decoded.width,
                height: decoded.height,
                rgbaBuffer: decoded.rgbaBuffer,
                pngBuffer: Buffer.from(entryBytes),
            };
            if (decoded.uint16Data) layer.uint16Data = decoded.uint16Data;
            if (locked) layer.locked = true;

            // Optional round-tripped mask extension attributes (`mask-src` / `vaultphotos:mask-src`)
            const maskSrc = (attrs['vaultphotos:mask-src'] || attrs['mask-src'] || '').replace(/^\/+/, '');
            if (maskSrc && ctx.files[maskSrc] && isPngBuffer(ctx.files[maskSrc])) {
                const decMask = decodePngToRgba(ctx.files[maskSrc]);
                layer.mask = {
                    enabled: attrs['vaultphotos:mask-enabled'] !== 'false',
                    x: attrs['vaultphotos:mask-x'] !== undefined ? (parseInt(attrs['vaultphotos:mask-x'], 10) || x) : x,
                    y: attrs['vaultphotos:mask-y'] !== undefined ? (parseInt(attrs['vaultphotos:mask-y'], 10) || y) : y,
                    width: decMask.width,
                    height: decMask.height,
                    rgbaBuffer: normalizeMaskRgba(decMask.rgbaBuffer, decMask.width, decMask.height),
                };
            }

            out.push(layer);
        }
    }

    return out;
}

/**
 * Reads an OpenRaster (`.ora`) file or Buffer into a normalized layered editor document.
 */
async function readOraDocument(filePathOrBuffer, options = {}) {
    let rawZip;
    if (typeof filePathOrBuffer === 'string') {
        const resolved = path.resolve(filePathOrBuffer);
        await checkSidecarValidity(resolved, options);
        rawZip = await fs.readFile(resolved);
    } else if (Buffer.isBuffer(filePathOrBuffer) || filePathOrBuffer instanceof Uint8Array) {
        rawZip = filePathOrBuffer;
    } else {
        throw new Error('readOraDocument requires a file path or Buffer');
    }

    const files = unzipSync(new Uint8Array(rawZip.buffer, rawZip.byteOffset, rawZip.byteLength));
    const warnings = [];

    if (!files['mimetype']) {
        warnings.push('OpenRaster archive is missing mimetype entry.');
    } else {
        const mimeText = Buffer.from(files['mimetype']).toString('utf8').trim();
        if (mimeText !== ORA_MIMETYPE) {
            warnings.push(`Unexpected OpenRaster mimetype "${mimeText}" (expected "${ORA_MIMETYPE}").`);
        }
    }

    const stackEntry = files['stack.xml'];
    if (!stackEntry) {
        throw new Error('Invalid OpenRaster .ora archive: missing stack.xml');
    }

    const xmlRoot = parseXmlDocument(Buffer.from(stackEntry).toString('utf8'));
    const imageNode = xmlRoot.tag.toLowerCase() === 'image' ? xmlRoot : findChild(xmlRoot, 'image');
    if (!imageNode) {
        throw new Error('Invalid OpenRaster stack.xml: missing <image> root element');
    }

    const imgAttrs = imageNode.attrs || {};
    const width = parseInt(imgAttrs.w || '0', 10);
    const height = parseInt(imgAttrs.h || '0', 10);
    if (width <= 0 || height <= 0) {
        throw new Error(`Invalid OpenRaster image dimensions (${width}x${height})`);
    }
    const dpi = Math.max(1, Math.round(parseFloat(imgAttrs.xres || imgAttrs.yres || '72') || 72));

    let mergedIccInfo = null;
    if (files['mergedimage.png'] && isPngBuffer(files['mergedimage.png'])) {
        try {
            const decMerged = decodePngToRgba(files['mergedimage.png']);
            if (decMerged.iccProfile) {
                mergedIccInfo = inspectIccBuffer(decMerged.iccProfile);
            }
        } catch (_) {
            // ignore optional mergedimage ICC check
        }
    }

    const rootStack = findChild(imageNode, 'stack');
    const ctx = {
        files,
        idCount: 0,
        detectedIcc: mergedIccInfo,
        maxBitDepth: 8,
        warnings,
    };
    const layers = parseOraStackElements(rootStack, ctx);

    const iccInfo = ctx.detectedIcc;
    const colorSpace = (iccInfo && COLOR_SPACES[iccInfo.colorSpace]) ? iccInfo.colorSpace : 'sRGB';
    const iccProfileBase64 = (iccInfo && COLOR_SPACES[iccInfo.colorSpace])
        ? iccInfo.iccProfileBase64
        : buildStandardIccProfile(colorSpace).toString('base64');

    return {
        width,
        height,
        dpi,
        colorSpace,
        iccProfileBase64,
        bitDepth: ctx.maxBitDepth,
        layers,
        metadata: {
            format: 'ora',
            oraVersion: imgAttrs.version || '0.0.6',
        },
        warnings,
    };
}

function serializeOraLayersXml(layersBottomToTop, state, indent) {
    if (!Array.isArray(layersBottomToTop)) return '';
    // OpenRaster requires top-to-bottom order inside `<stack>`
    const topToBottom = [...layersBottomToTop].reverse();
    const lines = [];

    for (const layer of topToBottom) {
        if (!layer) continue;
        const isGroup = layer.type === 'group' || Array.isArray(layer.children);
        const nameAttr = escapeXml(layer.name || 'Layer');
        const visAttr = layer.visible === false ? 'hidden' : 'visible';
        const opVal = Number.isFinite(layer.opacity) ? Math.min(1, Math.max(0, layer.opacity)) : 1;
        const opStr = Number(opVal.toFixed(4)).toString();

        if (isGroup) {
            const isPassThrough = (layer.blendMode || 'pass-through') === 'pass-through';
            const isolation = isPassThrough ? 'auto' : 'isolate';
            const compOp = toOraCompositeOp(isPassThrough ? 'normal' : layer.blendMode);
            lines.push(
                `${indent}<stack name="${nameAttr}" opacity="${opStr}" visibility="${visAttr}" composite-op="${compOp}" isolation="${isolation}">`
            );
            const inner = serializeOraLayersXml(layer.children || [], state, `${indent}  `);
            if (inner) lines.push(inner);
            lines.push(`${indent}</stack>`);
            continue;
        }

        const rgba = ensureLayerRgba(layer);
        if (!rgba || !layer.width || !layer.height) continue;

        const idx = ++state.fileIndex;
        const srcPath = `data/layer_${idx}.png`;
        let pngBuf;
        if (layer.uint16Data instanceof Uint16Array && layer.uint16Data.length >= layer.width * layer.height * 4) {
            pngBuf = encodeRgba16ToPng(layer.uint16Data, layer.width, layer.height, {
                iccProfile: state.iccBuf,
            });
        } else {
            pngBuf = encodeRgbaToPng(rgba, layer.width, layer.height, {
                dpi: state.dpi,
                iccProfile: state.iccBuf,
            });
        }
        state.entries[srcPath] = [new Uint8Array(pngBuf.buffer, pngBuf.byteOffset, pngBuf.byteLength), { level: 0 }];

        const x = Math.round(Number.isFinite(layer.x) ? layer.x : 0);
        const y = Math.round(Number.isFinite(layer.y) ? layer.y : 0);
        const compOp = toOraCompositeOp(layer.blendMode || 'normal');
        const extraAttrs = [];
        if (layer.locked) {
            extraAttrs.push('edit-locked="true"');
        }

        if (layer.mask) {
            const maskRgba = ensureMaskRgba(layer.mask, layer.width, layer.height);
            if (maskRgba && layer.mask.width > 0 && layer.mask.height > 0) {
                const maskPath = `data/layer_${idx}_mask.png`;
                const maskPng = encodeRgbaToPng(maskRgba, layer.mask.width, layer.mask.height);
                state.entries[maskPath] = [new Uint8Array(maskPng.buffer, maskPng.byteOffset, maskPng.byteLength), { level: 0 }];
                const mx = Math.round(Number.isFinite(layer.mask.x) ? layer.mask.x : x);
                const my = Math.round(Number.isFinite(layer.mask.y) ? layer.mask.y : y);
                extraAttrs.push(`vaultphotos:mask-src="${maskPath}"`);
                extraAttrs.push(`vaultphotos:mask-x="${mx}"`);
                extraAttrs.push(`vaultphotos:mask-y="${my}"`);
                extraAttrs.push(`vaultphotos:mask-enabled="${layer.mask.enabled !== false}"`);
            }
        }

        const extraStr = extraAttrs.length ? ` ${extraAttrs.join(' ')}` : '';
        lines.push(
            `${indent}<layer name="${nameAttr}" src="${srcPath}" x="${x}" y="${y}" opacity="${opStr}" visibility="${visAttr}" composite-op="${compOp}"${extraStr} />`
        );
    }

    return lines.join('\n');
}

/**
 * Writes a normalized layered editor document as an OpenRaster (`.ora`) archive.
 * Places uncompressed `mimetype` (`image/openraster`) as the first ZIP entry per specification,
 * followed by `stack.xml`, `data/*.png`, `mergedimage.png`, and `Thumbnails/thumbnail.png` (<= 256x256).
 */
async function writeOraDocument(doc, outPath = null, options = {}) {
    if (!doc || !doc.width || !doc.height || doc.width <= 0 || doc.height <= 0) {
        throw new Error('Valid document with positive width and height is required');
    }

    const dpi = Math.max(1, Math.round(Number.isFinite(options.dpi) ? options.dpi : (doc.dpi || 72)));
    const colorSpace = normalizeColorSpaceName(options.colorSpace || doc.colorSpace || 'sRGB');
    const iccBuf = doc.iccProfileBase64
        ? Buffer.from(doc.iccProfileBase64, 'base64')
        : buildStandardIccProfile(COLOR_SPACES[colorSpace] ? colorSpace : 'sRGB');

    // `mimetype` MUST be the first entry in the ZIP object and stored uncompressed (level: 0)
    const entries = {
        mimetype: [strToU8(ORA_MIMETYPE), { level: 0 }],
    };

    const state = {
        fileIndex: 0,
        dpi,
        iccBuf,
        entries,
    };

    const stackBody = serializeOraLayersXml(doc.layers || [], state, '    ');
    const stackXml = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        `<image version="0.0.6" w="${doc.width}" h="${doc.height}" xres="${dpi}" yres="${dpi}" xmlns:vaultphotos="https://vaultwares.com/ns/openraster/1.0">`,
        '  <stack>',
        ...(stackBody ? [stackBody] : []),
        '  </stack>',
        '</image>',
        '',
    ].join('\n');

    entries['stack.xml'] = [strToU8(stackXml), { level: 6 }];

    const mergedRgba = compositeDocumentToRgba(doc);
    const mergedPng = encodeRgbaToPng(mergedRgba, doc.width, doc.height, {
        dpi,
        iccProfile: iccBuf,
    });
    entries['mergedimage.png'] = [new Uint8Array(mergedPng.buffer, mergedPng.byteOffset, mergedPng.byteLength), { level: 0 }];

    const thumb = downscaleRgbaToMax(mergedRgba, doc.width, doc.height, 256);
    const thumbPng = encodeRgbaToPng(thumb.rgbaBuffer, thumb.width, thumb.height);
    entries['Thumbnails/thumbnail.png'] = [new Uint8Array(thumbPng.buffer, thumbPng.byteOffset, thumbPng.byteLength), { level: 0 }];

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
        format: 'ora',
        bitDepth: doc.bitDepth === 16 ? 16 : 8,
        width: doc.width,
        height: doc.height,
    };
}

module.exports = {
    ORA_MIMETYPE,
    readOraDocument,
    writeOraDocument,
};
