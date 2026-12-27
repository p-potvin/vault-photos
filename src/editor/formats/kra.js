'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { unzipSync } = require('fflate');
const {
    inspectIccBuffer,
    buildStandardIccProfile,
    normalizeColorSpaceName,
    COLOR_SPACES,
} = require('../color-profile');
const { fromKritaCompositeOp } = require('./blend-modes');
const {
    isPngBuffer,
    decodePngToRgba,
    normalizeMaskRgba,
} = require('./png-codec');
const { parseXmlDocument, findChild, findChildren } = require('./xml-utils');
const { checkSidecarValidity } = require('./imagemagick');

/**
 * Pure-JS LibLZF decompressor (compatible with Krita's `KisLzfCompression`).
 * Throws on corrupt back-references or output overflow, and requires exact consumption when `strictEnd` is true.
 */
function lzfDecompress(input, expectedLength, strictEnd = true) {
    const src = input instanceof Uint8Array ? input : new Uint8Array(input);
    const out = Buffer.alloc(expectedLength);
    let ip = 0;
    let op = 0;

    while (ip < src.length) {
        const ctrl = src[ip++];
        if (ctrl < 32) {
            const litLen = ctrl + 1;
            if (ip + litLen > src.length || op + litLen > expectedLength) {
                throw new Error('LZF literal run exceeds bounds');
            }
            for (let i = 0; i < litLen; i++) {
                out[op++] = src[ip++];
            }
        } else {
            let len = ctrl >>> 5;
            let off = (ctrl & 0x1f) << 8;
            if (len === 7) {
                if (ip >= src.length) throw new Error('Unexpected EOF reading LZF extended match length');
                len += src[ip++];
            }
            if (ip >= src.length) throw new Error('Unexpected EOF reading LZF match offset');
            off += src[ip++];
            let ref = op - off - 1;
            if (ref < 0) {
                throw new Error('Invalid LZF negative back-reference');
            }
            const matchLen = len + 2;
            if (op + matchLen > expectedLength) {
                throw new Error('LZF match run exceeds expected output size');
            }
            for (let i = 0; i < matchLen; i++) {
                out[op++] = out[ref++];
            }
        }
    }

    if (strictEnd && op !== expectedLength) {
        throw new Error(`LZF decompressed length mismatch (${op} !== ${expectedLength})`);
    }
    return op === expectedLength ? out : out.subarray(0, op);
}

/**
 * Pure-JS LibLZF compressor (produces valid Krita LZF streams).
 */
function lzfCompress(input) {
    const src = input instanceof Uint8Array ? input : new Uint8Array(input);
    const len = src.length;
    if (len === 0) return Buffer.alloc(0);

    const htab = new Int32Array(1 << 14).fill(-1);
    const out = [];
    let lit = 0;
    let litStart = 0;

    function flushLiterals() {
        if (lit === 0) return;
        out.push(lit - 1);
        for (let i = 0; i < lit; i++) {
            out.push(src[litStart + i]);
        }
        lit = 0;
    }

    let ip = 0;
    while (ip < len) {
        if (ip + 2 < len) {
            const hval = (((src[ip] << 16) | (src[ip + 1] << 8) | src[ip + 2]) * 2654435761) >>> 18;
            const ref = htab[hval];
            htab[hval] = ip;
            const off = ip - ref - 1;

            if (ref >= 0 && off < 8192 &&
                src[ref] === src[ip] &&
                src[ref + 1] === src[ip + 1] &&
                src[ref + 2] === src[ip + 2]) {
                let mlen = 3;
                const maxMatch = Math.min(264, len - ip);
                while (mlen < maxMatch && src[ref + mlen] === src[ip + mlen]) {
                    mlen++;
                }

                flushLiterals();
                const encLen = mlen - 2;
                if (encLen < 7) {
                    out.push((encLen << 5) | (off >>> 8));
                    out.push(off & 0xff);
                } else {
                    out.push((7 << 5) | (off >>> 8));
                    out.push(encLen - 7);
                    out.push(off & 0xff);
                }

                // Update hash entries inside matched window
                const endIp = ip + mlen;
                ip++;
                while (ip < endIp && ip + 2 < len) {
                    const hv = (((src[ip] << 16) | (src[ip + 1] << 8) | src[ip + 2]) * 2654435761) >>> 18;
                    htab[hv] = ip;
                    ip++;
                }
                ip = endIp;
                litStart = ip;
                continue;
            }
        }

        if (lit === 0) litStart = ip;
        lit++;
        ip++;
        if (lit === 32) {
            flushLiterals();
            litStart = ip;
        }
    }

    flushLiterals();
    return Buffer.from(out);
}

