'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { readPsd, writePsdBuffer, initializeCanvas } = require('ag-psd');
const {
    inspectIccBuffer,
    buildStandardIccProfile,
    normalizeColorSpaceName,
    COLOR_SPACES,
} = require('../color-profile');
const { normalizeBlendMode, toPsdBlendMode } = require('./blend-modes');
const {
    encodeRgbaToPng,
    normalizeMaskRgba,
    ensureLayerRgba,
    ensureMaskRgba,
    compositeDocumentToRgba,
} = require('./png-codec');
const {
    checkSidecarValidity,
    toneMapLinearFloatToSrgb8,
    extractLayersWithMagickFallback,
} = require('./imagemagick');

// Pure-JS headless Canvas + ImageData shim for Node.js so `ag-psd` works without DOM or native node-canvas.
let canvasInitialized = false;

class HeadlessCanvas2DContext {
    constructor(canvas) {
        this.canvas = canvas;
        this._scaleX = 1;
        this._scaleY = 1;
    }

    scale(sx, sy) {
        this._scaleX *= Number.isFinite(sx) ? sx : 1;
        this._scaleY *= Number.isFinite(sy) ? sy : 1;
    }

    createImageData(width, height) {
        const w = Math.max(1, Math.trunc(width || 1));
        const h = Math.max(1, Math.trunc(height || 1));
        return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
    }

    getImageData(sx, sy, sw, sh) {
        const w = Math.max(1, Math.trunc(sw));
        const h = Math.max(1, Math.trunc(sh));
        const out = new Uint8ClampedArray(w * h * 4);
        const src = this.canvas._buffer;
        const cw = this.canvas.width;
        const ch = this.canvas.height;
        const x0 = Math.trunc(sx);
        const y0 = Math.trunc(sy);
        for (let y = 0; y < h; y++) {
            const cy = y0 + y;
            if (cy < 0 || cy >= ch) continue;
            for (let x = 0; x < w; x++) {
                const cx = x0 + x;
                if (cx < 0 || cx >= cw) continue;
                const sOff = (cy * cw + cx) * 4;
                const dOff = (y * w + x) * 4;
                out[dOff] = src[sOff];
                out[dOff + 1] = src[sOff + 1];
                out[dOff + 2] = src[sOff + 2];
                out[dOff + 3] = src[sOff + 3];
            }
        }
        return { width: w, height: h, data: out };
    }

    putImageData(imageData, dx = 0, dy = 0) {
        if (!imageData || !imageData.data) return;
        const iw = imageData.width;
        const ih = imageData.height;
        const cw = this.canvas.width;
        const ch = this.canvas.height;
        const dst = this.canvas._buffer;
        const ox = Math.trunc(dx);
        const oy = Math.trunc(dy);
        for (let y = 0; y < ih; y++) {
            const cy = oy + y;
            if (cy < 0 || cy >= ch) continue;
            for (let x = 0; x < iw; x++) {
                const cx = ox + x;
                if (cx < 0 || cx >= cw) continue;
                const sOff = (y * iw + x) * 4;
                const dOff = (cy * cw + cx) * 4;
                dst[dOff] = imageData.data[sOff];
                dst[dOff + 1] = imageData.data[sOff + 1];
                dst[dOff + 2] = imageData.data[sOff + 2];
                dst[dOff + 3] = imageData.data[sOff + 3];
            }
        }
    }

    clearRect(x, y, w, h) {
        const x0 = Math.max(0, Math.trunc(x));
        const y0 = Math.max(0, Math.trunc(y));
        const x1 = Math.min(this.canvas.width, Math.trunc(x + w));
        const y1 = Math.min(this.canvas.height, Math.trunc(y + h));
        for (let py = y0; py < y1; py++) {
            for (let px = x0; px < x1; px++) {
                const off = (py * this.canvas.width + px) * 4;
                this.canvas._buffer[off] = 0;
                this.canvas._buffer[off + 1] = 0;
                this.canvas._buffer[off + 2] = 0;
                this.canvas._buffer[off + 3] = 0;
            }
        }
    }

