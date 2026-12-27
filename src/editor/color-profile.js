'use strict';

const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

const D50_WHITE = [0.9642029, 1.0, 0.8249054];

function srgbToLinear(v) {
    const sign = v < 0 ? -1 : 1;
    const a = Math.abs(v);
    return sign * (a <= 0.04045 ? a / 12.92 : Math.pow((a + 0.055) / 1.055, 2.4));
}

function linearToSrgb(v) {
    const sign = v < 0 ? -1 : 1;
    const a = Math.abs(v);
    return sign * (a <= 0.0031308 ? a * 12.92 : 1.055 * Math.pow(a, 1 / 2.4) - 0.055);
}

const ADOBE_GAMMA = 563 / 256; // 2.19921875

function adobeToLinear(v) {
    const sign = v < 0 ? -1 : 1;
    return sign * Math.pow(Math.abs(v), ADOBE_GAMMA);
}

function linearToAdobe(v) {
    const sign = v < 0 ? -1 : 1;
    return sign * Math.pow(Math.abs(v), 1 / ADOBE_GAMMA);
}

function proPhotoToLinear(v) {
    const sign = v < 0 ? -1 : 1;
    const a = Math.abs(v);
    return sign * (a < 16 / 512 ? a / 16 : Math.pow(a, 1.8));
}

function linearToProPhoto(v) {
    const sign = v < 0 ? -1 : 1;
    const a = Math.abs(v);
    return sign * (a < 1 / 512 ? a * 16 : Math.pow(a, 1 / 1.8));
}

function invertMatrix3x3(m) {
    const [
        [a, b, c],
        [d, e, f],
        [g, h, i],
    ] = m;
    const A = e * i - f * h;
    const B = -(d * i - f * g);
    const C = d * h - e * g;
    const D = -(b * i - c * h);
    const E = a * i - c * g;
    const F = -(a * h - b * g);
    const G = b * f - c * e;
    const H = -(a * f - c * d);
    const I = a * e - b * d;
    const det = a * A + b * B + c * C;
    if (!Number.isFinite(det) || Math.abs(det) < 1e-12) {
        throw new Error('Singular color matrix');
    }
    return [
        [A / det, D / det, G / det],
        [B / det, E / det, H / det],
        [C / det, F / det, I / det],
    ];
}

function mulMatVec3(m, x, y, z) {
    return [
        m[0][0] * x + m[0][1] * y + m[0][2] * z,
        m[1][0] * x + m[1][1] * y + m[1][2] * z,
        m[2][0] * x + m[2][1] * y + m[2][2] * z,
    ];
}

// Matrices map linear RGB -> CIE XYZ (D50 PCS, Bradford-adapted per ICC standard).
// Columns are rXYZ, gXYZ, bXYZ.
const COLOR_SPACES = {
    'sRGB': {
        name: 'sRGB',
        description: 'sRGB IEC61966-2.1',
        dataColorSpace: 'RGB',
        rXYZ: [0.4360747, 0.2225045, 0.0139322],
        gXYZ: [0.3850649, 0.7168786, 0.0971045],
        bXYZ: [0.1430804, 0.0606169, 0.7141733],
        toLinear: srgbToLinear,
        fromLinear: linearToSrgb,
    },
    'Display P3': {
        name: 'Display P3',
        description: 'Display P3',
        dataColorSpace: 'RGB',
        rXYZ: [0.5151020, 0.2411820, -0.0010490],
        gXYZ: [0.2919650, 0.6922360, 0.0418810],
        bXYZ: [0.1571530, 0.0665820, 0.7843780],
        toLinear: srgbToLinear,
        fromLinear: linearToSrgb,
    },
    'Adobe RGB (1998)': {
        name: 'Adobe RGB (1998)',
        description: 'Adobe RGB (1998)',
        dataColorSpace: 'RGB',
        rXYZ: [0.6097559, 0.3111243, 0.0194811],
        gXYZ: [0.2052401, 0.6256560, 0.0608902],
        bXYZ: [0.1492240, 0.0632197, 0.7448387],
        toLinear: adobeToLinear,
        fromLinear: linearToAdobe,
    },
    'ProPhoto RGB': {
        name: 'ProPhoto RGB',
        description: 'ProPhoto RGB',
        dataColorSpace: 'RGB',
        rXYZ: [0.7976749, 0.2880402, 0.0000000],
        gXYZ: [0.1351917, 0.7118741, 0.0000000],
        bXYZ: [0.0313534, 0.0000857, 0.8252100],
        toLinear: proPhotoToLinear,
        fromLinear: linearToProPhoto,
    },
    'Linear sRGB': {
        name: 'Linear sRGB',
        description: 'Linear sRGB',
        dataColorSpace: 'RGB',
        rXYZ: [0.4360747, 0.2225045, 0.0139322],
        gXYZ: [0.3850649, 0.7168786, 0.0971045],
        bXYZ: [0.1430804, 0.0606169, 0.7141733],
        toLinear: v => v,
        fromLinear: v => v,
    },
};

