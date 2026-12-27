'use strict';

const zlib = require('node:zlib');
const { normalizeBlendMode, blendRgbNormalized } = require('./blend-modes');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        }
        table[n] = c >>> 0;
    }
    return table;
})();

function crc32(buf) {
    if (typeof zlib.crc32 === 'function') {
        return zlib.crc32(buf) >>> 0;
    }
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(typeAscii, dataBuf) {
    const len = dataBuf.length;
    const out = Buffer.allocUnsafe(12 + len);
    out.writeUInt32BE(len, 0);
    out.write(typeAscii, 4, 4, 'ascii');
    if (len > 0) dataBuf.copy(out, 8);
    const crcVal = crc32(out.subarray(4, 8 + len));
    out.writeUInt32BE(crcVal, 8 + len);
    return out;
}

function paethPredictor(a, b, c) {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
}

function isPngBuffer(buf) {
    return Boolean(buf && buf.length >= 8 &&
        buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
        buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a);
}

/**
 * Pure-JS lossless RGBA8 -> PNG encoder with optional DPI (`pHYs`) and ICC profile (`iCCP`).
 */
function encodeRgbaToPng(rgbaInput, width, height, options = {}) {
    const w = Math.max(1, Math.trunc(width));
    const h = Math.max(1, Math.trunc(height));
    const expected = w * h * 4;
    if (!rgbaInput || rgbaInput.length < expected) {
        throw new Error(`encodeRgbaToPng expected ${expected} bytes for ${w}x${h}, got ${rgbaInput?.length || 0}`);
    }
    const rgba = Buffer.isBuffer(rgbaInput)
        ? rgbaInput
        : Buffer.from(rgbaInput.buffer, rgbaInput.byteOffset, expected);

    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8; // bit depth 8
    ihdr[9] = 6; // color type 6 = RGBA
    ihdr[10] = 0; // deflate
    ihdr[11] = 0; // standard filter
    ihdr[12] = 0; // non-interlaced

    const chunks = [PNG_SIGNATURE, makeChunk('IHDR', ihdr)];

    if (options.iccProfile) {
        const iccBuf = Buffer.isBuffer(options.iccProfile)
            ? options.iccProfile
            : Buffer.from(options.iccProfile);
        if (iccBuf.length >= 128) {
            const nameBytes = Buffer.from((options.iccName || 'ICC Profile').slice(0, 79), 'latin1');
            const compressedIcc = zlib.deflateSync(iccBuf);
            const iccp = Buffer.allocUnsafe(nameBytes.length + 2 + compressedIcc.length);
            nameBytes.copy(iccp, 0);
            iccp[nameBytes.length] = 0; // null separator
            iccp[nameBytes.length + 1] = 0; // compression method deflate
            compressedIcc.copy(iccp, nameBytes.length + 2);
            chunks.push(makeChunk('iCCP', iccp));
        }
    }

    if (Number.isFinite(options.dpi) && options.dpi > 0) {
        const ppm = Math.round(options.dpi / 0.0254);
        const phys = Buffer.alloc(9);
        phys.writeUInt32BE(ppm, 0);
        phys.writeUInt32BE(ppm, 4);
        phys[8] = 1; // unit: meter
        chunks.push(makeChunk('pHYs', phys));
    }

    // Filter type 1 (Sub) gives fast encoding and strong compression on photographic + UI layers
    const stride = w * 4;
    const rawScanlines = Buffer.allocUnsafe(h * (1 + stride));
    for (let y = 0; y < h; y++) {
        const srcRow = y * stride;
        const dstRow = y * (1 + stride);
        rawScanlines[dstRow] = 1; // Sub filter
        for (let x = 0; x < stride; x++) {
            const left = x >= 4 ? rgba[srcRow + x - 4] : 0;
            rawScanlines[dstRow + 1 + x] = (rgba[srcRow + x] - left) & 0xff;
        }
    }

    const compressed = zlib.deflateSync(rawScanlines, {
        level: options.compressionLevel ?? 6,
    });
    chunks.push(makeChunk('IDAT', compressed));
    chunks.push(makeChunk('IEND', Buffer.alloc(0)));

    return Buffer.concat(chunks);
}

/**
 * Pure-JS lossless RGBA16 (Uint16Array) -> 16-bit PNG encoder.
 */
function encodeRgba16ToPng(uint16Input, width, height, options = {}) {
    const w = Math.max(1, Math.trunc(width));
    const h = Math.max(1, Math.trunc(height));
    const expectedSamples = w * h * 4;
    if (!(uint16Input instanceof Uint16Array) || uint16Input.length < expectedSamples) {
        throw new Error(`encodeRgba16ToPng expected Uint16Array of ${expectedSamples} samples`);
    }

    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 16; // bit depth 16
    ihdr[9] = 6;  // RGBA
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    const chunks = [PNG_SIGNATURE, makeChunk('IHDR', ihdr)];
    if (options.iccProfile) {
        const iccBuf = Buffer.isBuffer(options.iccProfile) ? options.iccProfile : Buffer.from(options.iccProfile);
        const nameBytes = Buffer.from('ICC Profile', 'latin1');
        const compressedIcc = zlib.deflateSync(iccBuf);
        const iccp = Buffer.concat([nameBytes, Buffer.from([0, 0]), compressedIcc]);
        chunks.push(makeChunk('iCCP', iccp));
    }

    const stride = w * 8;
    const rawScanlines = Buffer.allocUnsafe(h * (1 + stride));
    const rowBytes = Buffer.allocUnsafe(stride);
    for (let y = 0; y < h; y++) {
        const sampleRow = y * w * 4;
        for (let i = 0; i < w * 4; i++) {
            rowBytes.writeUInt16BE(uint16Input[sampleRow + i], i * 2);
        }
        const dstRow = y * (1 + stride);
        rawScanlines[dstRow] = 1; // Sub with bpp=8
        for (let x = 0; x < stride; x++) {
            const left = x >= 8 ? rowBytes[x - 8] : 0;
            rawScanlines[dstRow + 1 + x] = (rowBytes[x] - left) & 0xff;
        }
    }

    chunks.push(makeChunk('IDAT', zlib.deflateSync(rawScanlines, { level: options.compressionLevel ?? 6 })));
    chunks.push(makeChunk('IEND', Buffer.alloc(0)));
    return Buffer.concat(chunks);
}

function unfilterPass(inflated, offsetRef, passW, passH, bitsPerPixel) {
    if (passW <= 0 || passH <= 0) return Buffer.alloc(0);
    const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8));
    const stride = Math.ceil((passW * bitsPerPixel) / 8);
    const out = Buffer.alloc(passH * stride);

    for (let y = 0; y < passH; y++) {
        const filterType = inflated[offsetRef.pos++];
        const rowOff = y * stride;
        const prevOff = (y - 1) * stride;
        for (let x = 0; x < stride; x++) {
            const raw = inflated[offsetRef.pos++];
            const a = x >= bpp ? out[rowOff + x - bpp] : 0;
            const b = y > 0 ? out[prevOff + x] : 0;
            const c = (x >= bpp && y > 0) ? out[prevOff + x - bpp] : 0;
            let val;
            switch (filterType) {
                case 0: val = raw; break;
                case 1: val = (raw + a) & 0xff; break;
                case 2: val = (raw + b) & 0xff; break;
                case 3: val = (raw + ((a + b) >>> 1)) & 0xff; break;
                case 4: val = (raw + paethPredictor(a, b, c)) & 0xff; break;
                default:
                    throw new Error(`Unsupported PNG scanline filter type: ${filterType}`);
            }
            out[rowOff + x] = val;
        }
    }
    return out;
}

