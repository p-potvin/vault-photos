/* ==========================================================================
   Vault Photos — Photo Editor Orchestrator (Photoshop Express+ Parity)
   Connects the modular engine under renderer/editor/:
     • EditorDocument, Layers (16 blend modes, masks, groups, text, shape, adj)
     • EditorHistory (100-step undo/redo timeline with dirty state tracking)
     • EditorRenderEngine (WebGL2 multi-pass FBO + deterministic 2D fallback)
     • ColorEngine (sRGB, P3, Adobe RGB, ProPhoto RGB, .cube LUT, curves)
     • Presets (12 Express Looks + Auto Enhance) & Histogram
     • SelectionMask & SelectTools (marquee, lasso, wand, smart select, ants)
     • PaintRetouch (brush, eraser, gradient, clone, heal, dodge, burn, red-eye)
     • TransformAnnotate (crop, straighten, move, text, shapes, eyedropper, grid)
     • AiToolsController (IPC-routed vision service: SAM3, BG remove, enhance)
     • Dialogs (New Canvas, Resize Image/Canvas, Color Profile, Export As)
   ========================================================================== */

(function () {
    'use strict';

    const VE = window.VaultEditor || {};
    const {
        ColorEngine,
        Layers,
        Document: DocMod,
        History: HistoryMod,
        Presets,
        Histogram,
        Selection: SelMod,
        WebGLEngine,
        SelectTools,
        PaintRetouch,
        TransformAnnotate,
        AiTools,
        Dialogs,
    } = VE;

    const FILMSTRIP_WINDOW_SIZE = 15;
    const HISTORY_MAX = 100;

    // ── Core Editor State ───────────────────────────────────────────────────
    let currentPhotos = [];
    let currentPhotoIndex = -1;
    let currentTool = 'move';
    let zoom = 1;
    let panOffset = { x: 0, y: 0 };
    let panStart = null;
    let viewRevision = 0;
    let loadRevision = 0;
    let returnFocus = null;
    let selectedFont = 'sans-serif';
    let sampleSize = 1;
    let indicatorSize = 16;

    let canvas = null;
    let ctx = null;
    let overlayCanvas = null;
    let overlayCtx = null;
    let filmstripEl = null;

    let doc = null;
    let originalBasePixels = null; // Uint8ClampedArray for before/after compare
    let originalBaseSize = null;
    let originalImageSrc = null;
    let activeAiEffect = null;
    let compareActive = false;
    let showGrid = false;
    let showRulers = false;

    const history = new HistoryMod.EditorHistory(HISTORY_MAX, d => (d ? d.clone() : null));
    const renderEngine = new WebGLEngine.EditorRenderEngine();
    const aiController = new AiTools.AiToolsController(window.electronAPI);
    const aiEnhanceCache = new Map();

    // Selection & Overlay animation
    let selection = null;
    let antsFrame = 0;
    let antsPhase = 0;
    let editingMask = false;

    // Active sub-tool modes
    let selectMode = 'rect'; // rect | ellipse | lasso | wand | smart | brush
    let selectBoolean = 'replace'; // replace | add | subtract | intersect
    let selectTolerance = 28;
    let selectContiguous = true;
    let lassoPoints = [];

    let retouchMode = 'eraser'; // eraser | heal | clone | dodge | burn | sponge | smudge | redeye | gradient
    let cloneSource = null;
    let cloneSnapshot = null;
    let cloneSnapshotW = 0;
    let cloneSnapshotH = 0;
    let brushColor = '#ff3355';
    let bgColor = '#ffffff';
    let brushSize = 12;
    let brushHardness = 0.7;
    let brushOpacity = 1;
    let dragging = false;
    let dragStart = null;
    let dragCur = null;
    let strokePoints = [];
    let lastDrawnPt = null;

    // Curves widget state
    let activeCurveChannel = 'rgb';
    let draggingCurveIdx = -1;

    // Legacy adjustment keys mapped onto doc.liveAdjustments (preserving tests/ui.test.js IDs)
    const LEGACY_SLIDERS = [
        'brightness', 'contrast', 'saturate', 'exposure', 'blur', 'sharpen',
        'highlights', 'shadows', 'warmth',
    ];
    const EXTRA_SLIDERS = [
        'whites', 'blacks', 'gamma', 'luminosity', 'tint', 'vibrance', 'hue',
        'hdrLook', 'lutIntensity',
    ];
    const EXTRA_SLIDER_IDS = {
        whites: 'pe-whites',
        blacks: 'pe-blacks',
        gamma: 'pe-gamma',
        luminosity: 'pe-luminosity',
        tint: 'pe-tint',
        vibrance: 'pe-vibrance',
        hue: 'pe-hue',
        hdrLook: 'pe-hdr-look',
        lutIntensity: 'pe-lut-strength',
    };

    const TOOL_INFO = {
        move: { name: 'Move', hint: 'Drag to move around the photo. Scroll to zoom.' },
        select: { name: 'Select', hint: 'Drag to select an area, or click with Wand / Smart Select.' },
        crop: { name: 'Crop', hint: 'Drag over the photo to choose the area to keep.' },
        adjust: { name: 'Adjust', hint: '' },
        effects: { name: 'Effects', hint: 'Blur, sharpen, denoise, warp and stylize.' },
        draw: { name: 'Brush', hint: 'Paint on the photo.' },
        retouch: { name: 'Retouch', hint: 'Heal, clone, dodge, burn, erase or remove red-eye.' },
        markup: { name: 'Arrow', hint: 'Drag to draw an arrow.' },
        text: { name: 'Text', hint: 'Click where the text goes, type it, then press Enter.' },
        sample: { name: 'Sample color', hint: 'Click the photo to pick up a colour.' },
        'ai-tools': { name: 'AI Vision', hint: 'Smart segmentation, background removal and restoration.' },
    };

    function getCanvas() {
        if (!canvas) canvas = el('photo-editor-canvas');
        return canvas;
    }

    function getCtx() {
        if (!ctx) {
            const c = getCanvas();
            if (c) ctx = c.getContext('2d');
        }
        return ctx;
    }

    function getOverlay() {
        if (!overlayCanvas) overlayCanvas = el('photo-editor-overlay');
        return overlayCanvas;
    }

    function getOverlayCtx() {
        if (!overlayCtx) {
            const ov = getOverlay();
            if (ov) overlayCtx = ov.getContext('2d');
        }
        return overlayCtx;
    }

    function getAdjustments() {
        if (!doc) return Layers.defaultAdjustmentParams();
        if (!doc.liveAdjustments) doc.liveAdjustments = Layers.defaultAdjustmentParams();
        return doc.liveAdjustments;
    }

    function ensureSelection() {
        if (!doc) return null;
        if (!selection || selection.width !== doc.width || selection.height !== doc.height) {
            selection = new SelMod.SelectionMask(doc.width, doc.height);
        }
        return selection;
    }

    // ── Rendering (WebGL2/CPU -> 2D #photo-editor-canvas + Overlay) ─────────
    function renderCanvas() {
        const c = getCanvas();
        const context = getCtx();
        if (!c || !context || !doc) return;

        if (compareActive && originalBasePixels && originalBaseSize) {
            c.width = originalBaseSize.width;
            c.height = originalBaseSize.height;
            const imgData = new ImageData(new Uint8ClampedArray(originalBasePixels), c.width, c.height);
            context.putImageData(imgData, 0, 0);
        } else {
            renderEngine.renderDocumentToCanvas(doc, c);
        }

        syncOverlaySize();
        renderOverlay();
        scheduleSideUiUpdate();
    }

    function syncOverlaySize() {
        const c = getCanvas();
        const ov = getOverlay();
        if (!c || !ov) return;
        const rect = c.getBoundingClientRect();
        const parentRect = c.parentElement ? c.parentElement.getBoundingClientRect() : rect;
        ov.style.left = `${rect.left - parentRect.left}px`;
        ov.style.top = `${rect.top - parentRect.top}px`;
        ov.style.width = `${rect.width}px`;
        ov.style.height = `${rect.height}px`;
        ov.width = Math.max(1, Math.round(rect.width));
        ov.height = Math.max(1, Math.round(rect.height));
    }

    function renderOverlay() {
        const ov = getOverlay();
        const octx = getOverlayCtx();
        const c = getCanvas();
        if (!ov || !octx || !c || !doc) return;
        octx.clearRect(0, 0, ov.width, ov.height);

        const scaleX = ov.width / Math.max(1, doc.width);
        const scaleY = ov.height / Math.max(1, doc.height);

        octx.save();
        octx.scale(scaleX, scaleY);

        if (showGrid || showRulers) {
            doc.showGrid = showGrid;
            doc.showRulers = showRulers;
            if (!doc.gridSize || doc.gridSize < 4) {
                doc.gridSize = Math.max(16, Math.round(Math.min(doc.width, doc.height) / 12));
            }
            TransformAnnotate.drawRulersGridGuides(octx, doc, zoom);
        }

        if (selection && selection.hasSelection()) {
            selection.drawMarchingAnts(octx, zoom, antsPhase);
        }

        if (currentTool === 'crop' && dragStart && dragCur) {
            const x = Math.min(dragStart.x, dragCur.x);
            const y = Math.min(dragStart.y, dragCur.y);
            const w = Math.abs(dragCur.x - dragStart.x);
            const h = Math.abs(dragCur.y - dragStart.y);
            TransformAnnotate.drawCropOverlay(octx, doc.width, doc.height, { x, y, w, h }, 'thirds', zoom);
        } else if (currentTool === 'select' && dragging && dragStart && dragCur) {
            octx.strokeStyle = '#ffffff';
            octx.lineWidth = Math.max(1, 1.5 / Math.max(0.1, zoom));
            octx.setLineDash([4 / Math.max(0.1, zoom), 4 / Math.max(0.1, zoom)]);
            const x = Math.min(dragStart.x, dragCur.x);
            const y = Math.min(dragStart.y, dragCur.y);
            const w = Math.abs(dragCur.x - dragStart.x);
            const h = Math.abs(dragCur.y - dragStart.y);
            if (selectMode === 'ellipse') {
                octx.beginPath();
                octx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
                octx.stroke();
            } else if (selectMode === 'lasso' && lassoPoints.length > 1) {
                octx.beginPath();
                octx.moveTo(lassoPoints[0].x, lassoPoints[0].y);
                for (let i = 1; i < lassoPoints.length; i++) octx.lineTo(lassoPoints[i].x, lassoPoints[i].y);
                octx.stroke();
            } else {
                octx.strokeRect(x, y, w, h);
            }
        } else if (currentTool === 'markup' && dragging && dragStart && dragCur) {
            drawArrow(octx, dragStart, dragCur, brushColor, Math.max(3, brushSize));
        }

        octx.restore();
        updateAntsLoop();
    }

    function updateAntsLoop() {
        const active = selection && selection.hasSelection() && editorOpen();
        if (active && !antsFrame) {
            const tick = () => {
                if (!selection || !selection.hasSelection() || !editorOpen()) {
                    antsFrame = 0;
                    return;
                }
                antsPhase = (antsPhase + 0.35) % 16;
                renderOverlay();
                antsFrame = requestAnimationFrame(tick);
            };
            antsFrame = requestAnimationFrame(tick);
        } else if (!active && antsFrame) {
            cancelAnimationFrame(antsFrame);
            antsFrame = 0;
        }
    }

    let sideFrame = 0;
    function scheduleSideUiUpdate() {
        if (sideFrame) return;
        sideFrame = requestAnimationFrame(() => {
            sideFrame = 0;
            renderLayerList();
            renderHistogramAndCurves();
        });
    }

    function renderHistogramAndCurves() {
        const c = getCanvas();
        const context = getCtx();
        let hist = null;
        const histCanvas = el('pe-histogram');
        if (c && context && c.width > 0 && c.height > 0 && ((histCanvas && histCanvas.offsetParent !== null) || (el('pe-curves-canvas')?.offsetParent !== null))) {
            try {
                const imgData = context.getImageData(0, 0, c.width, c.height);
                hist = Histogram.computeHistogram(imgData.data, c.width, c.height);
                if (histCanvas && histCanvas.offsetParent !== null) {
                    Histogram.renderHistogramToCanvas(histCanvas, hist, { showClipping: true });
                }
            } catch (_) { /* ignore */ }
        }
        const curvesCanvas = el('pe-curves-canvas');
        if (curvesCanvas && doc && curvesCanvas.offsetParent !== null) {
            const adj = getAdjustments();
            const pts = (adj.curves && adj.curves[activeCurveChannel]) || Histogram.defaultCurvePoints();
            Histogram.renderCurveEditorToCanvas(curvesCanvas, pts, hist, activeCurveChannel);
        }
    }

    // ── History Helpers ─────────────────────────────────────────────────────
    function pushHistory(label = 'Edit') {
        if (!doc) return;
        history.push(doc, label);
        syncHistoryUi();
    }

    function dropLastHistory() {
        const restored = history.dropLast();
        if (restored) {
            doc = restored;
            renderCanvas();
        }
        syncHistoryUi();
    }

    function resetHistory(initialLabel = 'Open') {
        history.reset(initialLabel);
        syncHistoryUi();
    }

    const isDirty = () => history.isDirty();
    window.photoEditorDirty = () => editorOpen() && isDirty();

    function restoreDoc(nextDoc) {
        if (!nextDoc) return;
        const sizeBefore = doc ? { w: doc.width, h: doc.height } : { w: 0, h: 0 };
        doc = nextDoc;
        syncInputsFromDoc();
        syncLayerPropsUi();
        dragStart = dragCur = null;
        renderCanvas();
        if (sizeBefore.w !== doc.width || sizeBefore.h !== doc.height) fitImageToScreen();
        syncHistoryUi();
    }

    function undo() {
        if (!history.canUndo()) { if (window.showToast) window.showToast('Nothing to undo', 'info'); return; }
        restoreDoc(history.undo(doc));
    }

    function redo() {
        if (!history.canRedo()) { if (window.showToast) window.showToast('Nothing to redo', 'info'); return; }
        restoreDoc(history.redo(doc));
    }

    function goToStep(index) {
        if (!doc) return;
        restoreDoc(history.goTo(index, doc));
    }

    function renderHistoryList() {
        const list = el('photo-editor-history');
        if (!list) return;
        const steps = history.steps();
        list.replaceChildren(...steps.map((step, index) => {
            const item = document.createElement('li');
            if (step.future) item.className = 'is-future';
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = step.label;
            if (step.current) button.setAttribute('aria-current', 'step');
            button.addEventListener('click', () => goToStep(index));
            item.append(button);
            return item;
        }));
        list.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
    }

    function syncHistoryUi() {
        const undoBtn = el('photo-editor-undo');
        const redoBtn = el('photo-editor-redo');
        if (undoBtn) undoBtn.disabled = !history.canUndo();
        if (redoBtn) redoBtn.disabled = !history.canRedo();
        const dirty = el('photo-editor-dirty');
        if (dirty) dirty.hidden = !isDirty();
        renderHistoryList();
    }

    // ── Layers UI ───────────────────────────────────────────────────────────
    function renderLayerList() {
        const list = el('photo-editor-layers');
        const c = getCanvas();
        if (!list || !doc) return;

        const layersDesc = [...doc.layers].reverse();
        const nodes = layersDesc.map(layer => {
            const li = document.createElement('li');
            const isActive = layer.id === doc.activeLayerId;
            li.className = 'editor-layer' + (isActive ? ' is-active' : '');
            li.addEventListener('click', () => {
                doc.activeLayerId = layer.id;
                editingMask = false;
                syncLayerPropsUi();
                renderLayerList();
            });

            const visBtn = document.createElement('button');
            visBtn.type = 'button';
            visBtn.className = 'pe-layer-vis';
            visBtn.setAttribute('aria-label', layer.visible ? 'Hide layer' : 'Show layer');
            visBtn.setAttribute('aria-pressed', String(layer.visible));
            visBtn.textContent = layer.visible ? '●' : '○';
            visBtn.addEventListener('click', ev => {
                ev.stopPropagation();
                pushHistory(layer.visible ? 'Hide layer' : 'Show layer');
                layer.visible = !layer.visible;
                renderCanvas();
            });

            const thumb = document.createElement('canvas');
            thumb.className = 'editor-layer__thumb';
            thumb.width = 40;
            thumb.height = 40;
            thumb.setAttribute('aria-hidden', 'true');
            if (isActive) thumb.id = 'photo-editor-layer-thumb';
            drawLayerThumb(thumb, layer, isActive ? c : null);

            const name = document.createElement('span');
            name.className = 'editor-layer__name';
            name.textContent = layer.name || 'Layer';

            li.append(visBtn, thumb, name);

            if (layer.mask) {
                const maskBadge = document.createElement('button');
                maskBadge.type = 'button';
                maskBadge.className = 'pe-layer-mask-badge' + (isActive && editingMask ? ' is-editing' : '');
                maskBadge.textContent = 'M';
                maskBadge.setAttribute('aria-label', 'Edit layer mask');
                maskBadge.addEventListener('click', ev => {
                    ev.stopPropagation();
                    doc.activeLayerId = layer.id;
                    editingMask = !editingMask;
                    renderLayerList();
                });
                li.append(maskBadge);
            }

            if (isActive) {
                const size = document.createElement('span');
                size.className = 'editor-layer__size';
                size.id = 'photo-editor-layer-size';
                size.textContent = `${doc.width}×${doc.height}`;
                li.append(size);
            }
            return li;
        });

        list.replaceChildren(...nodes);
        syncLayerPropsUi();
    }

    function drawLayerThumb(thumb, layer, activeCompositeCanvas) {
        const tctx = thumb.getContext('2d');
        if (!tctx) return;
        tctx.clearRect(0, 0, thumb.width, thumb.height);
        if (activeCompositeCanvas && activeCompositeCanvas.width > 0) {
            const scale = Math.min(thumb.width / activeCompositeCanvas.width, thumb.height / activeCompositeCanvas.height);
            const w = activeCompositeCanvas.width * scale;
            const h = activeCompositeCanvas.height * scale;
            tctx.drawImage(activeCompositeCanvas, (thumb.width - w) / 2, (thumb.height - h) / 2, w, h);
        } else if (layer.pixels && layer.width > 0 && layer.height > 0) {
            const off = document.createElement('canvas');
            off.width = layer.width;
            off.height = layer.height;
            off.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(layer.pixels), layer.width, layer.height), 0, 0);
            const scale = Math.min(thumb.width / layer.width, thumb.height / layer.height);
            const w = layer.width * scale;
            const h = layer.height * scale;
            tctx.drawImage(off, (thumb.width - w) / 2, (thumb.height - h) / 2, w, h);
        }
    }

    function syncLayerPropsUi() {
        const active = doc?.getActiveLayer?.();
        const blendSel = el('pe-layer-blend');
        const opSlider = el('pe-layer-opacity');
        if (blendSel && active) blendSel.value = active.blendMode || 'normal';
        if (opSlider && active) opSlider.value = String(active.opacity ?? 1);
    }

    // ── Adjustments & Effects Sync ──────────────────────────────────────────
    function syncInputsFromDoc() {
        const adj = getAdjustments();
        for (const key of LEGACY_SLIDERS) {
            const input = el(`pe-${key}`);
            if (input) input.value = String(adj[key] ?? (key === 'brightness' || key === 'contrast' || key === 'saturate' ? 1 : 0));
        }
        for (const key of EXTRA_SLIDERS) {
            const input = el(EXTRA_SLIDER_IDS[key]);
            if (input) input.value = String(adj[key] ?? (key === 'gamma' || key === 'lutIntensity' ? 1 : 0));
        }
        const toneMapSel = el('pe-tone-map');
        if (toneMapSel) toneMapSel.value = adj.hdrToneMap || 'none';
        const presetInt = el('pe-preset-intensity');
        if (presetInt) presetInt.value = String(adj.presetIntensity ?? 1);
        for (const key of ['grayscale', 'sepia', 'invert']) {
            const btn = el(`pe-${key}`);
            if (!btn) continue;
            const on = (adj[key] || 0) > 0;
            btn.classList.toggle('is-on', on);
            btn.setAttribute('aria-pressed', String(on));
        }
        document.querySelectorAll('.pe-preset-chip').forEach(chip => {
            const active = adj.preset === chip.dataset.preset;
            chip.classList.toggle('is-active', active);
            chip.setAttribute('aria-pressed', String(active));
        });
    }

    function resetLiveState() {
        if (!doc) return;
        doc.liveAdjustments = Layers.defaultAdjustmentParams();
        syncInputsFromDoc();
    }

    function clearAiButtonVisuals() {
        activeAiEffect = null;
        document.querySelectorAll('.pe-ai-action-btn').forEach(btn => {
            btn.classList.remove('applied');
            const badge = btn.querySelector('.ai-applied-badge');
            if (badge) badge.remove();
        });
    }

    function setAiButtonApplied(buttonId) {
        clearAiButtonVisuals();
        activeAiEffect = buttonId;
        const btn = el(buttonId);
        if (!btn) return;
        btn.classList.add('applied');
        if (!btn.querySelector('.ai-applied-badge')) {
            const badge = document.createElement('span');
            badge.className = 'ai-applied-badge';
            badge.innerHTML = '<svg width="10" height="10" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M4 10.5l3.5 3.5L16 5.5"/></svg>';
            btn.appendChild(badge);
        }
    }

    function buildPresetsUi() {
        const grid = el('pe-presets-grid');
        if (!grid || grid.childElementCount > 0) return;
        for (const preset of Presets.EXPRESS_PRESETS) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'pe-preset-chip';
            btn.dataset.preset = preset.id;
            btn.textContent = preset.name;
            btn.setAttribute('aria-pressed', 'false');
            btn.addEventListener('click', () => {
                if (!doc) return;
                pushHistory(`Look: ${preset.name}`);
                const adj = getAdjustments();
                adj.preset = adj.preset === preset.id ? 'none' : preset.id;
                syncInputsFromDoc();
                renderCanvas();
            });
            grid.appendChild(btn);
        }
    }

    function buildEffectsPanel() {
        const host = el('photo-editor-effects');
        if (!host || host.childElementCount > 0) return;

        const controls = [
            { title: 'Sharpen & Clarity', items: [
                { key: 'lumaSharpen', label: 'Luma sharpen', min: 0, max: 2, step: 0.05 },
                { key: 'clarity', label: 'Clarity', min: -1, max: 1, step: 0.05 },
                { key: 'texture', label: 'Structure', min: -1, max: 1, step: 0.05 },
                { key: 'dehaze', label: 'Dehaze', min: -1, max: 1, step: 0.05 },
                { key: 'highPass', label: 'High pass', min: 0, max: 10, step: 0.5 },
            ]},
            { title: 'Denoise & Blur', items: [
                { key: 'denoiseLuma', label: 'Denoise luma', min: 0, max: 1, step: 0.05 },
                { key: 'denoiseColor', label: 'Denoise color', min: 0, max: 1, step: 0.05 },
                { key: 'blurAngle', label: 'Motion angle', min: 0, max: 360, step: 5 },
            ]},
            { title: 'Warp & Stylize', items: [
                { key: 'lensDistortion', label: 'Lens distort', min: -1, max: 1, step: 0.05 },
                { key: 'swirl', label: 'Swirl', min: -1, max: 1, step: 0.05 },
                { key: 'pinch', label: 'Pinch / Bulge', min: -1, max: 1, step: 0.05 },
                { key: 'waveAmp', label: 'Wave', min: 0, max: 20, step: 1 },
                { key: 'vignette', label: 'Vignette', min: -1, max: 1, step: 0.05 },
                { key: 'grain', label: 'Film grain', min: 0, max: 1, step: 0.05 },
                { key: 'chromaticAberration', label: 'Chroma shift', min: 0, max: 10, step: 0.5 },
                { key: 'pixelate', label: 'Pixelate', min: 0, max: 32, step: 1 },
                { key: 'oilPaint', label: 'Oil paint', min: 0, max: 4, step: 1 },
                { key: 'emboss', label: 'Emboss', min: 0, max: 1, step: 0.05 },
                { key: 'halftone', label: 'Halftone', min: 0, max: 1, step: 0.05 },
                { key: 'posterize', label: 'Posterize', min: 0, max: 16, step: 1 },
            ]},
        ];

        const blurRow = document.createElement('label');
        blurRow.className = 'pe-control-row';
        blurRow.textContent = 'Blur mode ';
        const blurSel = document.createElement('select');
        blurSel.setAttribute('aria-label', 'Blur mode');
        for (const m of ['gaussian', 'box', 'motion', 'radial', 'surface', 'bokeh']) {
            blurSel.add(new Option(m.charAt(0).toUpperCase() + m.slice(1), m));
        }
        blurSel.addEventListener('change', () => {
            if (!doc) return;
            pushHistory('Blur mode');
            getAdjustments().blurMode = blurSel.value;
            renderCanvas();
        });
        blurRow.appendChild(blurSel);
        host.appendChild(blurRow);

        const edgeRow = document.createElement('label');
        edgeRow.className = 'pe-control-row';
        edgeRow.textContent = 'Edge detect ';
        const edgeSel = document.createElement('select');
        edgeSel.setAttribute('aria-label', 'Edge detect');
        for (const [val, lbl] of [['none', 'None'], ['sobel', 'Sobel'], ['canny', 'Canny']]) {
            edgeSel.add(new Option(lbl, val));
        }
        edgeSel.addEventListener('change', () => {
            if (!doc) return;
            pushHistory('Edge detect');
            getAdjustments().edgeDetect = edgeSel.value;
            renderCanvas();
        });
        edgeRow.appendChild(edgeSel);
        host.appendChild(edgeRow);

        for (const group of controls) {
            const sec = document.createElement('div');
            sec.className = 'pe-section';
            const h3 = document.createElement('h3');
            h3.className = 'pe-section__title';
            h3.textContent = group.title;
            sec.appendChild(h3);
            for (const item of group.items) {
                const label = document.createElement('label');
                label.className = 'pe-control-row';
                const span = document.createElement('span');
                span.textContent = item.label;
                const input = document.createElement('input');
                input.type = 'range';
                input.min = String(item.min);
                input.max = String(item.max);
                input.step = String(item.step);
                input.value = '0';
                let sliding = false;
                input.addEventListener('input', () => {
                    if (!doc) return;
                    if (!sliding) { pushHistory(item.label); sliding = true; }
                    getAdjustments()[item.key] = Number(input.value);
                    renderCanvas();
                });
                input.addEventListener('change', () => { sliding = false; });
                label.append(span, input);
                sec.appendChild(label);
            }
            host.appendChild(sec);
        }
    }

    function buildAiPanel() {
        const host = el('photo-editor-ai');
        if (!host || host.childElementCount > 0) return;

        const statusRow = document.createElement('div');
        statusRow.className = 'pe-ai-status';
        const statusText = document.createElement('span');
        statusText.id = 'pe-ai-status-text';
        const dot = document.createElement('span');
        dot.className = 'pe-ai-dot';
        dot.id = 'pe-ai-dot';
        statusText.append(dot, document.createTextNode('Checking vision service…'));
        const refreshBtn = document.createElement('button');
        refreshBtn.type = 'button';
        refreshBtn.className = 'pe-chip-btn';
        refreshBtn.textContent = 'Check';
        refreshBtn.addEventListener('click', refreshAiStatus);
        statusRow.append(statusText, refreshBtn);

        const progressWrap = document.createElement('div');
        progressWrap.className = 'pe-ai-progress';
        progressWrap.hidden = true;
        const progressBar = document.createElement('div');
        progressBar.className = 'pe-ai-progress__bar';
        progressBar.style.width = '0%';
        progressWrap.appendChild(progressBar);

        const getCompositePixels = () => {
            const c = getCanvas();
            const context = getCtx();
            if (c && context && c.width === doc.width && c.height === doc.height) {
                return new Uint8ClampedArray(context.getImageData(0, 0, c.width, c.height).data);
            }
            return doc.composite(renderEngine.applyAdjustments.bind(renderEngine));
        };

        const bgModelRow = document.createElement('label');
        bgModelRow.className = 'pe-control-row';
        bgModelRow.textContent = 'BG model ';
        const bgModelSelect = document.createElement('select');
        bgModelSelect.id = 'pe-ai-bg-model';
        bgModelSelect.setAttribute('aria-label', 'Background removal model');
        bgModelSelect.add(new Option('BiRefNet-Lite', 'birefnet-lite'));
        bgModelSelect.add(new Option('RMBG-2.0', 'rmbg-2.0'));
        bgModelSelect.value = 'birefnet-lite';
        bgModelRow.appendChild(bgModelSelect);

        const actions = [
            { label: 'Remove background', run: () => aiController.removeBackground(doc, getCompositePixels(), { model: bgModelSelect.value || 'birefnet-lite' }) },
            { label: 'Smart upscale', run: () => aiController.upscaleDocument(doc, getCompositePixels(), { scale: 2 }) },
            { label: 'Enhance details', run: () => aiController.enhanceToLayer(doc, getCompositePixels(), 'enhance.detail', 'Enhance details', {}) },
            { label: 'AI denoise', run: () => aiController.enhanceToLayer(doc, getCompositePixels(), 'enhance.denoise', 'AI denoise', {}) },
            { label: 'Restore faces', run: () => aiController.enhanceToLayer(doc, getCompositePixels(), 'face.restore', 'Restore faces', {}) },
            { label: 'Depth bokeh', run: () => aiController.estimateDepthForBokeh(doc, getCompositePixels(), {}) },
            { label: 'Inpaint selection', run: () => {
                const sel = ensureSelection();
                if (!sel || !sel.hasSelection()) throw new Error('Make a selection first');
                return aiController.inpaintSelection(doc, getCompositePixels(), sel, {});
            }},
        ];

        const sec = document.createElement('div');
        sec.className = 'pe-section';
        for (const act of actions) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'pe-chip-btn';
            btn.textContent = act.label;
            btn.addEventListener('click', async () => {
                if (!doc) return;
                pushHistory(act.label);
                progressWrap.hidden = false;
                progressBar.style.width = '30%';
                try {
                    await act.run();
                    progressBar.style.width = '100%';
                    renderCanvas();
                    if (window.showToast) window.showToast(`${act.label} done`, 'success');
                } catch (err) {
                    dropLastHistory();
                    if (window.showToast) window.showToast(`${act.label} failed: ${err.message}`, 'error');
                } finally {
                    setTimeout(() => { progressWrap.hidden = true; progressBar.style.width = '0%'; }, 400);
                }
            });
            sec.appendChild(btn);
        }

        const promptRow = document.createElement('div');
        promptRow.className = 'pe-section';
        const promptIn = document.createElement('input');
        promptIn.type = 'text';
        promptIn.placeholder = 'Object prompt (SAM3)…';
        promptIn.setAttribute('aria-label', 'Object prompt');
        const segBtn = document.createElement('button');
        segBtn.type = 'button';
        segBtn.className = 'pe-chip-btn pe-btn-accent';
        segBtn.textContent = 'Select object';
        segBtn.addEventListener('click', async () => {
            if (!doc || !promptIn.value.trim()) return;
            try {
                const sel = ensureSelection();
                await aiController.runSamSegmentation(doc, getCompositePixels(), sel, {
                    text: promptIn.value.trim(),
                    booleanMode: selectBoolean,
                });
                renderOverlay();
                if (window.showToast) window.showToast('Object selected', 'success');
            } catch (err) {
                if (window.showToast) window.showToast(`Select object failed: ${err.message}`, 'error');
            }
        });
        promptRow.append(promptIn, segBtn);

        host.append(statusRow, progressWrap, promptRow, bgModelRow, sec);
        if (window.electronAPI?.onAiProgress) {
            window.electronAPI.onAiProgress(data => {
                const pct = typeof data?.pct === 'number'
                    ? Math.min(100, Math.max(0, data.pct))
                    : (typeof data?.progress === 'number' ? Math.min(1, Math.max(0, data.progress)) * 100 : null);
                if (pct !== null) {
                    progressWrap.hidden = false;
                    progressBar.style.width = `${Math.round(pct)}%`;
                }
            });
        }
    }

    async function refreshAiStatus() {
        const dot = el('pe-ai-dot');
        const text = el('pe-ai-status-text');
        if (!dot || !text) return;
        const st = await aiController.refreshStatus();
        const online = !!(st && (st.vision || st.upscale || st.conductor));
        dot.classList.toggle('is-online', online);
        text.lastChild.textContent = online ? 'Vision service online' : 'Vision service offline';
    }

    // ── Viewport Framing & Coordinate Mapping ───────────────────────────────
    function canvasPoint(ev) {
        const c = getCanvas();
        const r = c.getBoundingClientRect();
        return {
            x: (ev.clientX - r.left) * (c.width / Math.max(1, r.width)),
            y: (ev.clientY - r.top) * (c.height / Math.max(1, r.height)),
        };
    }

    function applyCanvasTransform() {
        const c = getCanvas();
        if (c) c.style.transform = `translate(${panOffset.x}px, ${panOffset.y}px) scale(${zoom})`;
        syncOverlaySize();
        renderOverlay();
    }

    function fitImageToScreen() {
        const c = getCanvas();
        if (!c || !doc) return;
        const container = c.parentElement;
        if (!container) return;

        const rect = container.getBoundingClientRect();
        const availW = Math.max(150, rect.width - 16);
        const availH = Math.max(150, rect.height - 16);
        const fitZoom = Math.min(availW / doc.width, availH / doc.height, 1);

        viewRevision++;
        zoom = fitZoom;
        panOffset = { x: 0, y: 0 };

        const zoomInput = el('photo-editor-zoom');
        const zoomVal = el('photo-editor-zoom-val');
        if (zoomInput) zoomInput.value = String(fitZoom);
        if (zoomVal) zoomVal.textContent = Math.round(fitZoom * 100) + '%';

        applyCanvasTransform();
    }

    // ── Tool Options Panel ──────────────────────────────────────────────────
    function toolOptionsHost() {
        return el('photo-editor-tool-options');
    }

    function setToolOptions(html) {
        const host = toolOptionsHost();
        if (host) host.innerHTML = html || '';
    }

    function showCropControls() {
        setToolOptions('');
        const host = toolOptionsHost();
        if (!host) return;
        const hint = document.createElement('span');
        hint.textContent = 'Drag on the image to select';
        const apply = document.createElement('button');
        apply.type = 'button';
        apply.textContent = 'Apply Crop';
        apply.addEventListener('click', applyCrop);
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.textContent = 'Cancel';
        cancel.addEventListener('click', () => { dragStart = dragCur = null; renderOverlay(); setActiveTool('move'); });
        host.append(hint, apply, cancel);
    }

    function showBrushControls(label) {
        setToolOptions('');
        const host = toolOptionsHost();
        if (!host) return;
        const hint = document.createElement('span');
        hint.textContent = label;
        const color = document.createElement('input');
        color.type = 'color';
        color.value = brushColor;
        color.setAttribute('aria-label', 'Brush color');
        color.addEventListener('input', e => { brushColor = e.target.value; });
        const size = document.createElement('input');
        size.type = 'range';
        size.min = '1'; size.max = '80'; size.value = String(brushSize);
        size.setAttribute('aria-label', 'Brush size');
        size.addEventListener('input', e => { brushSize = parseInt(e.target.value, 10); });
        host.append(hint, color, size);
    }

    function showSelectControls() {
        setToolOptions('');
        const host = toolOptionsHost();
        if (!host) return;

        const modeSel = document.createElement('select');
        modeSel.setAttribute('aria-label', 'Selection mode');
        for (const [val, lbl] of [['rect', 'Rectangle'], ['ellipse', 'Ellipse'], ['lasso', 'Lasso'], ['wand', 'Fuzzy wand'], ['smart', 'Smart select'], ['brush', 'Selection brush']]) {
            modeSel.add(new Option(lbl, val));
        }
        modeSel.value = selectMode;
        modeSel.addEventListener('change', () => { selectMode = modeSel.value; });

        const boolSel = document.createElement('select');
        boolSel.setAttribute('aria-label', 'Selection operation');
        for (const [val, lbl] of [['replace', 'Replace'], ['add', 'Add'], ['subtract', 'Subtract'], ['intersect', 'Intersect']]) {
            boolSel.add(new Option(lbl, val));
        }
        boolSel.value = selectBoolean;
        boolSel.addEventListener('change', () => { selectBoolean = boolSel.value; });

        const tol = document.createElement('input');
        tol.type = 'range';
        tol.min = '1'; tol.max = '120'; tol.value = String(selectTolerance);
        tol.setAttribute('aria-label', 'Selection tolerance');
        tol.addEventListener('input', () => { selectTolerance = Number(tol.value); });

        const invertBtn = document.createElement('button');
        invertBtn.type = 'button';
        invertBtn.className = 'pe-chip-btn';
        invertBtn.textContent = 'Invert';
        invertBtn.addEventListener('click', () => { ensureSelection().invert(); renderOverlay(); });

        const clearBtn = document.createElement('button');
        clearBtn.type = 'button';
        clearBtn.className = 'pe-chip-btn';
        clearBtn.textContent = 'Clear';
        clearBtn.addEventListener('click', () => { ensureSelection().clear(); renderOverlay(); });

        const toMaskBtn = document.createElement('button');
        toMaskBtn.type = 'button';
        toMaskBtn.className = 'pe-chip-btn';
        toMaskBtn.textContent = 'To mask';
        toMaskBtn.addEventListener('click', () => {
            const layer = doc?.getActiveLayer();
            if (!layer) return;
            pushHistory('Selection to mask');
            ensureSelection().toLayerMask(layer);
            renderCanvas();
        });

        host.append(modeSel, boolSel, tol, invertBtn, clearBtn, toMaskBtn);
    }

    function showRetouchControls() {
        setToolOptions('');
        const host = toolOptionsHost();
        if (!host) return;

        const modeSel = document.createElement('select');
        modeSel.setAttribute('aria-label', 'Retouch tool');
        for (const [val, lbl] of [
            ['eraser', 'Eraser'], ['heal', 'Spot heal'], ['clone', 'Clone stamp'],
            ['dodge', 'Dodge'], ['burn', 'Burn'], ['sponge', 'Sponge'],
            ['smudge', 'Smudge'], ['redeye', 'Red-eye'], ['gradient', 'Gradient'],
        ]) {
            modeSel.add(new Option(lbl, val));
        }
        modeSel.value = retouchMode;
        modeSel.addEventListener('change', () => { retouchMode = modeSel.value; });

        const size = document.createElement('input');
        size.type = 'range';
        size.min = '2'; size.max = '80'; size.value = String(brushSize);
        size.setAttribute('aria-label', 'Retouch size');
        size.addEventListener('input', () => { brushSize = parseInt(size.value, 10); });

        host.append(modeSel, size);
    }

    // ── Crop, Text, Arrow ───────────────────────────────────────────────────
    function applyCrop() {
        if (!doc || !dragStart || !dragCur) return;
        const x = Math.max(0, Math.min(dragStart.x, dragCur.x));
        const y = Math.max(0, Math.min(dragStart.y, dragCur.y));
        const w = Math.min(doc.width - x, Math.abs(dragCur.x - dragStart.x));
        const h = Math.min(doc.height - y, Math.abs(dragCur.y - dragStart.y));
        if (w < 8 || h < 8) {
            if (window.showToast) window.showToast('Selection too small', 'warning');
            return;
        }
        pushHistory('Crop');
        doc.crop(x, y, w, h);
        dragStart = dragCur = null;
        selection = new SelMod.SelectionMask(doc.width, doc.height);
        renderCanvas();
        setToolOptions('');
        fitImageToScreen();
        if (window.showToast) window.showToast('Cropped', 'success');
    }

    function ensureActiveRasterLayer() {
        let layer = doc?.getActiveLayer();
        if (!layer || layer.type !== 'raster') {
            layer = Layers.createRasterLayer({ width: doc.width, height: doc.height, name: 'Paint' });
            doc.addLayer(layer, true);
        }
        return layer;
    }

    function placeTextAt(pt, screenEv) {
        if (!doc) return;
        const input = document.createElement('input');
        input.type = 'text';
        input.placeholder = 'Type text, then Enter';
        input.className = 'pe-text-input';
        input.style.left = `${screenEv.clientX}px`;
        input.style.top = `${screenEv.clientY}px`;
        document.body.appendChild(input);
        setTimeout(() => input.focus(), 0);

        const commit = () => {
            const text = input.value.trim();
            input.remove();
            if (!text) return;
            pushHistory('Text');
            const fontPx = Math.max(16, Math.round(doc.width / 30)) + (brushSize * 2);
            const layer = Layers.createTextLayer({
                name: text.slice(0, 18),
                text,
                tx: pt.x,
                ty: pt.y,
                fontFamily: selectedFont,
                fontSize: fontPx,
                color: brushColor,
                width: doc.width,
                height: doc.height,
            });
            doc.addLayer(layer, true);
            renderCanvas();
            if (window.showToast) window.showToast('Text added', 'success');
        };
        input.addEventListener('keydown', e => {
            if (e.key === 'Enter') commit();
            if (e.key === 'Escape') input.remove();
            e.stopPropagation();
        });
        input.addEventListener('blur', () => { if (document.body.contains(input)) commit(); });
    }

    function drawArrow(context, from, to, color, width) {
        const head = Math.max(12, width * 3.5);
        const angle = Math.atan2(to.y - from.y, to.x - from.x);
        context.save();
        context.strokeStyle = color;
        context.fillStyle = color;
        context.lineWidth = width;
        context.lineCap = 'round';
        context.beginPath();
        context.moveTo(from.x, from.y);
        context.lineTo(to.x, to.y);
        context.stroke();
        context.beginPath();
        context.moveTo(to.x, to.y);
        context.lineTo(to.x - head * Math.cos(angle - Math.PI / 7), to.y - head * Math.sin(angle - Math.PI / 7));
        context.lineTo(to.x - head * Math.cos(angle + Math.PI / 7), to.y - head * Math.sin(angle + Math.PI / 7));
        context.closePath();
        context.fill();
        context.restore();
    }

    // ── Pointer Handling ────────────────────────────────────────────────────
    function onPointerDown(ev) {
        if (!doc) return;
        const pt = canvasPoint(ev);

        if (currentTool === 'sample') {
            const c = getCanvas();
            const imgData = getCtx().getImageData(0, 0, c.width, c.height);
            const sampled = TransformAnnotate.sampleEyedropper(imgData.data, c.width, c.height, pt.x, pt.y, sampleSize);
            brushColor = sampled.hex;
            setActiveTool('draw');
            return;
        }

        if (currentTool === 'crop' || currentTool === 'markup') {
            dragging = true;
            if (currentTool === 'markup') pushHistory('Arrow');
            dragStart = pt;
            dragCur = pt;
            renderOverlay();
            return;
        }

        if (currentTool === 'select') {
            const sel = ensureSelection();
            if (selectMode === 'wand') {
                const c = getCanvas();
                const rgba = getCtx().getImageData(0, 0, c.width, c.height).data;
                const mask = SelectTools.magicWandSelect(rgba, c.width, c.height, pt.x, pt.y, {
                    tolerance: selectTolerance,
                    contiguous: selectContiguous,
                });
                sel.applyIncoming(mask, selectBoolean);
                renderOverlay();
                return;
            }
            if (selectMode === 'smart') {
                const c = getCanvas();
                const rgba = getCtx().getImageData(0, 0, c.width, c.height).data;
                const mask = SelectTools.quickSmartSelect(rgba, c.width, c.height, [pt], {
                    tolerance: selectTolerance,
                });
                sel.applyIncoming(mask, selectBoolean);
                renderOverlay();
                return;
            }
            dragging = true;
            dragStart = pt;
            dragCur = pt;
            if (selectMode === 'lasso') lassoPoints = [pt];
            if (selectMode === 'brush') {
                lastDrawnPt = pt;
                SelectTools.paintSelectionBrush(sel.data, doc.width, doc.height, pt.x, pt.y, pt.x, pt.y, {
                    radius: brushSize,
                    hardness: brushHardness,
                    subtract: selectBoolean === 'subtract',
                });
                renderOverlay();
            }
            return;
        }

        if (currentTool === 'draw') {
            dragging = true;
            pushHistory(editingMask ? 'Paint mask' : 'Brush');
            strokePoints = [pt];
            lastDrawnPt = pt;
            const layer = ensureActiveRasterLayer();
            if (editingMask && layer.mask) {
                Layers.paintLayerMask(layer.mask, pt.x, pt.y, brushSize, brushHardness, brushColor === '#000000' ? 0 : 255, 1);
            } else {
                PaintRetouch.stampBrushDab(layer, pt.x, pt.y, {
                    size: brushSize * 2,
                    color: brushColor,
                    hardness: brushHardness,
                    opacity: brushOpacity,
                    selectionMask: selection && selection.hasSelection() ? selection : null,
                });
            }
            renderCanvas();
            return;
        }

        if (currentTool === 'retouch') {
            if (retouchMode === 'clone' && ev.altKey) {
                cloneSource = pt;
                if (window.showToast) window.showToast('Clone source set', 'info');
                return;
            }
            dragging = true;
            dragStart = pt;
            lastDrawnPt = pt;
            pushHistory(retouchMode);
            if (retouchMode === 'clone') {
                const layer = ensureActiveRasterLayer();
                cloneSnapshot = layer.pixels ? new Uint8ClampedArray(layer.pixels) : null;
                cloneSnapshotW = layer.width;
                cloneSnapshotH = layer.height;
            }
            if (retouchMode !== 'gradient') {
                applyRetouchDab(pt);
                renderCanvas();
            }
            return;
        }

        if (currentTool === 'text') {
            placeTextAt(pt, ev);
            return;
        }

        if (currentTool === 'move') {
            panStart = { x: ev.clientX - panOffset.x, y: ev.clientY - panOffset.y };
        }
    }

    function applyRetouchDab(pt) {
        const layer = ensureActiveRasterLayer();
        const sel = selection && selection.hasSelection() ? selection : null;
        if (retouchMode === 'eraser') {
            PaintRetouch.stampBrushDab(layer, pt.x, pt.y, {
                size: brushSize * 2,
                erase: true,
                hardness: brushHardness,
                opacity: brushOpacity,
                selectionMask: sel,
            });
        } else if (retouchMode === 'heal') {
            PaintRetouch.spotHealDab(layer, pt.x, pt.y, {
                size: brushSize * 2,
                selectionMask: sel,
            });
        } else if (retouchMode === 'clone' && cloneSource) {
            const snap = cloneSnapshot || layer.pixels;
            const sw = cloneSnapshot ? cloneSnapshotW : layer.width;
            const sh = cloneSnapshot ? cloneSnapshotH : layer.height;
            const offX = dragStart ? pt.x - dragStart.x : 0;
            const offY = dragStart ? pt.y - dragStart.y : 0;
            PaintRetouch.cloneStampDab(layer, snap, sw, sh, pt.x, pt.y, cloneSource.x + offX, cloneSource.y + offY, {
                size: brushSize * 2,
                opacity: brushOpacity,
                selectionMask: sel,
            });
        } else if (retouchMode === 'dodge' || retouchMode === 'burn' || retouchMode === 'sponge') {
            PaintRetouch.dodgeBurnSpongeDab(layer, pt.x, pt.y, {
                mode: retouchMode,
                size: brushSize * 2,
                strength: 0.25,
                selectionMask: sel,
            });
        } else if (retouchMode === 'smudge' && lastDrawnPt) {
            PaintRetouch.smudgeBlurSharpenDab(layer, pt.x, pt.y, lastDrawnPt.x, lastDrawnPt.y, {
                mode: 'smudge',
                size: brushSize * 2,
                selectionMask: sel,
            });
        } else if (retouchMode === 'redeye') {
            PaintRetouch.redEyeReduceRect(layer,
                Math.max(0, Math.round(pt.x - brushSize)),
                Math.max(0, Math.round(pt.y - brushSize)),
                Math.min(layer.width - 1, Math.round(pt.x + brushSize)),
                Math.min(layer.height - 1, Math.round(pt.y + brushSize))
            );
        }
    }

    function onPointerMove(ev) {
        if (currentTool === 'move' && panStart) {
            viewRevision++;
            panOffset = { x: ev.clientX - panStart.x, y: ev.clientY - panStart.y };
            applyCanvasTransform();
            return;
        }
        if (!dragging || !doc) return;
        const pt = canvasPoint(ev);
        if (currentTool === 'crop' || currentTool === 'markup') {
            dragCur = pt;
            renderOverlay();
        } else if (currentTool === 'select') {
            dragCur = pt;
            if (selectMode === 'lasso') lassoPoints.push(pt);
            if (selectMode === 'brush') {
                const prev = lastDrawnPt || pt;
                SelectTools.paintSelectionBrush(ensureSelection().data, doc.width, doc.height, prev.x, prev.y, pt.x, pt.y, {
                    radius: brushSize,
                    hardness: brushHardness,
                    subtract: selectBoolean === 'subtract',
                });
                lastDrawnPt = pt;
            }
            renderOverlay();
        } else if (currentTool === 'draw') {
            const layer = ensureActiveRasterLayer();
            if (editingMask && layer.mask) {
                Layers.paintLayerMask(layer.mask, pt.x, pt.y, brushSize, brushHardness, brushColor === '#000000' ? 0 : 255, 1);
            } else {
                PaintRetouch.stampBrushStroke(layer, [lastDrawnPt || pt, pt], {
                    size: brushSize * 2,
                    color: brushColor,
                    hardness: brushHardness,
                    opacity: brushOpacity,
                    selectionMask: selection && selection.hasSelection() ? selection : null,
                });
            }
            lastDrawnPt = pt;
            strokePoints.push(pt);
            renderCanvas();
        } else if (currentTool === 'retouch' && retouchMode !== 'gradient') {
            applyRetouchDab(pt);
            lastDrawnPt = pt;
            renderCanvas();
        }
    }

    function onPointerUp() {
        if (currentTool === 'move') { panStart = null; return; }
        if (!dragging || !doc) return;
        dragging = false;

        if (currentTool === 'select') {
            const sel = ensureSelection();
            if (selectMode === 'rect' && dragStart && dragCur) {
                const mask = SelectTools.createRectSelection(doc.width, doc.height, dragStart.x, dragStart.y, dragCur.x, dragCur.y);
                sel.applyIncoming(mask, selectBoolean);
            } else if (selectMode === 'ellipse' && dragStart && dragCur) {
                const mask = SelectTools.createEllipseSelection(doc.width, doc.height, dragStart.x, dragStart.y, dragCur.x, dragCur.y);
                sel.applyIncoming(mask, selectBoolean);
            } else if (selectMode === 'lasso' && lassoPoints.length > 2) {
                const mask = SelectTools.createPolygonSelection(doc.width, doc.height, lassoPoints);
                sel.applyIncoming(mask, selectBoolean);
                lassoPoints = [];
            }
            dragStart = dragCur = null;
            renderOverlay();
            return;
        }

        if (currentTool === 'markup' && dragStart && dragCur) {
            const dist = Math.hypot(dragCur.x - dragStart.x, dragCur.y - dragStart.y);
            if (dist > 8) {
                const layer = ensureActiveRasterLayer();
                const off = document.createElement('canvas');
                off.width = layer.width;
                off.height = layer.height;
                const octx = off.getContext('2d');
                octx.putImageData(new ImageData(new Uint8ClampedArray(layer.pixels), layer.width, layer.height), 0, 0);
                drawArrow(octx, dragStart, dragCur, brushColor, Math.max(3, brushSize));
                layer.pixels = new Uint8ClampedArray(octx.getImageData(0, 0, layer.width, layer.height).data);
                renderCanvas();
                if (window.showToast) window.showToast('Arrow added', 'success');
            } else {
                dropLastHistory();
            }
            dragStart = dragCur = null;
            renderOverlay();
            return;
        }

        if (currentTool === 'retouch' && retouchMode === 'gradient' && dragStart && dragCur) {
            const layer = ensureActiveRasterLayer();
            PaintRetouch.renderGradientFill(layer, dragStart.x, dragStart.y, dragCur.x, dragCur.y, {
                startColor: brushColor, endColor: bgColor, opacity: brushOpacity,
                selectionMask: selection && selection.hasSelection() ? selection : null,
            });
            dragStart = dragCur = null;
            renderCanvas();
        }
        cloneSnapshot = null;
        lastDrawnPt = null;
    }

    // ── Photo Loading & Sliding Window Filmstrip ────────────────────────────
    function initDocumentFromImage(loadedImg, name = 'Photo') {
        const w = loadedImg.naturalWidth || loadedImg.width;
        const h = loadedImg.naturalHeight || loadedImg.height;
        const off = document.createElement('canvas');
        off.width = w;
        off.height = h;
        const octx = off.getContext('2d');
        octx.drawImage(loadedImg, 0, 0);
        const pixels = new Uint8ClampedArray(octx.getImageData(0, 0, w, h).data);

        originalBasePixels = new Uint8ClampedArray(pixels);
        originalBaseSize = { width: w, height: h };

        doc = new DocMod.EditorDocument({
            name,
            width: w,
            height: h,
            layers: [Layers.createRasterLayer({ name: 'Photo', width: w, height: h, pixels })],
        });
        selection = new SelMod.SelectionMask(w, h);
        editingMask = false;
        compareActive = false;
        resetHistory('Open');
        syncInputsFromDoc();
        renderCanvas();
        fitImageToScreen();
    }

    function loadPhoto(item) {
        const revision = ++loadRevision;
        const c = getCanvas();
        if (!c || !item) return;
        doc = null;
        resetHistory('Open');
        dragStart = dragCur = null;
        clearAiButtonVisuals();

        originalImageSrc = window.sanitizePath(item.path);

        const loaded = new Image();
        loaded.crossOrigin = 'anonymous';
        loaded.onload = async () => {
            if (revision !== loadRevision) return;
            initDocumentFromImage(loaded, item.name || 'Photo');
            const initialView = viewRevision;
            try {
                const boxes = await window.photoBoxes(item);
                if (revision !== loadRevision || initialView !== viewRevision || !boxes.length) return;
                const area = c.parentElement.getBoundingClientRect();
                const frame = window.PhotoFraming.frameImage(
                    { width: c.width, height: c.height }, { width: area.width, height: area.height }, boxes);
                const centre = { x: (area.width / 2 - frame.x) / frame.scale, y: (area.height / 2 - frame.y) / frame.scale };
                zoom = Math.min(window.PhotoFraming.MAX_ZOOM, frame.scale);
                panOffset = { x: (c.width / 2 - centre.x) * zoom, y: (c.height / 2 - centre.y) * zoom };
                el('photo-editor-zoom').value = String(zoom);
                el('photo-editor-zoom-val').textContent = Math.round(zoom * 100) + '%';
                applyCanvasTransform();
            } catch (error) { window.showToast(`People unavailable: ${error.message}`); }
        };
        let fallbackAttempted = false;
        loaded.onerror = async () => {
            if (!fallbackAttempted) {
                fallbackAttempted = true;
                try {
                    const converted = await window.electronAPI.convertedPhoto(item.path);
                    if (revision === loadRevision) {
                        originalImageSrc = converted;
                        loaded.src = converted;
                        if (window.showToast) window.showToast('Editing a gateway-converted copy; the original is unchanged.');
                    }
                    return;
                } catch (error) {
                    if (revision === loadRevision && window.showToast) window.showToast(`Failed to load image: ${error.message}`, 'error');
                }
            } else if (revision === loadRevision && window.showToast) window.showToast('Failed to load image: ' + item.name, 'error');
        };
        loaded.src = originalImageSrc;

        const title = el('photo-editor-title');
        if (title) { title.textContent = item.name || ''; title.title = item.path || ''; }
    }

    function populateFilmstrip() {
        filmstripEl = el('photo-editor-filmstrip');
        if (!filmstripEl) return;
        filmstripEl.innerHTML = '';
        if (!currentPhotos.length) return;

        const total = currentPhotos.length;
        const half = Math.floor(FILMSTRIP_WINDOW_SIZE / 2);
        let startIdx = Math.max(0, currentPhotoIndex - half);
        let endIdx = Math.min(total, startIdx + FILMSTRIP_WINDOW_SIZE);
        if (endIdx - startIdx < FILMSTRIP_WINDOW_SIZE) startIdx = Math.max(0, endIdx - FILMSTRIP_WINDOW_SIZE);

        if (startIdx > 0) {
            const leftBtn = document.createElement('button');
            leftBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12.5 4.5L7 10l5.5 5.5"/></svg>';
            leftBtn.title = `Previous (${startIdx} more)`;
            leftBtn.setAttribute('aria-label', leftBtn.title);
            leftBtn.className = 'editor-filmstrip-nav';
            leftBtn.addEventListener('click', () => goToPhoto(Math.max(0, currentPhotoIndex - FILMSTRIP_WINDOW_SIZE)));
            filmstripEl.appendChild(leftBtn);
        }

        for (let idx = startIdx; idx < endIdx; idx++) {
            const p = currentPhotos[idx];
            const thumb = document.createElement('img');
            const button = document.createElement('button');
            thumb.src = p.thumbnail ? window.sanitizePath(p.thumbnail) : window.sanitizePath(p.path);
            thumb.loading = 'lazy';
            thumb.alt = '';
            button.className = 'editor-filmstrip-item';
            button.setAttribute('aria-label', p.name || 'Photo');
            button.setAttribute('aria-pressed', String(idx === currentPhotoIndex));
            if (idx === currentPhotoIndex) button.classList.add('is-active');
            button.addEventListener('click', () => goToPhoto(idx));
            button.appendChild(thumb);
            filmstripEl.appendChild(button);
        }

        if (endIdx < total) {
            const rightBtn = document.createElement('button');
            rightBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M7.5 4.5L13 10l-5.5 5.5"/></svg>';
            rightBtn.title = `Next (${total - endIdx} more)`;
            rightBtn.setAttribute('aria-label', rightBtn.title);
            rightBtn.className = 'editor-filmstrip-nav';
            rightBtn.addEventListener('click', () => goToPhoto(Math.min(total - 1, currentPhotoIndex + FILMSTRIP_WINDOW_SIZE)));
            filmstripEl.appendChild(rightBtn);
        }
    }

    // ── Legacy AI Toggle/Revert ─────────────────────────────────────────────
    async function toggleAiAction(actionName, ipcFn, args, label) {
        const item = currentPhotos[currentPhotoIndex];
        if (!item || !ipcFn) return;
        const revision = loadRevision;
        const buttonId = `pe-btn-${actionName}`;
        const button = el(buttonId);

        if (activeAiEffect === buttonId) {
            pushHistory(`Remove ${label}`);
            const prev = new Image();
            prev.crossOrigin = 'anonymous';
            prev.onload = () => {
                if (revision !== loadRevision) return;
                initDocumentFromImage(prev, item.name || 'Photo');
                clearAiButtonVisuals();
                if (window.showToast) window.showToast(`Reverted ${label} to original`, 'info');
            };
            prev.src = originalImageSrc;
            return;
        }

        const cacheKey = `${item.path}:${actionName}`;
        if (aiEnhanceCache.has(cacheKey)) {
            const cachedPath = aiEnhanceCache.get(cacheKey);
            pushHistory(label);
            const enhancedImg = new Image();
            enhancedImg.crossOrigin = 'anonymous';
            enhancedImg.onload = () => {
                if (revision !== loadRevision) return;
                const w = enhancedImg.naturalWidth || enhancedImg.width;
                const h = enhancedImg.naturalHeight || enhancedImg.height;
                const off = document.createElement('canvas');
                off.width = w; off.height = h;
                off.getContext('2d').drawImage(enhancedImg, 0, 0);
                const px = new Uint8ClampedArray(off.getContext('2d').getImageData(0, 0, w, h).data);
                doc.width = w; doc.height = h;
                doc.layers = [Layers.createRasterLayer({ name: label, width: w, height: h, pixels: px })];
                doc.activeLayerId = doc.layers[0].id;
                setAiButtonApplied(buttonId);
                renderCanvas();
                fitImageToScreen();
                if (window.showToast) window.showToast(`Applied cached ${label} ✓`, 'success');
            };
            enhancedImg.src = window.sanitizePath(cachedPath);
            return;
        }

        if (button) button.style.opacity = '0.5';
        if (window.showToast) window.showToast(`${label}… running in background`, 'info');
        try {
            const result = await ipcFn(...args);
            if (button) button.style.opacity = '1';
            if (revision !== loadRevision) return;
            if (result && result.success && result.path) {
                aiEnhanceCache.set(cacheKey, result.path);
                pushHistory(label);
                const enhancedImg = new Image();
                enhancedImg.crossOrigin = 'anonymous';
                enhancedImg.onload = () => {
                    if (revision !== loadRevision) return;
                    const w = enhancedImg.naturalWidth || enhancedImg.width;
                    const h = enhancedImg.naturalHeight || enhancedImg.height;
                    const off = document.createElement('canvas');
                    off.width = w; off.height = h;
                    off.getContext('2d').drawImage(enhancedImg, 0, 0);
                    const px = new Uint8ClampedArray(off.getContext('2d').getImageData(0, 0, w, h).data);
                    doc.width = w; doc.height = h;
                    doc.layers = [Layers.createRasterLayer({ name: label, width: w, height: h, pixels: px })];
                    doc.activeLayerId = doc.layers[0].id;
                    setAiButtonApplied(buttonId);
                    renderCanvas();
                    fitImageToScreen();
                    if (window.showToast) window.showToast(`${label} applied successfully! ✓`, 'success');
                };
                enhancedImg.onerror = () => { if (window.showToast) window.showToast('Failed to load enhanced image file', 'error'); };
                enhancedImg.src = window.sanitizePath(result.path);
            } else if (window.showToast) {
                window.showToast(`${label} failed: ${result?.error || 'Unknown error'}`, 'error');
            }
        } catch (e) {
            if (button) button.style.opacity = '1';
            if (window.showToast) window.showToast(`${label} error: ${e.message}`, 'error');
        }
    }

    // ── Tool Switching ──────────────────────────────────────────────────────
    function setPanelsHidden(hidden) {
        const modal = el('photo-editor-modal');
        const button = el('photo-editor-panels');
        if (modal) modal.classList.toggle('editor-panels-hidden', hidden);
        if (button) {
            button.setAttribute('aria-pressed', String(hidden));
            button.title = hidden ? 'Show panels (\\)' : 'Hide panels (\\)';
            button.setAttribute('aria-label', hidden ? 'Show panels' : 'Hide panels');
        }
        if (window.appSettings && window.appSettings.editorPanelsHidden !== hidden) {
            window.appSettings.editorPanelsHidden = hidden;
            window.electronAPI?.saveSettings?.(window.appSettings);
        }
        requestAnimationFrame(() => { if (doc) fitImageToScreen(); });
    }

    function setActiveTool(tool) {
        if (tool === 'rotate') {
            if (!doc) return;
            pushHistory('Rotate');
            doc.rotate90(true);
            selection = new SelMod.SelectionMask(doc.width, doc.height);
            renderCanvas();
            fitImageToScreen();
            return;
        }
        if (tool === 'flip') {
            if (!doc) return;
            pushHistory('Flip');
            doc.flip(true);
            renderCanvas();
            return;
        }
        if (tool === 'fit-screen') {
            fitImageToScreen();
            return;
        }
        if (tool === 'ai-upscale') {
            const item = currentPhotos[currentPhotoIndex];
            if (item && window.electronAPI?.enhanceImageRealESRGAN) {
                toggleAiAction('ai-upscale', window.electronAPI.enhanceImageRealESRGAN, [item.path], 'Real-ESRGAN 4x');
            }
            return;
        }
        if (tool === 'ai-denoise') {
            const item = currentPhotos[currentPhotoIndex];
            if (item && window.electronAPI?.enhanceImageMagick) {
                toggleAiAction('ai-denoise', window.electronAPI.enhanceImageMagick, [item.path, 'denoise'], 'Denoise');
            }
            return;
        }
        if (tool === 'ai-edge') {
            const item = currentPhotos[currentPhotoIndex];
            if (item && window.electronAPI?.enhanceImageMagick) {
                toggleAiAction('ai-edge', window.electronAPI.enhanceImageMagick, [item.path, 'edge'], 'Edge detect');
            }
            return;
        }

        currentTool = tool;
        dragStart = dragCur = null;
        const info = TOOL_INFO[tool] || { name: tool, hint: '' };
        const title = el('photo-editor-tool-name');
        const hint = el('photo-editor-tool-hint');
        if (title) title.textContent = info.name;
        if (hint) hint.textContent = info.hint;
        document.querySelectorAll('.photo-tool:not(.pe-ai-action-btn)').forEach(btn => {
            const isActive = btn.dataset.tool === tool;
            btn.classList.toggle('is-active', isActive);
            btn.setAttribute('aria-pressed', String(isActive));
        });

        const adjPanel = el('photo-editor-adjustments');
        const fxPanel = el('photo-editor-effects');
        const aiPanel = el('photo-editor-ai');
        if (adjPanel) adjPanel.style.display = (tool === 'exposure' || tool === 'adjust' || tool === 'filters') ? 'flex' : 'none';
        if (fxPanel) fxPanel.style.display = tool === 'effects' ? 'flex' : 'none';
        if (aiPanel) aiPanel.style.display = tool === 'ai-tools' ? 'flex' : 'none';

        if (tool === 'adjust') {
            buildPresetsUi();
            renderHistogramAndCurves();
        } else if (tool === 'effects') {
            buildEffectsPanel();
        } else if (tool === 'ai-tools') {
            buildAiPanel();
            refreshAiStatus();
        }

        document.querySelectorAll('#photo-editor-modal [data-options]').forEach(group => {
            group.hidden = !group.dataset.options.split(' ').includes(tool);
        });

        const c = getCanvas();
        if (c) c.style.cursor = { move: 'grab', crop: 'crosshair', select: 'crosshair', draw: 'crosshair', retouch: 'crosshair', markup: 'crosshair', text: 'text', sample: 'crosshair' }[tool] || 'default';

        if (tool === 'crop') showCropControls();
        else if (tool === 'select') showSelectControls();
        else if (tool === 'retouch') showRetouchControls();
        else if (tool === 'draw') showBrushControls('Brush');
        else if (tool === 'markup') showBrushControls('Arrow');
        else if (tool === 'text') showBrushControls('Text color/size');
        else setToolOptions('');
    }

    // ── Save & Document Actions ─────────────────────────────────────────────
    async function saveImage() {
        const c = getCanvas();
        if (!c || !doc) return false;
        renderCanvas();
        const item = currentPhotos[currentPhotoIndex];
        try {
            const res = await window.electronAPI.saveEditedImage({
                originalPath: item ? item.path : null,
                dataUrl: c.toDataURL('image/png'),
            });
            if (res && res.success) {
                history.markSaved();
                syncHistoryUi();
                if (window.showToast) window.showToast(`Saved copy: ${res.outputPath}`, 'success');
                if (typeof window.renderAlbums === 'function' && window.currentTab === 'photoalbums') window.renderAlbums();
                else if (typeof window.applyFilters === 'function') window.applyFilters();
                return true;
            }
            if (window.showToast) window.showToast('Save failed: ' + ((res && res.error) || 'unknown'), 'error');
        } catch (e) {
            if (window.showToast) window.showToast('Save failed: ' + e.message, 'error');
        }
        return false;
    }

    async function handleOpenOrImport(asLayer = false) {
        if (!window.electronAPI?.editorOpenDialog) return;
        try {
            const chosen = await window.electronAPI.editorOpenDialog({});
            if (!chosen || chosen.canceled || !chosen.doc) return;
            const parsedDoc = DocMod.EditorDocument.fromFormatDocument(chosen.doc);
            if (asLayer && doc) {
                pushHistory('Import layer');
                const flat = parsedDoc.composite(renderEngine.applyAdjustments.bind(renderEngine));
                const imported = Layers.createRasterLayer({
                    name: parsedDoc.name || 'Imported',
                    width: parsedDoc.width,
                    height: parsedDoc.height,
                    pixels: flat,
                });
                doc.addLayer(imported, true);
                renderCanvas();
            } else {
                doc = parsedDoc;
                originalBasePixels = new Uint8ClampedArray(doc.composite(null));
                originalBaseSize = { width: doc.width, height: doc.height };
                selection = new SelMod.SelectionMask(doc.width, doc.height);
                resetHistory('Open');
                syncInputsFromDoc();
                renderCanvas();
                fitImageToScreen();
            }
        } catch (err) {
            if (window.showToast) window.showToast(`Open failed: ${err.message}`, 'error');
        }
    }

    async function handleExport(projectOnly = false) {
        if (!doc || !window.electronAPI?.editorExportDialog) return;
        try {
            const opts = projectOnly ? { format: 'vpdoc', quality: 100, bitDepth: 8, embedIcc: true } : await Dialogs.showExportDialog(doc);
            if (!opts) return;
            const ext = String(opts.format || 'png').replace(/^\./, '').toLowerCase();
            const baseName = String(doc.name || 'untitled').replace(/\.[^.]+$/, '');
            const out = await window.electronAPI.editorExportDialog({
                doc: doc.toFormatDocument(renderEngine.applyAdjustments.bind(renderEngine)),
                defaultPath: `${baseName}.${ext}`,
                options: {
                    format: ext,
                    quality: opts.quality,
                    bitDepth: opts.bitDepth,
                    embedIcc: opts.embedIcc,
                    dataUrl: getCanvas().toDataURL('image/png'),
                },
            });
            if (!out || out.canceled) return;
            history.markSaved();
            syncHistoryUi();
            if (window.showToast) window.showToast(`Exported: ${out.outputPath}`, 'success');
        } catch (err) {
            if (window.showToast) window.showToast(`Export failed: ${err.message}`, 'error');
        }
    }

    // ── Leaving with Unsaved Changes ────────────────────────────────────────
    function editorOpen() {
        const modal = el('photo-editor-modal');
        return !!modal && modal.style.display === 'flex';
    }

    function confirmLeave(action) {
        if (!isDirty()) return Promise.resolve(true);
        return new Promise(resolve => {
            const dialog = document.createElement('dialog');
            dialog.className = 'pl-dialog vp-confirm';
            dialog.setAttribute('aria-labelledby', 'pe-leave-title');
            const name = currentPhotos[currentPhotoIndex]?.name || doc?.name || 'this photo';
            const p = document.createElement('p');
            p.id = 'pe-leave-title';
            const strong = document.createElement('b');
            strong.className = 'pl-info__name';
            strong.textContent = name;
            const line = document.createElement('span');
            line.textContent = 'has unsaved changes.';
            const ask = document.createElement('span');
            ask.textContent = action === 'close' ? 'Close the editor without saving them?'
                : action === 'quit' ? 'Close Vault Photos without saving them?' : 'Open another photo without saving them?';
            p.append(strong, ' ', line, document.createElement('br'), ask);
            const actions = document.createElement('div');
            actions.className = 'vp-confirm__actions';
            const button = (label, value, cls) => {
                const b = document.createElement('button');
                b.type = 'button'; b.textContent = label; b.dataset.value = value;
                if (cls) b.className = cls;
                b.addEventListener('click', () => dialog.close(value));
                actions.append(b);
                return b;
            };
            const keep = button('Keep editing', 'keep');
            button('Discard changes', 'discard', 'is-danger');
            button('Save copy', 'save', 'is-primary');
            dialog.append(p, actions);
            document.body.append(dialog);
            dialog.addEventListener('close', async () => {
                const choice = dialog.returnValue;
                dialog.remove();
                if (choice === 'discard') resolve(true);
                else if (choice === 'save') resolve(await saveImage());
                else resolve(false);
            });
            dialog.showModal();
            keep.focus();
        });
    }

    async function closeEditor() {
        if (!(await confirmLeave('close'))) return;
        const modal = el('photo-editor-modal');
        if (modal) modal.style.display = 'none';
        if (antsFrame) { cancelAnimationFrame(antsFrame); antsFrame = 0; }
        resetHistory('Open');
        window.setPhotosBackgroundInert(false);
        if (returnFocus && returnFocus.isConnected) returnFocus.focus();
    }

    async function goToPhoto(index) {
        if (index === currentPhotoIndex || !currentPhotos[index]) return;
        if (!(await confirmLeave('switch'))) return;
        currentPhotoIndex = index;
        loadPhoto(currentPhotos[index]);
        populateFilmstrip();
    }

    function setStripOpen(open) {
        const strip = el('photo-editor-filmstrip');
        const button = el('photo-editor-strip');
        if (!strip) return;
        strip.hidden = !open;
        el('photo-editor-modal').classList.toggle('editor-strip-open', open);
        if (button) button.setAttribute('aria-pressed', String(open));
        window.appSettings.editorStripOpen = open;
        window.electronAPI.saveSettings(window.appSettings).catch(error => window.showToast(error.message));
    }

    // ── Event Wiring ────────────────────────────────────────────────────────
    function setupListeners() {
        el('photo-editor-close')?.addEventListener('click', closeEditor);
        el('photo-editor-undo')?.addEventListener('click', undo);
        el('photo-editor-redo')?.addEventListener('click', redo);
        el('photo-editor-save')?.addEventListener('click', saveImage);
        el('photo-editor-strip')?.addEventListener('click', () => setStripOpen(el('photo-editor-filmstrip').hidden));
        el('photo-editor-panels')?.addEventListener('click', () => setPanelsHidden(!el('photo-editor-modal').classList.contains('editor-panels-hidden')));

        let leaving = false;
        window.addEventListener('beforeunload', event => {
            if (!leaving && editorOpen() && isDirty()) { event.preventDefault(); event.returnValue = false; }
        });
        let askingToQuit = false;
        window.electronAPI?.onCloseRequested?.(async () => {
            if (askingToQuit || document.querySelector('dialog.vp-confirm')) return;
            askingToQuit = true;
            try {
                if (await confirmLeave('quit')) { leaving = true; window.electronAPI.closeWindow(); }
            } finally { askingToQuit = false; }
        });

        document.querySelectorAll('.photo-tool').forEach(btn => {
            btn.addEventListener('click', () => setActiveTool(btn.dataset.tool));
        });

        // Blend mode dropdown options
        const blendSel = el('pe-layer-blend');
        if (blendSel) {
            if (!blendSel.options.length) {
                for (const mode of Layers.BLEND_MODES) {
                    blendSel.add(new Option(mode, mode));
                }
            }
            blendSel.addEventListener('change', () => {
                const layer = doc?.getActiveLayer();
                if (!layer) return;
                pushHistory('Blend mode');
                layer.blendMode = blendSel.value;
                renderCanvas();
            });
        }
        let slidingOpacity = false;
        el('pe-layer-opacity')?.addEventListener('input', e => {
            const layer = doc?.getActiveLayer();
            if (!layer) return;
            if (!slidingOpacity) {
                pushHistory('Layer opacity');
                slidingOpacity = true;
            }
            layer.opacity = Number(e.target.value);
            renderCanvas();
        });
        el('pe-layer-opacity')?.addEventListener('change', () => { slidingOpacity = false; });

        // Layer toolbar actions
        el('pe-layer-add-raster')?.addEventListener('click', () => {
            if (!doc) return;
            pushHistory('New layer');
            doc.addLayer(Layers.createRasterLayer({ width: doc.width, height: doc.height }), true);
            renderCanvas();
        });
        el('pe-layer-add-adj')?.addEventListener('click', () => {
            if (!doc) return;
            pushHistory('New adjustment layer');
            doc.addLayer(Layers.createAdjustmentLayer({ name: 'Adjustments' }), true);
            renderCanvas();
        });
        el('pe-layer-add-text')?.addEventListener('click', () => {
            if (!doc) return;
            pushHistory('New text layer');
            doc.addLayer(Layers.createTextLayer({ text: 'Text', x: doc.width / 2, y: doc.height / 2, width: doc.width, height: doc.height }), true);
            renderCanvas();
        });
        el('pe-layer-add-shape')?.addEventListener('click', () => {
            if (!doc) return;
            pushHistory('New shape layer');
            doc.addLayer(Layers.createShapeLayer({
                kind: 'rect',
                x1: doc.width * 0.25,
                y1: doc.height * 0.25,
                x2: doc.width * 0.75,
                y2: doc.height * 0.75,
                width: doc.width,
                height: doc.height,
            }), true);
            renderCanvas();
        });
        el('pe-layer-mask')?.addEventListener('click', () => {
            const layer = doc?.getActiveLayer();
            if (!layer) return;
            pushHistory('Layer mask');
            if (!layer.mask) layer.mask = Layers.createLayerMask(doc.width, doc.height, 255);
            else layer.mask.enabled = !layer.mask.enabled;
            renderCanvas();
        });
        el('pe-layer-dup')?.addEventListener('click', () => {
            if (!doc) return;
            pushHistory('Duplicate layer');
            doc.duplicateLayer();
            renderCanvas();
        });
        el('pe-layer-merge')?.addEventListener('click', () => {
            if (!doc || doc.layers.length < 2) return;
            pushHistory('Merge down');
            doc.mergeDown(doc.activeLayerId, renderEngine.applyAdjustments.bind(renderEngine));
            renderCanvas();
        });
        el('pe-layer-del')?.addEventListener('click', () => {
            if (!doc || doc.layers.length < 2) return;
            pushHistory('Delete layer');
            doc.removeLayer(doc.activeLayerId);
            renderCanvas();
        });

        // Topbar document actions
        el('pe-act-new')?.addEventListener('click', async () => {
            const cfg = await Dialogs.showNewCanvasDialog();
            if (!cfg) return;
            doc = new DocMod.EditorDocument({
                name: cfg.name,
                width: cfg.width,
                height: cfg.height,
                dpi: cfg.dpi,
                colorSpace: cfg.colorSpace,
                background: cfg.background || 'white',
            });
            originalBasePixels = new Uint8ClampedArray(doc.composite(null));
            originalBaseSize = { width: doc.width, height: doc.height };
            selection = new SelMod.SelectionMask(doc.width, doc.height);
            resetHistory('New');
            renderCanvas();
            fitImageToScreen();
        });
        el('pe-act-open')?.addEventListener('click', () => handleOpenOrImport(false));
        el('pe-act-import-layer')?.addEventListener('click', () => handleOpenOrImport(true));
        el('pe-act-resize-img')?.addEventListener('click', async () => {
            if (!doc) return;
            const cfg = await Dialogs.showResizeImageDialog(doc);
            if (!cfg) return;
            pushHistory('Resize image');
            doc.resizeImage(cfg.width, cfg.height, cfg.method);
            selection = new SelMod.SelectionMask(doc.width, doc.height);
            renderCanvas();
            fitImageToScreen();
        });
        el('pe-act-resize-canvas')?.addEventListener('click', async () => {
            if (!doc) return;
            const cfg = await Dialogs.showResizeCanvasDialog(doc);
            if (!cfg) return;
            pushHistory('Resize canvas');
            doc.resizeCanvas(cfg.width, cfg.height, cfg.anchor, cfg.fill);
            selection = new SelMod.SelectionMask(doc.width, doc.height);
            renderCanvas();
            fitImageToScreen();
        });
        el('pe-act-color-profile')?.addEventListener('click', async () => {
            if (!doc) return;
            const cfg = await Dialogs.showColorProfileDialog(doc);
            if (!cfg) return;
            pushHistory('Color profile');
            if (cfg.operation === 'convert') doc.convertColorProfile(cfg.colorSpace);
            else doc.assignColorProfile(cfg.colorSpace);
            doc.softProofSpace = cfg.softProofSpace || 'srgb';
            doc.gamutWarning = !!cfg.gamutWarning;
            renderCanvas();
        });
        el('pe-act-export')?.addEventListener('click', () => handleExport(false));
        el('pe-act-save-proj')?.addEventListener('click', () => handleExport(true));
        el('pe-act-compare')?.addEventListener('click', e => {
            compareActive = !compareActive;
            e.currentTarget.setAttribute('aria-pressed', String(compareActive));
            renderCanvas();
        });
        el('pe-act-grid')?.addEventListener('click', e => {
            showGrid = !showGrid;
            e.currentTarget.setAttribute('aria-pressed', String(showGrid));
            renderOverlay();
        });
        el('pe-act-rulers')?.addEventListener('click', e => {
            showRulers = !showRulers;
            e.currentTarget.setAttribute('aria-pressed', String(showRulers));
            renderOverlay();
        });

        // Auto Enhance & LUT
        el('pe-auto-enhance')?.addEventListener('click', () => {
            const c = getCanvas();
            if (!doc || !c) return;
            pushHistory('Auto Enhance');
            const imgData = getCtx().getImageData(0, 0, c.width, c.height);
            const auto = Presets.analyzeAutoEnhance(imgData.data, c.width, c.height);
            Object.assign(getAdjustments(), auto);
            syncInputsFromDoc();
            renderCanvas();
        });
        el('pe-preset-intensity')?.addEventListener('input', e => {
            if (!doc) return;
            getAdjustments().presetIntensity = Number(e.target.value);
            renderCanvas();
        });
        el('pe-load-lut')?.addEventListener('click', async () => {
            if (!doc || !window.electronAPI?.editorLoadLutDialog) return;
            try {
                const res = await window.electronAPI.editorLoadLutDialog();
                if (!res || !res.text) return;
                pushHistory('Load LUT');
                getAdjustments().lut = Presets.loadCubeLutText(res.text);
                renderCanvas();
            } catch (err) {
                if (window.showToast) window.showToast(`LUT failed: ${err.message}`, 'error');
            }
        });
        el('pe-tone-map')?.addEventListener('change', e => {
            if (!doc) return;
            pushHistory('Tone map');
            getAdjustments().hdrToneMap = e.target.value;
            renderCanvas();
        });

        // Interactive Curves widget
        const curvesCanvas = el('pe-curves-canvas');
        el('pe-curves-channel')?.addEventListener('change', e => {
            activeCurveChannel = e.target.value;
            renderHistogramAndCurves();
        });
        if (curvesCanvas) {
            const curveCoords = e => {
                const r = curvesCanvas.getBoundingClientRect();
                return {
                    x: Math.min(1, Math.max(0, (e.clientX - r.left) / Math.max(1, r.width))),
                    y: Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / Math.max(1, r.height))),
                };
            };
            curvesCanvas.addEventListener('pointerdown', e => {
                if (!doc) return;
                curvesCanvas.setPointerCapture?.(e.pointerId);
                const { x, y } = curveCoords(e);
                pushHistory('Curves');
                const adj = getAdjustments();
                adj.curves = adj.curves || { rgb: Histogram.defaultCurvePoints(), r: Histogram.defaultCurvePoints(), g: Histogram.defaultCurvePoints(), b: Histogram.defaultCurvePoints() };
                const prev = Histogram.normalizeCurvePoints(adj.curves[activeCurveChannel]);
                const hitIdx = prev.findIndex(p => Math.abs(p.x - x) < 0.04);
                adj.curves[activeCurveChannel] = Histogram.addOrUpdateCurvePoint(prev, x, y, hitIdx);
                draggingCurveIdx = hitIdx !== -1
                    ? hitIdx
                    : adj.curves[activeCurveChannel].findIndex(p => Math.abs(p.x - Number(x.toFixed(4))) < 0.002);
                renderCanvas();
            });
            curvesCanvas.addEventListener('pointermove', e => {
                if (!doc || draggingCurveIdx < 0) return;
                const { x, y } = curveCoords(e);
                const adj = getAdjustments();
                if (!adj.curves || !adj.curves[activeCurveChannel]) return;
                adj.curves[activeCurveChannel] = Histogram.addOrUpdateCurvePoint(adj.curves[activeCurveChannel], x, y, draggingCurveIdx);
                renderCanvas();
            });
            window.addEventListener('pointerup', () => { draggingCurveIdx = -1; });
            window.addEventListener('pointercancel', () => { draggingCurveIdx = -1; });
        }

        // Canvas pointer events & drag-and-drop
        const c = getCanvas();
        if (c) {
            c.addEventListener('pointerdown', event => {
                if (event.button !== 0) return;
                event.preventDefault();
                c.setPointerCapture(event.pointerId);
                onPointerDown(event);
            });
            const viewport = c.parentElement;
            viewport.addEventListener('pointerdown', event => {
                if (event.button !== 0 || event.target !== viewport || currentTool !== 'move' || !doc) return;
                event.preventDefault();
                viewport.setPointerCapture(event.pointerId);
                onPointerDown(event);
            });
            viewport.addEventListener('dragover', event => {
                event.preventDefault();
                viewport.classList.add('is-drop-target');
            });
            viewport.addEventListener('dragleave', () => viewport.classList.remove('is-drop-target'));
            viewport.addEventListener('drop', event => {
                event.preventDefault();
                viewport.classList.remove('is-drop-target');
                const file = event.dataTransfer?.files?.[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onload = () => {
                    const im = new Image();
                    im.onload = () => {
                        if (doc) {
                            pushHistory('Drop layer');
                            const off = document.createElement('canvas');
                            off.width = im.width; off.height = im.height;
                            off.getContext('2d').drawImage(im, 0, 0);
                            const px = new Uint8ClampedArray(off.getContext('2d').getImageData(0, 0, im.width, im.height).data);
                            doc.addLayer(Layers.createRasterLayer({ name: file.name || 'Layer', width: im.width, height: im.height, pixels: px }), true);
                            renderCanvas();
                        } else {
                            initDocumentFromImage(im, file.name || 'Dropped');
                        }
                    };
                    im.src = reader.result;
                };
                reader.readAsDataURL(file);
            });

            window.addEventListener('pointermove', onPointerMove);
            window.addEventListener('pointerup', onPointerUp);
            window.addEventListener('pointercancel', onPointerUp);

            viewport.addEventListener('wheel', event => {
                event.preventDefault();
                viewRevision++;
                const rect = viewport.getBoundingClientRect();
                const point = { x: event.clientX - rect.left - rect.width / 2, y: event.clientY - rect.top - rect.height / 2 };
                const next = window.PhotoFraming.zoomAt({ scale: zoom, x: panOffset.x, y: panOffset.y },
                    point, zoom * (event.deltaY < 0 ? 1.15 : 1 / 1.15));
                zoom = next.scale; panOffset = { x: next.x, y: next.y };
                const zoomInput = el('photo-editor-zoom');
                const zoomVal = el('photo-editor-zoom-val');
                if (zoomInput) zoomInput.value = String(zoom);
                if (zoomVal) zoomVal.textContent = Math.round(zoom * 100) + '%';
                applyCanvasTransform();
            }, { passive: false });

            const indicator = document.createElement('div');
            indicator.className = 'cursor-indicator';
            viewport.appendChild(indicator);
            const setIndicator = () => {
                indicatorSize = window.markerSize('editorIndicatorSize');
                indicator.style.setProperty('--indicator-size', `${indicatorSize}px`);
            };
            setIndicator();
            window.addEventListener('photos-settings-ready', setIndicator);
            window.addEventListener('photos-marker-size', setIndicator);
            viewport.addEventListener('pointermove', event => {
                const rect = viewport.getBoundingClientRect();
                indicator.style.left = `${event.clientX - rect.left}px`;
                indicator.style.top = `${event.clientY - rect.top}px`;
                indicator.style.display = 'block';
            });
            viewport.addEventListener('pointerleave', () => { indicator.style.display = 'none'; });
        }

        const zoomInput = el('photo-editor-zoom');
        const zoomVal = el('photo-editor-zoom-val');
        if (zoomInput) {
            zoomInput.addEventListener('input', e => {
                const raw = parseFloat(e.target.value);
                zoom = Math.min(30, Math.max(0.001, raw));
                viewRevision++;
                if (zoomVal) zoomVal.textContent = Math.round(zoom * 100) + '%';
                applyCanvasTransform();
            });
        }

        // One undo step per slider gesture
        let slidingInput = null;
        const bindSlider = (input, key) => {
            if (!input) return;
            input.addEventListener('input', event => {
                if (!doc) return;
                if (slidingInput !== input) {
                    pushHistory(input.closest('label')?.firstChild?.textContent.trim() || key);
                    slidingInput = input;
                }
                getAdjustments()[key] = Number(event.target.value);
                renderCanvas();
            });
            input.addEventListener('change', () => { slidingInput = null; });
        };
        for (const key of LEGACY_SLIDERS) bindSlider(el(`pe-${key}`), key);
        for (const key of EXTRA_SLIDERS) bindSlider(el(EXTRA_SLIDER_IDS[key]), key);

        el('sample-size')?.addEventListener('input', event => { sampleSize = Number(event.target.value); });

        const fontSelect = el('font-select');
        const fontSearch = el('font-search');
        let fonts = [];
        function renderFonts() {
            const previous = selectedFont;
            fontSelect.replaceChildren();
            const visible = fonts.filter(name => name.toLocaleLowerCase().includes(fontSearch.value.toLocaleLowerCase()));
            if (!visible.includes(previous)) visible.unshift(previous);
            for (const font of visible) fontSelect.add(new Option(font, font));
            fontSelect.value = previous;
        }
        fontSelect?.addEventListener('change', () => { selectedFont = fontSelect.value; });
        fontSearch?.addEventListener('input', renderFonts);
        window.electronAPI.listFonts().then(result => { fonts = result; renderFonts(); })
            .catch(error => window.showToast(`Could not load installed fonts: ${error.message}`));

        function toggleFilter(btn, key) {
            if (!doc) return;
            pushHistory(btn.textContent.trim() || key);
            const adj = getAdjustments();
            adj[key] = adj[key] > 0 ? 0 : 1;
            btn.classList.toggle('is-on', adj[key] > 0);
            btn.setAttribute('aria-pressed', String(adj[key] > 0));
            renderCanvas();
        }
        el('pe-grayscale')?.addEventListener('click', e => toggleFilter(e.currentTarget, 'grayscale'));
        el('pe-sepia')?.addEventListener('click', e => toggleFilter(e.currentTarget, 'sepia'));
        el('pe-invert')?.addEventListener('click', e => toggleFilter(e.currentTarget, 'invert'));
        el('pe-reset')?.addEventListener('click', () => {
            if (!doc) return;
            pushHistory('Reset adjustments');
            resetLiveState();
            renderCanvas();
        });

        window.addEventListener('keydown', e => {
            const modal = el('photo-editor-modal');
            if (!editorOpen() || document.querySelector('dialog[open]')) return;
            const typing = ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName) &&
                !['range', 'color'].includes(document.activeElement?.type);
            if (e.key === 'Escape') {
                if (typing) return;
                e.stopPropagation();
                e.preventDefault();
                if (dragStart || dragCur) { dragStart = dragCur = null; dragging = false; renderOverlay(); }
                else if (selection && selection.hasSelection()) { selection.clear(); renderOverlay(); }
                else if (currentTool !== 'move') setActiveTool('move');
                return;
            }
            if (e.key === 'Tab') {
                const controls = [...modal.querySelectorAll('button:not(:disabled), select:not(:disabled), input:not(:disabled)')]
                    .filter(control => control.getClientRects().length);
                if (controls.length && e.shiftKey && document.activeElement === controls[0]) { e.preventDefault(); controls.at(-1).focus(); }
                else if (controls.length && !e.shiftKey && document.activeElement === controls.at(-1)) { e.preventDefault(); controls[0].focus(); }
                return;
            }
            const key = e.key.toLowerCase();
            if ((e.ctrlKey || e.metaKey) && !typing && (key === 'y' || (key === 'z' && e.shiftKey))) {
                e.preventDefault(); e.stopPropagation(); redo();
            } else if ((e.ctrlKey || e.metaKey) && !typing && key === 'z') {
                e.preventDefault(); e.stopPropagation(); undo();
            } else if ((e.ctrlKey || e.metaKey) && key === 's') {
                e.preventDefault(); e.stopPropagation(); saveImage();
            } else if (key === 'f' && !e.ctrlKey && !e.metaKey && !e.altKey && !typing) {
                setStripOpen(el('photo-editor-filmstrip').hidden);
            } else if (e.key === '\\' && !e.ctrlKey && !e.metaKey && !e.altKey && !typing) {
                e.preventDefault();
                setPanelsHidden(!el('photo-editor-modal').classList.contains('editor-panels-hidden'));
            }
        }, true);

        window.addEventListener('resize', () => {
            if (editorOpen() && doc) renderCanvas();
        });
    }

    // ── Global Entrypoint ───────────────────────────────────────────────────
    window.openPhotoEditor = function (item, allPhotos) {
        const modal = el('photo-editor-modal');
        if (!modal || !item) return;
        returnFocus = document.activeElement;
        window.setPhotosBackgroundInert(true);

        currentPhotos = Array.isArray(allPhotos) && allPhotos.length ? allPhotos : [item];
        currentPhotoIndex = currentPhotos.findIndex(p => p && p.path === item.path);
        if (currentPhotoIndex === -1) currentPhotoIndex = 0;

        modal.style.display = 'flex';
        const strip = !!window.appSettings.editorStripOpen && currentPhotos.length > 1;
        el('photo-editor-filmstrip').hidden = !strip;
        modal.classList.toggle('editor-strip-open', strip);
        el('photo-editor-strip').setAttribute('aria-pressed', String(strip));
        setPanelsHidden(!!window.appSettings.editorPanelsHidden);
        loadPhoto(currentPhotos[currentPhotoIndex]);
        populateFilmstrip();
        setActiveTool('move');
        el('photo-editor-close').focus();
    };

    setupListeners();
})();