for (const spec of Object.values(COLOR_SPACES)) {
    spec.toXYZ = [
        [spec.rXYZ[0], spec.gXYZ[0], spec.bXYZ[0]],
        [spec.rXYZ[1], spec.gXYZ[1], spec.bXYZ[1]],
        [spec.rXYZ[2], spec.gXYZ[2], spec.bXYZ[2]],
    ];
    spec.fromXYZ = invertMatrix3x3(spec.toXYZ);
}

const SPACE_ALIASES = new Map([
    ['srgb', 'sRGB'],
    ['srgb iec61966-2.1', 'sRGB'],
    ['srgb iec61966-2-1', 'sRGB'],
    ['iec 61966-2-1', 'sRGB'],
    ['display p3', 'Display P3'],
    ['display-p3', 'Display P3'],
    ['p3', 'Display P3'],
    ['dci-p3', 'Display P3'],
    ['image p3', 'Display P3'],
    ['adobe rgb', 'Adobe RGB (1998)'],
    ['adobe rgb (1998)', 'Adobe RGB (1998)'],
    ['adobergb', 'Adobe RGB (1998)'],
    ['adobergb1998', 'Adobe RGB (1998)'],
    ['oprgb', 'Adobe RGB (1998)'],
    ['prophoto', 'ProPhoto RGB'],
    ['prophoto rgb', 'ProPhoto RGB'],
    ['romm rgb', 'ProPhoto RGB'],
    ['romm', 'ProPhoto RGB'],
    ['linear srgb', 'Linear sRGB'],
    ['linear-srgb', 'Linear sRGB'],
    ['scrgb', 'Linear sRGB'],
    ['cmyk', 'CMYK'],
    ['gray', 'Grayscale'],
    ['grayscale', 'Grayscale'],
    ['grey', 'Grayscale'],
    ['lab', 'Lab'],
]);

function normalizeColorSpaceName(name) {
    if (!name || typeof name !== 'string') return 'sRGB';
    const trimmed = name.trim();
    const lower = trimmed.toLowerCase();
    if (SPACE_ALIASES.has(lower)) return SPACE_ALIASES.get(lower);
    if (/linear.*srgb|srgb.*linear/i.test(trimmed)) return 'Linear sRGB';
    if (/display\s*p3|dci[-\s]*p3|\bp3\b/i.test(trimmed)) return 'Display P3';
    if (/adobe\s*rgb|oprgb/i.test(trimmed)) return 'Adobe RGB (1998)';
    if (/prophoto|romm\s*rgb/i.test(trimmed)) return 'ProPhoto RGB';
    if (/srgb|iec\s*61966/i.test(trimmed)) return 'sRGB';
    if (/cmyk|swop|fogra|gracol|euroscale/i.test(trimmed)) return 'CMYK';
    if (/gray|grey/i.test(trimmed)) return 'Grayscale';
    if (/\blab\b/i.test(trimmed)) return 'Lab';
    return trimmed;
}

function listColorProfiles() {
    return [
        { id: 'sRGB', name: 'sRGB IEC61966-2.1', family: 'RGB', wideGamut: false, linear: false },
        { id: 'Display P3', name: 'Display P3', family: 'RGB', wideGamut: true, linear: false },
        { id: 'Adobe RGB (1998)', name: 'Adobe RGB (1998)', family: 'RGB', wideGamut: true, linear: false },
        { id: 'ProPhoto RGB', name: 'ProPhoto RGB (ROMM)', family: 'RGB', wideGamut: true, linear: false },
        { id: 'Linear sRGB', name: 'Linear sRGB (HDR / Scene Linear)', family: 'RGB', wideGamut: false, linear: true },
        { id: 'CMYK', name: 'CMYK Print Profile', family: 'CMYK', wideGamut: false, linear: false },
    ];
}

function floatToS15Fixed16(val) {
    return Math.round(val * 65536);
}

function s15Fixed16ToFloat(rawInt32) {
    return rawInt32 / 65536;
}

function pad4(buf) {
    const rem = buf.length % 4;
    if (rem === 0) return buf;
    return Buffer.concat([buf, Buffer.alloc(4 - rem)]);
}

function makeDescTag(asciiText) {
    const ascii = Buffer.from(asciiText, 'ascii');
    const n = ascii.length + 1; // includes trailing NUL
    // ICC v2 textDescriptionType: 'desc'(4) + reserved(4) + asciiCount(4) + ascii(n)
    // + unicodeLang(4) + unicodeCount(4) + scriptCode(2) + scriptCount(1) + macString(67) = 90 + n bytes
    const buf = Buffer.alloc(90 + n, 0);
    buf.write('desc', 0, 4, 'ascii');
    buf.writeUInt32BE(n, 8);
    ascii.copy(buf, 12);
    return pad4(buf);
}

