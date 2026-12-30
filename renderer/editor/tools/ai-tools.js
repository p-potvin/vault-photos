'use strict';

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        const Layers = require('../layers');
        const Document = require('../document');
        module.exports = factory(Layers, Document, require('../selection'), require('../clipboard'));
    } else {
        root.VaultEditor = root.VaultEditor || {};
        root.VaultEditor.AiTools = factory(
            root.VaultEditor.Layers, root.VaultEditor.Document, root.VaultEditor.Selection, root.VaultEditor.Clipboard);
    }
})(typeof window !== 'undefined' ? window : globalThis, function (Layers, Document, Selection, Clipboard) {
    const { createRasterLayer, compositeStack } = Layers;
    const { resizeMaskData, resizePixels } = Document;

    function rgbaToPngDataUrl(rgba, width, height) {
        if (typeof document === 'undefined') return null;
        const c = document.createElement('canvas');
        c.width = width;
        c.height = height;
        const ctx = c.getContext('2d');
        if (!ctx) return null;
        ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
        return c.toDataURL('image/png');
    }

    function alphaMaskToPngDataUrl(maskData, width, height) {
        const rgba = new Uint8ClampedArray(width * height * 4);
        for (let i = 0; i < maskData.length; i++) {
            const v = maskData[i];
            const p = i * 4;
            rgba[p] = v;
            rgba[p + 1] = v;
            rgba[p + 2] = v;
            rgba[p + 3] = 255;
        }
        return rgbaToPngDataUrl(rgba, width, height);
    }

    function decodeImageSrcToRgba(src) {
        return new Promise((resolve, reject) => {
            if (typeof Image === 'undefined' || typeof document === 'undefined') {
                reject(new Error('Image decoding requires browser DOM'));
                return;
            }
            const im = new Image();
            im.crossOrigin = 'anonymous';
            im.onload = () => {
                const c = document.createElement('canvas');
                c.width = im.naturalWidth || im.width;
                c.height = im.naturalHeight || im.height;
                const ctx = c.getContext('2d');
                ctx.drawImage(im, 0, 0);
                const imgData = ctx.getImageData(0, 0, c.width, c.height);
                resolve({
                    width: c.width,
                    height: c.height,
                    pixels: new Uint8ClampedArray(imgData.data),
                });
            };
            im.onerror = () => reject(new Error('Failed to decode AI output image'));
            im.src = src;
        });
    }

    /**
     * Extract a 1-channel `Uint8Array` mask from a decoded RGBA image
     * (handles grayscale mask PNGs where alpha=255 AND RGBA cutout PNGs where alpha carries the matte).
     */
    function extractMaskFromDecodedRgba(rgba, width, height) {
        const out = new Uint8Array(width * height);
        let hasVaryingAlpha = false;
        for (let i = 3; i < rgba.length; i += 4) {
            if (rgba[i] < 250) {
                hasVaryingAlpha = true;
                break;
            }
        }
        for (let i = 0, p = 0; i < width * height; i++, p += 4) {
            if (hasVaryingAlpha) {
                out[i] = rgba[p + 3];
            } else {
                out[i] = Math.round(0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2]);
            }
        }
        return out;
    }

    /** The mask, or the alpha of the picture, an operation answered with, at a given size. */
    async function maskAtSize(res, width, height) {
        const pathOf = file => (file ? (window.sanitizePath ? window.sanitizePath(file) : file) : null);
        const source = res.maskDataUrl || pathOf(res.maskPath) || res.imageDataUrl || pathOf(res.imagePath);
        if (!source) throw new Error('no mask was returned');
        const decoded = await decodeImageSrcToRgba(source);
        const mask = extractMaskFromDecodedRgba(decoded.pixels, decoded.width, decoded.height);
        return decoded.width === width && decoded.height === height ? mask : resizeMaskData(mask, decoded.width, decoded.height, width, height);
    }

    /**
     * Which pixels are loose hair: the thin strands that the outlines mark just outside the hair's solid shape. The
     * solid shape, the rest of the person and the plain background between the strands are never part of it.
     */
    function flyaways(hair, person, width, height, strength) {
        const grown = (mask, by) => Selection.morphAlpha(mask, width, height, Math.abs(by), by > 0);
        const opened = (mask, radius) => grown(grown(mask, -radius), radius);
        const less = (a, b) => a.map((v, i) => (v * (255 - b[i])) / 255);
        const reach = Math.max(3, Math.floor(Math.max(width, height) * (0.012 + 0.028 * strength)));
        const thin = Math.max(1, Math.floor(reach / 3));
        const solidHair = opened(hair, thin), solidPerson = opened(person, thin);
        // The person's outline also holds fingers and glasses: there, only what is thinner still counts as a strand
        const thinner = opened(person, Math.max(1, Math.floor(thin / 3)));
        const near = grown(solidHair, reach);
        // Faint strands count in full, the grain of a soft edge not at all; nor does a round edge, which leaves a pixel or so
        const strands = hair.map((v, i) => {
            const strand = Math.max(0, v - solidHair[i], person[i] - thinner[i]);
            return Math.min(255, Math.max(0, ((strand - 24) * 255) / 72));
        });
        const marked = less(less(strands, grown(solidHair, 2)), grown(solidPerson, 2)).map((v, i) => Math.min(v, near[i]));
        if (!marked.some(Boolean)) return marked;
        const covered = less(less(grown(marked, 2), solidHair), grown(solidPerson, 1));
        return Uint8Array.from(Selection.blurAlpha1D(covered, width, height, 1.2));
    }

    /**
     * The jobs read a picture, wait for the service, then change a document. The document can change meanwhile, so
     * the change goes through `opts.commit()`, which returns the document to write to or throws.
     */
    const commitTo = (doc, opts) => (opts.commit ? opts.commit() : doc);

    class AiToolsController {
        constructor(api = null) {
            this.api = api || (typeof window !== 'undefined' ? window.electronAPI : null);
            this.activeJobId = null;
            this.lastEngine = null; // 'vision', 'upscale', or 'local' when the services were offline
            this.detectedObjects = [];
            this.samSessionId = null;
            this.models = {};
            this.status = { vision: false, upscale: false, conductor: false };
        }

        async refreshStatus() {
            if (!this.api?.aiStatus) return this.status;
            try {
                this.status = await this.api.aiStatus();
                if (this.api.aiModels) {
                    const catalog = await this.api.aiModels();
                    if (catalog && typeof catalog === 'object') this.models = catalog;
                }
            } catch (_) {
                // Keep offline status quietly
            }
            return this.status;
        }

        async cancelActiveJob() {
            if (this.activeJobId && this.api?.aiCancel) return this.api.aiCancel(this.activeJobId);
            return { ok: false };
        }

        async unloadModels() {
            if (!this.api?.aiUnload) return { unloaded: false };
            return this.api.aiUnload();
        }

        async _invokeOp(op, inputs, onProgress = null) {
            if (!this.api?.aiRun) throw new Error('AI bridge is not available');
            let unsub = null;
            if (onProgress && this.api.onAiProgress) {
                unsub = this.api.onAiProgress(evt => onProgress(evt));
            }
            try {
                this.activeJobId = `vp-${crypto.randomUUID()}`;
                const res = await this.api.aiRun({ op, inputs: { ...inputs, jobId: this.activeJobId } });
                if (!res || res.error) {
                    throw Object.assign(new Error(res?.error || `${op} failed`), { cancelled: !!res?.cancelled });
                }
                this.lastEngine = res.engine || null;
                return res;
            } finally {
                this.activeJobId = null;
                if (typeof unsub === 'function') unsub();
            }
        }

        /** The picture as the service gets it, no larger than `maxSide`; keep it to ask about the same picture again. */
        prepareImage(pixels, width, height, maxSide = 2048) {
            const scale = Math.min(1, maxSide / Math.max(width, height));
            if (scale === 1) return { scale, dataUrl: rgbaToPngDataUrl(pixels, width, height) };
            const source = document.createElement('canvas');
            source.width = width;
            source.height = height;
            source.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0);
            const small = document.createElement('canvas');
            small.width = Math.max(1, Math.round(width * scale));
            small.height = Math.max(1, Math.round(height * scale));
            const context = small.getContext('2d');
            context.imageSmoothingQuality = 'high';
            context.drawImage(source, 0, 0, small.width, small.height);
            return { scale, dataUrl: small.toDataURL('image/png') };
        }

        /** Hair and fur: `trimap` is 255 inside, 0 outside and 128 where the service should look for the edge. */
        async refineMatte(pixels, trimap, width, height) {
            const grey = new Uint8ClampedArray(width * height * 4);
            for (let i = 0; i < trimap.length; i++) {
                grey[i * 4] = grey[i * 4 + 1] = grey[i * 4 + 2] = trimap[i];
                grey[i * 4 + 3] = 255;
            }
            const res = await this._invokeOp('matte.refine', {
                imageDataUrl: this.prepareImage(pixels, width, height).dataUrl,
                trimapDataUrl: this.prepareImage(grey, width, height).dataUrl,
            });
            if (!res.maskDataUrl) throw new Error('No mask returned');
            const decoded = await decodeImageSrcToRgba(res.maskDataUrl);
            return resizeMaskData(extractMaskFromDecodedRgba(decoded.pixels, decoded.width, decoded.height),
                decoded.width, decoded.height, width, height);
        }

        /**
         * Run SAM 3 / SAM 2.1 point, box, or text prompt segmentation; returns the mask at the document's size.
         */
        async runSamSegmentation(doc, compositePixels, opts = {}) {
            const { dataUrl: imageDataUrl, scale } = opts.image || { dataUrl: rgbaToPngDataUrl(compositePixels, doc.width, doc.height), scale: 1 };
            let op = 'segment.points';
            const inputs = { imageDataUrl, model: opts.model || 'sam3' };
            if (opts.text && String(opts.text).trim()) {
                op = 'segment.text';
                inputs.text = String(opts.text).trim();
            } else if (opts.box) {
                op = 'segment.box';
                inputs.box = opts.box.map(v => v * scale); // [x1, y1, x2, y2]
            } else {
                const points = opts.points || [];
                inputs.points = points.map(p => (Array.isArray(p) ? p.map(v => v * scale) : p));
                inputs.labels = opts.labels || (points.map(p => (p.positive === false ? 0 : 1)));
            }
            if (opts.session_id) {
                inputs.session_id = opts.session_id;
            }

            const res = await this._invokeOp(op, inputs, opts.onProgress);
            if (res.session_id || res.embedding_id) {
                this.samSessionId = res.session_id || res.embedding_id;
            }
            const maskUrl = res.maskDataUrl || (res.maskPath ? (window.sanitizePath ? window.sanitizePath(res.maskPath) : res.maskPath) : null) || res.imageDataUrl;
            if (!maskUrl) throw new Error('No segmentation mask returned');

            const decoded = await decodeImageSrcToRgba(maskUrl);
            let mask8 = extractMaskFromDecodedRgba(decoded.pixels, decoded.width, decoded.height);
            if (decoded.width !== doc.width || decoded.height !== doc.height) {
                mask8 = resizeMaskData(mask8, decoded.width, decoded.height, doc.width, doc.height);
            }
            return { mask8, score: res.score ?? 1 };
        }

        /**
         * Run YOLO object detection (`detect.objects`) and store interactive object bounding boxes.
         */
        async detectObjects(doc, compositePixels, opts = {}) {
            const { dataUrl: imageDataUrl, scale } = opts.image || { dataUrl: rgbaToPngDataUrl(compositePixels, doc.width, doc.height), scale: 1 };
            const res = await this._invokeOp('detect.objects', {
                imageDataUrl,
                conf: opts.conf ?? opts.confidence ?? 0.25,
                model: opts.model || 'yolo11m-seg',
            }, opts.onProgress);
            const found = Array.isArray(res.objects || res.detections) ? (res.objects || res.detections) : [];
            this.detectedObjects = found.map(item => ({
                ...item,
                bbox: item.bbox?.map(v => v / scale),
                polygons: item.polygons?.map(polygon => polygon.map(point => point.map(v => v / scale))),
            }));
            return this.detectedObjects;
        }

        /**
         * Remove Background (`background.remove` + optional `matte.refine`), attaching a non-destructive layer mask.
         * The service sees the active layer alone, at its place on the canvas.
         */
        async removeBackground(doc, opts = {}) {
            const { width, height } = doc;
            const source = doc.getActiveLayer();
            if (!source?.pixels) throw new Error('Choose a layer with pixels first');
            const alone = compositeStack(
                [{ ...source, mask: null, opacity: 1, blendMode: 'normal', clipToBelow: false, visible: true }], width, height);
            const imageDataUrl = rgbaToPngDataUrl(alone, width, height);
            const res = await this._invokeOp('background.remove', {
                imageDataUrl,
                model: opts.model || 'birefnet-lite',
                refine_matte: !!(opts.refine_matte ?? opts.refineMatte),
            }, opts.onProgress);

            const mask8 = await maskAtSize(res, width, height);
            const target = commitTo(doc, opts).findLayer(source.id);
            if (!target) throw new Error('the layer is gone');
            return new Selection.SelectionMask(width, height, mask8).toLayerMask(target);
        }

        /**
         * AI Upscale (2x / 4x) via Spandrel service or legacy Real-ESRGAN fallback.
         */
        async upscaleDocument(doc, compositePixels, opts = {}) {
            const imageDataUrl = rgbaToPngDataUrl(compositePixels, doc.width, doc.height);
            const res = await this._invokeOp('upscale.image', {
                imageDataUrl,
                sourcePath: opts.sourcePath || doc.sourcePath || null,
                outscale: opts.outscale ?? opts.scale ?? 4,
                tile_size: opts.tile_size ?? opts.tile,
                model: opts.model || '',
            }, opts.onProgress);

            const imgSrc = res.imageDataUrl || (res.imagePath ? (window.sanitizePath ? window.sanitizePath(res.imagePath) : res.imagePath) : null);
            if (!imgSrc) throw new Error('Upscale returned no image');
            const decoded = await decodeImageSrcToRgba(imgSrc);
            const target = commitTo(doc, opts);
            target.resizeSaved(decoded.width, decoded.height);
            target.width = decoded.width;
            target.height = decoded.height;
            const layer = createRasterLayer({
                name: `Upscaled (${decoded.width}×${decoded.height})`,
                width: decoded.width,
                height: decoded.height,
                pixels: decoded.pixels,
            });
            target.layers = [layer];
            target.activeLayerId = layer.id;
            return layer;
        }

        /** The picture an operation answered with, at the document's size. */
        async _resultPixels(res, doc, label) {
            const imgSrc = res.imageDataUrl || (res.imagePath ? (window.sanitizePath ? window.sanitizePath(res.imagePath) : res.imagePath) : null);
            if (!imgSrc) throw new Error(`${label} returned no image`);
            const decoded = await decodeImageSrcToRgba(imgSrc);
            return (decoded.width === doc.width && decoded.height === doc.height)
                ? decoded.pixels
                : resizePixels(decoded.pixels, decoded.width, decoded.height, doc.width, doc.height, 'lanczos');
        }

        /**
         * Run an operation on the whole picture and put its answer on a layer of its own, on top because the picture
         * already holds every layer. `opts.area` is a selection: only what it holds of the answer is shown.
         */
        async enhanceToLayer(doc, compositePixels, op, label, inputs = {}, opts = {}) {
            const { dataUrl: imageDataUrl } = this.prepareImage(compositePixels, doc.width, doc.height, opts.maxSide ?? Infinity);
            const res = await this._invokeOp(op, { imageDataUrl, ...inputs }, opts.onProgress);
            const layer = createRasterLayer({
                name: label, width: doc.width, height: doc.height, pixels: await this._resultPixels(res, doc, label),
            });
            if (opts.area?.hasSelection()) opts.area.toLayerMask(layer);
            commitTo(doc, opts).addLayer(layer, false);
            return layer;
        }

        /** Change the picture as told in words. The model works on about a megapixel, so more is not sent. */
        editWithWords(doc, compositePixels, words, opts = {}) {
            const name = words.length > 30 ? `${words.slice(0, 29)}…` : words;
            return this.enhanceToLayer(doc, compositePixels, 'image.edit', name, { prompt: words }, { maxSide: 2048, ...opts });
        }

        /**
         * AI Inpaint / Object Eraser (`inpaint.remove`) using active `selection` mask.
         */
        async inpaintSelection(doc, compositePixels, selection, opts = {}) {
            if (!selection || !selection.hasSelection()) {
                throw new Error('Select an area or paint over an object to remove first');
            }
            const res = await this._invokeOp('inpaint.remove', {
                imageDataUrl: rgbaToPngDataUrl(compositePixels, doc.width, doc.height),
                maskDataUrl: alphaMaskToPngDataUrl(selection.data, selection.width, selection.height),
                model: opts.model || 'lama',
            }, opts.onProgress);
            const pixels = await this._resultPixels(res, doc, 'Inpaint');

            // Keep only the repaired area (the service works a few pixels past the mask), so the layers below stay in use
            const area = selection.clone();
            area.expand(12);
            area.feather(2);
            const layer = Clipboard.layerFromClip(Clipboard.copyFromPixels(pixels, doc.width, doc.height, area), { name: opts.name || 'Inpainted' });
            commitTo(doc, opts).addLayer(layer, false);
            return layer;
        }

        /** Find the loose strands around the hair and paint the background back over them. */
        async fixHair(doc, compositePixels, { strength = 0.5, area = null, ...opts } = {}) {
            const { width, height } = doc;
            const image = this.prepareImage(compositePixels, width, height);
            const { mask8: hair } = await this.runSamSegmentation(doc, compositePixels, { image, text: 'hair' });
            if (!hair.some(v => v >= 128)) throw new Error('no hair was found');
            const res = await this._invokeOp('background.remove', { imageDataUrl: image.dataUrl, model: 'birefnet-lite', refine_matte: true });
            const strands = flyaways(hair, await maskAtSize(res, width, height), width, height, strength);
            if (area?.hasSelection()) strands.forEach((v, i) => { strands[i] = Math.min(v, area.data[i]); });
            if (!strands.some(v => v >= 128)) throw new Error('no loose hair was found');
            return this.inpaintSelection(doc, compositePixels, new Selection.SelectionMask(width, height, strands), { ...opts, name: 'Hair fix' });
        }

        /**
         * AI Depth Estimation (`depth.estimate`) -> binds depth map to Lens Bokeh blur!
         */
        async estimateDepthForBokeh(doc, compositePixels, opts = {}) {
            const imageDataUrl = rgbaToPngDataUrl(compositePixels, doc.width, doc.height);
            const res = await this._invokeOp('depth.estimate', {
                imageDataUrl,
                model: opts.model || 'depth-anything-v2-small',
            }, opts.onProgress);

            const depthSrc = res.depthDataUrl || res.maskDataUrl || res.imageDataUrl
                || (res.depthPath ? (window.sanitizePath ? window.sanitizePath(res.depthPath) : res.depthPath) : null)
                || (res.imagePath ? (window.sanitizePath ? window.sanitizePath(res.imagePath) : res.imagePath) : null);
            if (!depthSrc) throw new Error('Depth estimation returned no depth map');

            const decoded = await decodeImageSrcToRgba(depthSrc);
            let depth8 = extractMaskFromDecodedRgba(decoded.pixels, decoded.width, decoded.height);
            if (decoded.width !== doc.width || decoded.height !== doc.height) {
                depth8 = resizeMaskData(depth8, decoded.width, decoded.height, doc.width, doc.height);
            }
            const adjustments = commitTo(doc, opts).liveAdjustments;
            adjustments.depthMap = depth8;
            adjustments.blurMode = 'bokeh';
            adjustments.blurFocus = opts.focusDepth ?? 0.7;
            if ((adjustments.blur || 0) < 2) adjustments.blur = opts.blur ?? 6;
            return depth8;
        }
    }

    return {
        rgbaToPngDataUrl,
        alphaMaskToPngDataUrl,
        decodeImageSrcToRgba,
        extractMaskFromDecodedRgba,
        flyaways,
        AiToolsController,
    };
});