function unpackPixelToRgba(unfiltered, passW, px, py, bitDepth, colorType, plte, trns, outRgba, dstIdx, outU16) {
    const bitsPerChannel = bitDepth;
    const channels = colorType === 0 ? 1 : (colorType === 2 ? 3 : (colorType === 3 ? 1 : (colorType === 4 ? 2 : 4)));
    const bitsPerPixel = bitsPerChannel * channels;
    const stride = Math.ceil((passW * bitsPerPixel) / 8);
    const rowStart = py * stride;

    if (bitDepth < 8) {
        const pixelsPerByte = 8 / bitDepth;
        const byteIdx = rowStart + Math.floor(px / pixelsPerByte);
        const shift = 8 - bitDepth * ((px % pixelsPerByte) + 1);
        const mask = (1 << bitDepth) - 1;
        const sample = (unfiltered[byteIdx] >>> shift) & mask;
        if (colorType === 3) {
            const pOff = sample * 3;
            outRgba[dstIdx] = plte && pOff + 2 < plte.length ? plte[pOff] : 0;
            outRgba[dstIdx + 1] = plte && pOff + 2 < plte.length ? plte[pOff + 1] : 0;
            outRgba[dstIdx + 2] = plte && pOff + 2 < plte.length ? plte[pOff + 2] : 0;
            outRgba[dstIdx + 3] = trns && sample < trns.length ? trns[sample] : 255;
        } else {
            const gray = Math.round((sample / mask) * 255);
            const transparentVal = trns && trns.length >= 2 ? trns.readUInt16BE(0) : -1;
            outRgba[dstIdx] = gray;
            outRgba[dstIdx + 1] = gray;
            outRgba[dstIdx + 2] = gray;
            outRgba[dstIdx + 3] = sample === transparentVal ? 0 : 255;
        }
        return;
    }

    if (bitDepth === 8) {
        const off = rowStart + px * channels;
        if (colorType === 6) {
            outRgba[dstIdx] = unfiltered[off];
            outRgba[dstIdx + 1] = unfiltered[off + 1];
            outRgba[dstIdx + 2] = unfiltered[off + 2];
            outRgba[dstIdx + 3] = unfiltered[off + 3];
        } else if (colorType === 2) {
            const r = unfiltered[off], g = unfiltered[off + 1], b = unfiltered[off + 2];
            let a = 255;
            if (trns && trns.length >= 6) {
                if (r === trns.readUInt16BE(0) && g === trns.readUInt16BE(2) && b === trns.readUInt16BE(4)) a = 0;
            }
            outRgba[dstIdx] = r;
            outRgba[dstIdx + 1] = g;
            outRgba[dstIdx + 2] = b;
            outRgba[dstIdx + 3] = a;
        } else if (colorType === 0) {
            const v = unfiltered[off];
            const a = (trns && trns.length >= 2 && v === trns.readUInt16BE(0)) ? 0 : 255;
            outRgba[dstIdx] = v;
            outRgba[dstIdx + 1] = v;
            outRgba[dstIdx + 2] = v;
            outRgba[dstIdx + 3] = a;
        } else if (colorType === 4) {
            const v = unfiltered[off];
            outRgba[dstIdx] = v;
            outRgba[dstIdx + 1] = v;
            outRgba[dstIdx + 2] = v;
            outRgba[dstIdx + 3] = unfiltered[off + 1];
        } else if (colorType === 3) {
            const idx = unfiltered[off];
            const pOff = idx * 3;
            outRgba[dstIdx] = plte && pOff + 2 < plte.length ? plte[pOff] : 0;
            outRgba[dstIdx + 1] = plte && pOff + 2 < plte.length ? plte[pOff + 1] : 0;
            outRgba[dstIdx + 2] = plte && pOff + 2 < plte.length ? plte[pOff + 2] : 0;
            outRgba[dstIdx + 3] = trns && idx < trns.length ? trns[idx] : 255;
        }
        return;
    }

    if (bitDepth === 16) {
        const off = rowStart + px * channels * 2;
        let r16 = 0, g16 = 0, b16 = 0, a16 = 65535;
        if (colorType === 6) {
            r16 = unfiltered.readUInt16BE(off);
            g16 = unfiltered.readUInt16BE(off + 2);
            b16 = unfiltered.readUInt16BE(off + 4);
            a16 = unfiltered.readUInt16BE(off + 6);
        } else if (colorType === 2) {
            r16 = unfiltered.readUInt16BE(off);
            g16 = unfiltered.readUInt16BE(off + 2);
            b16 = unfiltered.readUInt16BE(off + 4);
            if (trns && trns.length >= 6 &&
                r16 === trns.readUInt16BE(0) && g16 === trns.readUInt16BE(2) && b16 === trns.readUInt16BE(4)) {
                a16 = 0;
            }
        } else if (colorType === 0) {
            r16 = g16 = b16 = unfiltered.readUInt16BE(off);
            if (trns && trns.length >= 2 && r16 === trns.readUInt16BE(0)) a16 = 0;
        } else if (colorType === 4) {
            r16 = g16 = b16 = unfiltered.readUInt16BE(off);
            a16 = unfiltered.readUInt16BE(off + 2);
        }
        outRgba[dstIdx] = Math.round(r16 / 257);
        outRgba[dstIdx + 1] = Math.round(g16 / 257);
        outRgba[dstIdx + 2] = Math.round(b16 / 257);
        outRgba[dstIdx + 3] = Math.round(a16 / 257);
        if (outU16) {
            outU16[dstIdx] = r16;
            outU16[dstIdx + 1] = g16;
            outU16[dstIdx + 2] = b16;
            outU16[dstIdx + 3] = a16;
        }
    }
}