function makeTextTag(asciiText) {
    const ascii = Buffer.from(asciiText, 'ascii');
    const buf = Buffer.alloc(8 + ascii.length + 1, 0);
    buf.write('text', 0, 4, 'ascii');
    ascii.copy(buf, 8);
    return pad4(buf);
}

function makeXyzTag(xyz) {
    const buf = Buffer.alloc(20, 0);
    buf.write('XYZ ', 0, 4, 'ascii');
    buf.writeInt32BE(floatToS15Fixed16(xyz[0]), 8);
    buf.writeInt32BE(floatToS15Fixed16(xyz[1]), 12);
    buf.writeInt32BE(floatToS15Fixed16(xyz[2]), 16);
    return buf;
}

function makeCurvTag(toLinearFn, isIdentity = false) {
    if (isIdentity) {
        // count = 0 means identity linear response per ICC.1:2001-04 6.5.3
        const buf = Buffer.alloc(12, 0);
        buf.write('curv', 0, 4, 'ascii');
        buf.writeUInt32BE(0, 8);
        return buf;
    }
    const count = 1024;
    const buf = Buffer.alloc(12 + count * 2, 0);
    buf.write('curv', 0, 4, 'ascii');
    buf.writeUInt32BE(count, 8);
    for (let i = 0; i < count; i++) {
        const t = i / (count - 1);
        const lin = Math.min(1, Math.max(0, toLinearFn(t)));
        buf.writeUInt16BE(Math.round(lin * 65535), 12 + i * 2);
    }
    return pad4(buf);
}

const iccProfileCache = new Map();

/**
 * Generates a standards-compliant ICC v2.4 RGB display profile for built-in color spaces.
 * Works deterministically across all platforms without relying on OS color profile directories.
 */
function buildStandardIccProfile(colorSpaceName = 'sRGB') {
    const canonical = normalizeColorSpaceName(colorSpaceName);
    if (iccProfileCache.has(canonical)) {
        return Buffer.from(iccProfileCache.get(canonical));
    }
    const spec = COLOR_SPACES[canonical];
    if (!spec) {
        if (canonical === 'CMYK') {
            const winSwop = 'C:\\Windows\\System32\\spool\\drivers\\color\\RSWOP.icm';
            if (fsSync.existsSync(winSwop)) {
                const swop = fsSync.readFileSync(winSwop);
                iccProfileCache.set(canonical, swop);
                return Buffer.from(swop);
            }
        }
        throw new Error(`No built-in ICC profile generator for color space: ${colorSpaceName}`);
    }

    const descBuf = makeDescTag(spec.description);
    const cprtBuf = makeTextTag('Copyright Vault Photos (CC0)');
    const wtptBuf = makeXyzTag(D50_WHITE);
    const rXyzBuf = makeXyzTag(spec.rXYZ);
    const gXyzBuf = makeXyzTag(spec.gXYZ);
    const bXyzBuf = makeXyzTag(spec.bXYZ);
    const trcBuf = makeCurvTag(spec.toLinear, canonical === 'Linear sRGB');

    // 9 tags: desc, cprt, wtpt, rXYZ, gXYZ, bXYZ, rTRC, gTRC, bTRC (rTRC/gTRC/bTRC share data block)
    const tagCount = 9;
    const headerSize = 128;
    const tagTableSize = 4 + tagCount * 12;
    let offset = headerSize + tagTableSize;
    if (offset % 4 !== 0) offset += 4 - (offset % 4);

    const blocks = [];
    const tagEntries = [];

    function placeBlock(sig, data, rawLen = data.length) {
        const entryOffset = offset;
        blocks.push(data);
        offset += data.length;
        tagEntries.push({ sig, offset: entryOffset, size: rawLen });
        return { offset: entryOffset, size: rawLen };
    }

    placeBlock('desc', descBuf);
    placeBlock('cprt', cprtBuf);
    placeBlock('wtpt', wtptBuf, 20);
    placeBlock('rXYZ', rXyzBuf, 20);
    placeBlock('gXYZ', gXyzBuf, 20);
    placeBlock('bXYZ', bXyzBuf, 20);
    const trcRef = placeBlock('rTRC', trcBuf);
    tagEntries.push({ sig: 'gTRC', offset: trcRef.offset, size: trcRef.size });
    tagEntries.push({ sig: 'bTRC', offset: trcRef.offset, size: trcRef.size });

    const totalSize = offset;
    const out = Buffer.alloc(totalSize, 0);

    // 128-byte ICC v2.4 header
    out.writeUInt32BE(totalSize, 0);
    out.write('lcms', 4, 4, 'ascii');
    out.writeUInt32BE(0x02400000, 8); // v2.4.0
    out.write('mntr', 12, 4, 'ascii');
    out.write('RGB ', 16, 4, 'ascii');
    out.write('XYZ ', 20, 4, 'ascii');
    // Date: 2026-01-01 00:00:00
    out.writeUInt16BE(2026, 24);
    out.writeUInt16BE(1, 26);
    out.writeUInt16BE(1, 28);
    out.write('acsp', 36, 4, 'ascii');
    out.write('MSFT', 40, 4, 'ascii');
    out.write('VWPH', 48, 4, 'ascii');
    out.writeUInt32BE(0, 64); // Perceptual intent
    out.writeInt32BE(floatToS15Fixed16(D50_WHITE[0]), 68);
    out.writeInt32BE(floatToS15Fixed16(D50_WHITE[1]), 72);
    out.writeInt32BE(floatToS15Fixed16(D50_WHITE[2]), 76);
    out.write('VWPH', 80, 4, 'ascii');

    // Tag table
    out.writeUInt32BE(tagEntries.length, 128);
    tagEntries.forEach((entry, idx) => {
        const pos = 132 + idx * 12;
        out.write(entry.sig, pos, 4, 'ascii');
        out.writeUInt32BE(entry.offset, pos + 4);
        out.writeUInt32BE(entry.size, pos + 8);
    });

    // Data blocks
    let writePos = headerSize + tagTableSize;
    if (writePos % 4 !== 0) writePos += 4 - (writePos % 4);
    for (const block of blocks) {
        block.copy(out, writePos);
        writePos += block.length;
    }

    iccProfileCache.set(canonical, out);
    return Buffer.from(out);
}

