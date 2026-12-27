'use strict';

const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const sfw = require('../../sfw');
const {
    inspectIccBuffer,
    buildStandardIccProfile,
    normalizeColorSpaceName,
    COLOR_SPACES,
} = require('../color-profile');
const {
    encodeRgbaToPng,
    decodePngToRgba,
    compositeDocumentToRgba,
} = require('./png-codec');

const execFileAsync = promisify(execFile);

const HDR_EXTENSIONS = new Set(['.exr', '.hdr', '.pic']);
const RAW_EXTENSIONS = new Set(['.dng', '.cr2', '.cr3', '.nef', '.arw', '.orf', '.rw2', '.pef', '.raf', '.srw']);
const VECTOR_EXTENSIONS = new Set(['.svg', '.svgz']);
const NO_ALPHA_EXTENSIONS = new Set(['.jpg', '.jpeg']);
const ICC_EMBED_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.avif', '.jxl', '.tif', '.tiff', '.pdf']);

let cachedGhostscriptBinDir;

function findGhostscriptBinDir() {
    if (cachedGhostscriptBinDir !== undefined) return cachedGhostscriptBinDir;
    const pathEnv = process.env.PATH || '';
    const pathParts = pathEnv.split(path.delimiter).filter(Boolean);
    const gsNames = process.platform === 'win32'
        ? ['gswin64c.exe', 'gswin32c.exe', 'gs.exe']
        : ['gs'];
    for (const dir of pathParts) {
        if (gsNames.some((exe) => fsSync.existsSync(path.join(dir, exe)))) {
            cachedGhostscriptBinDir = null;
            return null;
        }
    }
    if (process.platform === 'win32') {
        const gsRoots = [
            path.join(process.env.ProgramFiles || 'C:\\Program Files', 'gs'),
            path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'gs'),
        ];
        for (const root of gsRoots) {
            try {
                const entries = fsSync.readdirSync(root, { withFileTypes: true })
                    .filter((d) => d.isDirectory() && /^gs/i.test(d.name))
                    .map((d) => d.name)
                    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
                for (const name of entries) {
                    const binDir = path.join(root, name, 'bin');
                    if (gsNames.some((exe) => fsSync.existsSync(path.join(binDir, exe)))) {
                        cachedGhostscriptBinDir = binDir;
                        return binDir;
                    }
                }
            } catch (_) {
                // Ignore missing/unreadable Program Files\gs directory
            }
        }
    }
    cachedGhostscriptBinDir = null;
    return null;
}

function buildMagickEnv(baseEnv = process.env) {
    const gsBin = findGhostscriptBinDir();
    if (!gsBin) return undefined;
    const env = { ...baseEnv };
    const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
    const currentPath = env[pathKey] || '';
    const alreadyPresent = currentPath.split(path.delimiter).some(
        (entry) => entry && entry.toLowerCase() === gsBin.toLowerCase()
    );
    env[pathKey] = alreadyPresent
        ? currentPath
        : (currentPath ? `${gsBin}${path.delimiter}${currentPath}` : gsBin);
    return env;
}

async function runMagick(args, options = {}) {
    const env = buildMagickEnv();
    return execFileAsync('magick', args, {
        windowsHide: true,
        timeout: options.timeout ?? 120000,
        maxBuffer: options.maxBuffer ?? 16 * 1024 * 1024,
        ...(env ? { env } : {}),
    });
}

function parseCheckedTimestamp(val) {
    if (typeof val === 'number' && Number.isFinite(val)) {
        return val < 1e12 ? val * 1000 : val;
    }
    if (typeof val === 'string' && val.trim()) {
        const parsed = Date.parse(val);
        if (Number.isFinite(parsed)) return parsed;
    }
    return null;
}

/**
 * Checks existing media JSON sidecar (`<file>.json` / `<file>.meta.json`) per VaultWares validity rules.
 * Skips known-invalid files when `mtime <= isValidCheckedAt`.
 */