/**
 * Pure-JS PNG decoder supporting 1/2/4/8/16-bit Grayscale, RGB, Indexed, GrayAlpha, and RGBA,
 * standard and Adam7 interlaced PNGs, plus `pHYs` DPI and `iCCP` ICC profile extraction.
 */
function decodePngToRgba(pngInput) {
    const buf = Buffer.isBuffer(pngInput) ? pngInput : Buffer.from(pngInput);
    if (!isPngBuffer(buf)) {
        throw new Error('Invalid PNG signature');
    }

    let width = 0, height = 0, bitDepth = 8, colorType = 6, interlace = 0;
    let plte = null;
    let trns = null;
    let dpi = 72;
    let iccProfile = null;
    let srgbIntent = null;
    const idatChunks = [];

    let pos = 8;
    while (pos + 8 <= buf.length) {
        const len = buf.readUInt32BE(pos);
        const type = buf.toString('ascii', pos + 4, pos + 8);
        const dataStart = pos + 8;
        const dataEnd = dataStart + len;
        if (dataEnd > buf.length) break;
        const chunkData = buf.subarray(dataStart, dataEnd);

        if (type === 'IHDR') {
            width = chunkData.readUInt32BE(0);
            height = chunkData.readUInt32BE(4);
            bitDepth = chunkData[8];
            colorType = chunkData[9];
            interlace = chunkData[12];
        } else if (type === 'PLTE') {
            plte = chunkData;
        } else if (type === 'tRNS') {
            trns = chunkData;
        } else if (type === 'pHYs' && chunkData.length >= 9) {
            const ppuX = chunkData.readUInt32BE(0);
            const unit = chunkData[8];
            if (unit === 1 && ppuX > 0) {
                dpi = Math.round(ppuX * 0.0254);
            }
        } else if (type === 'iCCP' && chunkData.length > 4) {
            const nulIdx = chunkData.indexOf(0);
            if (nulIdx > 0 && nulIdx + 2 < chunkData.length) {
                try {
                    iccProfile = zlib.inflateSync(chunkData.subarray(nulIdx + 2));
                } catch (_) {
                    iccProfile = null;
                }
            }
        } else if (type === 'sRGB' && chunkData.length >= 1) {
            srgbIntent = chunkData[0];
        } else if (type === 'IDAT') {
            idatChunks.push(chunkData);
        } else if (type === 'IEND') {
            break;
        }
        pos = dataEnd + 4; // skip CRC
    }

    if (width <= 0 || height <= 0 || idatChunks.length === 0) {
        throw new Error('Incomplete PNG stream (missing IHDR or IDAT)');
    }

    const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
    const channels = colorType === 0 ? 1 : (colorType === 2 ? 3 : (colorType === 3 ? 1 : (colorType === 4 ? 2 : 4)));
    const bitsPerPixel = bitDepth * channels;
    const rgbaBuffer = Buffer.alloc(width * height * 4);
    const uint16Data = bitDepth === 16 ? new Uint16Array(width * height * 4) : null;
    const offsetRef = { pos: 0 };

    if (interlace === 0) {
        const unfiltered = unfilterPass(inflated, offsetRef, width, height, bitsPerPixel);
        if (bitDepth === 8 && colorType === 6) {
            unfiltered.copy(rgbaBuffer, 0, 0, width * height * 4);
        } else {
            for (let y = 0; y < height; y++) {
                for (let x = 0; x < width; x++) {
                    unpackPixelToRgba(
                        unfiltered, width, x, y, bitDepth, colorType, plte, trns,
                        rgbaBuffer, (y * width + x) * 4, uint16Data
                    );
                }
            }
        }
    } else if (interlace === 1) {
        // Adam7 7-pass deinterlacing
        const x0 = [0, 4, 0, 2, 0, 1, 0];
        const y0 = [0, 0, 4, 0, 2, 0, 1];
        const dx = [8, 8, 4, 4, 2, 2, 1];
        const dy = [8, 8, 8, 4, 4, 2, 2];
        for (let pass = 0; pass < 7; pass++) {
            const passW = Math.ceil((width - x0[pass]) / dx[pass]);
            const passH = Math.ceil((height - y0[pass]) / dy[pass]);
            if (passW <= 0 || passH <= 0) continue;
            const unfiltered = unfilterPass(inflated, offsetRef, passW, passH, bitsPerPixel);
            for (let py = 0; py < passH; py++) {
                const fullY = y0[pass] + py * dy[pass];
                for (let px = 0; px < passW; px++) {
                    const fullX = x0[pass] + px * dx[pass];
                    unpackPixelToRgba(
                        unfiltered, passW, px, py, bitDepth, colorType, plte, trns,
                        rgbaBuffer, (fullY * width + fullX) * 4, uint16Data
                    );
                }
            }
        }
    } else {
        throw new Error(`Unsupported PNG interlace method: ${interlace}`);
    }

    return {
        width,
        height,
        bitDepth: bitDepth === 16 ? 16 : 8,
        rgbaBuffer,
        uint16Data,
        dpi,
        iccProfile,
        srgbIntent,
    };
}