function readTagDescription(buf, offset, size) {
    if (offset + 8 > buf.length || size < 12) return null;
    const end = Math.min(buf.length, offset + size);
    const type = buf.toString('ascii', offset, offset + 4);
    if (type === 'desc') {
        const count = buf.readUInt32BE(offset + 8);
        if (count > 0 && offset + 12 < end) {
            const strEnd = Math.min(end, offset + 12 + count);
            return buf.toString('utf8', offset + 12, strEnd).replace(/\0+$/, '').trim();
        }
    } else if (type === 'mluc' && offset + 16 <= end) {
        const recCount = buf.readUInt32BE(offset + 8);
        const recSize = buf.readUInt32BE(offset + 12);
        if (recCount > 0 && recSize >= 12 && offset + 16 + 12 <= end) {
            const strLen = buf.readUInt32BE(offset + 16 + 4);
            const strOff = buf.readUInt32BE(offset + 16 + 8);
            if (offset + strOff + strLen <= buf.length && strLen >= 2) {
                const chars = [];
                for (let i = 0; i + 1 < strLen; i += 2) {
                    const code = buf.readUInt16BE(offset + strOff + i);
                    if (code !== 0) chars.push(code);
                }
                return String.fromCharCode(...chars).trim();
            }
        }
    } else if (type === 'text' && offset + 8 < end) {
        return buf.toString('utf8', offset + 8, end).replace(/\0+$/, '').trim();
    }
    return null;
}

function readTagXyz(buf, offset, size) {
    if (size < 20 || offset + 20 > buf.length) return null;
    const type = buf.toString('ascii', offset, offset + 4);
    if (type !== 'XYZ ') return null;
    return [
        s15Fixed16ToFloat(buf.readInt32BE(offset + 8)),
        s15Fixed16ToFloat(buf.readInt32BE(offset + 12)),
        s15Fixed16ToFloat(buf.readInt32BE(offset + 16)),
    ];
}

function readTagTrcIsLinear(buf, offset, size) {
    if (size < 12 || offset + 12 > buf.length) return false;
    const type = buf.toString('ascii', offset, offset + 4);
    if (type === 'curv') {
        const count = buf.readUInt32BE(offset + 8);
        if (count === 0) return true;
        if (count === 1 && offset + 14 <= buf.length) {
            const gamma = buf.readUInt16BE(offset + 12) / 256;
            return Math.abs(gamma - 1.0) < 0.02;
        }
        if (count >= 8 && offset + 12 + count * 2 <= buf.length) {
            const midIdx = Math.floor(count / 2);
            const midVal = buf.readUInt16BE(offset + 12 + midIdx * 2) / 65535;
            const expectedLin = midIdx / (count - 1);
            return Math.abs(midVal - expectedLin) < 0.02;
        }
    }
    return false;
}

function matchPrimaries(rXYZ, gXYZ, bXYZ, isLinear) {
    if (!rXYZ || !gXYZ || !bXYZ) return null;
    let bestName = null;
    let bestDist = Infinity;
    for (const [name, spec] of Object.entries(COLOR_SPACES)) {
        if ((name === 'Linear sRGB') !== Boolean(isLinear)) continue;
        const dist =
            Math.hypot(rXYZ[0] - spec.rXYZ[0], rXYZ[1] - spec.rXYZ[1], rXYZ[2] - spec.rXYZ[2]) +
            Math.hypot(gXYZ[0] - spec.gXYZ[0], gXYZ[1] - spec.gXYZ[1], gXYZ[2] - spec.gXYZ[2]) +
            Math.hypot(bXYZ[0] - spec.bXYZ[0], bXYZ[1] - spec.bXYZ[1], bXYZ[2] - spec.bXYZ[2]);
        if (dist < bestDist) {
            bestDist = dist;
            bestName = name;
        }
    }
    return bestDist < 0.04 ? bestName : null;
}