async function checkSidecarValidity(filePath, options = {}) {
    if (options.respectSidecarValidity === false) {
        return { sidecarPath: null, sidecarData: null, mtimeMs: 0 };
    }
    const stat = await fs.stat(filePath);
    const sidecarPath = await sfw.sidecarOf(filePath);
    if (!sidecarPath) {
        return { sidecarPath: null, sidecarData: null, mtimeMs: stat.mtimeMs };
    }
    try {
        const raw = await fs.readFile(sidecarPath, 'utf8');
        const data = JSON.parse(raw);
        if (data && typeof data === 'object' && 'isValid' in data) {
            const checkedMs = parseCheckedTimestamp(data.isValidCheckedAt);
            const trusted = checkedMs === null || stat.mtimeMs <= checkedMs + 1000;
            if (trusted && data.isValid === false) {
                const err = new Error(`Media file marked invalid in sidecar: ${data.isValidReason || 'corrupt or unreadable media'}`);
                err.code = 'INVALID_MEDIA_SIDECAR';
                err.sidecarPath = sidecarPath;
                throw err;
            }
            return { sidecarPath, sidecarData: data, mtimeMs: stat.mtimeMs, validityTrusted: trusted };
        }
        return { sidecarPath, sidecarData: data, mtimeMs: stat.mtimeMs, validityTrusted: false };
    } catch (err) {
        if (err.code === 'INVALID_MEDIA_SIDECAR') throw err;
        return { sidecarPath, sidecarData: null, mtimeMs: stat.mtimeMs, validityTrusted: false };
    }
}

async function updateExistingSidecarValidity(sidecarInfo, isValid, reason = null) {
    if (!sidecarInfo || !sidecarInfo.sidecarPath || !sidecarInfo.sidecarData || typeof sidecarInfo.sidecarData !== 'object') {
        return;
    }
    if (isValid && sidecarInfo.validityTrusted && sidecarInfo.sidecarData.isValid === true) {
        return;
    }
    try {
        const updated = {
            ...sidecarInfo.sidecarData,
            isValid: Boolean(isValid),
            isValidReason: isValid ? null : String(reason || 'decode_failed').slice(0, 240),
            isValidCheckedAt: new Date().toISOString(),
        };
        await fs.writeFile(sidecarInfo.sidecarPath, JSON.stringify(updated, null, 2), 'utf8');
    } catch (_) {
        // Never fail decode/import if sidecar resides on a read-only or protected tree.
    }
}

function parseDpiValue(rawX, units = '') {
    const num = parseFloat(String(rawX || '').trim());
    if (!Number.isFinite(num) || num <= 0) return 72;
    if (/PixelsPerCentimeter/i.test(units)) {
        return Math.round(num * 2.54);
    }
    return Math.round(num);
}

/**
 * Tone-maps a linear RGBA Float32Array into an 8-bit sRGB RGBA Buffer for canvas display,
 * preserving full dynamic range separately in `hdrFloatData`.
 */
function toneMapLinearFloatToSrgb8(float32Data, width, height, mode = 'reinhard-srgb') {
    const pixels = width * height;
    const out = Buffer.alloc(pixels * 4);
    const toSrgb = COLOR_SPACES['sRGB'].fromLinear;

    let maxVal = 0;
    for (let i = 0; i < pixels * 4; i += 4) {
        const r = float32Data[i];
        const g = float32Data[i + 1];
        const b = float32Data[i + 2];
        if (r > maxVal) maxVal = r;
        if (g > maxVal) maxVal = g;
        if (b > maxVal) maxVal = b;
    }

    const needsToneMap = mode !== 'clamp' && maxVal > 1.001;

    for (let i = 0; i < pixels * 4; i += 4) {
        let r = Math.max(0, Number.isFinite(float32Data[i]) ? float32Data[i] : 0);
        let g = Math.max(0, Number.isFinite(float32Data[i + 1]) ? float32Data[i + 1] : 0);
        let b = Math.max(0, Number.isFinite(float32Data[i + 2]) ? float32Data[i + 2] : 0);
        const a = Math.min(1, Math.max(0, Number.isFinite(float32Data[i + 3]) ? float32Data[i + 3] : 1));

        if (needsToneMap) {
            // ACES Narkowicz fitted filmic curve for pleasing highlight roll-off on >1.0 HDR scenes
            const aces = (x) => {
                const v = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
                return v < 0 ? 0 : (v > 1 ? 1 : v);
            };
            r = aces(r);
            g = aces(g);
            b = aces(b);
        }

        const sr = Math.min(1, Math.max(0, toSrgb(r)));
        const sg = Math.min(1, Math.max(0, toSrgb(g)));
        const sb = Math.min(1, Math.max(0, toSrgb(b)));

        out[i] = Math.round(sr * 255);
        out[i + 1] = Math.round(sg * 255);
        out[i + 2] = Math.round(sb * 255);
        out[i + 3] = Math.round(a * 255);
    }
    return { rgbaBuffer: out, maxHdrValue: maxVal, toneMapped: needsToneMap };
}

