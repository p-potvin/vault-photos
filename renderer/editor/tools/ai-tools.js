'use strict';

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        const Layers = require('../layers');
        const Document = require('../document');
        module.exports = factory(Layers, Document);
    } else {
        root.VaultEditor = root.VaultEditor || {};
        root.VaultEditor.AiTools = factory(root.VaultEditor.Layers, root.VaultEditor.Document);
    }
})(typeof window !== 'undefined' ? window : globalThis, function (Layers, Document) {
    const { createRasterLayer, createLayerMask } = Layers;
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

    class AiToolsController {
        constructor(api = null) {
            this.api = api || (typeof window !== 'undefined' ? window.electronAPI : null);
            this.activeJobId = null;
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
            if (this.activeJobId && this.api?.aiCancel) {
                const id = this.activeJobId;
                this.activeJobId = null;
                return this.api.aiCancel(id);
            }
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
                const res = await this.api.aiRun({ op, inputs });
                if (!res || res.error) {
                    throw new Error(res?.error || `${op} failed`);
                }
                return res;
            } finally {
                this.activeJobId = null;
                if (typeof unsub === 'function') unsub();
            }
        }

        /**
         * Run SAM 3 / SAM 2.1 point, box, or text prompt segmentation and apply to `selection`.
         */
        async runSamSegmentation(doc, compositePixels, selection, opts = {}) {
            const imageDataUrl = rgbaToPngDataUrl(compositePixels, doc.width, doc.height);
            let op = 'segment.points';
            const inputs = { imageDataUrl, model: opts.model || 'sam3' };
            if (opts.text && String(opts.text).trim()) {
                op = 'segment.text';
                inputs.text = String(opts.text).trim();
            } else if (opts.box) {
                op = 'segment.box';
                inputs.box = opts.box; // [x1, y1, x2, y2]
            } else {
                inputs.points = opts.points || [];
                inputs.labels = opts.labels || (inputs.points.map(p => (p.positive === false ? 0 : 1)));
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
            selection.applyIncoming(mask8, opts.booleanMode || 'replace');
            return { mask8, score: res.score ?? 1 };
        }

        /**
         * Run YOLO object detection (`detect.objects`) and store interactive object bounding boxes.
         */
        async detectObjects(doc, compositePixels, opts = {}) {
            const imageDataUrl = rgbaToPngDataUrl(compositePixels, doc.width, doc.height);
            const res = await this._invokeOp('detect.objects', {
                imageDataUrl,
                conf: opts.conf ?? opts.confidence ?? 0.25,
                model: opts.model || 'yolo11m-seg',
            }, opts.onProgress);
            this.detectedObjects = Array.isArray(res.objects || res.detections) ? (res.objects || res.detections) : [];
            return this.detectedObjects;
        }

        /**
         * Remove Background (`background.remove` + optional `matte.refine`), attaching a non-destructive layer mask!
         */
        async removeBackground(doc, compositePixels, opts = {}) {
            const imageDataUrl = rgbaToPngDataUrl(compositePixels, doc.width, doc.height);
            const res = await this._invokeOp('background.remove', {
                imageDataUrl,
                model: opts.model || 'birefnet-lite',
                refine_matte: !!(opts.refine_matte ?? opts.refineMatte),
            }, opts.onProgress);

            const maskSrc = res.maskDataUrl || (res.maskPath ? (window.sanitizePath ? window.sanitizePath(res.maskPath) : res.maskPath) : null)
                || res.imageDataUrl || (res.imagePath ? (window.sanitizePath ? window.sanitizePath(res.imagePath) : res.imagePath) : null);
            if (!maskSrc) throw new Error('Background removal returned no mask');

            const decoded = await decodeImageSrcToRgba(maskSrc);
            let mask8 = extractMaskFromDecodedRgba(decoded.pixels, decoded.width, decoded.height);
            const target = doc.getActiveLayer();
            if (!target) return null;

            const lw = target.width || doc.width;
            const lh = target.height || doc.height;
            if (decoded.width !== lw || decoded.height !== lh) {
                mask8 = resizeMaskData(mask8, decoded.width, decoded.height, lw, lh);
            }
            const layerMask = createLayerMask(lw, lh, 255);
            layerMask.data.set(mask8);
            target.mask = layerMask;
            return layerMask;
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
            doc.width = decoded.width;
            doc.height = decoded.height;
            const layer = createRasterLayer({
                name: `Upscaled (${decoded.width}×${decoded.height})`,
                width: decoded.width,
                height: decoded.height,
                pixels: decoded.pixels,
            });
            doc.layers = [layer];
            doc.activeLayerId = layer.id;
            return layer;
        }

        /**
         * 1x Detail Enhancement, AI Denoise, or Face Restore onto a non-destructive layer.
         */
        async enhanceToLayer(doc, compositePixels, op, label, opts = {}) {
            const imageDataUrl = rgbaToPngDataUrl(compositePixels, doc.width, doc.height);
            const res = await this._invokeOp(op, {
                imageDataUrl,
                sourcePath: opts.sourcePath || doc.sourcePath || null,
                strength: opts.strength ?? 1,
                fidelity: opts.fidelity ?? 0.7,
                model: opts.model || '',
            }, opts.onProgress);

            const imgSrc = res.imageDataUrl || (res.imagePath ? (window.sanitizePath ? window.sanitizePath(res.imagePath) : res.imagePath) : null);
            if (!imgSrc) throw new Error(`${label} returned no image`);
            const decoded = await decodeImageSrcToRgba(imgSrc);
            const pixels = (decoded.width === doc.width && decoded.height === doc.height)
                ? decoded.pixels
                : resizePixels(decoded.pixels, decoded.width, decoded.height, doc.width, doc.height, 'lanczos');

            const layer = createRasterLayer({
                name: label,
                width: doc.width,
                height: doc.height,
                opacity: opts.opacity ?? 1,
                pixels,
            });
            doc.addLayer(layer);
            return layer;
        }

        /**
         * AI Inpaint / Object Eraser (`inpaint.remove`) using active `selection` mask.
         */
        async inpaintSelection(doc, compositePixels, selection, opts = {}) {
            if (!selection || !selection.hasSelection()) {
                throw new Error('Select an area or paint over an object to remove first');
            }
            const imageDataUrl = rgbaToPngDataUrl(compositePixels, doc.width, doc.height);
            const maskDataUrl = alphaMaskToPngDataUrl(selection.data, selection.width, selection.height);
            const res = await this._invokeOp('inpaint.remove', {
                imageDataUrl,
                maskDataUrl,
                model: opts.model || 'lama',
            }, opts.onProgress);

            const imgSrc = res.imageDataUrl || (res.imagePath ? (window.sanitizePath ? window.sanitizePath(res.imagePath) : res.imagePath) : null);
            if (!imgSrc) throw new Error('Inpaint returned no image');
            const decoded = await decodeImageSrcToRgba(imgSrc);
            const pixels = (decoded.width === doc.width && decoded.height === doc.height)
                ? decoded.pixels
                : resizePixels(decoded.pixels, decoded.width, decoded.height, doc.width, doc.height, 'lanczos');

            const layer = createRasterLayer({
                name: 'Inpainted',
                width: doc.width,
                height: doc.height,
                pixels,
            });
            doc.addLayer(layer);
            selection.clear();
            return layer;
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
            doc.liveAdjustments.depthMap = depth8;
            doc.liveAdjustments.blurMode = 'bokeh';
            doc.liveAdjustments.blurFocus = opts.focusDepth ?? 0.7;
            if ((doc.liveAdjustments.blur || 0) < 2) {
                doc.liveAdjustments.blur = opts.blur ?? 6;
            }
            return depth8;
        }
    }

    return {
        rgbaToPngDataUrl,
        alphaMaskToPngDataUrl,
        decodeImageSrcToRgba,
        extractMaskFromDecodedRgba,
        AiToolsController,
    };
});