/**
 * Inspects a binary ICC profile Buffer/Uint8Array and returns structured metadata.
 */
function inspectIccBuffer(iccInput) {
    if (!iccInput) return null;
    const buf = Buffer.isBuffer(iccInput)
        ? iccInput
        : (typeof iccInput === 'string' ? Buffer.from(iccInput, 'base64') : Buffer.from(iccInput));
    if (buf.length < 128 || buf.toString('ascii', 36, 40) !== 'acsp') {
        return null;
    }

    const declaredSize = buf.readUInt32BE(0);
    const verMajor = buf[8];
    const verMinor = (buf[9] >> 4) & 0x0f;
    const verBugfix = buf[9] & 0x0f;
    const deviceClass = buf.toString('ascii', 12, 16).trim();
    const rawDataSpace = buf.toString('ascii', 16, 20).trim();
    const pcs = buf.toString('ascii', 20, 24).trim();
    const intentCode = buf.readUInt32BE(64);
    const intents = ['perceptual', 'relative-colorimetric', 'saturation', 'absolute-colorimetric'];

    const tags = new Map();
    if (buf.length >= 132) {
        const tagCount = Math.min(256, buf.readUInt32BE(128));
        for (let i = 0; i < tagCount; i++) {
            const pos = 132 + i * 12;
            if (pos + 12 > buf.length) break;
            const sig = buf.toString('ascii', pos, pos + 4);
            const off = buf.readUInt32BE(pos + 4);
            const sz = buf.readUInt32BE(pos + 8);
            tags.set(sig, { offset: off, size: sz });
        }
    }

    const descTag = tags.get('desc');
    const cprtTag = tags.get('cprt');
    const description = (descTag && readTagDescription(buf, descTag.offset, descTag.size)) || '';
    const copyright = (cprtTag && readTagDescription(buf, cprtTag.offset, cprtTag.size)) || '';

    const rXYZ = tags.has('rXYZ') ? readTagXyz(buf, tags.get('rXYZ').offset, tags.get('rXYZ').size) : null;
    const gXYZ = tags.has('gXYZ') ? readTagXyz(buf, tags.get('gXYZ').offset, tags.get('gXYZ').size) : null;
    const bXYZ = tags.has('bXYZ') ? readTagXyz(buf, tags.get('bXYZ').offset, tags.get('bXYZ').size) : null;
    const isLinear = tags.has('rTRC') ? readTagTrcIsLinear(buf, tags.get('rTRC').offset, tags.get('rTRC').size) : false;

    let colorSpace;
    if (rawDataSpace === 'CMYK') {
        colorSpace = 'CMYK';
    } else if (rawDataSpace === 'GRAY') {
        colorSpace = 'Grayscale';
    } else if (rawDataSpace === 'Lab') {
        colorSpace = 'Lab';
    } else {
        const fromDesc = description ? normalizeColorSpaceName(description) : null;
        if (fromDesc && COLOR_SPACES[fromDesc]) {
            colorSpace = fromDesc;
        } else {
            colorSpace = matchPrimaries(rXYZ, gXYZ, bXYZ, isLinear) || fromDesc || 'sRGB';
        }
    }

    return {
        valid: true,
        byteLength: buf.length,
        declaredSize,
        version: `${verMajor}.${verMinor}.${verBugfix}`,
        deviceClass,
        dataColorSpace: rawDataSpace,
        pcs,
        renderingIntent: intents[intentCode] || 'perceptual',
        description: description || colorSpace,
        copyright,
        colorSpace,
        isLinear,
        primariesD50: rXYZ && gXYZ && bXYZ ? { rXYZ, gXYZ, bXYZ } : null,
        iccProfileBase64: buf.toString('base64'),
    };
}

/**
 * Extracts raw embedded ICC profile bytes from an image file on disk via ImageMagick.
 * Returns null if the image has no embedded ICC profile.
 */
async function extractIccProfile(filePath) {
    const resolved = path.resolve(filePath);
    await fs.access(resolved);
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vp-icc-ext-'));
    const outIcc = path.join(tmpDir, 'extracted.icc');
    try {
        await execFileAsync('magick', [`${resolved}[0]`, outIcc], {
            windowsHide: true,
            timeout: 30000,
        });
        const buf = await fs.readFile(outIcc);
        return buf.length >= 128 && buf.toString('ascii', 36, 40) === 'acsp' ? buf : null;
    } catch (_) {
        return null;
    } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
    }
}