    drawImage(srcCanvas, dx = 0, dy = 0) {
        if (!srcCanvas || !srcCanvas._buffer) return;
        const sw = srcCanvas.width;
        const sh = srcCanvas.height;
        const dw = Math.max(1, Math.round(sw * this._scaleX));
        const dh = Math.max(1, Math.round(sh * this._scaleY));
        const cw = this.canvas.width;
        const ch = this.canvas.height;
        const ox = Math.round(dx * this._scaleX);
        const oy = Math.round(dy * this._scaleY);
        for (let y = 0; y < dh; y++) {
            const cy = oy + y;
            if (cy < 0 || cy >= ch) continue;
            const sy = Math.min(sh - 1, Math.floor((y * sh) / dh));
            for (let x = 0; x < dw; x++) {
                const cx = ox + x;
                if (cx < 0 || cx >= cw) continue;
                const sx = Math.min(sw - 1, Math.floor((x * sw) / dw));
                const sOff = (sy * sw + sx) * 4;
                const dOff = (cy * cw + cx) * 4;
                this.canvas._buffer[dOff] = srcCanvas._buffer[sOff];
                this.canvas._buffer[dOff + 1] = srcCanvas._buffer[sOff + 1];
                this.canvas._buffer[dOff + 2] = srcCanvas._buffer[sOff + 2];
                this.canvas._buffer[dOff + 3] = srcCanvas._buffer[sOff + 3];
            }
        }
    }
}

class HeadlessCanvas {
    constructor(width = 1, height = 1) {
        this._width = Math.max(1, Math.trunc(width || 1));
        this._height = Math.max(1, Math.trunc(height || 1));
        this._buffer = new Uint8ClampedArray(this._width * this._height * 4);
        this._ctx = new HeadlessCanvas2DContext(this);
    }

    get width() {
        return this._width;
    }

    set width(v) {
        this._width = Math.max(1, Math.trunc(v || 1));
        this._buffer = new Uint8ClampedArray(this._width * this._height * 4);
    }

    get height() {
        return this._height;
    }

    set height(v) {
        this._height = Math.max(1, Math.trunc(v || 1));
        this._buffer = new Uint8ClampedArray(this._width * this._height * 4);
    }

    getContext(type) {
        return type === '2d' ? this._ctx : null;
    }

    toDataURL() {
        const png = encodeRgbaToPng(
            Buffer.from(this._buffer.buffer, this._buffer.byteOffset, this._buffer.byteLength),
            this._width,
            this._height
        );
        return `data:image/png;base64,${png.toString('base64')}`;
    }
}

function ensurePsdCanvasShim() {
    if (canvasInitialized) return;
    initializeCanvas(
        (w, h) => new HeadlessCanvas(w, h),
        (w, h) => ({
            width: Math.max(1, Math.trunc(w || 1)),
            height: Math.max(1, Math.trunc(h || 1)),
            data: new Uint8ClampedArray(Math.max(1, Math.trunc(w || 1)) * Math.max(1, Math.trunc(h || 1)) * 4),
        })
    );
    canvasInitialized = true;
}

function convertPixelDataToRgba8(pixelData, toneMapMode = 'aces') {
    if (!pixelData || !pixelData.data || pixelData.width <= 0 || pixelData.height <= 0) {
        return null;
    }
    const { width, height, data } = pixelData;
    const sampleCount = width * height * 4;

    if (data instanceof Float32Array) {
        const floatCopy = new Float32Array(sampleCount);
        floatCopy.set(data.subarray(0, sampleCount));
        const tm = toneMapLinearFloatToSrgb8(floatCopy, width, height, toneMapMode);
        return {
            width,
            height,
            rgbaBuffer: tm.rgbaBuffer,
            float32Data: floatCopy,
            maxHdrValue: tm.maxHdrValue,
            toneMapped: tm.toneMapped,
        };
    }

    if (data instanceof Uint16Array) {
        const u16Copy = new Uint16Array(sampleCount);
        u16Copy.set(data.subarray(0, sampleCount));
        const rgba = Buffer.alloc(sampleCount);
        for (let i = 0; i < sampleCount; i++) {
            rgba[i] = Math.round((u16Copy[i] / 65535) * 255);
        }
        return {
            width,
            height,
            rgbaBuffer: rgba,
            uint16Data: u16Copy,
        };
    }

    const rgba = Buffer.from(
        Buffer.isBuffer(data) ? data.subarray(0, sampleCount) : Buffer.from(data.buffer, data.byteOffset, sampleCount)
    );
    return { width, height, rgbaBuffer: rgba };
}