/**
 * Probes an image file via `magick identify`.
 */
async function probeImageWithMagick(filePath) {
    const resolved = path.resolve(filePath);
    const { stdout } = await runMagick([
        'identify',
        '-ping',
        '-format',
        '%w|%h|%m|%z|%[colorspace]|%x|%U|%n\n',
        `${resolved}[0]`,
    ]);
    const line = stdout.trim().split(/\r?\n/)[0] || '';
    const [wStr, hStr, fmt, depthStr, imColorspace, xRes, units, scenesStr] = line.split('|');
    const width = parseInt(wStr, 10);
    const height = parseInt(hStr, 10);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        throw new Error(`Unable to determine image dimensions for ${filePath}`);
    }
    return {
        width,
        height,
        format: (fmt || '').toUpperCase(),
        bitDepth: parseInt(depthStr, 10) || 8,
        imColorspace: imColorspace || 'sRGB',
        dpi: parseDpiValue(xRes, units),
        scenes: parseInt(scenesStr, 10) || 1,
    };
}

/**
 * Reads any single-layer / HDR / RAW / Vector / PDF / Next-Gen image file into a normalized editor document.
 */
async function readImageWithMagick(filePath, options = {}) {
    const resolved = path.resolve(filePath);
    const ext = path.extname(resolved).toLowerCase();
    const sidecarInfo = await checkSidecarValidity(resolved, options);
    const warnings = [];

    // Fast pure-JS path for standard 8/16-bit PNGs without spawning magick.exe
    if (ext === '.png' && !options.forceMagick) {
        try {
            const rawPng = await fs.readFile(resolved);
            const decoded = decodePngToRgba(rawPng);
            const iccInfo = decoded.iccProfile ? inspectIccBuffer(decoded.iccProfile) : null;
            const colorSpace = iccInfo ? iccInfo.colorSpace : 'sRGB';
            const iccProfileBase64 = iccInfo
                ? iccInfo.iccProfileBase64
                : buildStandardIccProfile('sRGB').toString('base64');

            let hdrFloatData = null;
            if (decoded.bitDepth === 16 && decoded.uint16Data && options.extractHdrFloat) {
                const toLin = COLOR_SPACES['sRGB'].toLinear;
                hdrFloatData = new Float32Array(decoded.width * decoded.height * 4);
                for (let i = 0; i < hdrFloatData.length; i += 4) {
                    hdrFloatData[i] = toLin(decoded.uint16Data[i] / 65535);
                    hdrFloatData[i + 1] = toLin(decoded.uint16Data[i + 1] / 65535);
                    hdrFloatData[i + 2] = toLin(decoded.uint16Data[i + 2] / 65535);
                    hdrFloatData[i + 3] = decoded.uint16Data[i + 3] / 65535;
                }
            }
            await updateExistingSidecarValidity(sidecarInfo, true);
            const layer = {
                id: 'layer_1',
                name: path.basename(resolved, ext) || 'Background',
                type: 'raster',
                visible: true,
                opacity: 1,
                blendMode: 'normal',
                x: 0,
                y: 0,
                width: decoded.width,
                height: decoded.height,
                rgbaBuffer: decoded.rgbaBuffer,
                pngBuffer: rawPng,
            };
            if (decoded.uint16Data) layer.uint16Data = decoded.uint16Data;
            return {
                width: decoded.width,
                height: decoded.height,
                dpi: decoded.dpi || 72,
                colorSpace,
                iccProfileBase64,
                bitDepth: decoded.bitDepth,
                ...(hdrFloatData ? { hdrFloatData } : {}),
                layers: [layer],
                warnings,
            };
        } catch (_) {
            // Fall through to ImageMagick for exotic PNG variants
        }
    }

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vp-im-read-'));
    try {
        const isVectorOrPdf = VECTOR_EXTENSIONS.has(ext) || ext === '.pdf';
        const renderDensity = Number.isFinite(options.dpi) && options.dpi > 0
            ? Math.round(options.dpi)
            : (isVectorOrPdf ? 150 : null);

        let meta;
        if (isVectorOrPdf) {
            // Vector/PDF dimensions depend on -density, so identify with -density
            const { stdout } = await runMagick([
                '-density', String(renderDensity),
                `${resolved}[0]`,
                '-format', '%w|%h|%m|%z|%[colorspace]',
                'info:',
            ]);
            const [wStr, hStr, fmt, depthStr, imCs] = stdout.trim().split('|');
            meta = {
                width: parseInt(wStr, 10),
                height: parseInt(hStr, 10),
                format: (fmt || '').toUpperCase(),
                bitDepth: parseInt(depthStr, 10) || 8,
                imColorspace: imCs || 'sRGB',
                dpi: renderDensity,
            };
        } else {
            meta = await probeImageWithMagick(resolved);
        }

        const isHdr = HDR_EXTENSIONS.has(ext);
        const isRaw = RAW_EXTENSIONS.has(ext);
        const is16Bit = !isHdr && !isVectorOrPdf && (meta.bitDepth >= 16 || isRaw);

        // Extract embedded ICC profile if present
        let iccBuf = null;
        if (!isHdr && !VECTOR_EXTENSIONS.has(ext)) {
            const iccPath = path.join(tmpDir, 'in.icc');
            try {
                await runMagick([`${resolved}[0]`, iccPath], { timeout: 30000 });
                const candidate = await fs.readFile(iccPath);
                if (candidate.length >= 128 && candidate.toString('ascii', 36, 40) === 'acsp') {
                    iccBuf = candidate;
                }
            } catch (_) {
                iccBuf = null;
            }
        }

        const iccInfo = iccBuf ? inspectIccBuffer(iccBuf) : null;
        let colorSpace = iccInfo
            ? iccInfo.colorSpace
            : (isHdr ? 'Linear sRGB' : normalizeColorSpaceName(meta.imColorspace === 'RGB' ? 'Linear sRGB' : meta.imColorspace));

        let rgbaBuffer = null;
        let hdrFloatData = null;
        let uint16Data = null;
        let bitDepth = isHdr ? 32 : (is16Bit ? 16 : 8);

        if (isHdr || (isRaw && options.extractHdrFloat !== false) || options.extractHdrFloat) {
            const floatOut = path.join(tmpDir, 'pixels.f32');
            const args = [];
            if (isVectorOrPdf) args.push('-background', 'none');
            if (renderDensity) args.push('-density', String(renderDensity));
            args.push(`${resolved}[0]`, '-auto-orient');
            if (isHdr) {
                args.push('-set', 'colorspace', 'RGB');
            } else {
                args.push('-colorspace', 'RGB');
            }
            args.push('-depth', '32', '-define', 'quantum:format=floating-point', `rgba:${floatOut}`);
            await runMagick(args);

            const rawFloatBytes = await fs.readFile(floatOut);
            const expectedFloats = meta.width * meta.height * 4;
            // Re-derive actual dimensions if -auto-orient swapped width and height
            if (rawFloatBytes.byteLength !== expectedFloats * 4 && rawFloatBytes.byteLength === meta.height * meta.width * 4 * 4) {
                // same count, check orientation via identify if needed
            }
            hdrFloatData = new Float32Array(expectedFloats);
            Buffer.from(hdrFloatData.buffer).set(rawFloatBytes.subarray(0, expectedFloats * 4));

            const tm = toneMapLinearFloatToSrgb8(hdrFloatData, meta.width, meta.height, options.toneMap || 'aces');
            rgbaBuffer = tm.rgbaBuffer;
            if (tm.toneMapped) {
                warnings.push(`HDR image peak radiance ${tm.maxHdrValue.toFixed(2)} tone-mapped for 8-bit preview; full linear Float32 preserved in hdrFloatData.`);
            }
        }

        if (is16Bit && !hdrFloatData) {
            const u16Out = path.join(tmpDir, 'pixels.u16');
            const convertedCmyk = colorSpace === 'CMYK';
            const srgbIccPath = path.join(tmpDir, 'srgb.icc');
            if (convertedCmyk) {
                await fs.writeFile(srgbIccPath, buildStandardIccProfile('sRGB'));
            }
            await runMagick([
                `${resolved}[0]`,
                '-auto-orient',
                ...(convertedCmyk
                    ? ['-profile', srgbIccPath]
                    : []),
                '-depth', '16',
                `rgba:${u16Out}`,
            ]).catch(async () => {
                // Fallback without explicit CMYK profile
                await runMagick([`${resolved}[0]`, '-auto-orient', '-colorspace', 'sRGB', '-depth', '16', `rgba:${u16Out}`]);
            });
            if (convertedCmyk) {
                warnings.push('Converted CMYK image to sRGB.');
                colorSpace = 'sRGB';
                iccBuf = buildStandardIccProfile('sRGB');
            }

            const rawU16Bytes = await fs.readFile(u16Out);
            const sampleCount = meta.width * meta.height * 4;
            uint16Data = new Uint16Array(sampleCount);
            // ImageMagick writes native little-endian uint16 on x64 Windows/Linux
            Buffer.from(uint16Data.buffer).set(rawU16Bytes.subarray(0, sampleCount * 2));

            rgbaBuffer = Buffer.alloc(sampleCount);
            // Also populate normalized float32 headroom for 16-bit images so HDR/SDR tools have full 16-bit precision
            hdrFloatData = new Float32Array(sampleCount);
            const toLin = (COLOR_SPACES[colorSpace] || COLOR_SPACES['sRGB']).toLinear;
            for (let i = 0; i < sampleCount; i += 4) {
                const rNorm = uint16Data[i] / 65535;
                const gNorm = uint16Data[i + 1] / 65535;
                const bNorm = uint16Data[i + 2] / 65535;
                const aNorm = uint16Data[i + 3] / 65535;
                rgbaBuffer[i] = Math.round(rNorm * 255);
                rgbaBuffer[i + 1] = Math.round(gNorm * 255);
                rgbaBuffer[i + 2] = Math.round(bNorm * 255);
                rgbaBuffer[i + 3] = Math.round(aNorm * 255);
                hdrFloatData[i] = toLin(rNorm);
                hdrFloatData[i + 1] = toLin(gNorm);
                hdrFloatData[i + 2] = toLin(bNorm);
                hdrFloatData[i + 3] = aNorm;
            }
        }

        if (!rgbaBuffer) {
            const rawOut = path.join(tmpDir, 'pixels.rgba');
            const dimOut = path.join(tmpDir, 'dims.txt');
            const args = [];
            if (isVectorOrPdf) {
                args.push('-background', 'none', '-density', String(renderDensity));
            }
            args.push(`${resolved}[0]`, '-auto-orient');
            if (colorSpace === 'CMYK' || colorSpace === 'Lab' || colorSpace === 'Grayscale') {
                if (iccBuf && colorSpace === 'CMYK') {
                    const srgbIccPath = path.join(tmpDir, 'srgb_dst.icc');
                    await fs.writeFile(srgbIccPath, buildStandardIccProfile('sRGB'));
                    args.push('-profile', srgbIccPath);
                    warnings.push(`Converted ${colorSpace} image to sRGB via embedded ICC profile.`);
                    colorSpace = 'sRGB';
                    iccBuf = buildStandardIccProfile('sRGB');
                } else {
                    args.push('-colorspace', 'sRGB');
                    if (colorSpace !== 'Grayscale') {
                        warnings.push(`Converted ${colorSpace} image to sRGB.`);
                    }
                    colorSpace = 'sRGB';
                }
            }
            args.push('-format', '%w|%h', '-write', `info:${dimOut}`, '-depth', '8', `rgba:${rawOut}`);
            await runMagick(args);

            rgbaBuffer = await fs.readFile(rawOut);
            try {
                const dimText = (await fs.readFile(dimOut, 'utf8')).trim();
                const [dw, dh] = dimText.split('|').map(v => parseInt(v, 10));
                if (Number.isFinite(dw) && Number.isFinite(dh) && dw > 0 && dh > 0 &&
                    rgbaBuffer.length === dw * dh * 4) {
                    meta.width = dw;
                    meta.height = dh;
                }
            } catch (_) {
                if (rgbaBuffer.length === meta.height * meta.width * 4 && rgbaBuffer.length !== meta.width * meta.height * 4) {
                    const tmp = meta.width;
                    meta.width = meta.height;
                    meta.height = tmp;
                }
            }
        }

        if (!COLOR_SPACES[colorSpace]) {
            colorSpace = 'sRGB';
        }
        const finalIccBase64 = iccBuf
            ? iccBuf.toString('base64')
            : buildStandardIccProfile(colorSpace).toString('base64');

        const pngBuffer = encodeRgbaToPng(rgbaBuffer, meta.width, meta.height, {
            dpi: meta.dpi,
            iccProfile: Buffer.from(finalIccBase64, 'base64'),
        });

        await updateExistingSidecarValidity(sidecarInfo, true);

        const layer = {
            id: 'layer_1',
            name: path.basename(resolved, ext) || 'Background',
            type: 'raster',
            visible: true,
            opacity: 1,
            blendMode: 'normal',
            x: 0,
            y: 0,
            width: meta.width,
            height: meta.height,
            rgbaBuffer,
            pngBuffer,
        };
        if (uint16Data) layer.uint16Data = uint16Data;

        return {
            width: meta.width,
            height: meta.height,
            dpi: meta.dpi || 72,
            colorSpace,
            iccProfileBase64: finalIccBase64,
            bitDepth,
            ...(hdrFloatData ? { hdrFloatData } : {}),
            layers: [layer],
            warnings,
        };
    } catch (error) {
        const msg = String(error && error.message || '');
        const isMissingPdfDelegate = ext === '.pdf' && /PDFDelegateFailed|ExecuteGhostscriptCommand|gswin64c|gswin32c|ghostscript/i.test(msg);
        if (isMissingPdfDelegate) {
            const delegateErr = new Error(
                'PDF import requires Ghostscript (gswin64c / gs) to be installed and available on PATH for ImageMagick PDF rasterization.'
            );
            delegateErr.code = 'MISSING_PDF_DELEGATE';
            delegateErr.cause = error;
            throw delegateErr;
        }
        await updateExistingSidecarValidity(sidecarInfo, false, error.message);
        throw error;
    } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
    }
}

