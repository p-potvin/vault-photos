'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { unzipSync } = require('fflate');

const colorProfile = require('../color-profile');
const blendModes = require('./blend-modes');
const pngCodec = require('./png-codec');
const imagemagick = require('./imagemagick');
const { readPsdDocument, writePsdDocument } = require('./psd');
const { readXcfDocument } = require('./xcf');
const { readKraDocument, lzfCompress, lzfDecompress, encodeKritaTileStream, decodeKritaTileStream } = require('./kra');
const { readOraDocument, writeOraDocument } = require('./ora');
const { readVpdocDocument, writeVpdocDocument } = require('./vpdoc');

const FORMAT_CATALOG = Object.freeze([
    {
        id: 'vpdoc',
        name: 'Vault Photos Document',
        extensions: ['.vpdoc'],
        category: 'layered',
        canImport: true,
        canExport: true,
        layeredImport: true,
        layeredExport: true,
        supportsAlpha: true,
        supports16Bit: true,
        supportsHdr: true,
        supportsIcc: true,
    },
    {
        id: 'psd',
        name: 'Adobe Photoshop Document',
        extensions: ['.psd', '.psb'],
        category: 'layered',
        canImport: true,
        canExport: true,
        layeredImport: true,
        layeredExport: true,
        supportsAlpha: true,
        supports16Bit: true,
        supportsHdr: true,
        supportsIcc: true,
    },
    {
        id: 'ora',
        name: 'OpenRaster Layered Image',
        extensions: ['.ora'],
        category: 'layered',
        canImport: true,
        canExport: true,
        layeredImport: true,
        layeredExport: true,
        supportsAlpha: true,
        supports16Bit: true,
        supportsHdr: false,
        supportsIcc: true,
    },
    {
        id: 'xcf',
        name: 'GIMP Image (Read-Only)',
        extensions: ['.xcf'],
        category: 'layered',
        canImport: true,
        canExport: false,
        layeredImport: true,
        layeredExport: false,
        supportsAlpha: true,
        supports16Bit: true,
        supportsHdr: true,
        supportsIcc: true,
    },
    {
        id: 'kra',
        name: 'Krita Document (Read-Only)',
        extensions: ['.kra'],
        category: 'layered',
        canImport: true,
        canExport: false,
        layeredImport: true,
        layeredExport: false,
        supportsAlpha: true,
        supports16Bit: true,
        supportsHdr: true,
        supportsIcc: true,
    },
    {
        id: 'png',
        name: 'Portable Network Graphics',
        extensions: ['.png'],
        category: 'raster',
        canImport: true,
        canExport: true,
        layeredImport: false,
        layeredExport: false,
        supportsAlpha: true,
        supports16Bit: true,
        supportsHdr: false,
        supportsIcc: true,
    },
    {
        id: 'jpeg',
        name: 'JPEG Image',
        extensions: ['.jpg', '.jpeg'],
        category: 'raster',
        canImport: true,
        canExport: true,
        layeredImport: false,
        layeredExport: false,
        supportsAlpha: false,
        supports16Bit: false,
        supportsHdr: false,
        supportsIcc: true,
    },
    {
        id: 'webp',
        name: 'WebP Image',
        extensions: ['.webp'],
        category: 'next-gen',
        canImport: true,
        canExport: true,
        layeredImport: false,
        layeredExport: false,
        supportsAlpha: true,
        supports16Bit: false,
        supportsHdr: false,
        supportsIcc: true,
    },
    {
        id: 'avif',
        name: 'AV1 Image File Format (AVIF)',
        extensions: ['.avif'],
        category: 'next-gen',
        canImport: true,
        canExport: true,
        layeredImport: false,
        layeredExport: false,
        supportsAlpha: true,
        supports16Bit: true,
        supportsHdr: false,
        supportsIcc: true,
    },
    {
        id: 'jxl',
        name: 'JPEG XL',
        extensions: ['.jxl'],
        category: 'next-gen',
        canImport: true,
        canExport: true,
        layeredImport: false,
        layeredExport: false,
        supportsAlpha: true,
        supports16Bit: true,
        supportsHdr: true,
        supportsIcc: true,
    },
    {
        id: 'tiff',
        name: 'TIFF Image',
        extensions: ['.tif', '.tiff'],
        category: 'raster',
        canImport: true,
        canExport: true,
        layeredImport: false,
        layeredExport: false,
        supportsAlpha: true,
        supports16Bit: true,
        supportsHdr: false,
        supportsIcc: true,
    },
    {
        id: 'exr',
        name: 'OpenEXR High Dynamic Range',
        extensions: ['.exr'],
        category: 'hdr',
        canImport: true,
        canExport: true,
        layeredImport: false,
        layeredExport: false,
        supportsAlpha: true,
        supports16Bit: true,
        supportsHdr: true,
        supportsIcc: false,
    },
    {
        id: 'hdr',
        name: 'Radiance RGBE HDR',
        extensions: ['.hdr', '.pic'],
        category: 'hdr',
        canImport: true,
        canExport: true,
        layeredImport: false,
        layeredExport: false,
        supportsAlpha: false,
        supports16Bit: false,
        supportsHdr: true,
        supportsIcc: false,
    },
    {
        id: 'pdf',
        name: 'Portable Document Format (PDF)',
        extensions: ['.pdf'],
        category: 'document',
        canImport: true,
        canExport: true,
        layeredImport: false,
        layeredExport: false,
        supportsAlpha: true,
        supports16Bit: false,
        supportsHdr: false,
        supportsIcc: true,
    },
    {
        id: 'svg',
        name: 'Scalable Vector Graphics (Read-Only)',
        extensions: ['.svg', '.svgz'],
        category: 'vector',
        canImport: true,
        canExport: false,
        layeredImport: false,
        layeredExport: false,
        supportsAlpha: true,
        supports16Bit: false,
        supportsHdr: false,
        supportsIcc: false,
    },
    {
        id: 'heic',
        name: 'HEIC / HEIF Image (Read-Only)',
        extensions: ['.heic', '.heif'],
        category: 'next-gen',
        canImport: true,
        canExport: false,
        layeredImport: false,
        layeredExport: false,
        supportsAlpha: true,
        supports16Bit: true,
        supportsHdr: false,
        supportsIcc: true,
    },
    {
        id: 'raw',
        name: 'Camera RAW (Read-Only)',
        extensions: ['.dng', '.cr2', '.cr3', '.nef', '.arw', '.orf', '.rw2', '.pef', '.raf', '.srw'],
        category: 'raw',
        canImport: true,
        canExport: false,
        layeredImport: false,
        layeredExport: false,
        supportsAlpha: false,
        supports16Bit: true,
        supportsHdr: true,
        supportsIcc: true,
    },
    {
        id: 'bmp',
        name: 'Windows Bitmap',
        extensions: ['.bmp'],
        category: 'raster',
        canImport: true,
        canExport: true,
        layeredImport: false,
        layeredExport: false,
        supportsAlpha: true,
        supports16Bit: false,
        supportsHdr: false,
        supportsIcc: false,
    },
    {
        id: 'gif',
        name: 'Graphics Interchange Format',
        extensions: ['.gif'],
        category: 'raster',
        canImport: true,
        canExport: true,
        layeredImport: false,
        layeredExport: false,
        supportsAlpha: true,
        supports16Bit: false,
        supportsHdr: false,
        supportsIcc: false,
    },
]);