async function inspectFileColorProfile(filePath) {
    const resolved = path.resolve(filePath);
    const iccBuf = await extractIccProfile(resolved);
    if (iccBuf) {
        const info = inspectIccBuffer(iccBuf);
        if (info) return { ...info, embedded: true };
    }
    const { stdout } = await execFileAsync(
        'magick',
        ['identify', '-ping', '-format', '%[colorspace]|%[icc:description]', `${resolved}[0]`],
        { windowsHide: true, timeout: 30000 }
    );
    const [imSpace = '', iccDesc = ''] = stdout.trim().split('|');
    const colorSpace = normalizeColorSpaceName(iccDesc || (imSpace === 'RGB' ? 'Linear sRGB' : imSpace) || 'sRGB');
    return {
        valid: true,
        embedded: false,
        description: iccDesc || colorSpace,
        colorSpace,
        dataColorSpace: colorSpace === 'CMYK' ? 'CMYK' : (colorSpace === 'Grayscale' ? 'GRAY' : 'RGB'),
        iccProfileBase64: null,
    };
}

/**
 * Assigns a color space / ICC profile to a normalized editor document in-place (metadata-only, no pixel change).
 */
function assignColorProfile(doc, targetColorSpaceOrIcc) {
    if (!doc || typeof doc !== 'object') throw new Error('Document object is required');
    if (Buffer.isBuffer(targetColorSpaceOrIcc) || targetColorSpaceOrIcc instanceof Uint8Array) {
        const info = inspectIccBuffer(targetColorSpaceOrIcc);
        if (!info) throw new Error('Invalid ICC profile buffer');
        doc.colorSpace = info.colorSpace;
        doc.iccProfileBase64 = info.iccProfileBase64;
        return doc;
    }
    const canonical = normalizeColorSpaceName(String(targetColorSpaceOrIcc));
    const iccBuf = buildStandardIccProfile(canonical);
    doc.colorSpace = canonical;
    doc.iccProfileBase64 = iccBuf.toString('base64');
    return doc;
}

function perceptualGamutCompress(r, g, b) {
    // Smooth shoulder gamut mapping for out-of-gamut (<0 or >1) channels while preserving in-gamut [0.05..0.95] linearity
    const mapChannel = (v) => {
        if (v < 0) return 0;
        if (v <= 0.9) return v;
        return 0.9 + 0.1 * (1 - Math.exp(-(v - 0.9) / 0.1));
    };
    const minC = Math.min(r, g, b);
    let nr = r, ng = g, nb = b;
    if (minC < 0) {
        // Desaturate slightly toward luminance to bring negative excursions onto gamut boundary smoothly
        const lum = Math.max(0, 0.2126 * r + 0.7152 * g + 0.0722 * b);
        if (lum > 1e-6) {
            const t = lum / (lum - minC);
            nr = lum + t * (r - lum);
            ng = lum + t * (g - lum);
            nb = lum + t * (b - lum);
        } else {
            nr = Math.max(0, r);
            ng = Math.max(0, g);
            nb = Math.max(0, b);
        }
    }
    return [mapChannel(nr), mapChannel(ng), mapChannel(nb)];
}

/**
 * Converts an RGBA pixel buffer (Uint8Array, Uint8ClampedArray, Uint16Array, or Float32Array)
 * between RGB color spaces using exact Bradford D50 XYZ matrices and transfer curves.
 */
function convertRgbaBufferColorSpace(buffer, width, height, fromSpace, toSpace, options = {}) {
    const srcName = normalizeColorSpaceName(fromSpace);
    const dstName = normalizeColorSpaceName(toSpace);
    const srcSpec = COLOR_SPACES[srcName];
    const dstSpec = COLOR_SPACES[dstName];
    if (!srcSpec || !dstSpec) {
        throw new Error(`In-memory matrix conversion supports RGB spaces (${Object.keys(COLOR_SPACES).join(', ')}); got ${srcName} -> ${dstName}`);
    }

    const pixelCount = width * height;
    if (!buffer || buffer.length < pixelCount * 4) {
        throw new Error(`Expected RGBA buffer of at least ${pixelCount * 4} elements`);
    }

    const isFloat = buffer instanceof Float32Array;
    const isU16 = buffer instanceof Uint16Array;
    const OutCtor = isFloat ? Float32Array : (isU16 ? Uint16Array : Uint8Array);
    const out = new OutCtor(pixelCount * 4);

    if (srcName === dstName) {
        out.set(buffer.subarray(0, pixelCount * 4));
        return out;
    }

    const intent = options.intent || 'relative-colorimetric';
    const clamp = options.clamp !== undefined ? Boolean(options.clamp) : !isFloat;
    const scaleIn = isFloat ? 1 : (isU16 ? 1 / 65535 : 1 / 255);
    const scaleOut = isFloat ? 1 : (isU16 ? 65535 : 255);

    // Combined 3x3 linearsrc -> XYZ_D50 -> lineardst matrix for speed & precision
    const M = [
        [0, 0, 0],
        [0, 0, 0],
        [0, 0, 0],
    ];
    for (let row = 0; row < 3; row++) {
        for (let col = 0; col < 3; col++) {
            M[row][col] =
                dstSpec.fromXYZ[row][0] * srcSpec.toXYZ[0][col] +
                dstSpec.fromXYZ[row][1] * srcSpec.toXYZ[1][col] +
                dstSpec.fromXYZ[row][2] * srcSpec.toXYZ[2][col];
        }
    }

    const m00 = M[0][0], m01 = M[0][1], m02 = M[0][2];
    const m10 = M[1][0], m11 = M[1][1], m12 = M[1][2];
    const m20 = M[2][0], m21 = M[2][1], m22 = M[2][2];

    for (let i = 0; i < pixelCount * 4; i += 4) {
        const sr = srcSpec.toLinear(buffer[i] * scaleIn);
        const sg = srcSpec.toLinear(buffer[i + 1] * scaleIn);
        const sb = srcSpec.toLinear(buffer[i + 2] * scaleIn);

        let dr = m00 * sr + m01 * sg + m02 * sb;
        let dg = m10 * sr + m11 * sg + m12 * sb;
        let db = m20 * sr + m21 * sg + m22 * sb;

        if (intent === 'perceptual' && clamp) {
            [dr, dg, db] = perceptualGamutCompress(dr, dg, db);
        }

        let er = dstSpec.fromLinear(dr);
        let eg = dstSpec.fromLinear(dg);
        let eb = dstSpec.fromLinear(db);

        if (clamp) {
            er = er < 0 ? 0 : (er > 1 ? 1 : er);
            eg = eg < 0 ? 0 : (eg > 1 ? 1 : eg);
            eb = eb < 0 ? 0 : (eb > 1 ? 1 : eb);
        }

        if (isFloat) {
            out[i] = er;
            out[i + 1] = eg;
            out[i + 2] = eb;
            out[i + 3] = buffer[i + 3];
        } else {
            out[i] = Math.round(er * scaleOut);
            out[i + 1] = Math.round(eg * scaleOut);
            out[i + 2] = Math.round(eb * scaleOut);
            out[i + 3] = buffer[i + 3];
        }
    }

    return out;
}