/**
 * Writes a normalized editor document as a flattened (or HDR / 16-bit / PDF) file via ImageMagick (or pure-JS PNG).
 */
async function writeImageWithMagick(doc, outPath, options = {}) {
    if (!doc || !doc.width || !doc.height) {
        throw new Error('Valid document with positive width and height is required');
    }
    const resolvedOut = path.resolve(outPath);
    const ext = path.extname(resolvedOut).toLowerCase();
    await fs.mkdir(path.dirname(resolvedOut), { recursive: true });

    const dpi = Math.round(Number.isFinite(options.dpi) ? options.dpi : (doc.dpi || 72));
    const colorSpace = normalizeColorSpaceName(options.colorSpace || doc.colorSpace || 'sRGB');
    const iccBuf = doc.iccProfileBase64
        ? Buffer.from(doc.iccProfileBase64, 'base64')
        : buildStandardIccProfile(COLOR_SPACES[colorSpace] ? colorSpace : 'sRGB');

    const targetBitDepth = options.bitDepth || (HDR_EXTENSIONS.has(ext) ? 32 : (doc.bitDepth === 16 && (ext === '.tif' || ext === '.tiff' || ext === '.png') ? 16 : 8));

    // Fast pure-JS lossless PNG export for 8-bit PNG
    if (ext === '.png' && targetBitDepth === 8 && !options.forceMagick) {
        const flatRgba = compositeDocumentToRgba(doc);
        const pngBuf = encodeRgbaToPng(flatRgba, doc.width, doc.height, {
            dpi,
            iccProfile: iccBuf,
        });
        await fs.writeFile(resolvedOut, pngBuf);
        return { outputPath: resolvedOut, format: 'png', bitDepth: 8, width: doc.width, height: doc.height };
    }

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vp-im-write-'));
    try {
        const iccPath = path.join(tmpDir, 'out.icc');
        if (ICC_EMBED_EXTENSIONS.has(ext) && iccBuf) {
            await fs.writeFile(iccPath, iccBuf);
        }

        // High Dynamic Range Float32 export (.exr, .hdr)
        if (HDR_EXTENSIONS.has(ext)) {
            let floatData = doc.hdrFloatData instanceof Float32Array && doc.hdrFloatData.length >= doc.width * doc.height * 4
                ? doc.hdrFloatData
                : null;
            if (!floatData) {
                const flatRgba = compositeDocumentToRgba(doc);
                const toLin = (COLOR_SPACES[colorSpace] || COLOR_SPACES['sRGB']).toLinear;
                floatData = new Float32Array(doc.width * doc.height * 4);
                for (let i = 0; i < floatData.length; i += 4) {
                    floatData[i] = toLin(flatRgba[i] / 255);
                    floatData[i + 1] = toLin(flatRgba[i + 1] / 255);
                    floatData[i + 2] = toLin(flatRgba[i + 2] / 255);
                    floatData[i + 3] = flatRgba[i + 3] / 255;
                }
            }

            const rawFloatPath = path.join(tmpDir, 'in.f32');
            await fs.writeFile(rawFloatPath, Buffer.from(floatData.buffer, floatData.byteOffset, doc.width * doc.height * 16));

            const args = [
                '-size', `${doc.width}x${doc.height}`,
                '-depth', '32',
                '-define', 'quantum:format=floating-point',
                `rgba:${rawFloatPath}`,
                '-set', 'colorspace', 'RGB',
            ];
            if (ext === '.exr') {
                const comp = options.compression || (doc.height < 2 ? 'None' : 'Zip');
                args.push('-compress', comp);
            }
            args.push(resolvedOut);
            await runMagick(args);
            return { outputPath: resolvedOut, format: ext.slice(1), bitDepth: 32, width: doc.width, height: doc.height };
        }

        // 16-bit TIFF / PNG / JXL export
        if (targetBitDepth === 16 && (ext === '.tif' || ext === '.tiff' || ext === '.png' || ext === '.jxl')) {
            const sampleCount = doc.width * doc.height * 4;
            let u16 = null;
            if (doc.layers?.length === 1 && doc.layers[0].uint16Data instanceof Uint16Array && doc.layers[0].uint16Data.length >= sampleCount) {
                u16 = doc.layers[0].uint16Data;
            } else if (doc.hdrFloatData instanceof Float32Array && doc.hdrFloatData.length >= sampleCount) {
                const fromLin = (COLOR_SPACES[colorSpace] || COLOR_SPACES['sRGB']).fromLinear;
                u16 = new Uint16Array(sampleCount);
                for (let i = 0; i < sampleCount; i += 4) {
                    u16[i] = Math.round(Math.min(1, Math.max(0, fromLin(doc.hdrFloatData[i]))) * 65535);
                    u16[i + 1] = Math.round(Math.min(1, Math.max(0, fromLin(doc.hdrFloatData[i + 1]))) * 65535);
                    u16[i + 2] = Math.round(Math.min(1, Math.max(0, fromLin(doc.hdrFloatData[i + 2]))) * 65535);
                    u16[i + 3] = Math.round(Math.min(1, Math.max(0, doc.hdrFloatData[i + 3])) * 65535);
                }
            } else {
                const flatRgba = compositeDocumentToRgba(doc);
                u16 = new Uint16Array(sampleCount);
                for (let i = 0; i < sampleCount; i++) {
                    u16[i] = flatRgba[i] * 257;
                }
            }

            const rawU16Path = path.join(tmpDir, 'in.u16');
            await fs.writeFile(rawU16Path, Buffer.from(u16.buffer, u16.byteOffset, sampleCount * 2));
            const args = [
                '-size', `${doc.width}x${doc.height}`,
                '-depth', '16',
                `rgba:${rawU16Path}`,
                '-units', 'PixelsPerInch',
                '-density', String(dpi),
            ];
            if (ICC_EMBED_EXTENSIONS.has(ext) && iccBuf) {
                args.push('-profile', iccPath);
            }
            if (ext === '.tif' || ext === '.tiff') {
                args.push('-compress', options.compression || 'Zip');
            }
            args.push('-depth', '16', resolvedOut);
            await runMagick(args);
            return { outputPath: resolvedOut, format: ext.slice(1), bitDepth: 16, width: doc.width, height: doc.height };
        }

        // Standard 8-bit flattened export (JPEG, WebP, AVIF, JXL, TIFF, PDF, BMP, GIF, PNG)
        const flatRgba = compositeDocumentToRgba(doc);
        const rawInPath = path.join(tmpDir, 'in.rgba');
        await fs.writeFile(rawInPath, flatRgba);

        const args = [
            '-size', `${doc.width}x${doc.height}`,
            '-depth', '8',
            `rgba:${rawInPath}`,
            '-units', 'PixelsPerInch',
            '-density', String(dpi),
        ];

        if (NO_ALPHA_EXTENSIONS.has(ext)) {
            args.push('-background', options.background || '#ffffff', '-alpha', 'remove', '-alpha', 'off');
        }

        if (ICC_EMBED_EXTENSIONS.has(ext) && iccBuf) {
            args.push('-profile', iccPath);
        }

        const quality = Number.isFinite(options.quality)
            ? Math.min(100, Math.max(1, Math.round(options.quality)))
            : (ext === '.avif' ? 85 : (ext === '.jxl' ? 92 : 92));

        if (ext === '.jpg' || ext === '.jpeg' || ext === '.webp' || ext === '.avif' || ext === '.jxl') {
            args.push('-quality', String(quality));
        }
        if (ext === '.tif' || ext === '.tiff') {
            args.push('-compress', options.compression || 'LZW');
        }

        args.push(resolvedOut);
        await runMagick(args);
        return { outputPath: resolvedOut, format: ext.slice(1), bitDepth: 8, width: doc.width, height: doc.height };
    } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
    }
}