const EXT_TO_FORMAT = new Map();
for (const entry of FORMAT_CATALOG) {
    for (const ext of entry.extensions) {
        EXT_TO_FORMAT.set(ext, entry);
    }
}

function listSupportedFormats() {
    return FORMAT_CATALOG.map(f => ({ ...f, extensions: [...f.extensions] }));
}

function getFormatForPath(filePathOrExt) {
    if (!filePathOrExt || typeof filePathOrExt !== 'string') return null;
    const trimmed = filePathOrExt.trim().toLowerCase();
    const ext = trimmed.startsWith('.') && !trimmed.includes('/') && !trimmed.includes('\\')
        ? trimmed
        : path.extname(trimmed).toLowerCase();
    return EXT_TO_FORMAT.get(ext) || null;
}

function buildFileDialogFilters(mode = 'import') {
    const allowed = FORMAT_CATALOG.filter(f => (mode === 'export' ? f.canExport : f.canImport));
    const allExts = allowed.flatMap(f => f.extensions.map(e => e.slice(1)));
    const layeredExts = allowed.filter(f => (mode === 'export' ? f.layeredExport : f.layeredImport))
        .flatMap(f => f.extensions.map(e => e.slice(1)));
    const filters = [
        { name: 'All Supported Images & Documents', extensions: allExts },
    ];
    if (layeredExts.length) {
        filters.push({ name: 'Layered Documents', extensions: layeredExts });
    }
    for (const fmt of allowed) {
        filters.push({
            name: fmt.name,
            extensions: fmt.extensions.map(e => e.slice(1)),
        });
    }
    return filters;
}