function linearizeTileBytes(interleaved, tilePixels, pixelSize) {
    const out = Buffer.allocUnsafe(tilePixels * pixelSize);
    for (let ch = 0; ch < pixelSize; ch++) {
        const planeOff = ch * tilePixels;
        for (let p = 0; p < tilePixels; p++) {
            out[planeOff + p] = interleaved[p * pixelSize + ch];
        }
    }
    return out;
}

function delinearizeTileBytes(linear, tilePixels, pixelSize) {
    const out = Buffer.allocUnsafe(tilePixels * pixelSize);
    for (let ch = 0; ch < pixelSize; ch++) {
        const planeOff = ch * tilePixels;
        for (let p = 0; p < tilePixels; p++) {
            out[p * pixelSize + ch] = linear[planeOff + p];
        }
    }
    return out;
}

function decodeSingleKritaTile(payload, compression, tilePixels, pixelSize) {
    const rawSize = tilePixels * pixelSize;
    const compUpper = String(compression || 'NONE').trim().toUpperCase();

    if (compUpper === 'NONE' || compUpper === 'UNCOMPRESSED') {
        if (payload.length === rawSize + 1 && payload[0] === 0) {
            return Buffer.from(payload.subarray(1, 1 + rawSize));
        }
        if (payload.length < rawSize) {
            throw new Error(`Truncated uncompressed Krita tile (${payload.length} < ${rawSize})`);
        }
        return Buffer.from(payload.subarray(0, rawSize));
    }

    if (compUpper === 'LZF') {
        // KisTileCompressor2 uncompressed fallback flag: 0x00 followed by rawSize interleaved bytes
        if (payload.length === rawSize + 1 && payload[0] === 0) {
            return Buffer.from(payload.subarray(1));
        }
        // KisTileCompressor2 compressed flag: 0x01 followed by LZF-compressed planar-linearized bytes
        if (payload.length > 1 && payload[0] === 1) {
            try {
                const decompLinear = lzfDecompress(payload.subarray(1), rawSize, true);
                return delinearizeTileBytes(decompLinear, tilePixels, pixelSize);
            } catch (_) {
                // Fall through to direct interleaved LZF stream
            }
        }
        // Direct interleaved LZF stream
        return lzfDecompress(payload, rawSize, true);
    }

    throw new Error(`Unsupported Krita tile compression: ${compression}`);
}

function readAsciiLine(buf, startPos) {
    let nl = startPos;
    while (nl < buf.length && buf[nl] !== 0x0a) nl++;
    const line = Buffer.from(buf.subarray(startPos, nl)).toString('ascii').replace(/\r$/, '').trim();
    return { line, nextPos: nl + 1 };
}

