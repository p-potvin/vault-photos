'use strict';

/**
 * What takes over the canvas and the options panel until it is applied (Enter) or cancelled (Esc): Free Transform,
 * Transform Selection, Select and Mask, Color Range, Layer Style. A mode has
 *   `name`, `hint`, `cursor`, `panel(host)`, `draw(context, px, phase)`, `apply()`, `cancel()`,
 *   and where it needs them `down(event, point)`, `move(event, point)`, `up()`, `key(event)`, `beforeRender()`.
 * `app` is the editor (see `createModes` in photo-editor.js). `app.start(mode)` shows a mode; the editor calls
 * `apply` or `cancel` once, when the mode is already over.
 */
(function (root) {
    const VE = root.VaultEditor = root.VaultEditor || {};

    const HANDLE = 5;       // half the size of a handle, in screen pixels
    const REACH = 9;        // how near the pointer must be
    const ACCENT = '#2f80ed';
    const PREVIEW = 1400;   // longest side of the picture the previews are worked out on
    const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

    function drawHandle(context, x, y, px, { round = false, filled = false } = {}) {
        const r = HANDLE * px * (round ? 0.8 : 0.9);
        context.beginPath();
        if (round) context.arc(x, y, r, 0, Math.PI * 2);
        else context.rect(x - r, y - r, r * 2, r * 2);
        context.fillStyle = filled ? ACCENT : '#ffffff';
        context.fill();
        context.lineWidth = 1.25 * px;
        context.strokeStyle = filled ? '#ffffff' : ACCENT;
        context.stroke();
    }

    function createModes(app) {
        const { Clipboard, Panel, Selection, SelectTools, Transform } = VE;
        const { SelectionMask, refineMask } = Selection;

        // ── Free Transform and Transform Selection ──────────────────────────
        class TransformMode {
            /** `target` draws the result of a matrix; without one only the selection is transformed. */
            constructor(name, box, target, selection) {
                this.name = name;
                this.hint = 'Drag the handles to resize and outside the box to rotate. Shift frees the proportions, Alt resizes from the center.';
                this.cursor = 'default';
                this.target = target;
                this.selection = selection && new Transform.SelectionTransform(selection);
                this.hidesSelection = !!selection;
                this.outline = selection && selection.outline();
                this.state = Transform.startState(box);
                this.fields = {};
            }

            set(state) {
                this.state = state;
                this.pending = true;
                this.showNumbers();
                if (this.target) app.requestRender();
                else app.renderOverlay();
            }

            beforeRender() {
                if (!this.pending || !this.target) return;
                this.pending = false;
                this.target.apply(Transform.matrixOf(this.state), { preview: true });
            }

            down(event, point) {
                const handle = Transform.hitTest(this.state, point.x, point.y, REACH * app.px());
                this.drag = { handle, from: point, start: this.state };
            }

            move(event, point) {
                if (!this.drag) return;
                const { handle, from, start } = this.drag;
                const turning = handle === 'rotate' || handle === 'inside';
                this.set(Transform.dragState(start, handle, from, point, {
                    free: event.shiftKey, centred: event.altKey, snap: turning && event.shiftKey,
                }));
            }

            hover(point) {
                const handle = Transform.hitTest(this.state, point.x, point.y, REACH * app.px());
                if (handle === 'inside') return 'move';
                if (handle === 'rotate') return 'grab';
                const [hx, hy] = Transform.HANDLES[handle];
                const angle = this.state.angle + Math.atan2(hy * Math.sign(this.state.sy), hx * Math.sign(this.state.sx));
                return ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'][((Math.round(angle / (Math.PI / 4)) % 4) + 4) % 4];
            }

            up() { this.drag = null; }

            key(event) {
                const arrow = ARROWS[event.key];
                if (!arrow || event.ctrlKey || event.altKey) return false;
                const step = event.shiftKey ? 10 : 1;
                this.set({ ...this.state, cx: this.state.cx + arrow[0] * step, cy: this.state.cy + arrow[1] * step });
                return true;
            }

            panel(host) {
                const percent = (key, text) => {
                    this.fields[key] = Panel.number(host, text, {
                        min: -3200, max: 3200, step: 0.1, value: 100, set: value => {
                            if (value) this.set({ ...this.state, [key]: value / 100 });
                            else this.showNumbers();
                        },
                    });
                };
                percent('sx', 'Width (%)');
                percent('sy', 'Height (%)');
                this.fields.angle = Panel.number(host, 'Angle (°)', {
                    min: -360, max: 360, step: 0.1, value: 0, set: value => this.set({ ...this.state, angle: (value * Math.PI) / 180 }),
                });
                const turnBy = angle => this.set({ ...this.state, angle: this.state.angle + angle });
                Panel.buttons(host, [
                    ['Flip horizontal', () => this.set({ ...this.state, sx: -this.state.sx })],
                    ['Flip vertical', () => this.set({ ...this.state, sy: -this.state.sy })],
                    ['Rotate left', () => turnBy(-Math.PI / 2)],
                    ['Rotate right', () => turnBy(Math.PI / 2)],
                ]);
                this.showNumbers();
            }

            showNumbers() {
                const { sx, sy, angle } = this.state;
                const degrees = (angle * 180) / Math.PI;
                const values = { sx: sx * 100, sy: sy * 100, angle: degrees - 360 * Math.round(degrees / 360) };
                for (const [key, input] of Object.entries(this.fields)) input.value = String(Math.round(values[key] * 10) / 10);
            }

            draw(context, px, phase) {
                if (this.outline) {
                    const moved = new Path2D();
                    moved.addPath(this.outline, new DOMMatrix(Transform.matrixOf(this.state)));
                    Selection.strokeAnts(context, moved, px, phase);
                }
                const corners = ['nw', 'ne', 'se', 'sw'].map(name => Transform.handleAt(this.state, Transform.HANDLES[name]));
                context.beginPath();
                corners.forEach(([x, y], i) => (i ? context.lineTo(x, y) : context.moveTo(x, y)));
                context.closePath();
                context.lineWidth = 3 * px;
                context.strokeStyle = 'rgba(255, 255, 255, 0.8)';
                context.stroke();
                context.lineWidth = 1.25 * px;
                context.strokeStyle = ACCENT;
                context.stroke();
                for (const side of Object.values(Transform.HANDLES)) drawHandle(context, ...Transform.handleAt(this.state, side), px);
            }

            apply() {
                const changed = !Transform.isIdentity(this.state);
                if (this.target) {
                    if (!changed && !this.target.rasterized) { app.undoStep(); return; }
                    this.target.apply(Transform.matrixOf(this.state));
                } else if (!changed) return;
                else app.pushHistory(this.name, { content: false });
                if (this.selection && changed) {
                    this.selection.applyTo(app.getSelection(), Transform.matrixOf(this.state));
                    app.selectionChanged();
                }
                if (this.target) app.render();
            }

            cancel() {
                if (this.target) app.undoStep();
                else app.renderOverlay();
            }
        }

        function freeTransform() {
            const layer = app.getDoc().getActiveLayer();
            if (!layer?.pixels) { app.toast('This layer has no pixels to edit', 'info'); return; }
            if (layer.locked) { app.toast('This layer is locked', 'info'); return; }
            const area = app.getSelection().hasSelection() ? app.getSelection() : null;
            const target = new Transform.LayerTransform(app.getDoc(), layer, area);
            if (!target.box) { app.toast(area ? 'The selected area is empty on this layer' : 'This layer is empty', 'info'); return; }
            app.pushHistory('Free transform');
            if (layer.type !== 'raster') {
                app.getDoc().rasterizeLayerById(layer.id);
                target.rasterized = true;
            }
            app.start(new TransformMode('Free transform', target.box, target, area));
        }

        function transformSelection() {
            const area = app.getSelection();
            app.start(new TransformMode('Transform selection', area.bounds(1), null, area));
        }

        // ── Select and Mask, Color Range: a mask with a live preview ────────
        const VIEWS = [['overlay', 'Overlay'], ['outline', 'Outline'], ['black', 'On black'], ['white', 'On white'], ['mask', 'Black and white']];
        let view = 'overlay';

        /** A canvas no larger than the preview, with a picture or a mask drawn on it. */
        function shrink(source, width, height, w, h) {
            const full = document.createElement('canvas');
            full.width = width;
            full.height = height;
            full.getContext('2d').putImageData(new ImageData(source, width, height), 0, 0);
            const small = document.createElement('canvas');
            small.width = w;
            small.height = h;
            const context = small.getContext('2d', { willReadFrequently: true });
            context.imageSmoothingQuality = 'high';
            context.drawImage(full, 0, 0, w, h);
            return context.getImageData(0, 0, w, h).data;
        }

        class MaskMode {
            constructor() {
                const { width, height } = app.getDoc();
                Object.assign(this, { width, height, cursor: 'default', hidesSelection: true });
                this.scale = Math.min(1, PREVIEW / Math.max(width, height));
                this.w = Math.max(1, Math.round(width * this.scale));
                this.h = Math.max(1, Math.round(height * this.scale));
                this.pixels = app.visiblePixels().slice();
                this.smallPixels = this.small(this.pixels);
                this.canvas = document.createElement('canvas');
                this.canvas.width = this.w;
                this.canvas.height = this.h;
            }

            small(pixels) {
                return this.scale === 1 ? pixels : shrink(pixels, this.width, this.height, this.w, this.h);
            }

            smallMask(mask) {
                if (this.scale === 1) return mask;
                const pixels = new Uint8ClampedArray(mask.length * 4);
                for (let i = 0; i < mask.length; i++) pixels[i * 4 + 3] = mask[i];
                const small = this.small(pixels);
                return Uint8Array.from({ length: this.w * this.h }, (_, i) => small[i * 4 + 3]);
            }

            /** Work the preview out again, at most once per frame. */
            changed() {
                if (this.frame) return;
                this.frame = requestAnimationFrame(() => {
                    this.frame = 0;
                    if (!app.isRunning(this)) return;
                    this.refresh();
                    app.renderOverlay();
                });
            }

            refresh() {
                const mask = this.compute(this.w, this.h, this.smallPixels, this.scale);
                this.preview = new SelectionMask(this.w, this.h, mask);
                if (view === 'outline') return;
                const image = new ImageData(this.w, this.h);
                const { data } = image;
                const [r, g, b] = { overlay: [220, 38, 38], black: [0, 0, 0], white: [255, 255, 255], mask: [0, 0, 0] }[view];
                for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
                    if (view === 'mask') {
                        data[p] = data[p + 1] = data[p + 2] = mask[i];
                        data[p + 3] = 255;
                    } else {
                        data[p] = r;
                        data[p + 1] = g;
                        data[p + 2] = b;
                        data[p + 3] = view === 'overlay' ? (255 - mask[i]) >> 1 : 255 - mask[i];
                    }
                }
                this.canvas.getContext('2d').putImageData(image, 0, 0);
            }

            draw(context, px, phase) {
                if (!this.preview) this.refresh();
                if (view !== 'outline') {
                    context.drawImage(this.canvas, 0, 0, this.width, this.height);
                    return;
                }
                context.scale(this.width / this.w, this.height / this.h);
                this.preview.drawMarchingAnts(context, (this.width / this.w) / px, phase);
            }

            viewControl(host) {
                Panel.select(host, 'View', { options: VIEWS, value: view, set: value => { view = value; this.changed(); } });
            }

            cancel() { app.renderOverlay(); }
        }

        class RefineMode extends MaskMode {
            constructor() {
                super();
                this.name = 'Select and Mask';
                this.hint = 'Refine the edge of the selection. Refine hair finds single hairs with the Vision service.';
                this.base = app.getSelection().data.slice();
                this.smallBase = this.smallMask(this.base);
                this.values = { radius: 0, smooth: 0, feather: 0, contrast: 0, shift: 0 };
                this.output = 'selection';
            }

            compute(w, h, pixels, scale = 1) {
                const { radius, smooth, feather, contrast, shift } = this.values;
                return refineMask(w === this.w ? this.smallBase : this.base, w, h, pixels, {
                    radius: radius * scale, smooth: smooth * scale, feather: feather * scale, contrast: contrast / 100, shift: shift * scale,
                });
            }

            panel(host) {
                const slider = (key, text, max, options = {}) => Panel.slider(host, text, {
                    max, unit: ' px', ...options, value: this.values[key], set: value => { this.values[key] = value; this.changed(); },
                });
                this.viewControl(host);
                slider('radius', 'Edge radius', 60);
                slider('smooth', 'Smooth', 50);
                slider('feather', 'Feather', 100, { step: 0.5 });
                slider('contrast', 'Contrast', 100, { unit: '%' });
                slider('shift', 'Shift edge', 50, { min: -50 });
                Panel.buttons(host, [['Refine hair (AI)', () => this.refineHair()]]).firstChild.dataset.aiAction = 'Refine hair';
                Panel.select(host, 'Output to', {
                    options: [['selection', 'Selection'], ['mask', 'Layer mask'], ['layer', 'New layer']],
                    value: this.output, set: value => { this.output = value; },
                });
            }

            refineHair() {
                const radius = Math.max(8, Math.round(this.values.radius || Math.max(this.width, this.height) / 100));
                return app.runAiAction('Refine hair', async (commit, check) => {
                    const { width, height } = this;
                    const inside = Selection.morphAlpha(this.base, width, height, radius, false);
                    const outside = Selection.morphAlpha(this.base, width, height, radius, true);
                    const trimap = inside.map((v, i) => (v > 250 ? 255 : outside[i] < 5 ? 0 : 128));
                    const mask = await app.ai.refineMatte(this.pixels, trimap, width, height);
                    check();
                    if (!app.isRunning(this)) throw new Error('Select and Mask was closed in the meantime');
                    this.base = mask.map((v, i) => (trimap[i] === 128 ? v : trimap[i]));
                    this.smallBase = this.smallMask(this.base);
                    this.values.radius = 0;
                    app.showPanel();
                    this.changed();
                });
            }

            apply() {
                const mask = this.compute(this.width, this.height, this.pixels);
                const doc = app.getDoc(), selection = app.getSelection();
                const layer = doc.getActiveLayer();
                const part = this.output === 'layer' && Clipboard.copyFromLayer(layer, new SelectionMask(this.width, this.height, mask));
                if (this.output === 'layer' && !part) {
                    app.toast('The selected area is empty on this layer', 'info');
                    app.renderOverlay();
                    return;
                }
                app.pushHistory(this.name, { content: this.output !== 'selection' });
                selection.replaceWith({ width: this.width, height: this.height, data: mask });
                if (this.output === 'mask' && layer) selection.toLayerMask(layer);
                if (part) doc.addLayer(Clipboard.layerFromClip(part, { name: `${layer.name} copy` }), true);
                if (this.output !== 'selection') {
                    selection.clear();
                    app.render();
                }
                app.selectionChanged();
            }
        }

        class ColorRangeMode extends MaskMode {
            constructor() {
                super();
                this.name = 'Color range';
                this.hint = 'Click a color in the photo. Shift-click adds a color, Alt-click takes one away.';
                this.cursor = 'crosshair';
                this.options = { samples: [], fuzziness: 40, range: 'sampled', invert: false };
                const selection = app.getSelection();
                this.limit = selection.hasSelection() ? selection.data.slice() : null;
                this.smallLimit = this.limit && this.smallMask(this.limit);
            }

            compute(w, h, pixels) {
                const mask = SelectTools.colorRangeMask(pixels, w, h, this.options);
                const limit = this.limit && (mask.length === this.smallLimit.length ? this.smallLimit : this.limit);
                if (limit) for (let i = 0; i < mask.length; i++) mask[i] = Math.round((mask[i] * limit[i]) / 255);
                return mask;
            }

            down(event, point) {
                const x = Math.floor(point.x), y = Math.floor(point.y);
                if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
                const p = (y * this.width + x) * 4;
                const sample = { r: this.pixels[p], g: this.pixels[p + 1], b: this.pixels[p + 2], subtract: event.altKey };
                this.options.samples = event.shiftKey || event.altKey ? [...this.options.samples, sample] : [sample];
                if (this.options.range !== 'sampled') {
                    this.options.range = 'sampled';
                    app.showPanel();
                }
                this.changed();
            }

            panel(host) {
                const set = key => value => { this.options[key] = value; this.changed(); };
                Panel.select(host, 'Select', {
                    options: [['sampled', 'Sampled colors'], ['highlights', 'Highlights'], ['midtones', 'Midtones'], ['shadows', 'Shadows']],
                    value: this.options.range, set: set('range'),
                });
                Panel.slider(host, 'Fuzziness', { min: 1, max: 200, value: this.options.fuzziness, set: set('fuzziness') });
                Panel.checkbox(host, 'Invert', { value: this.options.invert, set: set('invert') });
                this.viewControl(host);
            }

            apply() {
                const mask = this.compute(this.width, this.height, this.pixels);
                if (!mask.some(Boolean)) {
                    app.toast('No color was chosen, so nothing changed', 'info');
                    app.renderOverlay();
                    return;
                }
                app.pushHistory(this.name, { content: false });
                app.getSelection().replaceWith({ width: this.width, height: this.height, data: mask });
                app.selectionChanged();
            }
        }

        // ── Layer style ─────────────────────────────────────────────────────
        const STYLE_PARTS = [
            ['shadow', 'Drop shadow'], ['innerShadow', 'Inner shadow'], ['glow', 'Outer glow'], ['overlay', 'Color overlay'], ['stroke', 'Outline'],
        ];
        const STYLE_LENGTHS = { distance: ['Distance', 0, 200], size: ['Size', 0, 200], width: ['Width', 1, 100] };

        class StyleMode {
            constructor(layer) {
                this.name = 'Layer style';
                this.hint = 'These follow the shape of the layer and can be changed at any time.';
                this.cursor = 'default';
                this.id = layer.id;
                this.before = layer.styles;
            }

            get layer() { return app.getDoc().findLayer(this.id); }

            set(part, changes) {
                const styles = { ...this.layer.styles, [part]: changes && { ...this.layer.styles?.[part], ...changes } };
                this.layer.styles = Object.values(styles).some(Boolean) ? styles : null;
                app.requestRender();
            }

            panel(host) {
                const { DEFAULTS } = VE.LayerStyles;
                const { width, height } = app.getDoc();
                const scale = Math.max(1, Math.min(width, height) / 1000);
                for (const [part, title] of STYLE_PARTS) {
                    const style = this.layer.styles?.[part];
                    Panel.checkbox(host, title, { value: !!style, set: on => {
                        this.set(part, on ? VE.LayerStyles.scaled({ [part]: DEFAULTS[part] }, Math.round(scale))[part] : null);
                        app.showPanel();
                    } });
                    if (!style) continue;
                    const body = document.createElement('div');
                    body.className = 'pe-style-part';
                    host.append(body);
                    const label = text => `${title}: ${text}`;
                    Panel.color(body, 'Color', { label: label('Color'), value: style.color, set: color => this.set(part, { color }) });
                    if (style.position) {
                        Panel.select(body, 'Position', {
                            label: label('Position'), value: style.position, set: position => this.set(part, { position }),
                            options: [['outside', 'Outside'], ['center', 'Center'], ['inside', 'Inside']],
                        });
                    }
                    for (const [key, [text, min, max]] of Object.entries(STYLE_LENGTHS)) {
                        if (style[key] === undefined) continue;
                        Panel.slider(body, text, { label: label(text), min, max: Math.round(Math.max(max * scale, style[key])), value: Math.round(style[key]), set: value => this.set(part, { [key]: value }) });
                    }
                    if (style.angle !== undefined) {
                        Panel.slider(body, 'Angle', { label: label('Angle'), min: -180, max: 180, value: style.angle, unit: '°', set: angle => this.set(part, { angle }) });
                    }
                    Panel.slider(body, 'Opacity', {
                        label: label('Opacity'), min: 0, max: 1, step: 0.01, value: style.opacity, format: v => `${Math.round(v * 100)}%`, set: opacity => this.set(part, { opacity }),
                    });
                }
            }

            draw() { /* the picture itself shows the result */ }

            apply() {
                if (JSON.stringify(this.layer?.styles || null) === JSON.stringify(this.before || null)) app.undoStep();
                else app.render();
            }

            cancel() { app.undoStep(); }
        }

        function layerStyle() {
            const layer = app.getDoc().getActiveLayer();
            if (!layer || layer.type === 'adjustment') { app.toast('An adjustment layer has no shape to style', 'info'); return; }
            app.pushHistory('Layer style');
            app.start(new StyleMode(layer));
        }

        return {
            layerStyle,
            freeTransform,
            transformSelection,
            selectAndMask: () => app.start(new RefineMode()),
            colorRange: () => app.start(new ColorRangeMode()),
        };
    }

    VE.Modes = { createModes, drawHandle, REACH, ACCENT };
})(window);