async function sniffFormatFromMagicBytes(filePath) {
    const fh = await fs.open(filePath, 'r');
    try {
        const head = Buffer.alloc(16);
        const { bytesRead } = await fh.read(head, 0, 16, 0);
        if (bytesRead < 4) return null;
        if (head.toString('ascii', 0, 4) === '8BPS') {
            return head.readUInt16BE(4) === 2 ? '.psb' : '.psd';
        }
        if (bytesRead >= 9 && head.toString('ascii', 0, 9) === 'gimp xcf ') {
            return '.xcf';
        }
        if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) {
            return '.png';
        }
        if (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) {
            const full = await fs.readFile(filePath);
            const entries = unzipSync(new Uint8Array(full.buffer, full.byteOffset, full.byteLength));
            if (entries['mimetype']) {
                const mime = Buffer.from(entries['mimetype']).toString('utf8').trim();
                if (mime === 'image/openraster') return '.ora';
                if (mime === 'application/x-krita') return '.kra';
                if (mime === 'application/x-vault-photos-document') return '.vpdoc';
            }
            if (entries['manifest.json']) return '.vpdoc';
            if (entries['stack.xml']) return '.ora';
            if (entries['maindoc.xml']) return '.kra';
        }
        return null;
    } finally {
        await fh.close();
    }
}

function cloneDocumentForColorConversion(doc) {
    function cloneLayers(layers) {
        if (!Array.isArray(layers)) return [];
        return layers.map((l) => ({
            ...l,
            rgbaBuffer: l.rgbaBuffer ? Buffer.from(l.rgbaBuffer) : l.rgbaBuffer,
            pngBuffer: null,
            children: Array.isArray(l.children) ? cloneLayers(l.children) : undefined,
        }));
    }
    return {
        ...doc,
        hdrFloatData: doc.hdrFloatData instanceof Float32Array ? new Float32Array(doc.hdrFloatData) : doc.hdrFloatData,
        layers: cloneLayers(doc.layers),
    };
}

/**
 * Unified document importer supporting layered formats (`.vpdoc`, `.psd`/`.psb`, `.ora`, `.xcf`, `.kra`),
 * HDR (`.exr`, `.hdr`), RAW (`.dng`, `.cr2`, `.nef`, `.arw`...), vector/document (`.svg`, `.pdf`),
 * and modern/classic rasters (`.png`, `.jpg`, `.webp`, `.avif`, `.jxl`, `.tiff`, `.heic`...).
 */
async function importDocument(filePath, options = {}) {
    if (!filePath || typeof filePath !== 'string') {
        throw new Error('importDocument requires a non-empty file path string');
    }
    const resolved = path.resolve(filePath);
    await fs.access(resolved);

    let ext = path.extname(resolved).toLowerCase();
    let fmt = EXT_TO_FORMAT.get(ext);
    if (!fmt) {
        const sniffedExt = await sniffFormatFromMagicBytes(resolved);
        if (sniffedExt) {
            ext = sniffedExt;
            fmt = EXT_TO_FORMAT.get(ext);
        }
    }
    if (!fmt || !fmt.canImport) {
        const err = new Error(`Unsupported import file format: "${ext || path.basename(resolved)}"`);
        err.code = 'UNSUPPORTED_FORMAT';
        throw err;
    }

    let doc;
    switch (fmt.id) {
        case 'vpdoc':
            doc = await readVpdocDocument(resolved, options);
            break;
        case 'psd':
            doc = await readPsdDocument(resolved, options);
            break;
        case 'xcf':
            doc = await readXcfDocument(resolved, options);
            break;
        case 'kra':
            doc = await readKraDocument(resolved, options);
            break;
        case 'ora':
            doc = await readOraDocument(resolved, options);
            break;
        default:
            doc = await imagemagick.readImageWithMagick(resolved, options);
            break;
    }

    if (options.convertToColorSpace) {
        colorProfile.convertDocumentColorProfile(doc, options.convertToColorSpace, options);
    }

    doc.sourcePath = resolved;
    doc.sourceFormat = fmt.id;
    return doc;
}