function convertKritaPixelToRgba8(srcBuf, srcOff, pixelSize, colorSpaceUpper, dstRgba, dstOff, dstU16) {
    if (pixelSize === 1) {
        // 1-byte alpha / selection / transparency mask
        const v = srcBuf[srcOff];
        dstRgba[dstOff] = v;
        dstRgba[dstOff + 1] = v;
        dstRgba[dstOff + 2] = v;
        dstRgba[dstOff + 3] = 255;
        return;
    }

    if (pixelSize === 2) {
        // GRAYA8: [gray, alpha]
        const g = srcBuf[srcOff];
        const a = srcBuf[srcOff + 1];
        dstRgba[dstOff] = g;
        dstRgba[dstOff + 1] = g;
        dstRgba[dstOff + 2] = g;
        dstRgba[dstOff + 3] = a;
        return;
    }

    if (pixelSize === 4) {
        if (colorSpaceUpper.startsWith('GRAY')) {
            // GRAYA16LE: [gray16, alpha16]
            const g16 = srcBuf[srcOff] | (srcBuf[srcOff + 1] << 8);
            const a16 = srcBuf[srcOff + 2] | (srcBuf[srcOff + 3] << 8);
            const g8 = Math.round(g16 / 257);
            dstRgba[dstOff] = g8;
            dstRgba[dstOff + 1] = g8;
            dstRgba[dstOff + 2] = g8;
            dstRgba[dstOff + 3] = Math.round(a16 / 257);
            return;
        }
        // Standard Krita 8-bit RGBA ("RGBA" / "RGBAU8") uses LittleCMS BGRA byte order: [B, G, R, A]
        dstRgba[dstOff] = srcBuf[srcOff + 2];
        dstRgba[dstOff + 1] = srcBuf[srcOff + 1];
        dstRgba[dstOff + 2] = srcBuf[srcOff];
        dstRgba[dstOff + 3] = srcBuf[srcOff + 3];
        return;
    }

    if (pixelSize === 8) {
        // RGBA16 ("RGBA16") in Krita uses little-endian BGRA16: [B16, G16, R16, A16]
        const view = Buffer.isBuffer(srcBuf) ? srcBuf : Buffer.from(srcBuf.buffer, srcBuf.byteOffset, srcBuf.byteLength);
        const b16 = view.readUInt16LE(srcOff);
        const g16 = view.readUInt16LE(srcOff + 2);
        const r16 = view.readUInt16LE(srcOff + 4);
        const a16 = view.readUInt16LE(srcOff + 6);
        dstRgba[dstOff] = Math.round(r16 / 257);
        dstRgba[dstOff + 1] = Math.round(g16 / 257);
        dstRgba[dstOff + 2] = Math.round(b16 / 257);
        dstRgba[dstOff + 3] = Math.round(a16 / 257);
        if (dstU16) {
            dstU16[dstOff] = r16;
            dstU16[dstOff + 1] = g16;
            dstU16[dstOff + 2] = b16;
            dstU16[dstOff + 3] = a16;
        }
        return;
    }

    if (pixelSize === 16) {
        // RGBAF32 ("RGBAF32") uses little-endian RGBA float32: [R32, G32, B32, A32]
        const view = Buffer.isBuffer(srcBuf) ? srcBuf : Buffer.from(srcBuf.buffer, srcBuf.byteOffset, srcBuf.byteLength);
        const r = Math.min(1, Math.max(0, COLOR_SPACES['sRGB'].fromLinear(Math.max(0, view.readFloatLE(srcOff)))));
        const g = Math.min(1, Math.max(0, COLOR_SPACES['sRGB'].fromLinear(Math.max(0, view.readFloatLE(srcOff + 4)))));
        const b = Math.min(1, Math.max(0, COLOR_SPACES['sRGB'].fromLinear(Math.max(0, view.readFloatLE(srcOff + 8)))));
        const a = Math.min(1, Math.max(0, view.readFloatLE(srcOff + 12)));
        dstRgba[dstOff] = Math.round(r * 255);
        dstRgba[dstOff + 1] = Math.round(g * 255);
        dstRgba[dstOff + 2] = Math.round(b * 255);
        dstRgba[dstOff + 3] = Math.round(a * 255);
    }
}

/**
 * Decodes a Krita `VERSION 2` tiled raster stream into `{ x, y, width, height, rgbaBuffer, uint16Data }`.
 */