function extractMaskFromPsdLayer(psdLayer, layerX, layerY) {
    const srcMask = psdLayer.mask || psdLayer.realMask;
    if (!srcMask) return undefined;
    const converted = srcMask.imageData ? convertPixelDataToRgba8(srcMask.imageData, 'clamp') : null;
    if (!converted || converted.width <= 0 || converted.height <= 0) return undefined;
    const normRgba = normalizeMaskRgba(converted.rgbaBuffer, converted.width, converted.height);
    return {
        enabled: !srcMask.disabled,
        x: Number.isFinite(srcMask.left) ? srcMask.left : layerX,
        y: Number.isFinite(srcMask.top) ? srcMask.top : layerY,
        width: converted.width,
        height: converted.height,
        defaultColor: Number.isFinite(srcMask.defaultColor) ? srcMask.defaultColor : 255,
        rgbaBuffer: normRgba,
    };
}

function summarizeTextLayer(textObj) {
    if (!textObj || typeof textObj !== 'object') return null;
    const firstRunStyle = textObj.styleRuns?.[0]?.style || {};
    const style = { ...(textObj.style || {}), ...firstRunStyle };
    return {
        text: String(textObj.text || ''),
        fontName: style.font?.name || 'Inter Tight',
        fontSize: Number.isFinite(style.fontSize) ? style.fontSize : 16,
        fillColor: style.fillColor || null,
        orientation: textObj.orientation || 'horizontal',
        antiAlias: textObj.antiAlias || 'smooth',
        transform: Array.isArray(textObj.transform) ? [...textObj.transform] : null,
        rawPsdText: textObj,
    };
}

function convertPsdNodesToLayers(nodes, idState, warnings, options) {
    if (!Array.isArray(nodes)) return [];
    const out = [];

    for (const node of nodes) {
        if (!node) continue;
        const id = `layer_${++idState.count}`;
        const name = node.name || `Layer ${idState.count}`;
        const visible = !node.hidden;
        const opacity = Number.isFinite(node.opacity) ? Math.min(1, Math.max(0, node.opacity)) : 1;
        const x = Number.isFinite(node.left) ? Math.round(node.left) : 0;
        const y = Number.isFinite(node.top) ? Math.round(node.top) : 0;
        const mask = extractMaskFromPsdLayer(node, x, y);

        if (Array.isArray(node.children)) {
            const blendMode = normalizeBlendMode(node.blendMode || 'pass through');
            const children = convertPsdNodesToLayers(node.children, idState, warnings, options);
            const groupLayer = {
                id,
                name,
                type: 'group',
                visible,
                opacity,
                blendMode,
                opened: node.opened !== false,
                x: 0,
                y: 0,
                width: 0,
                height: 0,
                children,
            };
            if (mask) groupLayer.mask = mask;
            if (node.clipping) groupLayer.clipping = true;
            readEffects(node, groupLayer, warnings);
            out.push(groupLayer);
            continue;
        }

        const converted = node.imageData
            ? convertPixelDataToRgba8(node.imageData, options.toneMap || 'aces')
            : null;
        const width = converted ? converted.width : Math.max(0, (node.right || 0) - (node.left || 0));
        const height = converted ? converted.height : Math.max(0, (node.bottom || 0) - (node.top || 0));
        const blendMode = normalizeBlendMode(node.blendMode || 'normal');

        let type = 'raster';
        if (node.text) {
            type = 'text';
        } else if (node.adjustment) {
            type = 'adjustment';
            warnings.push(`PSD adjustment layer "${name}" (${node.adjustment.type || 'adjustment'}) imported as metadata layer.`);
        }

        const layer = {
            id,
            name,
            type,
            visible,
            opacity,
            blendMode,
            x,
            y,
            width,
            height,
            rgbaBuffer: converted ? converted.rgbaBuffer : Buffer.alloc(Math.max(0, width * height * 4)),
        };

        if (converted?.uint16Data) layer.uint16Data = converted.uint16Data;
        if (converted?.float32Data) layer.float32Data = converted.float32Data;
        if (mask) layer.mask = mask;
        if (node.clipping) layer.clipping = true;
        if (node.transparencyProtected) layer.locked = true;
        if (node.text) layer.textData = summarizeTextLayer(node.text);
        if (node.adjustment) layer.adjustmentData = node.adjustment;
        readEffects(node, layer, warnings);

        out.push(layer);
    }
    return out;
}

/**
 * Reads a `.psd` or `.psb` file (or Buffer) into a normalized layered editor document.
 * Automatically falls back to ImageMagick per-layer extraction for exotic color modes (Duotone/Lab/Multichannel).
 */