/**
 * Extracts single-byte mask coverage [0..255] from an RGBA pixel at byte offset `idx`.
 * Supports canonical grayscale `[v, v, v, 255]`, alpha-only `[255, 255, 255, v]`, and `[v, v, v, v]`.
 */
function maskAlphaAt(maskRgba, idx) {
    const r = maskRgba[idx];
    const g = maskRgba[idx + 1];
    const b = maskRgba[idx + 2];
    const a = maskRgba[idx + 3];
    if (a === 255) {
        return r === g && g === b ? r : Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    }
    if (r === 255 && g === 255 && b === 255) return a;
    if (r === a && g === a && b === a) return a;
    if (a === 0) return 0;
    return Math.round(((0.299 * r + 0.587 * g + 0.114 * b) * a) / 255);
}

/**
 * Normalizes a mask buffer (either 1-channel grayscale `width*height` or 4-channel RGBA `width*height*4`)
 * into canonical 4-channel `[v, v, v, 255]` Buffer.
 */
function normalizeMaskRgba(input, width, height) {
    const pixels = width * height;
    const out = Buffer.alloc(pixels * 4);
    if (input.length === pixels) {
        for (let i = 0; i < pixels; i++) {
            const v = input[i];
            const o = i * 4;
            out[o] = v;
            out[o + 1] = v;
            out[o + 2] = v;
            out[o + 3] = 255;
        }
        return out;
    }
    for (let i = 0; i < pixels; i++) {
        const o = i * 4;
        const v = maskAlphaAt(input, o);
        out[o] = v;
        out[o + 1] = v;
        out[o + 2] = v;
        out[o + 3] = 255;
    }
    return out;
}