function decodeKritaTileStream(layerBytes, options = {}) {
    const buf = layerBytes instanceof Uint8Array ? layerBytes : new Uint8Array(layerBytes);
    const { canvasWidth = 64, canvasHeight = 64, colorSpaceName = 'RGBA', defaultPixelBytes = null } = options;
    const csUpper = String(colorSpaceName || 'RGBA').toUpperCase();

    let pos = 0;
    let tileWidth = 64;
    let tileHeight = 64;
    let pixelSize = 4;
    let declaredTiles = null;

    while (pos < buf.length) {
        const { line, nextPos } = readAsciiLine(buf, pos);
        pos = nextPos;
        if (!line) continue;
        const parts = line.split(/\s+/);
        const key = parts[0].toUpperCase();
        if (key === 'VERSION') {
            const ver = parseInt(parts[1], 10);
            if (ver !== 2) {
                throw new Error(`Unsupported Krita tile format version: ${parts[1]}`);
            }
        } else if (key === 'TILEWIDTH') {
            tileWidth = parseInt(parts[1], 10) || 64;
        } else if (key === 'TILEHEIGHT') {
            tileHeight = parseInt(parts[1], 10) || 64;
        } else if (key === 'PIXELSIZE') {
            pixelSize = parseInt(parts[1], 10) || 4;
        } else if (key === 'TILESNUMBER') {
            declaredTiles = parseInt(parts[1], 10);
        } else if (key === 'DATA') {
            if (parts[1] !== undefined && Number.isFinite(parseInt(parts[1], 10))) {
                declaredTiles = parseInt(parts[1], 10);
            }
            break;
        }
    }

    const tilePixels = tileWidth * tileHeight;
    const decodedTiles = [];
    let count = 0;

    while (pos < buf.length && (declaredTiles === null || count < declaredTiles)) {
        const { line, nextPos } = readAsciiLine(buf, pos);
        pos = nextPos;
        if (!line) continue;
        const [colStr, rowStr, compStr, sizeStr] = line.split(',');
        const colPx = parseInt(colStr, 10);
        const rowPx = parseInt(rowStr, 10);
        const chunkLen = parseInt(sizeStr, 10);
        if (!Number.isFinite(colPx) || !Number.isFinite(rowPx) || !Number.isFinite(chunkLen) || chunkLen < 0) {
            break;
        }
        if (pos + chunkLen > buf.length) {
            throw new Error('Truncated Krita tile payload');
        }
        const payload = buf.subarray(pos, pos + chunkLen);
        pos += chunkLen;

        const rawPixels = decodeSingleKritaTile(payload, compStr, tilePixels, pixelSize);
        decodedTiles.push({ x: colPx, y: rowPx, rawPixels });
        count++;
    }

    const defaultRgba = [0, 0, 0, 0];
    if (defaultPixelBytes && defaultPixelBytes.length >= pixelSize) {
        const tmp = Buffer.alloc(4);
        convertKritaPixelToRgba8(defaultPixelBytes, 0, pixelSize, csUpper, tmp, 0, null);
        defaultRgba[0] = tmp[0];
        defaultRgba[1] = tmp[1];
        defaultRgba[2] = tmp[2];
        defaultRgba[3] = tmp[3];
    }

    if (decodedTiles.length === 0) {
        if (defaultRgba[3] > 0 && canvasWidth > 0 && canvasHeight > 0) {
            const out = Buffer.alloc(canvasWidth * canvasHeight * 4);
            for (let i = 0; i < out.length; i += 4) {
                out[i] = defaultRgba[0];
                out[i + 1] = defaultRgba[1];
                out[i + 2] = defaultRgba[2];
                out[i + 3] = defaultRgba[3];
            }
            return { x: 0, y: 0, width: canvasWidth, height: canvasHeight, rgbaBuffer: out };
        }
        return { x: 0, y: 0, width: 0, height: 0, rgbaBuffer: Buffer.alloc(0) };
    }

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    if (defaultRgba[3] > 0) {
        minX = 0;
        minY = 0;
        maxX = canvasWidth;
        maxY = canvasHeight;
    }
    for (const t of decodedTiles) {
        if (t.x < minX) minX = t.x;
        if (t.y < minY) minY = t.y;
        if (t.x + tileWidth > maxX) maxX = t.x + tileWidth;
        if (t.y + tileHeight > maxY) maxY = t.y + tileHeight;
    }

    // Clip trailing empty padding on the right/bottom edges to canvas bounds when layer starts at (0, 0)
    if (minX === 0 && maxX > canvasWidth && decodedTiles.every(t => t.x < canvasWidth)) {
        maxX = canvasWidth;
    }
    if (minY === 0 && maxY > canvasHeight && decodedTiles.every(t => t.y < canvasHeight)) {
        maxY = canvasHeight;
    }

    const outW = Math.max(1, maxX - minX);
    const outH = Math.max(1, maxY - minY);
    const rgbaBuffer = Buffer.alloc(outW * outH * 4);
    const uint16Data = pixelSize === 8 ? new Uint16Array(outW * outH * 4) : null;

    if (defaultRgba[3] > 0 || defaultRgba[0] > 0 || defaultRgba[1] > 0 || defaultRgba[2] > 0) {
        for (let i = 0; i < rgbaBuffer.length; i += 4) {
            rgbaBuffer[i] = defaultRgba[0];
            rgbaBuffer[i + 1] = defaultRgba[1];
            rgbaBuffer[i + 2] = defaultRgba[2];
            rgbaBuffer[i + 3] = defaultRgba[3];
        }
    }

    for (const t of decodedTiles) {
        for (let py = 0; py < tileHeight; py++) {
            const dy = t.y + py - minY;
            if (dy < 0 || dy >= outH) continue;
            for (let px = 0; px < tileWidth; px++) {
                const dx = t.x + px - minX;
                if (dx < 0 || dx >= outW) continue;
                const srcOff = (py * tileWidth + px) * pixelSize;
                const dstOff = (dy * outW + dx) * 4;
                convertKritaPixelToRgba8(t.rawPixels, srcOff, pixelSize, csUpper, rgbaBuffer, dstOff, uint16Data);
            }
        }
    }

    return {
        x: minX,
        y: minY,
        width: outW,
        height: outH,
        rgbaBuffer,
        ...(uint16Data ? { uint16Data } : {}),
    };
}