async function readPsdDocument(filePathOrBuffer, options = {}) {
    ensurePsdCanvasShim();
    const warnings = [];
    let rawBuffer;
    let filePath = null;

    if (typeof filePathOrBuffer === 'string') {
        filePath = path.resolve(filePathOrBuffer);
        await checkSidecarValidity(filePath, options);
        rawBuffer = await fs.readFile(filePath);
    } else if (Buffer.isBuffer(filePathOrBuffer) || filePathOrBuffer instanceof Uint8Array) {
        rawBuffer = Buffer.isBuffer(filePathOrBuffer) ? filePathOrBuffer : Buffer.from(filePathOrBuffer);
    } else {
        throw new Error('readPsdDocument requires a file path or Buffer');
    }

    let psd;
    try {
        psd = readPsd(rawBuffer, {
            useImageData: true,
            skipThumbnail: true,
        });
    } catch (err) {
        if (filePath) {
            return extractLayersWithMagickFallback(filePath, options);
        }
        throw err;
    }

    // ColorMode: 0=Bitmap, 1=Grayscale, 2=Indexed, 3=RGB, 4=CMYK, 7=Multichannel, 8=Duotone, 9=Lab
    const unsupportedModes = new Set([7, 8, 9]);
    if (unsupportedModes.has(psd.colorMode)) {
        if (filePath) {
            return extractLayersWithMagickFallback(filePath, options);
        }
        warnings.push(`PSD color mode ${psd.colorMode} is partially supported without file-backed ImageMagick fallback.`);
    }
    if (psd.colorMode === 4) {
        warnings.push('Converted CMYK PSD channels to RGB for editing.');
    }

    const resInfo = psd.imageResources?.resolutionInfo;
    let dpi = 72;
    if (resInfo && Number.isFinite(resInfo.horizontalResolution) && resInfo.horizontalResolution > 0) {
        dpi = resInfo.horizontalResolutionUnit === 'PPCM'
            ? Math.round(resInfo.horizontalResolution * 2.54)
            : Math.round(resInfo.horizontalResolution);
    }

    const bitsPerChannel = psd.bitsPerChannel || 8;
    const rawIcc = psd.imageResources?.iccProfile;
    const iccInfo = rawIcc ? inspectIccBuffer(rawIcc) : null;
    let colorSpace = iccInfo
        ? iccInfo.colorSpace
        : (bitsPerChannel === 32 ? 'Linear sRGB' : 'sRGB');
    if (!COLOR_SPACES[colorSpace]) {
        colorSpace = 'sRGB';
    }
    const iccProfileBase64 = (iccInfo && COLOR_SPACES[iccInfo.colorSpace])
        ? iccInfo.iccProfileBase64
        : buildStandardIccProfile(colorSpace).toString('base64');

    const idState = { count: 0 };
    let layers = convertPsdNodesToLayers(psd.children || [], idState, warnings, options);

    let hdrFloatData = null;
    if (psd.imageData) {
        const compConverted = convertPixelDataToRgba8(psd.imageData, options.toneMap || 'aces');
        if (compConverted?.float32Data) {
            hdrFloatData = compConverted.float32Data;
            if (compConverted.toneMapped) {
                warnings.push(`32-bit HDR PSD peak radiance ${compConverted.maxHdrValue.toFixed(2)} tone-mapped for 8-bit display; full Float32 preserved.`);
            }
        }
        if (layers.length === 0 && compConverted) {
            const singleLayer = {
                id: 'layer_1',
                name: 'Background',
                type: 'raster',
                visible: true,
                opacity: 1,
                blendMode: 'normal',
                x: 0,
                y: 0,
                width: compConverted.width,
                height: compConverted.height,
                rgbaBuffer: compConverted.rgbaBuffer,
            };
            if (compConverted.uint16Data) singleLayer.uint16Data = compConverted.uint16Data;
            if (compConverted.float32Data) singleLayer.float32Data = compConverted.float32Data;
            layers = [singleLayer];
        }
    }

    if (bitsPerChannel === 32 && !hdrFloatData && layers.length === 1 && layers[0].float32Data &&
        layers[0].width === psd.width && layers[0].height === psd.height) {
        hdrFloatData = layers[0].float32Data;
    }

    return {
        width: psd.width,
        height: psd.height,
        dpi,
        colorSpace,
        iccProfileBase64,
        bitDepth: bitsPerChannel === 32 ? 32 : (bitsPerChannel === 16 ? 16 : 8),
        ...(hdrFloatData ? { hdrFloatData } : {}),
        layers,
        metadata: {
            format: rawBuffer.readUInt16BE(4) === 2 ? 'psb' : 'psd',
            guides: psd.imageResources?.gridAndGuidesInformation?.guides || [],
        },
        warnings,
    };
}