/**
 * Unified document exporter supporting layered formats (`.vpdoc`, `.psd`/`.psb`, `.ora`),
 * HDR (`.exr`, `.hdr`), 16-bit TIFF/PNG/JXL, next-gen rasters (`.avif`, `.jxl`, `.webp`),
 * classic rasters (`.png`, `.jpg`, `.bmp`, `.gif`), and `.pdf`.
 * Rejects read-only formats (`.xcf`, `.kra`, `.svg`, `.heic`, RAW) with `err.code = 'READ_ONLY_FORMAT'`.
 */
async function exportDocument(doc, outPath, options = {}) {
    if (!doc || typeof doc !== 'object' || !doc.width || !doc.height || doc.width <= 0 || doc.height <= 0) {
        throw new Error('exportDocument requires a valid document with positive width and height');
    }
    if (!outPath || typeof outPath !== 'string') {
        throw new Error('exportDocument requires a non-empty output file path');
    }

    const resolvedOut = path.resolve(outPath);
    const ext = options.format
        ? (options.format.startsWith('.') ? options.format.toLowerCase() : `.${options.format.toLowerCase()}`)
        : path.extname(resolvedOut).toLowerCase();

    const fmt = EXT_TO_FORMAT.get(ext);
    if (!fmt) {
        const err = new Error(`Unsupported export file format: "${ext || path.basename(resolvedOut)}"`);
        err.code = 'UNSUPPORTED_FORMAT';
        throw err;
    }
    if (!fmt.canExport) {
        const err = new Error(
            `Format "${fmt.name}" (${ext}) is read-only for import. Export layered projects as .vpdoc, .psd, or .ora instead.`
        );
        err.code = 'READ_ONLY_FORMAT';
        throw err;
    }

    let workingDoc = doc;
    if (options.colorSpace) {
        const targetSpace = colorProfile.normalizeColorSpaceName(options.colorSpace);
        const currentSpace = colorProfile.normalizeColorSpaceName(doc.colorSpace || 'sRGB');
        if (targetSpace !== currentSpace) {
            workingDoc = cloneDocumentForColorConversion(doc);
            if (options.assignProfileOnly) {
                colorProfile.assignColorProfile(workingDoc, targetSpace);
            } else {
                colorProfile.convertDocumentColorProfile(workingDoc, targetSpace, options);
            }
        }
    }

    switch (fmt.id) {
        case 'vpdoc':
            return writeVpdocDocument(workingDoc, resolvedOut, options);
        case 'psd':
            return writePsdDocument(workingDoc, resolvedOut, options);
        case 'ora':
            return writeOraDocument(workingDoc, resolvedOut, options);
        default:
            return imagemagick.writeImageWithMagick(workingDoc, resolvedOut, options);
    }
}

module.exports = {
    importDocument,
    exportDocument,
    listSupportedFormats,
    getFormatForPath,
    buildFileDialogFilters,
    // Format-specific readers & writers
    readPsdDocument,
    writePsdDocument,
    readXcfDocument,
    readKraDocument,
    readOraDocument,
    writeOraDocument,
    readVpdocDocument,
    writeVpdocDocument,
    readImageWithMagick: imagemagick.readImageWithMagick,
    writeImageWithMagick: imagemagick.writeImageWithMagick,
    // Compression / compositing / color utilities
    compositeDocumentToRgba: pngCodec.compositeDocumentToRgba,
    encodeRgbaToPng: pngCodec.encodeRgbaToPng,
    encodeRgba16ToPng: pngCodec.encodeRgba16ToPng,
    decodePngToRgba: pngCodec.decodePngToRgba,
    lzfCompress,
    lzfDecompress,
    encodeKritaTileStream,
    decodeKritaTileStream,
    ...blendModes,
    ...colorProfile,
};