/**
 * Encodes an RGBA8 buffer into a genuine Krita `VERSION 2` 64x64 tiled binary stream (BGRA + KisTileCompressor2 LZF).
 * Useful for testing and Krita tile validation.
 */
function encodeKritaTileStream(rgbaBuffer, width, height, options = {}) {
    const tileWidth = options.tileWidth || 64;
    const tileHeight = options.tileHeight || 64;
    const compression = (options.compression || 'LZF').toUpperCase();
    const useKisCompressor2Prefix = options.kisCompressor2 !== false;
    const pixelSize = 4; // BGRA8
    const tilePixels = tileWidth * tileHeight;

    const cols = Math.ceil(width / tileWidth);
    const rows = Math.ceil(height / tileHeight);
    const chunks = [];
    let tileCount = 0;

    for (let ty = 0; ty < rows; ty++) {
        for (let tx = 0; tx < cols; tx++) {
            const x0 = tx * tileWidth;
            const y0 = ty * tileHeight;
            const bgra = Buffer.alloc(tilePixels * pixelSize, 0);
            let hasNonZero = false;

            for (let py = 0; py < tileHeight; py++) {
                const sy = y0 + py;
                if (sy >= height) continue;
                for (let px = 0; px < tileWidth; px++) {
                    const sx = x0 + px;
                    if (sx >= width) continue;
                    const sOff = (sy * width + sx) * 4;
                    const dOff = (py * tileWidth + px) * 4;
                    const r = rgbaBuffer[sOff];
                    const g = rgbaBuffer[sOff + 1];
                    const b = rgbaBuffer[sOff + 2];
                    const a = rgbaBuffer[sOff + 3];
                    if (r || g || b || a) hasNonZero = true;
                    bgra[dOff] = b;
                    bgra[dOff + 1] = g;
                    bgra[dOff + 2] = r;
                    bgra[dOff + 3] = a;
                }
            }

            if (!hasNonZero && options.skipEmptyTiles !== false) continue;

            let payload;
            let compLabel = compression;
            if (compression === 'LZF') {
                if (useKisCompressor2Prefix) {
                    const linear = linearizeTileBytes(bgra, tilePixels, pixelSize);
                    const compressed = lzfCompress(linear);
                    if (compressed.length + 1 < bgra.length) {
                        payload = Buffer.concat([Buffer.from([1]), compressed]);
                    } else {
                        payload = Buffer.concat([Buffer.from([0]), bgra]);
                    }
                } else {
                    payload = lzfCompress(bgra);
                }
            } else {
                compLabel = 'NONE';
                payload = useKisCompressor2Prefix ? Buffer.concat([Buffer.from([0]), bgra]) : bgra;
            }

            const tileHeader = Buffer.from(`${x0},${y0},${compLabel},${payload.length}\n`, 'ascii');
            chunks.push(tileHeader, payload);
            tileCount++;
        }
    }

    const header = Buffer.from(
        `VERSION 2\nTILEWIDTH ${tileWidth}\nTILEHEIGHT ${tileHeight}\nPIXELSIZE ${pixelSize}\nDATA ${tileCount}\n`,
        'ascii'
    );
    return Buffer.concat([header, ...chunks]);
}

function findZipEntry(filesMap, candidates, suffixFallback = null) {
    for (const key of candidates) {
        if (filesMap[key]) return { path: key, data: filesMap[key] };
    }
    if (suffixFallback) {
        const matchKey = Object.keys(filesMap).find(k => k.endsWith(suffixFallback));
        if (matchKey) return { path: matchKey, data: filesMap[matchKey] };
    }
    return null;
}

