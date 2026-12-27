'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const zlib = require('node:zlib');
const {
    inspectIccBuffer,
    buildStandardIccProfile,
    COLOR_SPACES,
} = require('../color-profile');
const { fromGimpLayerMode } = require('./blend-modes');
const { normalizeMaskRgba } = require('./png-codec');
const {
    checkSidecarValidity,
    extractLayersWithMagickFallback,
} = require('./imagemagick');

const XCF_TILE_SIZE = 64;

function readPointer(buf, offset, ptrSize) {
    if (ptrSize === 8) {
        const hi = buf.readUInt32BE(offset);
        const lo = buf.readUInt32BE(offset + 4);
        return hi * 0x100000000 + lo;
    }
    return buf.readUInt32BE(offset);
}

function readXcfString(buf, offset) {
    const len = buf.readUInt32BE(offset);
    if (len === 0) {
        return { value: '', nextOffset: offset + 4 };
    }
    const end = Math.min(buf.length, offset + 4 + len);
    const raw = buf.subarray(offset + 4, end);
    const nulIdx = raw.indexOf(0);
    const slice = nulIdx === -1 ? raw : raw.subarray(0, nulIdx);
    return {
        value: slice.toString('utf8'),
        nextOffset: offset + 4 + len,
    };
}

function halfToFloat(h) {
    const s = (h & 0x8000) >> 15;
    const e = (h & 0x7c00) >> 10;
    const f = h & 0x03ff;
    if (e === 0) {
        return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
    }
    if (e === 0x1f) {
        return f ? NaN : (s ? -Infinity : Infinity);
    }
    return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}

function precisionInfo(precisionCode) {
    // GIMP GimpPrecision enum
    switch (precisionCode) {
        case 100: return { bytesPerSample: 1, format: 'u8', linear: true };
        case 150: return { bytesPerSample: 1, format: 'u8', linear: false };
        case 200: return { bytesPerSample: 2, format: 'u16', linear: true };
        case 250: return { bytesPerSample: 2, format: 'u16', linear: false };
        case 300: return { bytesPerSample: 4, format: 'u32', linear: true };
        case 350: return { bytesPerSample: 4, format: 'u32', linear: false };
        case 500: return { bytesPerSample: 2, format: 'f16', linear: true };
        case 550: return { bytesPerSample: 2, format: 'f16', linear: false };
        case 600: return { bytesPerSample: 4, format: 'f32', linear: true };
        case 650: return { bytesPerSample: 4, format: 'f32', linear: false };
        case 700: return { bytesPerSample: 8, format: 'f64', linear: true };
        case 750: return { bytesPerSample: 8, format: 'f64', linear: false };
        default: return { bytesPerSample: 1, format: 'u8', linear: false };
    }
}

/**
 * Decodes a single XCF RLE-compressed tile (byte-planar run-length encoding) into interleaved big-endian pixel bytes.
 */
function decodeXcfRleTile(buf, startOffset, maxEndOffset, tilePixels, bpp) {
    const out = Buffer.alloc(tilePixels * bpp);
    let p = startOffset;

    for (let plane = 0; plane < bpp; plane++) {
        let written = 0;
        while (written < tilePixels) {
            if (p >= maxEndOffset) {
                throw new Error('Unexpected EOF inside XCF RLE tile stream');
            }
            const op = buf[p++];
            if (op <= 126) {
                // Short repeat run of (op + 1) identical bytes
                const count = op + 1;
                if (p >= maxEndOffset || written + count > tilePixels) {
                    throw new Error('Invalid XCF RLE short repeat count');
                }
                const val = buf[p++];
                for (let k = 0; k < count; k++) {
                    out[(written + k) * bpp + plane] = val;
                }
                written += count;
            } else if (op === 127) {
                // Long repeat run: uint16BE count + value byte
                if (p + 3 > maxEndOffset) {
                    throw new Error('Unexpected EOF in XCF RLE long repeat');
                }
                const count = (buf[p] << 8) | buf[p + 1];
                const val = buf[p + 2];
                p += 3;
                if (written + count > tilePixels) {
                    throw new Error('Invalid XCF RLE long repeat count');
                }
                for (let k = 0; k < count; k++) {
                    out[(written + k) * bpp + plane] = val;
                }
                written += count;
            } else if (op === 128) {
                // Long literal run: uint16BE count + literal bytes
                if (p + 2 > maxEndOffset) {
                    throw new Error('Unexpected EOF in XCF RLE long literal');
                }
                const count = (buf[p] << 8) | buf[p + 1];
                p += 2;
                if (p + count > maxEndOffset || written + count > tilePixels) {
                    throw new Error('Invalid XCF RLE long literal count');
                }
                for (let k = 0; k < count; k++) {
                    out[(written + k) * bpp + plane] = buf[p + k];
                }
                p += count;
                written += count;
            } else {
                // 129..255: Short literal run of (256 - op) bytes
                const count = 256 - op;
                if (p + count > maxEndOffset || written + count > tilePixels) {
                    throw new Error('Invalid XCF RLE short literal count');
                }
                for (let k = 0; k < count; k++) {
                    out[(written + k) * bpp + plane] = buf[p + k];
                }
                p += count;
                written += count;
            }
        }
    }
    return out;
}