function buildPsdMaskNode(maskObj, fallbackX, fallbackY, fallbackW, fallbackH, bitsPerChannel) {
    if (!maskObj) return undefined;
    const maskRgba = ensureMaskRgba(maskObj, fallbackW, fallbackH);
    if (!maskRgba) return undefined;
    const mw = maskObj.width || fallbackW;
    const mh = maskObj.height || fallbackH;
    if (mw <= 0 || mh <= 0) return undefined;
    const mx = Number.isFinite(maskObj.x) ? Math.round(maskObj.x) : fallbackX;
    const my = Number.isFinite(maskObj.y) ? Math.round(maskObj.y) : fallbackY;

    let data;
    if (bitsPerChannel === 16) {
        data = new Uint16Array(mw * mh * 4);
        for (let i = 0; i < maskRgba.length; i++) {
            data[i] = maskRgba[i] * 257;
        }
    } else if (bitsPerChannel === 32) {
        data = new Float32Array(mw * mh * 4);
        for (let i = 0; i < maskRgba.length; i++) {
            data[i] = maskRgba[i] / 255;
        }
    } else {
        data = new Uint8ClampedArray(
            maskRgba.buffer.slice(maskRgba.byteOffset, maskRgba.byteOffset + mw * mh * 4)
        );
    }

    return {
        left: mx,
        top: my,
        right: mx + mw,
        bottom: my + mh,
        defaultColor: Number.isFinite(maskObj.defaultColor) ? maskObj.defaultColor : 255,
        disabled: maskObj.enabled === false,
        imageData: {
            width: mw,
            height: mh,
            data,
        },
    };
}

