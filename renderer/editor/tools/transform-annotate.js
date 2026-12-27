'use strict';

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        const ColorEngine = require('../color-engine');
        const Layers = require('../layers');
        const ShadersWarpStylize = require('../shaders/warp-stylize');
        module.exports = factory(ColorEngine, Layers, ShadersWarpStylize);
    } else {
        root.VaultEditor = root.VaultEditor || {};
        root.VaultEditor.TransformAnnotate = factory(
            root.VaultEditor.ColorEngine,
            root.VaultEditor.Layers,
            root.VaultEditor.ShadersWarpStylize
        );
    }
})(typeof window !== 'undefined' ? window : globalThis, function (ColorEngine, Layers, ShadersWarpStylize) {
    const { clamp, clamp01, rgbToHex, rgbToHsl, rgbToLab } = ColorEngine;
    const {
        createTextLayer,
        createShapeLayer,
        rasterizeTextLayerInPlace,
        rasterizeShapeLayerInPlace,
        rasterizeLayer,
    } = Layers;
    const { sampleBilinear } = ShadersWarpStylize;

    const CROP_ASPECT_PRESETS = [
        { id: 'free', label: 'Free', ratio: null },
        { id: 'original', label: 'Original', ratio: 'original' },
        { id: '1:1', label: '1:1 Square', ratio: 1 },
        { id: '4:3', label: '4:3', ratio: 4 / 3 },
        { id: '3:2', label: '3:2', ratio: 3 / 2 },
        { id: '16:9', label: '16:9', ratio: 16 / 9 },
        { id: '9:16', label: '9:16', ratio: 9 / 16 },
    ];

    /**
     * Compute a constrained crop rectangle inside `[0..maxW] x [0..maxH]`.
     */
    function constrainCropRect(x0, y0, x1, y1, aspect = 'free', maxW = 1, maxH = 1, origRatio = 1) {
        let left = clamp(Math.min(x0, x1), 0, maxW);
        let top = clamp(Math.min(y0, y1), 0, maxH);
        let w = clamp(Math.abs(x1 - x0), 1, maxW - left);
        let h = clamp(Math.abs(y1 - y0), 1, maxH - top);

        let targetRatio = null;
        if (aspect === 'original') targetRatio = origRatio > 0 ? origRatio : maxW / Math.max(1, maxH);
        else if (typeof aspect === 'number' && aspect > 0) targetRatio = aspect;
        else {
            const found = CROP_ASPECT_PRESETS.find(p => p.id === aspect);
            if (found && typeof found.ratio === 'number') targetRatio = found.ratio;
        }

        if (targetRatio) {
            if (w / h > targetRatio) {
                w = h * targetRatio;
            } else {
                h = w / targetRatio;
            }
            if (left + w > maxW) {
                w = maxW - left;
                h = w / targetRatio;
            }
            if (top + h > maxH) {
                h = maxH - top;
                w = h * targetRatio;
            }
        }

        return {
            x: Math.round(left),
            y: Math.round(top),
            width: Math.max(1, Math.round(w)),
            height: Math.max(1, Math.round(h)),
        };
    }

    /**
     * Rotate an RGBA buffer by arbitrary straighten angle (`-45..+45` deg) with bilinear sampling
     * and optional inscribed zoom so tilted borders don't leave empty corners.
     */
    function straightenPixels(pixels, w, h, angleDeg, autoZoom = true) {
        if (Math.abs(angleDeg) < 1e-4) return new Uint8ClampedArray(pixels);
        const rad = (-angleDeg * Math.PI) / 180;
        const cosA = Math.cos(rad);
        const sinA = Math.sin(rad);

        let scale = 1;
        if (autoZoom) {
            const absSin = Math.abs(Math.sin((angleDeg * Math.PI) / 180));
            const absCos = Math.abs(Math.cos((angleDeg * Math.PI) / 180));
            const aspect = w >= h ? w / Math.max(1, h) : h / Math.max(1, w);
            scale = 1 / Math.max(0.25, absCos + absSin * aspect);
            // Note: inscribed rectangle zoom factor >= 1 => inverse sampling divides by zoomFactor
            scale = absCos + absSin * Math.min(aspect, 1.5);
        }

        const cx = (w - 1) * 0.5;
        const cy = (h - 1) * 0.5;
        const out = new Uint8ClampedArray(w * h * 4);

        for (let y = 0; y < h; y++) {
            const dy = (y - cy) / scale;
            for (let x = 0; x < w; x++) {
                const dx = (x - cx) / scale;
                const sx = cx + dx * cosA - dy * sinA;
                const sy = cy + dx * sinA + dy * cosA;
                const idx = (y * w + x) * 4;
                if (sx < 0 || sy < 0 || sx > w - 1 || sy > h - 1) {
                    out[idx + 3] = 0;
                    continue;
                }
                const s = sampleBilinear(pixels, w, h, sx, sy);
                out[idx] = Math.round(s[0]);
                out[idx + 1] = Math.round(s[1]);
                out[idx + 2] = Math.round(s[2]);
                out[idx + 3] = Math.round(s[3]);
            }
        }
        return out;
    }

    /**
     * Straighten (`-45°..+45°`) and/or Crop an `EditorDocument`.
     */
    function straightenAndCropDocument(doc, angleDeg = 0, cropRect = null, autoZoom = true) {
        if (!doc) return doc;
        if (Math.abs(angleDeg) > 0.01) {
            for (let i = 0; i < doc.layers.length; i++) {
                let layer = doc.layers[i];
                if (layer.type === 'text' || layer.type === 'shape') {
                    layer = rasterizeLayer(layer);
                    doc.layers[i] = layer;
                }
                if (layer.pixels) {
                    layer.pixels = straightenPixels(layer.pixels, layer.width, layer.height, angleDeg, autoZoom);
                }
            }
        }
        if (cropRect && cropRect.width >= 1 && cropRect.height >= 1) {
            doc.crop(cropRect.x, cropRect.y, cropRect.width, cropRect.height);
        }
        return doc;
    }

    /**
     * Draw Crop dark mask, border handles, and Rule-of-Thirds / Golden Ratio / Grid overlay.
     */
    function drawCropOverlay(ctx, canvasW, canvasH, rect, gridType = 'thirds', zoom = 1) {
        if (!ctx || !rect) return;
        const { x, y, width: w, height: h } = rect;
        const invZoom = 1 / Math.max(0.05, zoom);

        ctx.save();
        ctx.fillStyle = 'rgba(17, 19, 24, 0.48)';
        // Shade 4 outer bands around crop rect without erasing existing canvas pixels
        ctx.fillRect(0, 0, canvasW, y);
        ctx.fillRect(0, y + h, canvasW, Math.max(0, canvasH - (y + h)));
        ctx.fillRect(0, y, x, h);
        ctx.fillRect(x + w, y, Math.max(0, canvasW - (x + w)), h);

        // Outer frame
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = Math.max(1, 1.5 * invZoom);
        ctx.strokeRect(x, y, w, h);

        // Composition lines
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
        ctx.lineWidth = Math.max(0.75, invZoom);
        const ratios = gridType === 'golden'
            ? [0.382, 0.618]
            : gridType === 'grid'
                ? [0.2, 0.4, 0.6, 0.8]
                : [1 / 3, 2 / 3];

        ctx.beginPath();
        for (const r of ratios) {
            ctx.moveTo(x + w * r, y);
            ctx.lineTo(x + w * r, y + h);
            ctx.moveTo(x, y + h * r);
            ctx.lineTo(x + w, y + h * r);
        }
        ctx.stroke();

        // Corner L-brackets
        const cornerLen = Math.min(16 * invZoom, w * 0.25, h * 0.25);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = Math.max(2, 2.5 * invZoom);
        ctx.beginPath();
        // NW
        ctx.moveTo(x, y + cornerLen); ctx.lineTo(x, y); ctx.lineTo(x + cornerLen, y);
        // NE
        ctx.moveTo(x + w - cornerLen, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + cornerLen);
        // SE
        ctx.moveTo(x + w, y + h - cornerLen); ctx.lineTo(x + w, y + h); ctx.lineTo(x + w - cornerLen, y + h);
        // SW
        ctx.moveTo(x + cornerLen, y + h); ctx.lineTo(x, y + h); ctx.lineTo(x, y + h - cornerLen);
        ctx.stroke();
        ctx.restore();
    }

    // ── Move & Free Transform ───────────────────────────────────────────────
    function translateLayer(layer, dx, dy, snapOpts = null) {
        if (!layer || layer.locked || layer.type === 'adjustment') return layer;
        let nx = Math.round((layer.x || 0) + dx);
        let ny = Math.round((layer.y || 0) + dy);

        if (snapOpts) {
            const thresh = snapOpts.threshold ?? 6;
            if (snapOpts.snapToGrid && snapOpts.gridSize > 1) {
                const gx = Math.round(nx / snapOpts.gridSize) * snapOpts.gridSize;
                const gy = Math.round(ny / snapOpts.gridSize) * snapOpts.gridSize;
                if (Math.abs(nx - gx) <= thresh) nx = gx;
                if (Math.abs(ny - gy) <= thresh) ny = gy;
            }
            if (snapOpts.snapToGuides && Array.isArray(snapOpts.guides)) {
                for (const g of snapOpts.guides) {
                    if (g.axis === 'x' && Math.abs(nx - g.pos) <= thresh) nx = g.pos;
                    if (g.axis === 'y' && Math.abs(ny - g.pos) <= thresh) ny = g.pos;
                }
            }
        }
        layer.x = nx;
        layer.y = ny;
        return layer;
    }

    /**
     * Apply affine Free Transform (scaleX, scaleY, angleDeg, skewX, skewY) to a layer's pixels.
     */
    function freeTransformLayer(layer, opts = {}) {
        if (!layer || layer.locked) return layer;
        if (layer.type === 'text' || layer.type === 'shape') {
            const ras = rasterizeLayer(layer);
            Object.assign(layer, ras);
        }
        if (!layer.pixels) return layer;

        const sx = Math.abs(Number(opts.scaleX ?? 1)) < 0.02 ? 0.02 : Number(opts.scaleX ?? 1);
        const sy = Math.abs(Number(opts.scaleY ?? 1)) < 0.02 ? 0.02 : Number(opts.scaleY ?? 1);
        const angleRad = ((Number(opts.angleDeg ?? 0)) * Math.PI) / 180;
        const skewX = Math.tan(((Number(opts.skewX ?? 0)) * Math.PI) / 180);
        const skewY = Math.tan(((Number(opts.skewY ?? 0)) * Math.PI) / 180);

        const cosA = Math.cos(angleRad);
        const sinA = Math.sin(angleRad);

        // Forward matrix M = R * Skew * Scale
        const m00 = (cosA - sinA * skewY) * sx;
        const m01 = (cosA * skewX - sinA) * sy;
        const m10 = (sinA + cosA * skewY) * sx;
        const m11 = (sinA * skewX + cosA) * sy;

        const det = m00 * m11 - m01 * m10;
        if (Math.abs(det) < 1e-6) return layer;
        const inv00 = m11 / det;
        const inv01 = -m01 / det;
        const inv10 = -m10 / det;
        const inv11 = m00 / det;

        const sw = layer.width, sh = layer.height;
        const hw = sw * 0.5, hh = sh * 0.5;
        const corners = [
            [-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh],
        ].map(([x, y]) => [m00 * x + m01 * y, m10 * x + m11 * y]);

        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const [cx, cy] of corners) {
            if (cx < minX) minX = cx;
            if (cx > maxX) maxX = cx;
            if (cy < minY) minY = cy;
            if (cy > maxY) maxY = cy;
        }
        const dw = Math.max(1, Math.ceil(maxX - minX));
        const dh = Math.max(1, Math.ceil(maxY - minY));
        const out = new Uint8ClampedArray(dw * dh * 4);

        const dcx = (dw - 1) * 0.5;
        const dcy = (dh - 1) * 0.5;
        const scx = (sw - 1) * 0.5;
        const scy = (sh - 1) * 0.5;

        for (let dy = 0; dy < dh; dy++) {
            const vy = dy - dcy;
            for (let dx = 0; dx < dw; dx++) {
                const vx = dx - dcx;
                const srcX = scx + inv00 * vx + inv01 * vy;
                const srcY = scy + inv10 * vx + inv11 * vy;
                if (srcX < 0 || srcY < 0 || srcX > sw - 1 || srcY > sh - 1) continue;
                const s = sampleBilinear(layer.pixels, sw, sh, srcX, srcY);
                const idx = (dy * dw + dx) * 4;
                out[idx] = Math.round(s[0]);
                out[idx + 1] = Math.round(s[1]);
                out[idx + 2] = Math.round(s[2]);
                out[idx + 3] = Math.round(s[3]);
            }
        }

        const centerDocX = (layer.x || 0) + sw * 0.5;
        const centerDocY = (layer.y || 0) + sh * 0.5;
        layer.pixels = out;
        layer.width = dw;
        layer.height = dh;
        layer.x = Math.round(centerDocX - dw * 0.5);
        layer.y = Math.round(centerDocY - dh * 0.5);
        if (layer.mask) {
            // Reset or resize mask to match new bounds
            const nextMask = new Uint8Array(dw * dh);
            nextMask.fill(255);
            layer.mask.data = nextMask;
            layer.mask.width = dw;
            layer.mask.height = dh;
        }
        return layer;
    }

    function getTransformHandles(layer, zoom = 1) {
        if (!layer || !layer.width || !layer.height) return [];
        const x = layer.x || 0;
        const y = layer.y || 0;
        const w = layer.width;
        const h = layer.height;
        const rotOffset = 22 / Math.max(0.05, zoom);
        return [
            { id: 'nw', x, y },
            { id: 'n', x: x + w * 0.5, y },
            { id: 'ne', x: x + w, y },
            { id: 'e', x: x + w, y: y + h * 0.5 },
            { id: 'se', x: x + w, y: y + h },
            { id: 's', x: x + w * 0.5, y: y + h },
            { id: 'sw', x, y: y + h },
            { id: 'w', x, y: y + h * 0.5 },
            { id: 'rotate', x: x + w * 0.5, y: y - rotOffset },
        ];
    }

    function hitTestTransformHandle(layer, docX, docY, zoom = 1) {
        if (!layer) return null;
        const radius = 8 / Math.max(0.05, zoom);
        for (const h of getTransformHandles(layer, zoom)) {
            if (Math.hypot(docX - h.x, docY - h.y) <= radius) return h.id;
        }
        const lx = layer.x || 0, ly = layer.y || 0;
        if (docX >= lx && docY >= ly && docX <= lx + layer.width && docY <= ly + layer.height) {
            return 'inside';
        }
        return null;
    }

    function drawTransformHandles(ctx, layer, zoom = 1) {
        if (!ctx || !layer || layer.type === 'adjustment' || layer.type === 'group') return;
        const invZoom = 1 / Math.max(0.05, zoom);
        const x = layer.x || 0, y = layer.y || 0, w = layer.width, h = layer.height;
        const handles = getTransformHandles(layer, zoom);
        const rotHandle = handles.find(item => item.id === 'rotate');

        ctx.save();
        ctx.strokeStyle = '#5b3df5';
        ctx.lineWidth = Math.max(1, 1.5 * invZoom);
        ctx.strokeRect(x, y, w, h);

        if (rotHandle) {
            ctx.beginPath();
            ctx.moveTo(x + w * 0.5, y);
            ctx.lineTo(rotHandle.x, rotHandle.y);
            ctx.stroke();
        }

        const sz = 6 * invZoom;
        for (const hd of handles) {
            ctx.fillStyle = '#ffffff';
            ctx.strokeStyle = '#5b3df5';
            ctx.lineWidth = Math.max(1, 1.5 * invZoom);
            if (hd.id === 'rotate') {
                ctx.beginPath();
                ctx.arc(hd.x, hd.y, sz * 0.65, 0, Math.PI * 2);
                ctx.fill();
                ctx.stroke();
            } else {
                ctx.fillRect(hd.x - sz * 0.5, hd.y - sz * 0.5, sz, sz);
                ctx.strokeRect(hd.x - sz * 0.5, hd.y - sz * 0.5, sz, sz);
            }
        }
        ctx.restore();
    }

    // ── Live Re-editable Text & Vector/Shape Layers ─────────────────────────
    function hitTestTextLayer(doc, docX, docY) {
        if (!doc || !Array.isArray(doc.layers)) return null;
        for (let i = doc.layers.length - 1; i >= 0; i--) {
            const l = doc.layers[i];
            if (l.visible === false || l.type !== 'text') continue;
            const lx = l.x || 0, ly = l.y || 0;
            if (docX >= lx && docY >= ly && docX <= lx + l.width && docY <= ly + l.height) {
                return l;
            }
        }
        return null;
    }

    function upsertTextLayer(doc, existingLayerId, opts = {}) {
        const text = String(opts.text ?? '').trim();
        if (!text || !doc) return null;
        const fontSize = Math.max(8, Number(opts.fontSize ?? 32));
        const lines = text.split(/\r?\n/);
        const maxChars = Math.max(1, ...lines.map(s => s.length));
        const estW = Math.max(96, Math.ceil(maxChars * fontSize * 0.72) + 32);
        const estH = Math.max(48, Math.ceil(lines.length * fontSize * 1.35) + 24);

        const existing = existingLayerId ? doc.findLayer(existingLayerId) : null;
        if (existing && existing.type === 'text') {
            existing.name = text.slice(0, 24);
            existing.width = estW;
            existing.height = estH;
            existing.textMeta = {
                ...existing.textMeta,
                text,
                fontFamily: opts.fontFamily || existing.textMeta.fontFamily,
                fontSize,
                fontWeight: opts.fontWeight || existing.textMeta.fontWeight || '700',
                fontStyle: opts.fontStyle || existing.textMeta.fontStyle || 'normal',
                color: opts.color || existing.textMeta.color,
                strokeColor: opts.strokeColor ?? existing.textMeta.strokeColor,
                strokeWidth: opts.strokeWidth ?? existing.textMeta.strokeWidth,
                align: opts.align || existing.textMeta.align || 'left',
                tx: existing.textMeta.align === 'center' ? estW * 0.5 : existing.textMeta.align === 'right' ? estW - 12 : 12,
                ty: fontSize + 8,
            };
            rasterizeTextLayerInPlace(existing);
            doc.activeLayerId = existing.id;
            return existing;
        }

        const layer = createTextLayer({
            name: text.slice(0, 24),
            x: Math.round((opts.x ?? 0) - 12),
            y: Math.round((opts.y ?? fontSize) - fontSize - 8),
            width: estW,
            height: estH,
            text,
            fontFamily: opts.fontFamily || 'sans-serif',
            fontSize,
            fontWeight: opts.fontWeight || '700',
            fontStyle: opts.fontStyle || 'normal',
            color: opts.color || '#ff3355',
            strokeColor: opts.strokeColor ?? 'rgba(0,0,0,0.65)',
            strokeWidth: opts.strokeWidth ?? Math.max(2, Math.round(fontSize / 12)),
            align: opts.align || 'left',
            tx: opts.align === 'center' ? estW * 0.5 : opts.align === 'right' ? estW - 12 : 12,
            ty: fontSize + 8,
        });
        doc.addLayer(layer);
        return layer;
    }

    function upsertShapeLayer(doc, existingLayerId, opts = {}) {
        if (!doc) return null;
        const x0 = Number(opts.x0 ?? 0), y0 = Number(opts.y0 ?? 0);
        const x1 = Number(opts.x1 ?? 64), y1 = Number(opts.y1 ?? 64);
        const pad = Math.max(24, Number(opts.strokeWidth ?? 4) * 4);
        const minX = Math.floor(Math.min(x0, x1) - pad);
        const minY = Math.floor(Math.min(y0, y1) - pad);
        const w = Math.max(32, Math.ceil(Math.abs(x1 - x0) + pad * 2));
        const h = Math.max(32, Math.ceil(Math.abs(y1 - y0) + pad * 2));

        const existing = existingLayerId ? doc.findLayer(existingLayerId) : null;
        if (existing && existing.type === 'shape') {
            existing.x = minX;
            existing.y = minY;
            existing.width = w;
            existing.height = h;
            existing.shapeMeta = {
                ...existing.shapeMeta,
                kind: opts.kind || existing.shapeMeta.kind,
                x1: x0 - minX,
                y1: y0 - minY,
                x2: x1 - minX,
                y2: y1 - minY,
                strokeColor: opts.strokeColor || existing.shapeMeta.strokeColor,
                fillColor: opts.fillColor ?? existing.shapeMeta.fillColor,
                strokeWidth: Math.max(1, Number(opts.strokeWidth ?? existing.shapeMeta.strokeWidth)),
                label: opts.label ?? existing.shapeMeta.label,
            };
            rasterizeShapeLayerInPlace(existing);
            doc.activeLayerId = existing.id;
            return existing;
        }

        const kind = opts.kind || 'arrow';
        const layer = createShapeLayer({
            name: kind[0].toUpperCase() + kind.slice(1),
            x: minX,
            y: minY,
            width: w,
            height: h,
            kind,
            x1: x0 - minX,
            y1: y0 - minY,
            x2: x1 - minX,
            y2: y1 - minY,
            strokeColor: opts.strokeColor || '#ff3355',
            fillColor: opts.fillColor ?? 'transparent',
            strokeWidth: Math.max(1, Number(opts.strokeWidth ?? 4)),
            label: opts.label || '',
        });
        doc.addLayer(layer);
        return layer;
    }

    // ── Eyedropper & FG/BG Swatches ─────────────────────────────────────────
    function sampleEyedropper(rgba, w, h, docX, docY, sampleSize = 1) {
        const cx = clamp(Math.floor(docX), 0, w - 1);
        const cy = clamp(Math.floor(docY), 0, h - 1);
        const radius = Math.max(0, Math.floor(clamp(sampleSize, 1, 25) / 2));
        const left = Math.max(0, cx - radius), right = Math.min(w - 1, cx + radius);
        const top = Math.max(0, cy - radius), bottom = Math.min(h - 1, cy + radius);

        let rSum = 0, gSum = 0, bSum = 0, aSum = 0, count = 0;
        for (let y = top; y <= bottom; y++) {
            for (let x = left; x <= right; x++) {
                const i = (y * w + x) * 4;
                rSum += rgba[i];
                gSum += rgba[i + 1];
                bSum += rgba[i + 2];
                aSum += rgba[i + 3];
                count++;
            }
        }
        count = Math.max(1, count);
        const r = Math.round(rSum / count);
        const g = Math.round(gSum / count);
        const b = Math.round(bSum / count);
        const a = Math.round(aSum / count);
        const hex = rgbToHex(r, g, b);
        const hsl = rgbToHsl(r / 255, g / 255, b / 255);
        const lab = rgbToLab(r / 255, g / 255, b / 255);

        return {
            r,
            g,
            b,
            a,
            hex,
            hsl: [Math.round(hsl[0] * 360), Math.round(hsl[1] * 100), Math.round(hsl[2] * 100)],
            lab: [Math.round(lab[0]), Math.round(lab[1]), Math.round(lab[2])],
        };
    }

    /**
     * Draw canvas Rulers, pixel/grid overlay, and draggable Guides onto an overlay 2D canvas.
     */
    function drawRulersGridGuides(ctx, doc, zoom = 1) {
        if (!ctx || !doc) return;
        const invZoom = 1 / Math.max(0.05, zoom);
        ctx.save();

        if (doc.showGrid && doc.gridSize >= 4) {
            const step = doc.gridSize;
            // Only draw grid when zoomed enough that cells are >= 4 screen px
            if (step * zoom >= 4) {
                ctx.strokeStyle = 'rgba(120, 126, 140, 0.32)';
                ctx.lineWidth = Math.max(0.5, 0.8 * invZoom);
                ctx.beginPath();
                for (let x = step; x < doc.width; x += step) {
                    ctx.moveTo(x, 0); ctx.lineTo(x, doc.height);
                }
                for (let y = step; y < doc.height; y += step) {
                    ctx.moveTo(0, y); ctx.lineTo(doc.width, y);
                }
                ctx.stroke();
            }
        }

        if (Array.isArray(doc.guides) && doc.guides.length) {
            ctx.strokeStyle = '#06b6d4';
            ctx.lineWidth = Math.max(1, 1.2 * invZoom);
            ctx.beginPath();
            for (const g of doc.guides) {
                if (g.axis === 'x') {
                    ctx.moveTo(g.pos, 0); ctx.lineTo(g.pos, doc.height);
                } else if (g.axis === 'y') {
                    ctx.moveTo(0, g.pos); ctx.lineTo(doc.width, g.pos);
                }
            }
            ctx.stroke();
        }

        if (doc.showRulers) {
            const band = 16 * invZoom;
            ctx.fillStyle = 'rgba(244, 245, 247, 0.88)';
            ctx.fillRect(0, 0, doc.width, band);
            ctx.fillRect(0, 0, band, doc.height);
            ctx.strokeStyle = 'rgba(80, 84, 96, 0.65)';
            ctx.lineWidth = Math.max(0.5, invZoom);
            const major = zoom >= 2 ? 50 : zoom >= 0.5 ? 100 : 250;
            ctx.beginPath();
            for (let x = 0; x <= doc.width; x += major / 5) {
                const isMajor = Math.abs(x % major) < 0.01;
                ctx.moveTo(x, band);
                ctx.lineTo(x, isMajor ? band * 0.25 : band * 0.6);
            }
            for (let y = 0; y <= doc.height; y += major / 5) {
                const isMajor = Math.abs(y % major) < 0.01;
                ctx.moveTo(band, y);
                ctx.lineTo(isMajor ? band * 0.25 : band * 0.6, y);
            }
            ctx.stroke();
        }

        ctx.restore();
    }

    return {
        CROP_ASPECT_PRESETS,
        constrainCropRect,
        straightenPixels,
        straightenAndCropDocument,
        drawCropOverlay,
        translateLayer,
        freeTransformLayer,
        getTransformHandles,
        hitTestTransformHandle,
        drawTransformHandles,
        hitTestTextLayer,
        upsertTextLayer,
        upsertShapeLayer,
        sampleEyedropper,
        drawRulersGridGuides,
    };
});