function ensureLayerRgba(layer) {
    if (!layer) return null;
    if (layer.rgbaBuffer && layer.width > 0 && layer.height > 0) {
        return Buffer.isBuffer(layer.rgbaBuffer)
            ? layer.rgbaBuffer
            : Buffer.from(layer.rgbaBuffer.buffer, layer.rgbaBuffer.byteOffset, layer.width * layer.height * 4);
    }
    if (layer.pngBuffer && isPngBuffer(layer.pngBuffer)) {
        const decoded = decodePngToRgba(layer.pngBuffer);
        layer.width = layer.width || decoded.width;
        layer.height = layer.height || decoded.height;
        layer.rgbaBuffer = decoded.rgbaBuffer;
        return layer.rgbaBuffer;
    }
    return null;
}

function ensureLayerPng(layer) {
    if (!layer) return null;
    if (layer.pngBuffer && isPngBuffer(layer.pngBuffer)) {
        return Buffer.isBuffer(layer.pngBuffer) ? layer.pngBuffer : Buffer.from(layer.pngBuffer);
    }
    const rgba = ensureLayerRgba(layer);
    if (rgba && layer.width > 0 && layer.height > 0) {
        layer.pngBuffer = encodeRgbaToPng(rgba, layer.width, layer.height);
        return layer.pngBuffer;
    }
    return null;
}