const hexOf = ({ r = 0, g = 0, b = 0 } = {}) => `#${[r, g, b].map(v => Math.min(255, Math.max(0, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
const rgbOf = hex => ({ r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16) });
const lengthOf = (value, fallback) => (Number.isFinite(value?.value) ? value.value : fallback);

/** Photoshop's layer effects, as far as the editor has them, become the layer's styles; the others are named in a warning. */
function readEffects(node, layer, warnings) {
    const { effects } = node;
    if (!effects) return;
    layer.effects = effects;
    if (effects.disabled) return;
    const first = value => [value].flat().find(one => one && one.enabled !== false);
    const plain = one => ({ color: hexOf(one.color), opacity: one.opacity ?? 1 });
    const styles = {};
    for (const [name, key] of [['shadow', 'dropShadow'], ['innerShadow', 'innerShadow']]) {
        const one = first(effects[key]);
        if (one) styles[name] = { ...plain(one), angle: one.angle ?? 120, distance: lengthOf(one.distance, 5), size: lengthOf(one.size, 5) };
    }
    const glow = first(effects.outerGlow), overlay = first(effects.solidFill), stroke = first(effects.stroke);
    if (glow?.color) styles.glow = { ...plain(glow), size: lengthOf(glow.size, 5) };
    if (overlay) styles.overlay = plain(overlay);
    if (stroke?.color) styles.stroke = { ...plain(stroke), width: Math.max(1, lengthOf(stroke.size, 3)), position: stroke.position || 'outside' };
    if (Object.keys(styles).length) layer.styles = styles;
    const other = ['innerGlow', 'bevel', 'satin', 'gradientOverlay', 'patternOverlay'].filter(key => first(effects[key]));
    if (other.length) warnings.push(`PSD layer "${node.name}" has effects that are not shown here: ${other.join(', ')}.`);
}

function effectsOf({ shadow, innerShadow, glow, overlay, stroke }) {
    const px = value => ({ units: 'Pixels', value: Math.round(value) });
    const plain = ({ color, opacity }, blendMode = 'normal') => ({ present: true, showInDialog: true, enabled: true, blendMode, color: rgbOf(color), opacity });
    const cast = style => ({
        ...plain(style, 'multiply'), angle: style.angle, distance: px(style.distance), size: px(style.size), choke: px(0),
        useGlobalLight: false, antialiased: false, layerConceals: true,
    });
    return {
        ...(shadow ? { dropShadow: [cast(shadow)] } : {}),
        ...(innerShadow ? { innerShadow: [cast(innerShadow)] } : {}),
        ...(glow ? { outerGlow: { ...plain(glow), size: px(glow.size), choke: px(0), technique: 'softer', noise: 0, range: 50, jitter: 0, antialiased: false } } : {}),
        ...(overlay ? { solidFill: [plain(overlay)] } : {}),
        ...(stroke ? { stroke: [{ ...plain(stroke), size: px(stroke.width), position: stroke.position, fillType: 'color', overprint: false }] } : {}),
    };
}

function convertLayersToPsdNodes(layers, bitsPerChannel) {
    if (!Array.isArray(layers)) return [];
    const out = [];

    for (const layer of layers) {
        if (!layer) continue;
        const isGroup = layer.type === 'group' || Array.isArray(layer.children);
        const hidden = layer.visible === false;
        const opacity = Number.isFinite(layer.opacity) ? Math.min(1, Math.max(0, layer.opacity)) : 1;

        if (isGroup) {
            const groupNode = {
                name: layer.name || 'Group',
                hidden,
                opacity,
                opened: layer.opened !== false,
                blendMode: toPsdBlendMode(layer.blendMode || 'pass-through', true),
                children: convertLayersToPsdNodes(layer.children || [], bitsPerChannel),
            };
            if (layer.clipping) groupNode.clipping = true;
            if (layer.styles) groupNode.effects = effectsOf(layer.styles);
            if (layer.mask) {
                const m = buildPsdMaskNode(layer.mask, 0, 0, layer.mask.width || 0, layer.mask.height || 0, bitsPerChannel);
                if (m) groupNode.mask = m;
            }
            out.push(groupNode);
            continue;
        }

        const x = Number.isFinite(layer.x) ? Math.round(layer.x) : 0;
        const y = Number.isFinite(layer.y) ? Math.round(layer.y) : 0;
        const rgba = ensureLayerRgba(layer);
        const w = layer.width || 0;
        const h = layer.height || 0;

        const psdNode = {
            name: layer.name || 'Layer',
            hidden,
            opacity,
            blendMode: toPsdBlendMode(layer.blendMode || 'normal', false),
            left: x,
            top: y,
            right: x + w,
            bottom: y + h,
        };

        if (layer.clipping) psdNode.clipping = true;
        if (layer.styles) psdNode.effects = effectsOf(layer.styles);
        if (layer.locked) psdNode.transparencyProtected = true;

        if (w > 0 && h > 0 && rgba) {
            let pixelArray;
            const sampleCount = w * h * 4;
            if (bitsPerChannel === 32) {
                if (layer.float32Data instanceof Float32Array && layer.float32Data.length >= sampleCount) {
                    pixelArray = layer.float32Data;
                } else {
                    const toLin = COLOR_SPACES['sRGB'].toLinear;
                    pixelArray = new Float32Array(sampleCount);
                    for (let i = 0; i < sampleCount; i += 4) {
                        pixelArray[i] = toLin(rgba[i] / 255);
                        pixelArray[i + 1] = toLin(rgba[i + 1] / 255);
                        pixelArray[i + 2] = toLin(rgba[i + 2] / 255);
                        pixelArray[i + 3] = rgba[i + 3] / 255;
                    }
                }
            } else if (bitsPerChannel === 16) {
                if (layer.uint16Data instanceof Uint16Array && layer.uint16Data.length >= sampleCount) {
                    pixelArray = layer.uint16Data;
                } else {
                    pixelArray = new Uint16Array(sampleCount);
                    for (let i = 0; i < sampleCount; i++) {
                        pixelArray[i] = rgba[i] * 257;
                    }
                }
            } else {
                pixelArray = new Uint8ClampedArray(sampleCount);
                pixelArray.set(rgba.subarray(0, sampleCount));
            }
            psdNode.imageData = { width: w, height: h, data: pixelArray };
        }

        if (layer.mask) {
            const m = buildPsdMaskNode(layer.mask, x, y, w, h, bitsPerChannel);
            if (m) psdNode.mask = m;
        }
        if (layer.textData?.rawPsdText) {
            psdNode.text = layer.textData.rawPsdText;
        } else if (layer.type === 'text' && layer.textData?.text) {
            psdNode.text = {
                text: String(layer.textData.text),
                style: {
                    font: { name: layer.textData.fontName || 'ArialMT' },
                    fontSize: Number.isFinite(layer.textData.fontSize) ? layer.textData.fontSize : 16,
                },
            };
        }
        if (layer.adjustmentData) {
            psdNode.adjustment = layer.adjustmentData;
        }
        if (layer.effects) {
            psdNode.effects = layer.effects;
        }

        out.push(psdNode);
    }
    return out;
}

/**
 * Writes a normalized layered editor document to a `.psd` or `.psb` file (and returns the encoded Buffer).
 */
async function writePsdDocument(doc, outPath = null, options = {}) {
    ensurePsdCanvasShim();
    if (!doc || !doc.width || !doc.height || doc.width <= 0 || doc.height <= 0) {
        throw new Error('Valid document with positive width and height is required');
    }

    const ext = outPath ? path.extname(outPath).toLowerCase() : '';
    const isPsb = Boolean(options.psb) || ext === '.psb' || doc.width > 30000 || doc.height > 30000;
    const requestedDepth = options.bitDepth || doc.bitDepth || 8;
    const bitsPerChannel = requestedDepth === 32 ? 32 : (requestedDepth === 16 ? 16 : 8);
    const dpi = Math.max(1, Math.round(Number.isFinite(options.dpi) ? options.dpi : (doc.dpi || 72)));
    const colorSpace = normalizeColorSpaceName(options.colorSpace || doc.colorSpace || 'sRGB');
    const iccBuf = doc.iccProfileBase64
        ? Buffer.from(doc.iccProfileBase64, 'base64')
        : buildStandardIccProfile(COLOR_SPACES[colorSpace] ? colorSpace : 'sRGB');

    const flatRgba8 = compositeDocumentToRgba(doc);
    const totalSamples = doc.width * doc.height * 4;
    let compositeArray;
    if (bitsPerChannel === 32) {
        if (doc.hdrFloatData instanceof Float32Array && doc.hdrFloatData.length >= totalSamples) {
            compositeArray = doc.hdrFloatData;
        } else {
            const toLin = COLOR_SPACES['sRGB'].toLinear;
            compositeArray = new Float32Array(totalSamples);
            for (let i = 0; i < totalSamples; i += 4) {
                compositeArray[i] = toLin(flatRgba8[i] / 255);
                compositeArray[i + 1] = toLin(flatRgba8[i + 1] / 255);
                compositeArray[i + 2] = toLin(flatRgba8[i + 2] / 255);
                compositeArray[i + 3] = flatRgba8[i + 3] / 255;
            }
        }
    } else if (bitsPerChannel === 16) {
        compositeArray = new Uint16Array(totalSamples);
        for (let i = 0; i < totalSamples; i++) {
            compositeArray[i] = flatRgba8[i] * 257;
        }
    } else {
        compositeArray = new Uint8ClampedArray(totalSamples);
        compositeArray.set(flatRgba8.subarray(0, totalSamples));
    }

    const psdObj = {
        width: doc.width,
        height: doc.height,
        bitsPerChannel,
        colorMode: 3, // RGB
        imageResources: {
            resolutionInfo: {
                horizontalResolution: dpi,
                horizontalResolutionUnit: 'PPI',
                widthUnit: 'Inches',
                verticalResolution: dpi,
                verticalResolutionUnit: 'PPI',
                heightUnit: 'Inches',
            },
            iccProfile: new Uint8Array(iccBuf.buffer, iccBuf.byteOffset, iccBuf.byteLength),
        },
        children: convertLayersToPsdNodes(doc.layers || [], bitsPerChannel),
        imageData: {
            width: doc.width,
            height: doc.height,
            data: compositeArray,
        },
    };

    const buffer = writePsdBuffer(psdObj, {
        psb: isPsb,
        noBackground: true,
        generateThumbnail: false,
        compress: Boolean(options.compress),
    });

    let resolvedOut = null;
    if (outPath) {
        resolvedOut = path.resolve(outPath);
        await fs.mkdir(path.dirname(resolvedOut), { recursive: true });
        await fs.writeFile(resolvedOut, buffer);
    }

    return {
        outputPath: resolvedOut,
        buffer,
        format: isPsb ? 'psb' : 'psd',
        bitDepth: bitsPerChannel,
        width: doc.width,
        height: doc.height,
    };
}

module.exports = {
    ensurePsdCanvasShim,
    readPsdDocument,
    writePsdDocument,
};