function parseKraNodes(layersContainerNode, ctx) {
    if (!layersContainerNode) return [];
    const layerNodes = findChildren(layersContainerNode, 'layer');
    // Krita writes `<layers>` top-to-bottom (`KisSaveXmlVisitor` inverse order); reverse to bottom-to-top!
    const bottomToTopNodes = [...layerNodes].reverse();
    const out = [];

    for (const node of bottomToTopNodes) {
        const attrs = node.attrs || {};
        const nodeType = (attrs.nodetype || 'paintlayer').toLowerCase();
        const id = `layer_${++ctx.idCount}`;
        const name = attrs.name || `Layer ${ctx.idCount}`;
        const visible = attrs.visible !== '0' && attrs.visible !== 'false';
        const rawOpacity = attrs.opacity !== undefined ? parseFloat(attrs.opacity) : 255;
        const opacity = Number.isFinite(rawOpacity)
            ? Math.min(1, Math.max(0, rawOpacity > 1.001 ? rawOpacity / 255 : rawOpacity))
            : 1;
        const attrX = parseInt(attrs.x || '0', 10) || 0;
        const attrY = parseInt(attrs.y || '0', 10) || 0;
        const layerCs = attrs.colorspacename || ctx.docColorSpaceName || 'RGBA';

        // Optional child transparency mask
        let maskObj = undefined;
        const masksContainer = findChild(node, 'masks');
        if (masksContainer) {
            const maskNodes = findChildren(masksContainer, 'mask');
            const tMask = maskNodes.find(m => (m.attrs?.nodetype || '').toLowerCase() === 'transparencymask') || maskNodes[0];
            if (tMask && tMask.attrs?.filename) {
                const mf = tMask.attrs.filename;
                const maskEntry = findZipEntry(
                    ctx.files,
                    [
                        `${ctx.docDir}/layers/${mf}`,
                        `${ctx.docDir}/layers/${mf}.pixelselection`,
                        `layers/${mf}`,
                        `layers/${mf}.png`,
                    ],
                    `/layers/${mf}`
                );
                if (maskEntry) {
                    const mVisible = tMask.attrs.visible !== '0';
                    const mx = parseInt(tMask.attrs.x || '0', 10) || 0;
                    const my = parseInt(tMask.attrs.y || '0', 10) || 0;
                    if (isPngBuffer(maskEntry.data)) {
                        const dec = decodePngToRgba(maskEntry.data);
                        maskObj = {
                            enabled: mVisible,
                            x: mx,
                            y: my,
                            width: dec.width,
                            height: dec.height,
                            rgbaBuffer: normalizeMaskRgba(dec.rgbaBuffer, dec.width, dec.height),
                        };
                    } else {
                        const defMaskEntry = findZipEntry(ctx.files, [`${maskEntry.path}.defaultpixel`]);
                        const dec = decodeKritaTileStream(maskEntry.data, {
                            canvasWidth: ctx.width,
                            canvasHeight: ctx.height,
                            colorSpaceName: 'ALPHA',
                            defaultPixelBytes: defMaskEntry ? defMaskEntry.data : null,
                        });
                        if (dec.width > 0 && dec.height > 0) {
                            maskObj = {
                                enabled: mVisible,
                                x: mx + dec.x,
                                y: my + dec.y,
                                width: dec.width,
                                height: dec.height,
                                rgbaBuffer: normalizeMaskRgba(dec.rgbaBuffer, dec.width, dec.height),
                            };
                        }
                    }
                }
            }
        }

        if (nodeType === 'grouplayer') {
            const passThrough = attrs.passthrough === '1' || attrs.passthrough === 'true';
            const blendMode = passThrough ? 'pass-through' : fromKritaCompositeOp(attrs.compositeop || 'normal');
            const childLayersNode = findChild(node, 'layers');
            const children = parseKraNodes(childLayersNode, ctx);
            const group = {
                id,
                name,
                type: 'group',
                visible,
                opacity,
                blendMode,
                opened: attrs.collapsed !== '1' && attrs.collapsed !== 'true',
                x: 0,
                y: 0,
                width: 0,
                height: 0,
                children,
            };
            if (maskObj) group.mask = maskObj;
            out.push(group);
            continue;
        }

        if (nodeType === 'adjustmentlayer' || nodeType === 'filterlayer') {
            ctx.warnings.push(`Krita filter layer "${name}" (${attrs.filtername || 'filter'}) imported as metadata.`);
            out.push({
                id,
                name,
                type: 'adjustment',
                visible,
                opacity,
                blendMode: fromKritaCompositeOp(attrs.compositeop || 'normal'),
                x: attrX,
                y: attrY,
                width: 0,
                height: 0,
                adjustmentData: { filterName: attrs.filtername || 'unknown', attrs },
                ...(maskObj ? { mask: maskObj } : {}),
            });
            continue;
        }

        const filename = attrs.filename || attrs.uuid || '';
        const entry = filename
            ? findZipEntry(
                ctx.files,
                [
                    `${ctx.docDir}/layers/${filename}`,
                    `${ctx.docDir}/layers/${filename}.png`,
                    `${ctx.docDir}/layers/${filename}.shapelayer/content.svg`,
                    `layers/${filename}`,
                    `layers/${filename}.png`,
                ],
                `/layers/${filename}`
            )
            : null;

        if (!entry) {
            ctx.warnings.push(`Krita layer "${name}" (${nodeType}) has no raster layer payload in archive.`);
            continue;
        }

        let lx = attrX;
        let ly = attrY;
        let lw = 0;
        let lh = 0;
        let rgbaBuffer = null;
        let uint16Data = null;

        if (isPngBuffer(entry.data)) {
            const decoded = decodePngToRgba(entry.data);
            lw = decoded.width;
            lh = decoded.height;
            rgbaBuffer = decoded.rgbaBuffer;
            uint16Data = decoded.uint16Data;
        } else {
            const defaultPixelEntry = findZipEntry(ctx.files, [`${entry.path}.defaultpixel`]);
            const decoded = decodeKritaTileStream(entry.data, {
                canvasWidth: ctx.width,
                canvasHeight: ctx.height,
                colorSpaceName: layerCs,
                defaultPixelBytes: defaultPixelEntry ? defaultPixelEntry.data : null,
            });
            lx = attrX + decoded.x;
            ly = attrY + decoded.y;
            lw = decoded.width;
            lh = decoded.height;
            rgbaBuffer = decoded.rgbaBuffer;
            uint16Data = decoded.uint16Data || null;
        }

        if (rgbaBuffer && lw > 0 && lh > 0) {
            ctx.decodedPixelLayers++;
        }

        const layer = {
            id,
            name,
            type: 'raster',
            visible,
            opacity,
            blendMode: fromKritaCompositeOp(attrs.compositeop || 'normal'),
            x: lx,
            y: ly,
            width: lw,
            height: lh,
            rgbaBuffer: rgbaBuffer || Buffer.alloc(0),
        };
        if (uint16Data) layer.uint16Data = uint16Data;
        if (attrs.channelflags && attrs.channelflags.includes('0')) {
            layer.clipping = false;
        }
        if (attrs.intimeline === '1') {
            layer.metadata = { animated: true };
        }
        if (attrs.locked === '1' || attrs.locked === 'true') {
            layer.locked = true;
        }
        if (maskObj) layer.mask = maskObj;
        out.push(layer);
    }

    return out;
}