function ensureMaskRgba(mask, fallbackWidth, fallbackHeight) {
    if (!mask) return null;
    if (mask.rgbaBuffer) {
        const w = mask.width || fallbackWidth;
        const h = mask.height || fallbackHeight;
        if (w > 0 && h > 0) {
            mask.width = w;
            mask.height = h;
            mask.rgbaBuffer = normalizeMaskRgba(mask.rgbaBuffer, w, h);
            return mask.rgbaBuffer;
        }
    }
    if (mask.pngBuffer && isPngBuffer(mask.pngBuffer)) {
        const decoded = decodePngToRgba(mask.pngBuffer);
        mask.width = decoded.width;
        mask.height = decoded.height;
        mask.rgbaBuffer = normalizeMaskRgba(decoded.rgbaBuffer, decoded.width, decoded.height);
        return mask.rgbaBuffer;
    }
    return null;
}

function blendBufferOntoCanvas(canvas, canvasW, canvasH, srcRgba, srcW, srcH, offsetX, offsetY, opacity, blendMode, maskObj) {
    const mode = normalizeBlendMode(blendMode);
    const op = Math.min(1, Math.max(0, Number.isFinite(opacity) ? opacity : 1));
    if (op <= 0 || srcW <= 0 || srcH <= 0) return;

    let maskRgba = null;
    let maskW = 0, maskH = 0, maskX = offsetX, maskY = offsetY, maskDefault = 255;
    if (maskObj && maskObj.enabled !== false) {
        maskRgba = ensureMaskRgba(maskObj, srcW, srcH);
        if (maskRgba) {
            maskW = maskObj.width || srcW;
            maskH = maskObj.height || srcH;
            maskX = Number.isFinite(maskObj.x) ? Math.round(maskObj.x) : offsetX;
            maskY = Number.isFinite(maskObj.y) ? Math.round(maskObj.y) : offsetY;
            maskDefault = Number.isFinite(maskObj.defaultColor) ? maskObj.defaultColor : 255;
        }
    }

    const startX = Math.max(0, offsetX);
    const startY = Math.max(0, offsetY);
    const endX = Math.min(canvasW, offsetX + srcW);
    const endY = Math.min(canvasH, offsetY + srcH);

    for (let cy = startY; cy < endY; cy++) {
        const sy = cy - offsetY;
        for (let cx = startX; cx < endX; cx++) {
            const sx = cx - offsetX;
            const sIdx = (sy * srcW + sx) * 4;
            let sa = (srcRgba[sIdx + 3] / 255) * op;
            if (sa <= 0) continue;

            if (maskRgba) {
                const mx = cx - maskX;
                const my = cy - maskY;
                let mv = maskDefault;
                if (mx >= 0 && mx < maskW && my >= 0 && my < maskH) {
                    mv = maskAlphaAt(maskRgba, (my * maskW + mx) * 4);
                }
                if (maskObj.invert) mv = 255 - mv;
                sa *= mv / 255;
                if (sa <= 0) continue;
            }

            const sr = srcRgba[sIdx] / 255;
            const sg = srcRgba[sIdx + 1] / 255;
            const sb = srcRgba[sIdx + 2] / 255;

            const dIdx = (cy * canvasW + cx) * 4;
            const ba = canvas[dIdx + 3] / 255;

            if (ba <= 0) {
                canvas[dIdx] = Math.round(sr * 255);
                canvas[dIdx + 1] = Math.round(sg * 255);
                canvas[dIdx + 2] = Math.round(sb * 255);
                canvas[dIdx + 3] = Math.round(sa * 255);
                continue;
            }

            const br = canvas[dIdx] / 255;
            const bg = canvas[dIdx + 1] / 255;
            const bb = canvas[dIdx + 2] / 255;

            const [mr, mg, mb] = blendRgbNormalized(br, bg, bb, sr, sg, sb, mode);
            // W3C Compositing and Blending Level 1: Porter-Duff source-over with blend function B(Cb, Cs)
            const outA = sa + ba * (1 - sa);
            if (outA <= 1e-7) {
                canvas[dIdx] = 0;
                canvas[dIdx + 1] = 0;
                canvas[dIdx + 2] = 0;
                canvas[dIdx + 3] = 0;
            } else {
                const cr = ((1 - ba) * sa * sr + ba * sa * mr + ba * (1 - sa) * br) / outA;
                const cg = ((1 - ba) * sa * sg + ba * sa * mg + ba * (1 - sa) * bg) / outA;
                const cb = ((1 - ba) * sa * sb + ba * sa * mb + ba * (1 - sa) * bb) / outA;
                canvas[dIdx] = Math.round(Math.min(1, Math.max(0, cr)) * 255);
                canvas[dIdx + 1] = Math.round(Math.min(1, Math.max(0, cg)) * 255);
                canvas[dIdx + 2] = Math.round(Math.min(1, Math.max(0, cb)) * 255);
                canvas[dIdx + 3] = Math.round(Math.min(1, Math.max(0, outA)) * 255);
            }
        }
    }
}