/**
 * Soft-proofing helper: detects pixels in `fromSpace` that fall outside `proofSpace` gamut.
 * Returns { outOfGamutCount, totalPixels, ratio, mask } where `mask` is a Uint8Array (255 = out of gamut, 0 = in gamut).
 */
function detectOutOfGamut(buffer, width, height, fromSpace, proofSpace, tolerance = 0.002) {
    const srcName = normalizeColorSpaceName(fromSpace);
    const dstName = normalizeColorSpaceName(proofSpace);
    const srcSpec = COLOR_SPACES[srcName];
    const dstSpec = COLOR_SPACES[dstName];
    if (!srcSpec || !dstSpec) {
        throw new Error(`Unsupported soft-proof color space: ${fromSpace} -> ${proofSpace}`);
    }
    const pixelCount = width * height;
    const isFloat = buffer instanceof Float32Array;
    const isU16 = buffer instanceof Uint16Array;
    const scaleIn = isFloat ? 1 : (isU16 ? 1 / 65535 : 1 / 255);
    const mask = new Uint8Array(pixelCount);
    let outOfGamutCount = 0;

    for (let p = 0; p < pixelCount; p++) {
        const i = p * 4;
        if (buffer[i + 3] === 0) continue;
        const sr = srcSpec.toLinear(buffer[i] * scaleIn);
        const sg = srcSpec.toLinear(buffer[i + 1] * scaleIn);
        const sb = srcSpec.toLinear(buffer[i + 2] * scaleIn);
        const xyz = mulMatVec3(srcSpec.toXYZ, sr, sg, sb);
        const [dr, dg, db] = mulMatVec3(dstSpec.fromXYZ, xyz[0], xyz[1], xyz[2]);
        if (dr < -tolerance || dg < -tolerance || db < -tolerance ||
            dr > 1 + tolerance || dg > 1 + tolerance || db > 1 + tolerance) {
            mask[p] = 255;
            outOfGamutCount++;
        }
    }
    return {
        outOfGamutCount,
        totalPixels: pixelCount,
        ratio: pixelCount > 0 ? outOfGamutCount / pixelCount : 0,
        mask,
    };
}

/**
 * Converts a normalized layered document (all raster layers + hdrFloatData + iccProfileBase64)
 * to a target color space in-place or returning an updated document.
 */