function readSampleNormalized(tileBuf, byteOff, prec) {
    switch (prec.format) {
        case 'u8': return tileBuf[byteOff] / 255;
        case 'u16': return tileBuf.readUInt16BE(byteOff) / 65535;
        case 'u32': return tileBuf.readUInt32BE(byteOff) / 4294967295;
        case 'f16': return halfToFloat(tileBuf.readUInt16BE(byteOff));
        case 'f32': return tileBuf.readFloatBE(byteOff);
        case 'f64': return tileBuf.readDoubleBE(byteOff);
        default: return tileBuf[byteOff] / 255;
    }
}

function toDisplayByte(normVal, isLinearColorChannel) {
    let v = Number.isFinite(normVal) ? normVal : 0;
    if (isLinearColorChannel) {
        v = COLOR_SPACES['sRGB'].fromLinear(Math.max(0, v));
    }
    v = v < 0 ? 0 : (v > 1 ? 1 : v);
    return Math.round(v * 255);
}

/**
 * Decodes an XCF `Hierarchy` at `hierarchyPtr` into an RGBA8 (or 1-channel grayscale mask) Buffer.
 */
function decodeXcfHierarchy(buf, hierarchyPtr, ptrSize, compression, layerType, prec, colormap, isMask = false) {
    if (!hierarchyPtr || hierarchyPtr >= buf.length) {
        return null;
    }
    const width = buf.readUInt32BE(hierarchyPtr);
    const height = buf.readUInt32BE(hierarchyPtr + 4);
    const bpp = buf.readUInt32BE(hierarchyPtr + 8);
    const levelPtr = readPointer(buf, hierarchyPtr + 12, ptrSize);

    if (width <= 0 || height <= 0 || !levelPtr || levelPtr >= buf.length) {
        return { width: Math.max(0, width), height: Math.max(0, height), rgbaBuffer: Buffer.alloc(0) };
    }

    const levelW = buf.readUInt32BE(levelPtr);
    const levelH = buf.readUInt32BE(levelPtr + 4);
    if (levelW !== width || levelH !== height) {
        throw new Error(`XCF level dimension mismatch (${levelW}x${levelH} vs ${width}x${height})`);
    }

    const cols = Math.ceil(width / XCF_TILE_SIZE);
    const rows = Math.ceil(height / XCF_TILE_SIZE);
    const expectedTiles = cols * rows;
    const tilePtrs = [];
    let pos = levelPtr + 8;
    for (let i = 0; i < expectedTiles; i++) {
        if (pos + ptrSize > buf.length) break;
        const tp = readPointer(buf, pos, ptrSize);
        if (tp === 0) break;
        tilePtrs.push(tp);
        pos += ptrSize;
    }

    const outRgba = Buffer.alloc(width * height * 4, 0);
    const bps = prec.bytesPerSample;

    // Sort pointers to compute safe upper bound for each compressed tile slice
    const sortedNext = new Map();
    const sorted = [...tilePtrs].sort((a, b) => a - b);
    for (let i = 0; i < sorted.length; i++) {
        sortedNext.set(sorted[i], i + 1 < sorted.length ? sorted[i + 1] : buf.length);
    }

    for (let tIdx = 0; tIdx < tilePtrs.length; tIdx++) {
        const tp = tilePtrs[tIdx];
        const nextBound = sortedNext.get(tp) || buf.length;
        const tx = (tIdx % cols) * XCF_TILE_SIZE;
        const ty = Math.floor(tIdx / cols) * XCF_TILE_SIZE;
        const tw = Math.min(XCF_TILE_SIZE, width - tx);
        const th = Math.min(XCF_TILE_SIZE, height - ty);
        const tilePixels = tw * th;
        const rawByteLen = tilePixels * bpp;

        let tileRaw;
        if (compression === 0) {
            if (tp + rawByteLen > buf.length) {
                throw new Error('Truncated uncompressed XCF tile');
            }
            tileRaw = buf.subarray(tp, tp + rawByteLen);
        } else if (compression === 1) {
            tileRaw = decodeXcfRleTile(buf, tp, nextBound, tilePixels, bpp);
        } else if (compression === 2) {
            const compressedSlice = buf.subarray(tp, nextBound);
            tileRaw = zlib.inflateSync(compressedSlice, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
            if (tileRaw.length < rawByteLen) {
                throw new Error(`Inflated XCF zlib tile shorter than expected (${tileRaw.length} < ${rawByteLen})`);
            }
        } else {
            throw new Error(`Unsupported XCF compression mode: ${compression}`);
        }

        // Fast path for common 8-bit non-linear modes
        const fastU8 = bps === 1 && !prec.linear;

        for (let py = 0; py < th; py++) {
            for (let px = 0; px < tw; px++) {
                const pOff = (py * tw + px) * bpp;
                const dstOff = ((ty + py) * width + (tx + px)) * 4;

                if (isMask) {
                    const mv = fastU8
                        ? tileRaw[pOff]
                        : toDisplayByte(readSampleNormalized(tileRaw, pOff, prec), false);
                    outRgba[dstOff] = mv;
                    outRgba[dstOff + 1] = mv;
                    outRgba[dstOff + 2] = mv;
                    outRgba[dstOff + 3] = 255;
                    continue;
                }

                if (layerType === 0) {
                    // RGB
                    if (fastU8) {
                        outRgba[dstOff] = tileRaw[pOff];
                        outRgba[dstOff + 1] = tileRaw[pOff + 1];
                        outRgba[dstOff + 2] = tileRaw[pOff + 2];
                        outRgba[dstOff + 3] = 255;
                    } else {
                        outRgba[dstOff] = toDisplayByte(readSampleNormalized(tileRaw, pOff, prec), prec.linear);
                        outRgba[dstOff + 1] = toDisplayByte(readSampleNormalized(tileRaw, pOff + bps, prec), prec.linear);
                        outRgba[dstOff + 2] = toDisplayByte(readSampleNormalized(tileRaw, pOff + 2 * bps, prec), prec.linear);
                        outRgba[dstOff + 3] = 255;
                    }
                } else if (layerType === 1) {
                    // RGBA
                    if (fastU8) {
                        outRgba[dstOff] = tileRaw[pOff];
                        outRgba[dstOff + 1] = tileRaw[pOff + 1];
                        outRgba[dstOff + 2] = tileRaw[pOff + 2];
                        outRgba[dstOff + 3] = tileRaw[pOff + 3];
                    } else {
                        outRgba[dstOff] = toDisplayByte(readSampleNormalized(tileRaw, pOff, prec), prec.linear);
                        outRgba[dstOff + 1] = toDisplayByte(readSampleNormalized(tileRaw, pOff + bps, prec), prec.linear);
                        outRgba[dstOff + 2] = toDisplayByte(readSampleNormalized(tileRaw, pOff + 2 * bps, prec), prec.linear);
                        outRgba[dstOff + 3] = toDisplayByte(readSampleNormalized(tileRaw, pOff + 3 * bps, prec), false);
                    }
                } else if (layerType === 2 || layerType === 3) {
                    // Grayscale / GrayscaleA
                    const gv = fastU8
                        ? tileRaw[pOff]
                        : toDisplayByte(readSampleNormalized(tileRaw, pOff, prec), prec.linear);
                    const av = layerType === 3
                        ? (fastU8 ? tileRaw[pOff + 1] : toDisplayByte(readSampleNormalized(tileRaw, pOff + bps, prec), false))
                        : 255;
                    outRgba[dstOff] = gv;
                    outRgba[dstOff + 1] = gv;
                    outRgba[dstOff + 2] = gv;
                    outRgba[dstOff + 3] = av;
                } else if (layerType === 4 || layerType === 5) {
                    // Indexed / IndexedA
                    const idx = tileRaw[pOff];
                    const cOff = idx * 3;
                    outRgba[dstOff] = colormap && cOff + 2 < colormap.length ? colormap[cOff] : 0;
                    outRgba[dstOff + 1] = colormap && cOff + 2 < colormap.length ? colormap[cOff + 1] : 0;
                    outRgba[dstOff + 2] = colormap && cOff + 2 < colormap.length ? colormap[cOff + 2] : 0;
                    outRgba[dstOff + 3] = layerType === 5 ? tileRaw[pOff + 1] : 255;
                }
            }
        }
    }

    return { width, height, rgbaBuffer: outRgba };
}

function parseParasitesForIcc(payload) {
    let pos = 0;
    while (pos + 12 <= payload.length) {
        const strRes = readXcfString(payload, pos);
        pos = strRes.nextOffset;
        if (pos + 8 > payload.length) break;
        const size = payload.readUInt32BE(pos + 4);
        pos += 8;
        if (pos + size > payload.length) break;
        const data = payload.subarray(pos, pos + size);
        pos += size;
        if (strRes.value === 'icc-profile' && data.length >= 128) {
            return Buffer.from(data);
        }
    }
    return null;
}

function decodeXcfMaskChannel(buf, maskPtr, ptrSize, compression, prec) {
    if (!maskPtr || maskPtr >= buf.length) return null;
    // Channel structure: width(4), height(4), name(xcfString), properties..., hierarchyPtr(ptrSize)
    let pos = maskPtr + 8;
    const nameRes = readXcfString(buf, pos);
    pos = nameRes.nextOffset;

    while (pos + 8 <= buf.length) {
        const pType = buf.readUInt32BE(pos);
        const pLen = buf.readUInt32BE(pos + 4);
        pos += 8;
        if (pType === 0) break;
        pos += pLen;
    }
    if (pos + ptrSize > buf.length) return null;
    const hierarchyPtr = readPointer(buf, pos, ptrSize);
    return decodeXcfHierarchy(buf, hierarchyPtr, ptrSize, compression, 2, prec, null, true);
}

function assembleXcfGroupTree(flatTopToBottom) {
    // If no layer uses PROP_ITEM_PATH / PROP_GROUP_ITEM, simply reverse top-to-bottom -> bottom-to-top.
    const hasGroups = flatTopToBottom.some(item => item.isGroup || (item.itemPath && item.itemPath.length > 1));
    if (!hasGroups) {
        return [...flatTopToBottom].reverse().map(item => item.layer);
    }

    // Build top-to-bottom tree using GIMP's itemPath indices (e.g., [0], [1], [1, 0], [1, 1])
    const rootChildrenTopDown = [];
    const pathMap = new Map();

    for (const item of flatTopToBottom) {
        const pathKey = item.itemPath ? item.itemPath.join('/') : null;
        if (pathKey) {
            pathMap.set(pathKey, item.layer);
        }
        if (item.itemPath && item.itemPath.length > 1) {
            const parentKey = item.itemPath.slice(0, -1).join('/');
            const parent = pathMap.get(parentKey);
            if (parent && Array.isArray(parent.children)) {
                parent.children.push(item.layer);
                continue;
            }
        }
        rootChildrenTopDown.push(item.layer);
    }

    function reverseTree(list) {
        list.reverse();
        for (const node of list) {
            if (Array.isArray(node.children)) {
                reverseTree(node.children);
            }
        }
        return list;
    }

    return reverseTree(rootChildrenTopDown);
}

function parseXcfBuffer(buf) {
    if (!buf || buf.length < 26 || buf.toString('ascii', 0, 9) !== 'gimp xcf ') {
        throw new Error('Invalid GIMP XCF magic header');
    }
    const verStr = buf.toString('ascii', 9, 13);
    let version = 0;
    if (verStr !== 'file') {
        if (verStr[0] === 'v') {
            version = parseInt(verStr.slice(1), 10);
        }
        if (!Number.isFinite(version)) {
            throw new Error(`Unrecognized XCF version tag: ${verStr}`);
        }
    }

    const ptrSize = version >= 11 ? 8 : 4;
    let pos = 14;
    const width = buf.readUInt32BE(pos);
    const height = buf.readUInt32BE(pos + 4);
    const baseType = buf.readUInt32BE(pos + 8);
    pos += 12;

    let precisionCode = 150; // 8-bit gamma
    if (version >= 4) {
        precisionCode = buf.readUInt32BE(pos);
        pos += 4;
    }
    const prec = precisionInfo(precisionCode);

    let compression = 1; // RLE default
    let dpi = 72;
    let colormap = null;
    let iccBuf = null;
    const warnings = [];

    // Image property list
    while (pos + 8 <= buf.length) {
        const propType = buf.readUInt32BE(pos);
        const propLen = buf.readUInt32BE(pos + 4);
        pos += 8;
        if (propType === 0) break;
        const payload = buf.subarray(pos, pos + propLen);
        pos += propLen;

        if (propType === 1 && payload.length >= 4) {
            // PROP_COLORMAP
            const numColors = payload.readUInt32BE(0);
            colormap = payload.subarray(4, 4 + numColors * 3);
        } else if (propType === 17 && payload.length >= 1) {
            // PROP_COMPRESSION
            compression = payload[0];
        } else if (propType === 19 && payload.length >= 8) {
            // PROP_RESOLUTION
            const xres = payload.readFloatBE(0);
            if (Number.isFinite(xres) && xres > 0) dpi = Math.round(xres);
        } else if (propType === 21) {
            // PROP_PARASITES
            const foundIcc = parseParasitesForIcc(payload);
            if (foundIcc) iccBuf = foundIcc;
        }
    }

    // Layer pointer list (top-to-bottom in XCF)
    const layerPtrs = [];
    while (pos + ptrSize <= buf.length) {
        const lp = readPointer(buf, pos, ptrSize);
        pos += ptrSize;
        if (lp === 0) break;
        layerPtrs.push(lp);
    }

    const flatTopToBottom = [];
    for (let idx = 0; idx < layerPtrs.length; idx++) {
        const lp = layerPtrs[idx];
        if (lp + 16 > buf.length) continue;
        const lw = buf.readUInt32BE(lp);
        const lh = buf.readUInt32BE(lp + 4);
        const lType = buf.readUInt32BE(lp + 8);
        const nameRes = readXcfString(buf, lp + 12);
        let lPos = nameRes.nextOffset;

        let opacity = 1;
        let hasFloatOpacity = false;
        let visible = true;
        let applyMask = true;
        let offsetX = 0;
        let offsetY = 0;
        let modeId = 28;
        let locked = false;
        let isGroup = false;
        let groupExpanded = true;
        let itemPath = null;
        let isTextLayer = false;

        while (lPos + 8 <= buf.length) {
            const pType = buf.readUInt32BE(lPos);
            const pLen = buf.readUInt32BE(lPos + 4);
            lPos += 8;
            if (pType === 0) break;
            const pData = buf.subarray(lPos, lPos + pLen);
            lPos += pLen;

            switch (pType) {
                case 6: // PROP_OPACITY (0..255)
                    if (!hasFloatOpacity && pData.length >= 4) {
                        opacity = Math.min(1, Math.max(0, pData.readUInt32BE(0) / 255));
                    }
                    break;
                case 33: // PROP_FLOAT_OPACITY (0.0..1.0)
                    if (pData.length >= 4) {
                        opacity = Math.min(1, Math.max(0, pData.readFloatBE(0)));
                        hasFloatOpacity = true;
                    }
                    break;
                case 7: // PROP_VISIBLE
                    if (pData.length >= 4) visible = pData.readUInt32BE(0) !== 0;
                    break;
                case 11: // PROP_APPLY_MASK
                    if (pData.length >= 4) applyMask = pData.readUInt32BE(0) !== 0;
                    break;
                case 15: // PROP_OFFSETS
                    if (pData.length >= 8) {
                        offsetX = pData.readInt32BE(0);
                        offsetY = pData.readInt32BE(4);
                    }
                    break;
                case 21: // PROP_MODE
                    if (pData.length >= 4) modeId = pData.readUInt32BE(0);
                    break;
                case 28: // PROP_LOCK_ALPHA
                    if (pData.length >= 4) locked = pData.readUInt32BE(0) !== 0;
                    break;
                case 29: // PROP_GROUP_ITEM
                    isGroup = true;
                    break;
                case 30: { // PROP_ITEM_PATH
                    const count = Math.floor(pData.length / 4);
                    itemPath = [];
                    for (let k = 0; k < count; k++) {
                        itemPath.push(pData.readUInt32BE(k * 4));
                    }
                    break;
                }
                case 31: // PROP_GROUP_ITEM_FLAGS
                    if (pData.length >= 4) groupExpanded = (pData.readUInt32BE(0) & 1) !== 0;
                    break;
                case 59: // PROP_TEXT_LAYER_FLAGS
                    isTextLayer = true;
                    break;
                default:
                    break;
            }
        }

        if (lPos + ptrSize * 2 > buf.length) continue;
        const hierarchyPtr = readPointer(buf, lPos, ptrSize);
        const layerMaskPtr = readPointer(buf, lPos + ptrSize, ptrSize);

        const blendMode = fromGimpLayerMode(modeId);
        let mask = undefined;
        if (layerMaskPtr !== 0) {
            const decodedMask = decodeXcfMaskChannel(buf, layerMaskPtr, ptrSize, compression, prec);
            if (decodedMask && decodedMask.width > 0 && decodedMask.height > 0) {
                mask = {
                    enabled: applyMask,
                    x: offsetX,
                    y: offsetY,
                    width: decodedMask.width,
                    height: decodedMask.height,
                    defaultColor: 0,
                    rgbaBuffer: normalizeMaskRgba(decodedMask.rgbaBuffer, decodedMask.width, decodedMask.height),
                };
            }
        }

        if (isGroup) {
            const groupLayer = {
                id: `layer_${idx + 1}`,
                name: nameRes.value || `Group ${idx + 1}`,
                type: 'group',
                visible,
                opacity,
                blendMode: modeId === 61 ? 'pass-through' : (blendMode === 'normal' ? 'pass-through' : blendMode),
                opened: groupExpanded,
                x: 0,
                y: 0,
                width: 0,
                height: 0,
                children: [],
            };
            if (mask) groupLayer.mask = mask;
            flatTopToBottom.push({ layer: groupLayer, isGroup: true, itemPath });
            continue;
        }

        const decoded = decodeXcfHierarchy(buf, hierarchyPtr, ptrSize, compression, lType, prec, colormap, false);
        const layerObj = {
            id: `layer_${idx + 1}`,
            name: nameRes.value || `Layer ${idx + 1}`,
            type: isTextLayer ? 'text' : 'raster',
            visible,
            opacity,
            blendMode,
            x: offsetX,
            y: offsetY,
            width: decoded ? decoded.width : lw,
            height: decoded ? decoded.height : lh,
            rgbaBuffer: decoded ? decoded.rgbaBuffer : Buffer.alloc(lw * lh * 4),
        };
        if (locked) layerObj.locked = true;
        if (mask) layerObj.mask = mask;
        flatTopToBottom.push({ layer: layerObj, isGroup: false, itemPath });
    }

    const layers = assembleXcfGroupTree(flatTopToBottom);
    const iccInfo = iccBuf ? inspectIccBuffer(iccBuf) : null;
    const colorSpace = (iccInfo && COLOR_SPACES[iccInfo.colorSpace]) ? iccInfo.colorSpace : 'sRGB';
    const iccProfileBase64 = (iccInfo && COLOR_SPACES[iccInfo.colorSpace])
        ? iccInfo.iccProfileBase64
        : buildStandardIccProfile(colorSpace).toString('base64');

    const bitDepth = (prec.format === 'f32' || prec.format === 'f64' || prec.format === 'u32')
        ? 32
        : ((prec.format === 'u16' || prec.format === 'f16') ? 16 : 8);

    if (baseType === 2) {
        warnings.push('Converted GIMP indexed-color XCF layers to RGBA.');
    }

    return {
        width,
        height,
        dpi,
        colorSpace,
        iccProfileBase64,
        bitDepth,
        layers,
        metadata: {
            format: 'xcf',
            xcfVersion: version,
            compression: compression === 0 ? 'none' : (compression === 1 ? 'rle' : (compression === 2 ? 'zlib' : 'other')),
        },
        warnings,
    };
}

/**
 * Reads a GIMP `.xcf` file (or Buffer) into a normalized layered editor document (read-only import).
 * Falls back to ImageMagick per-layer extraction if an unknown GEGL compression mode is encountered.
 */
async function readXcfDocument(filePathOrBuffer, options = {}) {
    let rawBuffer;
    let filePath = null;
    if (typeof filePathOrBuffer === 'string') {
        filePath = path.resolve(filePathOrBuffer);
        await checkSidecarValidity(filePath, options);
        rawBuffer = await fs.readFile(filePath);
    } else if (Buffer.isBuffer(filePathOrBuffer) || filePathOrBuffer instanceof Uint8Array) {
        rawBuffer = Buffer.isBuffer(filePathOrBuffer) ? filePathOrBuffer : Buffer.from(filePathOrBuffer);
    } else {
        throw new Error('readXcfDocument requires a file path or Buffer');
    }

    try {
        return parseXcfBuffer(rawBuffer);
    } catch (err) {
        if (filePath) {
            return extractLayersWithMagickFallback(filePath, options);
        }
        throw err;
    }
}

module.exports = {
    decodeXcfRleTile,
    parseXcfBuffer,
    readXcfDocument,
};