function compositeLayerList(layers, canvas, canvasW, canvasH, inheritedOpacity = 1) {
    if (!Array.isArray(layers)) return;
    for (const layer of layers) {
        if (!layer || layer.visible === false) continue;
        const opacity = (Number.isFinite(layer.opacity) ? layer.opacity : 1) * inheritedOpacity;
        if (opacity <= 0) continue;

        if (layer.type === 'group' || Array.isArray(layer.children)) {
            const mode = normalizeBlendMode(layer.blendMode || 'pass-through');
            if (mode === 'pass-through' && !layer.mask) {
                compositeLayerList(layer.children, canvas, canvasW, canvasH, opacity);
            } else {
                const sub = Buffer.alloc(canvasW * canvasH * 4, 0);
                compositeLayerList(layer.children, sub, canvasW, canvasH, 1);
                blendBufferOntoCanvas(
                    canvas, canvasW, canvasH, sub, canvasW, canvasH,
                    0, 0, opacity, mode === 'pass-through' ? 'normal' : mode, layer.mask
                );
            }
            continue;
        }

        const rgba = ensureLayerRgba(layer);
        if (!rgba || !layer.width || !layer.height) continue;
        const ox = Math.round(Number.isFinite(layer.x) ? layer.x : 0);
        const oy = Math.round(Number.isFinite(layer.y) ? layer.y : 0);
        blendBufferOntoCanvas(
            canvas, canvasW, canvasH, rgba, layer.width, layer.height,
            ox, oy, opacity, layer.blendMode || 'normal', layer.mask
        );
    }
}