function convertDocumentColorProfile(doc, targetColorSpace, options = {}) {
    if (!doc || typeof doc !== 'object') throw new Error('Document object is required');
    const fromSpace = normalizeColorSpaceName(doc.colorSpace || 'sRGB');
    const toSpace = normalizeColorSpaceName(targetColorSpace);
    const dstIcc = buildStandardIccProfile(toSpace);

    function walkLayers(layers) {
        if (!Array.isArray(layers)) return;
        for (const layer of layers) {
            if (layer.rgbaBuffer && layer.width > 0 && layer.height > 0 && COLOR_SPACES[fromSpace] && COLOR_SPACES[toSpace]) {
                layer.rgbaBuffer = Buffer.from(
                    convertRgbaBufferColorSpace(layer.rgbaBuffer, layer.width, layer.height, fromSpace, toSpace, options)
                );
                // Invalidate cached pngBuffer if pixel values changed
                if (fromSpace !== toSpace) layer.pngBuffer = null;
            }
            if (Array.isArray(layer.children)) walkLayers(layer.children);
        }
    }

    walkLayers(doc.layers);
    if (doc.hdrFloatData instanceof Float32Array && doc.width > 0 && doc.height > 0 && COLOR_SPACES[fromSpace] && COLOR_SPACES[toSpace]) {
        const samePrimaries = (a, b) => a === b ||
            ((a === 'sRGB' || a === 'Linear sRGB') && (b === 'sRGB' || b === 'Linear sRGB'));
        if (!samePrimaries(fromSpace, toSpace)) {
            // Convert linear HDR primaries via XYZ D50 without TRC clamping
            const srcSpec = COLOR_SPACES[fromSpace];
            const dstSpec = COLOR_SPACES[toSpace];
            const next = new Float32Array(doc.hdrFloatData.length);
            for (let i = 0; i < doc.hdrFloatData.length; i += 4) {
                const xyz = mulMatVec3(srcSpec.toXYZ, doc.hdrFloatData[i], doc.hdrFloatData[i + 1], doc.hdrFloatData[i + 2]);
                const rgb = mulMatVec3(dstSpec.fromXYZ, xyz[0], xyz[1], xyz[2]);
                next[i] = rgb[0];
                next[i + 1] = rgb[1];
                next[i + 2] = rgb[2];
                next[i + 3] = doc.hdrFloatData[i + 3];
            }
            doc.hdrFloatData = next;
        }
    }

    doc.colorSpace = toSpace;
    doc.iccProfileBase64 = dstIcc.toString('base64');
    return doc;
}

/**
 * Performs ICC color space conversion via ImageMagick LittleCMS (`-profile`) supporting any ICC v2/v4 profile
 * (including CMYK, Lab, and custom vendor `.icc` buffers).
 * Returns `{ rgbaBuffer, width, height, colorSpace, iccProfileBase64 }`.
 */
async function convertRgbaWithMagickLcms(rgbaBuffer, width, height, options = {}) {
    const {
        fromProfile,
        toProfile = 'sRGB',
        intent = 'Relative',
    } = options;
    if (!width || !height || width <= 0 || height <= 0) {
        throw new Error('Positive width and height are required');
    }
    const srcIcc = Buffer.isBuffer(fromProfile) || fromProfile instanceof Uint8Array
        ? Buffer.from(fromProfile)
        : buildStandardIccProfile(fromProfile || 'sRGB');
    const dstIcc = Buffer.isBuffer(toProfile) || toProfile instanceof Uint8Array
        ? Buffer.from(toProfile)
        : buildStandardIccProfile(toProfile);

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vp-lcms-'));
    const srcIccPath = path.join(tmpDir, 'src.icc');
    const dstIccPath = path.join(tmpDir, 'dst.icc');
    const rawInPath = path.join(tmpDir, 'in.rgba');
    const rawOutPath = path.join(tmpDir, 'out.rgba');
    try {
        await Promise.all([
            fs.writeFile(srcIccPath, srcIcc),
            fs.writeFile(dstIccPath, dstIcc),
            fs.writeFile(rawInPath, Buffer.from(rgbaBuffer.buffer, rgbaBuffer.byteOffset, width * height * 4)),
        ]);
        const imIntent = {
            'perceptual': 'Perceptual',
            'relative-colorimetric': 'Relative',
            'relative': 'Relative',
            'saturation': 'Saturation',
            'absolute-colorimetric': 'Absolute',
            'absolute': 'Absolute',
        }[String(intent).toLowerCase()] || 'Relative';

        await execFileAsync(
            'magick',
            [
                '-size', `${width}x${height}`,
                '-depth', '8',
                `rgba:${rawInPath}`,
                '-profile', srcIccPath,
                '-intent', imIntent,
                '-black-point-compensation',
                '-profile', dstIccPath,
                '-depth', '8',
                `rgba:${rawOutPath}`,
            ],
            { windowsHide: true, timeout: 60000 }
        );
        const outBytes = await fs.readFile(rawOutPath);
        const dstInfo = inspectIccBuffer(dstIcc);
        return {
            rgbaBuffer: outBytes,
            width,
            height,
            colorSpace: dstInfo ? dstInfo.colorSpace : normalizeColorSpaceName(String(toProfile)),
            iccProfileBase64: dstIcc.toString('base64'),
        };
    } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
    }
}

module.exports = {
    COLOR_SPACES,
    listColorProfiles,
    normalizeColorSpaceName,
    buildStandardIccProfile,
    inspectIccBuffer,
    extractIccProfile,
    inspectFileColorProfile,
    assignColorProfile,
    convertRgbaBufferColorSpace,
    detectOutOfGamut,
    convertDocumentColorProfile,
    convertRgbaWithMagickLcms,
};