/**
 * Reads a Krita `.kra` archive (file path or Buffer) into a normalized layered editor document (read-only import).
 * Supports both PNG layer payloads and native Krita `VERSION 2` 64x64 LZF/Uncompressed tiled layers,
 * falling back cleanly to `mergedimage.png` if no raster layer data can be decoded.
 */
async function readKraDocument(filePathOrBuffer, options = {}) {
    let rawZip;
    if (typeof filePathOrBuffer === 'string') {
        const resolved = path.resolve(filePathOrBuffer);
        await checkSidecarValidity(resolved, options);
        rawZip = await fs.readFile(resolved);
    } else if (Buffer.isBuffer(filePathOrBuffer) || filePathOrBuffer instanceof Uint8Array) {
        rawZip = filePathOrBuffer;
    } else {
        throw new Error('readKraDocument requires a file path or Buffer');
    }

    const files = unzipSync(new Uint8Array(rawZip.buffer, rawZip.byteOffset, rawZip.byteLength));
    const warnings = [];

    const mainDocEntry = findZipEntry(files, ['maindoc.xml'], 'maindoc.xml');
    const mergedEntry = findZipEntry(files, ['mergedimage.png', 'preview.png'], 'mergedimage.png');

    if (!mainDocEntry) {
        if (!mergedEntry || !isPngBuffer(mergedEntry.data)) {
            throw new Error('Invalid Krita .kra archive: missing both maindoc.xml and mergedimage.png');
        }
        const merged = decodePngToRgba(mergedEntry.data);
        warnings.push('Krita maindoc.xml missing; imported flattened mergedimage.png fallback.');
        const iccInfo = merged.iccProfile ? inspectIccBuffer(merged.iccProfile) : null;
        const cs = iccInfo?.colorSpace || 'sRGB';
        return {
            width: merged.width,
            height: merged.height,
            dpi: merged.dpi || 72,
            colorSpace: cs,
            iccProfileBase64: iccInfo?.iccProfileBase64 || buildStandardIccProfile(cs).toString('base64'),
            bitDepth: merged.bitDepth,
            layers: [{
                id: 'layer_1',
                name: 'Merged Image',
                type: 'raster',
                visible: true,
                opacity: 1,
                blendMode: 'normal',
                x: 0,
                y: 0,
                width: merged.width,
                height: merged.height,
                rgbaBuffer: merged.rgbaBuffer,
            }],
            metadata: { format: 'kra', fallbackMerged: true },
            warnings,
        };
    }

    const xmlText = Buffer.from(mainDocEntry.data).toString('utf8');
    const docRoot = parseXmlDocument(xmlText);
    const imageNode = docRoot.tag.toUpperCase() === 'IMAGE' ? docRoot : findChild(docRoot, 'IMAGE');
    if (!imageNode) {
        throw new Error('Invalid Krita maindoc.xml: missing <IMAGE> element');
    }

    const imgAttrs = imageNode.attrs || {};
    const width = parseInt(imgAttrs.width || '0', 10);
    const height = parseInt(imgAttrs.height || '0', 10);
    if (width <= 0 || height <= 0) {
        throw new Error(`Invalid Krita canvas dimensions (${width}x${height})`);
    }
    const dpi = Math.max(1, Math.round(parseFloat(imgAttrs['x-res'] || imgAttrs['y-res'] || '72') || 72));
    const docName = imgAttrs.name || 'Unnamed';
    const docColorSpaceName = imgAttrs.colorspacename || 'RGBA';

    // Discover internal document folder name inside the ZIP (e.g. `Unnamed/layers/...`)
    let docDir = docName;
    const anyLayerPath = Object.keys(files).find(k => k.includes('/layers/'));
    if (anyLayerPath) {
        docDir = anyLayerPath.slice(0, anyLayerPath.indexOf('/layers/'));
    }

    // Extract ICC profile from archive annotations or mergedimage.png or profile name
    let iccInfo = null;
    const iccEntry = findZipEntry(
        files,
        [`${docDir}/annotations/icc`, 'annotations/icc'],
        '/annotations/icc'
    ) || Object.keys(files).filter(k => k.endsWith('.icc')).map(k => ({ path: k, data: files[k] }))[0];

    if (iccEntry) {
        iccInfo = inspectIccBuffer(iccEntry.data);
    }
    if (!iccInfo && mergedEntry && isPngBuffer(mergedEntry.data)) {
        try {
            const decMerged = decodePngToRgba(mergedEntry.data);
            if (decMerged.iccProfile) iccInfo = inspectIccBuffer(decMerged.iccProfile);
        } catch (_) {
            // ignore optional mergedimage ICC check failure
        }
    }

    let colorSpace = iccInfo?.colorSpace || normalizeColorSpaceName(imgAttrs.profile || 'sRGB');
    if (!COLOR_SPACES[colorSpace]) colorSpace = 'sRGB';
    const iccProfileBase64 = (iccInfo && COLOR_SPACES[iccInfo.colorSpace])
        ? iccInfo.iccProfileBase64
        : buildStandardIccProfile(colorSpace).toString('base64');

    const ctx = {
        files,
        docDir,
        width,
        height,
        docColorSpaceName,
        idCount: 0,
        decodedPixelLayers: 0,
        warnings,
    };

    let layers = [];
    try {
        const layersNode = findChild(imageNode, 'layers');
        layers = parseKraNodes(layersNode, ctx);
    } catch (tileErr) {
        warnings.push(`Krita layer decode error (${tileErr.message}); falling back to mergedimage.png.`);
        layers = [];
    }

    if ((layers.length === 0 || ctx.decodedPixelLayers === 0) && mergedEntry && isPngBuffer(mergedEntry.data)) {
        const merged = decodePngToRgba(mergedEntry.data);
        warnings.push('Used Krita mergedimage.png fallback because no raster paint layers were decoded.');
        layers = [{
            id: 'layer_1',
            name: docName || 'Merged Image',
            type: 'raster',
            visible: true,
            opacity: 1,
            blendMode: 'normal',
            x: 0,
            y: 0,
            width: merged.width,
            height: merged.height,
            rgbaBuffer: merged.rgbaBuffer,
        }];
    }

    const csUpper = docColorSpaceName.toUpperCase();
    const bitDepth = csUpper.includes('F32') || csUpper.includes('F16')
        ? 32
        : (csUpper.includes('16') ? 16 : 8);

    return {
        width,
        height,
        dpi,
        colorSpace,
        iccProfileBase64,
        bitDepth,
        layers,
        metadata: {
            format: 'kra',
            documentName: docName,
            kritaColorSpace: docColorSpaceName,
        },
        warnings,
    };
}

module.exports = {
    lzfCompress,
    lzfDecompress,
    decodeKritaTileStream,
    encodeKritaTileStream,
    readKraDocument,
};