/**
 * Composites a normalized layered document (bottom-to-top) into an 8-bit RGBA Buffer.
 */
function compositeDocumentToRgba(doc) {
    if (!doc || !doc.width || !doc.height) {
        throw new Error('Document with positive width and height is required');
    }
    if (doc.flattenedRgba && doc.flattenedRgba.length >= doc.width * doc.height * 4) {
        return Buffer.isBuffer(doc.flattenedRgba)
            ? doc.flattenedRgba
            : Buffer.from(doc.flattenedRgba.buffer, doc.flattenedRgba.byteOffset, doc.width * doc.height * 4);
    }
    const canvas = Buffer.alloc(doc.width * doc.height * 4, 0);
    compositeLayerList(doc.layers || [], canvas, doc.width, doc.height, 1);
    return canvas;
}

/**
 * Scales an RGBA8 buffer down to fit inside `maxDim x maxDim` preserving aspect ratio.
 */
function downscaleRgbaToMax(rgbaBuffer, srcW, srcH, maxDim = 256) {
    if (srcW <= maxDim && srcH <= maxDim) {
        return { width: srcW, height: srcH, rgbaBuffer: Buffer.from(rgbaBuffer) };
    }
    const scale = Math.min(maxDim / srcW, maxDim / srcH);
    const dstW = Math.max(1, Math.round(srcW * scale));
    const dstH = Math.max(1, Math.round(srcH * scale));
    const out = Buffer.alloc(dstW * dstH * 4);

    for (let dy = 0; dy < dstH; dy++) {
        const sy0 = Math.floor((dy * srcH) / dstH);
        const sy1 = Math.min(srcH, Math.max(sy0 + 1, Math.ceil(((dy + 1) * srcH) / dstH)));
        for (let dx = 0; dx < dstW; dx++) {
            const sx0 = Math.floor((dx * srcW) / dstW);
            const sx1 = Math.min(srcW, Math.max(sx0 + 1, Math.ceil(((dx + 1) * srcW) / dstW)));
            let r = 0, g = 0, b = 0, a = 0, count = 0;
            for (let sy = sy0; sy < sy1; sy++) {
                for (let sx = sx0; sx < sx1; sx++) {
                    const idx = (sy * srcW + sx) * 4;
                    r += rgbaBuffer[idx];
                    g += rgbaBuffer[idx + 1];
                    b += rgbaBuffer[idx + 2];
                    a += rgbaBuffer[idx + 3];
                    count++;
                }
            }
            const o = (dy * dstW + dx) * 4;
            out[o] = Math.round(r / count);
            out[o + 1] = Math.round(g / count);
            out[o + 2] = Math.round(b / count);
            out[o + 3] = Math.round(a / count);
        }
    }
    return { width: dstW, height: dstH, rgbaBuffer: out };
}

module.exports = {
    isPngBuffer,
    encodeRgbaToPng,
    encodeRgba16ToPng,
    decodePngToRgba,
    maskAlphaAt,
    normalizeMaskRgba,
    ensureLayerRgba,
    ensureLayerPng,
    ensureMaskRgba,
    compositeDocumentToRgba,
    downscaleRgbaToMax,
};