/**
 * Per-scene / per-layer fallback extractor via ImageMagick for exotic PSD (CMYK/Lab/Duotone)
 * or GIMP XCF files with unsupported compression structures.
 */
async function extractLayersWithMagickFallback(filePath, options = {}) {
    const resolved = path.resolve(filePath);
    const ext = path.extname(resolved).toLowerCase();
    const { stdout } = await runMagick([
        'identify',
        '-format',
        '%s|%w|%h|%W|%H|%X|%Y|%[label]|%[colorspace]|%z\n',
        resolved,
    ]);
    const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
    if (!lines.length) {
        throw new Error(`ImageMagick found no scenes/layers in ${filePath}`);
    }

    const parsedScenes = lines.map((line) => {
        const [sStr, wStr, hStr, cwStr, chStr, xStr, yStr, label, cs, depthStr] = line.split('|');
        return {
            scene: parseInt(sStr, 10) || 0,
            width: parseInt(wStr, 10) || 1,
            height: parseInt(hStr, 10) || 1,
            canvasWidth: parseInt(cwStr, 10) || parseInt(wStr, 10) || 1,
            canvasHeight: parseInt(chStr, 10) || parseInt(hStr, 10) || 1,
            x: parseInt(xStr, 10) || 0,
            y: parseInt(yStr, 10) || 0,
            label: (label || '').trim(),
            colorspace: cs || 'sRGB',
            bitDepth: parseInt(depthStr, 10) || 8,
        };
    });

    // In PSD, scene 0 is the merged composite image when there are multiple scenes; in XCF, scenes are layers bottom-to-top.
    const isPsd = ext === '.psd' || ext === '.psb';
    const canvasW = parsedScenes[0].canvasWidth || parsedScenes[0].width;
    const canvasH = parsedScenes[0].canvasHeight || parsedScenes[0].height;
    const layerScenes = (isPsd && parsedScenes.length > 1) ? parsedScenes.slice(1) : parsedScenes;

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vp-im-layers-'));
    try {
        const srgbIccPath = path.join(tmpDir, 'srgb.icc');
        await fs.writeFile(srgbIccPath, buildStandardIccProfile('sRGB'));

        const layers = [];
        for (let idx = 0; idx < layerScenes.length; idx++) {
            const sc = layerScenes[idx];
            const rawPath = path.join(tmpDir, `scene_${sc.scene}.rgba`);
            const args = [`${resolved}[${sc.scene}]`];
            if (sc.colorspace === 'CMYK' || sc.colorspace === 'Lab') {
                args.push('-colorspace', 'sRGB');
            }
            args.push('-depth', '8', `rgba:${rawPath}`);
            await runMagick(args);
            const rgbaBuffer = await fs.readFile(rawPath);
            const pngBuffer = encodeRgbaToPng(rgbaBuffer, sc.width, sc.height);
            layers.push({
                id: `layer_${idx + 1}`,
                name: sc.label || `Layer ${idx + 1}`,
                type: 'raster',
                visible: true,
                opacity: 1,
                blendMode: 'normal',
                x: sc.x,
                y: sc.y,
                width: sc.width,
                height: sc.height,
                rgbaBuffer,
                pngBuffer,
            });
        }

        return {
            width: canvasW,
            height: canvasH,
            dpi: options.dpi || 72,
            colorSpace: 'sRGB',
            iccProfileBase64: buildStandardIccProfile('sRGB').toString('base64'),
            bitDepth: 8,
            layers,
            warnings: [`Decoded ${path.basename(resolved)} via ImageMagick per-layer fallback (${parsedScenes[0].colorspace}).`],
        };
    } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
    }
}

module.exports = {
    HDR_EXTENSIONS,
    RAW_EXTENSIONS,
    VECTOR_EXTENSIONS,
    findGhostscriptBinDir,
    buildMagickEnv,
    runMagick,
    checkSidecarValidity,
    probeImageWithMagick,
    toneMapLinearFloatToSrgb8,
    readImageWithMagick,
    writeImageWithMagick,
    extractLayersWithMagickFallback,
};
