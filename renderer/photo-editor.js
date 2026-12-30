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
        Clipboard,
        Commands,
        Menu,
        Modes,
        Panel,
        Paths,
        Pen,
        Transform,
        Dialogs,
        Adjust,
        Crop,
        Objects,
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
    let compareActive = false;
    let showGrid = false;
    let showRulers = false;

    // An undo step holds the document and the selection; what a step did not change is shared with the one before
    const history = new HistoryMod.EditorHistory(HISTORY_MAX, (state, previous) => ({
        doc: state.doc.clone(previous?.doc),
        selection: state.selection.clone(previous?.selection),
    }));
    const renderEngine = new WebGLEngine.EditorRenderEngine();
    const aiController = new AiTools.AiToolsController(window.electronAPI);

    // Selection & Overlay animation
    let selection = null;
    let antsFrame = 0;
    let antsPhase = 0;
    let editingMask = false;
    let quickMask = false;
    let quickMaskLayer = null;  // { revision, canvas }: the red overlay, rebuilt when the selection changes
    let docSession = 0;         // changes when another document is opened, so late AI results are not applied to it
    let aiBusy = false;

    // Active sub-tool modes
    let selectMode = 'rect'; // rect | ellipse | lasso | object | wand | smart | brush
    let selectBoolean = 'replace'; // replace | add | subtract | intersect
    let selectTolerance = 28;
    let selectContiguous = true;
    let selectFeather = 0;
    let selectDrag = null;      // the marquee, lasso, selection-brush or outline drag under way
    let moveDrag = null;        // the layer or pixel move under way
    let lastMove = null;        // the finished move that the next one may continue
    let mode = null;            // Free Transform, Select and Mask… until it is applied or cancelled (editor/modes.js)
    let holding = false;        // the pointer is down in a mode or with the pen
    let aiPicture = null;       // { key, image }: the picture as the AI service got it, while the document is the same
    let foundObjects = null;    // { key, items }: what "Find objects" found in that picture
    let overViewport = false;
    let spaceHeld = false;

    let retouchMode = 'eraser'; // a key of RETOUCH
    let retouchTones = 'midtones'; // what dodge and burn work on
    let fillMode = 'bucket';    // bucket | linear | radial
    let fillTolerance = 32;
    let fillContiguous = true;
    let fillFades = false;      // a gradient ends in nothing instead of the background color
    let shapeKind = 'rect';     // rect | ellipse | line | arrow | callout
    let shapeFilled = false;
    let shapeWidth = 8;
    const textStyle = { fontSize: 0, fontWeight: '700', fontStyle: 'normal', align: 'left', strokeWidth: 0, strokeColor: '#000000' };
    let cloneSource = null;
    let cloneSnapshot = null;
    let cloneSnapshotW = 0;
    let cloneSnapshotH = 0;
    let brushColor = '#ff3355';
    let bgColor = '#ffffff';
    let brushSize = 24;         // across, in pixels of the picture
    let brushHardness = 0.7;
    let brushOpacity = 1;
    let dragging = false;
    let dragStart = null;
    let dragCur = null;
    let dragSquare = false;     // Shift is down: squares, circles and lines at 45 degrees
    let lastDrawnPt = null;
    let stroke = null;          // the brush or eraser stroke under way

    const TOOL_INFO = {
        move: { name: 'Hand', hint: 'Drag to move around the photo. Scroll to zoom.' },
        'move-layer': { name: 'Move', hint: 'Drag to move the layer or the selected pixels. Alt copies them, arrow keys nudge.' },
        select: { name: 'Select', hint: 'Shift adds, Alt subtracts, both intersect. Drag inside a selection to move it.' },
        crop: { name: 'Crop', hint: 'Drag over the photo or pull the handles. Enter applies.' },
        adjust: { name: 'Adjust', hint: '' },
        effects: { name: 'Effects', hint: '' },
        draw: { name: 'Brush', hint: '[ and ] change the size, Shift with them the hardness.' },
        retouch: { name: 'Retouch', hint: '' },
        fill: { name: 'Fill', hint: '' },
        markup: { name: 'Shape', hint: 'Drag to draw. Shift keeps it square or at 45°.' },
        text: { name: 'Text', hint: 'Click where the text goes, or click a text to change or drag it.' },
        sample: { name: 'Sample color', hint: 'Click the photo to pick up a colour.' },
        pen: { name: 'Pen', hint: 'Click for corners, drag for curves, click the first point to close. Ctrl moves points, Alt converts them.' },
        'ai-tools': { name: 'AI Vision', hint: '' },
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
            renderEngine.renderDocumentToCanvas(doc, c, { gamutProofSpace: doc.gamutWarning ? doc.softProofSpace : null });
        }

        renderOverlay();
        scheduleSideUiUpdate();
    }

    let renderFrame = 0;
    /** Render at most once per frame, for changes that follow the pointer. */
    function requestRender() {
        if (renderFrame) return;
        renderFrame = requestAnimationFrame(() => {
            renderFrame = 0;
            applyMoveDrag();
            mode?.beforeRender?.();
            renderCanvas();
        });
    }

    const adjust = (pixels, w, h, params) => renderEngine.applyAdjustments(pixels, w, h, params);

    /** The document's pixels without on-screen aids; `live: false` leaves the Adjust and Effects panels out. */
    function compositePixels({ live = true } = {}) {
        return doc.composite(adjust, { skipLive: !live });
    }

    /** What the canvas shows, for the tools that look at colours. */
    function visiblePixels() {
        const c = getCanvas();
        if (compareActive || doc.gamutWarning || c.width !== doc.width || c.height !== doc.height) return compositePixels();
        return getCtx().getImageData(0, 0, c.width, c.height).data;
    }

    /** The finished picture as a PNG: never the "before" view or the gamut warning. */
    function outputDataUrl() {
        const out = document.createElement('canvas');
        renderEngine.exact = true;
        renderEngine.renderDocumentToCanvas(doc, out);
        renderEngine.exact = false;
        return out.toDataURL('image/png');
    }

    /** The overlay covers the viewport, not the photo, so its size does not grow with the zoom. */
    function syncOverlaySize() {
        const ov = getOverlay();
        const scale = window.devicePixelRatio || 1;
        const width = Math.max(1, Math.round(ov.clientWidth * scale));
        const height = Math.max(1, Math.round(ov.clientHeight * scale));
        if (ov.width !== width) ov.width = width;
        if (ov.height !== height) ov.height = height;
    }

    function drawQuickMask(octx) {
        if (quickMaskLayer?.revision !== selection.revision) {
            const canvas = document.createElement('canvas');
            canvas.width = doc.width;
            canvas.height = doc.height;
            canvas.getContext('2d').putImageData(new ImageData(selection.buildQuickMaskOverlay(), doc.width, doc.height), 0, 0);
            quickMaskLayer = { revision: selection.revision, canvas };
        }
        octx.drawImage(quickMaskLayer.canvas, 0, 0);
    }

    /** The marquee between the two points of a drag; Shift keeps it square, Alt draws it from its centre. */
    function marqueeBox({ start: from0, cur, square, centred }) {
        const start = { x: Math.round(from0.x), y: Math.round(from0.y) };  // its edges lie on whole pixels
        let dx = Math.round(cur.x) - start.x, dy = Math.round(cur.y) - start.y;
        if (square) {
            const side = Math.max(Math.abs(dx), Math.abs(dy));
            dx = Math.sign(dx || 1) * side;
            dy = Math.sign(dy || 1) * side;
        }
        const from = centred ? { x: start.x - dx, y: start.y - dy } : start;
        return { x0: from.x, y0: from.y, x1: start.x + dx, y1: start.y + dy };
    }

    function drawSelectDrag(octx, px) {
        const { kind, points } = selectDrag;
        if (kind === 'outline') return;
        const path = new Path2D();
        if (kind === 'marquee') {
            const { x0, y0, x1, y1 } = marqueeBox(selectDrag);
            if (selectMode === 'ellipse') {
                path.ellipse((x0 + x1) / 2, (y0 + y1) / 2, Math.abs(x1 - x0) / 2, Math.abs(y1 - y0) / 2, 0, 0, Math.PI * 2);
            } else path.rect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
        } else {
            path.moveTo(points[0].x, points[0].y);
            for (const p of points) path.lineTo(p.x, p.y);
        }
        if (kind === 'brush') {
            octx.globalAlpha = 0.4;
            octx.lineCap = octx.lineJoin = 'round';
            octx.lineWidth = brushSize;
            octx.strokeStyle = selectDrag.mode === 'subtract' ? '#dc2626' : '#2f80ed';
            octx.stroke(path);
            return;
        }
        octx.lineWidth = 1.5 * px;
        octx.strokeStyle = '#111318';
        octx.stroke(path);
        octx.setLineDash([4 * px, 4 * px]);
        octx.strokeStyle = '#ffffff';
        octx.stroke(path);
    }

    function renderOverlay() {
        const ov = getOverlay();
        const octx = getOverlayCtx();
        const c = getCanvas();
        if (!ov || !octx || !c || !doc) return;
        if (currentTool === 'ai-tools') aiPanel.sync();
        syncOverlaySize();
        octx.setTransform(1, 0, 0, 1, 0, 0);
        octx.clearRect(0, 0, ov.width, ov.height);

        const photo = c.getBoundingClientRect();
        const view = ov.getBoundingClientRect();
        const scale = window.devicePixelRatio || 1;
        octx.setTransform(
            (photo.width / doc.width) * scale, 0, 0, (photo.height / doc.height) * scale,
            (photo.left - view.left) * scale, (photo.top - view.top) * scale);
        const px = 1 / Math.max(1e-4, zoom);
        octx.save();

        if (showGrid || showRulers) {
            doc.showGrid = showGrid;
            doc.showRulers = showRulers;
            if (!doc.gridSize || doc.gridSize < 4) {
                doc.gridSize = Math.max(16, Math.round(Math.min(doc.width, doc.height) / 12));
            }
            TransformAnnotate.drawRulersGridGuides(octx, doc, zoom);
        }

        if (selection && quickMask) {
            drawQuickMask(octx);
        } else if (selection && selection.hasSelection() && !mode?.hidesSelection) {
            const shift = selectDrag?.kind === 'outline' ? selectDrag : moveDrag?.session?.clip ? moveDrag : null;
            octx.save();
            if (shift) octx.translate(shift.dx || 0, shift.dy || 0);
            selection.drawMarchingAnts(octx, zoom, antsPhase);
            octx.restore();
        }

        const holder = canvasHolder();
        if (holder) {
            octx.save();
            holder.draw(octx, px, antsPhase);
            octx.restore();
        } else if (selectDrag) {
            octx.save();
            drawSelectDrag(octx, px);
            octx.restore();
        } else if (currentTool === 'markup' && dragging && dragCur) {
            const layer = Objects.make('shape', shapeSpec(dragStart, dragCur));
            const drawn = document.createElement('canvas');
            drawn.width = layer.width;
            drawn.height = layer.height;
            drawn.getContext('2d').putImageData(new ImageData(layer.pixels, layer.width, layer.height), 0, 0);
            octx.drawImage(drawn, layer.x, layer.y);
        } else if (currentTool === 'fill' && dragging && dragCur) {
            octx.lineWidth = 2 * px;
            octx.strokeStyle = brushColor;
            octx.beginPath();
            octx.moveTo(dragStart.x, dragStart.y);
            octx.lineTo(dragCur.x, dragCur.y);
            octx.stroke();
        }

        octx.restore();
        updateAntsLoop();
    }

    const ANTS_INTERVAL = 80;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    function updateAntsLoop() {
        const moving = () => selection && !quickMask && selection.hasSelection() && editorOpen() && !reducedMotion.matches;
        if (!moving()) {
            cancelAnimationFrame(antsFrame);
            antsFrame = 0;
        } else if (!antsFrame) {
            let last = performance.now();
            const tick = now => {
                antsFrame = 0;
                if (!moving()) return;
                antsFrame = requestAnimationFrame(tick);
                if (now - last < ANTS_INTERVAL) return;
                last = now;
                antsPhase = (antsPhase + 1) % 8;
                renderOverlay();
            };
            antsFrame = requestAnimationFrame(tick);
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
        const box = el('pe-histogram');
        const c = getCanvas();
        if (!box?.offsetParent || !doc || !c.width || !c.height) return;
        const histogram = Histogram.computeHistogram(getCtx().getImageData(0, 0, c.width, c.height).data, c.width, c.height);
        Histogram.renderHistogramToCanvas(box, histogram, { showClipping: true });
        adjustPanel.drawCurve(histogram);
    }

    // ── History Helpers ─────────────────────────────────────────────────────
    function pushHistory(label = 'Edit', opts = {}) {
        if (!doc) return;
        if (mode) endMode(true);    // something else is about to change the document
        history.push({ doc, selection: ensureSelection() }, label, opts);
        syncHistoryUi();
    }

    function dropLastHistory() {
        const restored = history.dropLast();
        if (restored) restoreState(restored);
    }

    function resetHistory(initialLabel = 'Open') {
        history.reset(initialLabel);
        syncHistoryUi();
    }

    const isDirty = () => history.isDirty();
    window.photoEditorDirty = () => editorOpen() && isDirty();

    function restoreState(state) {
        if (!state) return;
        const sizeBefore = doc ? { w: doc.width, h: doc.height } : { w: 0, h: 0 };
        doc = state.doc;
        selection = state.selection;
        lastMove = null;
        if (!doc.getActiveLayer()?.mask) editingMask = false;
        adjustPanel.sync();
        syncLayerPropsUi();
        dragStart = dragCur = null;
        refreshPenPanel();
        renderCanvas();
        if (sizeBefore.w !== doc.width || sizeBefore.h !== doc.height) fitImageToScreen();
        syncHistoryUi();
    }

    const gestureActive = () => dragging || holding || !!selectDrag || !!moveDrag;

    function undo() {
        if (gestureActive()) return;
        if (mode) { endMode(false); return; }
        if (!history.canUndo()) { if (window.showToast) window.showToast('Nothing to undo', 'info'); return; }
        restoreState(history.undo({ doc, selection: ensureSelection() }));
    }

    function redo() {
        if (gestureActive() || mode) return;
        if (!history.canRedo()) { if (window.showToast) window.showToast('Nothing to redo', 'info'); return; }
        restoreState(history.redo({ doc, selection: ensureSelection() }));
    }

    function goToStep(index) {
        if (!doc) return;
        restoreState(history.goTo(index, { doc, selection: ensureSelection() }));
    }

    /** Start working on another document, with a history of its own. */
    function openDocument(nextDoc, original, label = 'Open') {
        docSession++;
        mode = null;
        pen.finish();
        doc = nextDoc;
        originalBasePixels = original;
        originalBaseSize = { width: doc.width, height: doc.height };
        selection = new SelMod.SelectionMask(doc.width, doc.height);
        editingMask = false;
        quickMask = false;
        compareActive = false;
        el('pe-act-compare')?.setAttribute('aria-pressed', 'false');
        commands.forgetSelection();
        resetHistory(label);
        adjustPanel.sync();
        setActiveTool(currentTool);
        renderCanvas();
        fitImageToScreen();
    }

    /** Crop the canvas; the selection keeps the part that is left. */
    function cropDocument(x, y, w, h) {
        doc.crop(x, y, w, h);
        selection.reframe(x, y, doc.width, doc.height);
        renderCanvas();
        fitImageToScreen();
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
        renderSavedList();
    }

    // ── Saved selections and paths ──────────────────────────────────────────
    const SAVED_ICONS = {
        selection: '<rect x="2" y="2" width="12" height="12" stroke-dasharray="2.5 2"/>',
        path: '<path d="M4 12C4 7 7 4 12 4"/><rect x="2.5" y="10.5" width="3" height="3"/><rect x="10.5" y="2.5" width="3" height="3"/>',
    };

    function renderSavedList() {
        const list = el('photo-editor-saved-list');
        if (!list) return;
        const { channels = [], paths = [] } = doc || {};
        el('photo-editor-saved').hidden = !channels.length && !paths.length;
        const row = (kind, item, title, use, remove) => {
            const li = document.createElement('li');
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'editor-saved__load';
            button.title = title;
            button.innerHTML = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">${SAVED_ICONS[kind]}</svg>`;
            const name = document.createElement('span');
            name.textContent = item.name;
            button.append(name);
            if (kind === 'path') button.setAttribute('aria-pressed', String(currentTool === 'pen' && doc.activePathId === item.id));
            button.addEventListener('click', use);
            const del = document.createElement('button');
            del.type = 'button';
            del.textContent = '×';
            del.title = 'Delete';
            del.setAttribute('aria-label', `Delete ${item.name}`);
            del.addEventListener('click', remove);
            li.append(button, del);
            return li;
        };
        list.replaceChildren(
            ...channels.map(channel => row('selection', channel, 'Load this selection (Shift adds, Alt subtracts)', event => {
                commands.loadChannel(channel.id, booleanMode(event, 'replace'));
            }, () => {
                pushHistory('Delete selection');
                doc.channels = doc.channels.filter(item => item.id !== channel.id);
                savedChanged();
            })),
            ...paths.map(path => row('path', path, 'Edit this path with the pen', () => {
                pen.finish();
                usePath(path.id);
                setActiveTool('pen');
            }, () => {
                pushHistory('Delete path');
                doc.paths = doc.paths.filter(item => item.id !== path.id);
                savedChanged();
            })),
        );
    }

    function refreshPenPanel() {
        if (currentTool !== 'pen' || mode) return;
        setToolOptions('');
        pen.panel(toolOptionsHost());
    }

    function savedChanged() {
        renderSavedList();
        refreshPenPanel();
        renderOverlay();
    }

    function usePath(id) {
        doc.activePathId = id;
        savedChanged();
    }

    // ── Modes: Free Transform, Select and Mask, Color Range ─────────────────
    /** Who gets the pointer and draws over the photo instead of the current tool. */
    const canvasHolder = () => mode || (currentTool === 'pen' ? pen : currentTool === 'crop' ? crop : null);

    function setCursor(cursor, everywhere = !!mode) {
        const c = getCanvas();
        if (!c) return;
        c.style.cursor = cursor;
        c.parentElement.style.cursor = everywhere ? cursor : '';
    }

    const KEEPS_MODE = '.editor-viewport, #photo-editor-tool-options, .editor-caption, .editor-dock__title, .editor-dock__hint, ' +
        '#photo-editor-undo, #photo-editor-redo, #photo-editor-panels, #photo-editor-strip, [data-tool="fit-screen"]';
    const NEEDS_SELECTION = ['transformSelection', 'selectAndMask'];
    function openMode(name) {
        if (!doc || gestureActive()) return;
        if (mode) endMode(true);
        if (quickMask) toggleQuickMask();
        if (NEEDS_SELECTION.includes(name) && !ensureSelection().hasSelection()) {
            if (window.showToast) window.showToast('Make a selection first', 'info');
            return;
        }
        if (compareActive) el('pe-act-compare').click();
        modes[name]();
    }

    function startMode(next) {
        mode = next;
        showModePanel();
        setCursor(mode.cursor);
        renderOverlay();
    }

    function showModePanel() {
        showDock(true);
        el('photo-editor-tool-name').textContent = mode.name;
        el('photo-editor-tool-hint').textContent = mode.hint;
        for (const id of ['photo-editor-adjustments', 'photo-editor-effects', 'photo-editor-ai']) el(id).style.display = 'none';
        document.querySelectorAll('#photo-editor-modal [data-options]').forEach(group => { group.hidden = true; });
        setToolOptions('');
        const host = toolOptionsHost();
        mode.panel(host);
        Panel.buttons(host, [
            ['Apply', () => endMode(true), { accent: true, title: 'Enter' }],
            ['Cancel', () => endMode(false), { title: 'Esc' }],
        ]);
    }

    function endMode(apply) {
        const ended = mode;
        mode = null;
        holding = false;
        if (apply) ended.apply();
        else ended.cancel();
        setActiveTool(currentTool);
        renderOverlay();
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
                // Its settings are what there is to change on an adjustment layer
                if (layer.type === 'adjustment' && !['adjust', 'effects'].includes(currentTool)) setActiveTool('adjust');
                else if (['text', 'markup', 'draw'].includes(currentTool)) setActiveTool(currentTool);
                adjustPanel.sync();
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
            thumb.addEventListener('click', ev => {
                if (!ev.ctrlKey && !ev.metaKey) return;
                ev.stopPropagation();
                commands.selectLayerPixels(layer);
            });
            drawLayerThumb(thumb, layer, doc.layers.length === 1 ? c : null);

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
                    if (ev.ctrlKey || ev.metaKey) { commands.selectLayerPixels(layer, true); return; }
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
                size.textContent = `${layer.width || doc.width}×${layer.height || doc.height}`;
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
            off.getContext('2d').putImageData(new ImageData(layer.pixels, layer.width, layer.height), 0, 0);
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

    // ── Adjustments & Effects ───────────────────────────────────────────────
    /** The adjustment layer in hand, or null when the settings are those of the whole picture. */
    function adjustmentLayer() {
        const layer = doc?.getActiveLayer();
        return layer?.type === 'adjustment' ? layer : null;
    }

    /** The picture without the settings in hand, small: for the samples of the looks and for Auto Enhance. */
    function plainThumbnail(side) {
        const layer = adjustmentLayer();
        const shown = layer?.visible;
        if (layer) layer.visible = false;
        const pixels = compositePixels({ live: !!layer });
        if (layer) layer.visible = shown;
        const scale = Math.min(1, side / Math.max(doc.width, doc.height));
        const canvas = (width, height) => Object.assign(document.createElement('canvas'), { width, height });
        const full = canvas(doc.width, doc.height);
        full.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(pixels), doc.width, doc.height), 0, 0);
        const small = canvas(Math.max(1, Math.round(doc.width * scale)), Math.max(1, Math.round(doc.height * scale)));
        const context = small.getContext('2d');
        context.imageSmoothingQuality = 'high';
        context.drawImage(full, 0, 0, small.width, small.height);
        return context.getImageData(0, 0, small.width, small.height);
    }

    const adjustPanel = Adjust.createAdjust({
        ready: () => !!doc,
        params: () => adjustmentLayer()?.params || getAdjustments(),
        targetName: () => adjustmentLayer()?.name || '',
        pushHistory,
        render: ({ sliding }) => {
            renderEngine.coarse = sliding;
            renderCanvas();
            renderEngine.coarse = false;
        },
        settled: () => { if (renderEngine.usedCoarse && doc) renderCanvas(); renderEngine.usedCoarse = false; },
        shown: () => renderHistogramAndCurves(),
        contentKey: () => `${docSession}:${doc?.layers.length}:${doc?.width}:${doc?.height}:${adjustmentLayer()?.id}`,
        thumbnail: plainThumbnail,
        shortSide: () => (doc ? Math.min(doc.width, doc.height) : 100),
        toLayer: () => {
            if (!doc) return;
            pushHistory('New adjustment layer');
            const layer = Layers.createAdjustmentLayer({ name: 'Adjustments', params: getAdjustments() });
            doc.liveAdjustments = Layers.defaultAdjustmentParams();
            doc.layers.push(layer);
            doc.activeLayerId = layer.id;
            renderCanvas();
            adjustPanel.sync();
        },
        askForLut: async () => {
            try {
                return (await window.electronAPI.editorLoadLutDialog())?.text;
            } catch (error) {
                window.showToast(`LUT failed: ${error.message}`, 'error');
                return null;
            }
        },
    });

    // ── AI Vision ───────────────────────────────────────────────────────────
    const aiPanel = VE.AiPanel.createAiPanel({
        ai: aiController,
        getDoc: () => doc,
        pixels: () => compositePixels({ live: false }),
        area: () => selectedArea()?.clone() || null,
        hasArea: () => !!selectedArea(),
        busy: () => aiBusy,
        run: runAiAction,
        removeSelected: inpaintSelection,
        adjusted: () => adjustPanel.sync(),
        resized: () => {
            selection = new SelMod.SelectionMask(doc.width, doc.height);
            renderCanvas();
            fitImageToScreen();
        },
        selectWords: async (text, check) => {
            if (!text) throw new Error('say what to select first');
            const { mask8 } = await aiController.runSamSegmentation(doc, visiblePixels(), { text });
            check();
            if (!mask8.some(v => v >= 128)) throw new Error('nothing in the photo matches');
            applySelection(mask8, 'Select object', selectBoolean);
        },
    });

    /**
     * Run one AI job at a time. `run(commit, check)` calls `commit()` when its result is ready: it records the undo
     * step and returns the document to change, or throws when another photo was opened or the canvas changed size.
     */
    async function runAiAction(label, run) {
        if (!doc) return;
        const toast = (message, type) => { if (window.showToast) window.showToast(message, type); };
        if (aiBusy) { toast('Another AI job is still running', 'info'); return; }
        aiBusy = true;
        const { width, height } = doc;
        const session = docSession;
        const check = () => {
            if (session !== docSession || !doc || doc.width !== width || doc.height !== height) {
                throw new Error('the photo changed in the meantime');
            }
        };
        const commit = () => {
            check();
            pushHistory(label);
            return doc;
        };
        const progress = el('pe-ai-progress');
        const setBusy = busy => {
            getCanvas().parentElement.classList.toggle('is-working', busy);
            document.querySelectorAll('[data-ai-cancel]').forEach(button => { button.hidden = !busy; });
            document.querySelectorAll('[data-ai-action]').forEach(button => { button.disabled = busy; });
            if (progress) { progress.hidden = !busy; progress.firstElementChild.style.width = busy ? '5%' : '0%'; }
        };
        setBusy(true);
        try {
            await run(commit, check);
            renderCanvas();
            if (aiController.lastEngine === 'local') toast(`${label}: Vision is offline, a basic filter was used instead`, 'warning');
            else toast(`${label} done`, 'success');
        } catch (err) {
            if (err.cancelled) toast(`${label} cancelled`, 'info');
            else toast(`${label} failed: ${err.message}`, 'error');
        } finally {
            aiBusy = false;
            setBusy(false);
            aiPanel.sync();
        }
    }

    async function inpaintSelection(commit) {
        const area = ensureSelection();
        if (!area.hasSelection()) throw new Error('Make a selection first');
        await aiController.inpaintSelection(doc, compositePixels({ live: false }), area.clone(), { commit });
        selection.clear();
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
        syncIndicator();
        renderOverlay();
    }

    function fitZoom() {
        const rect = getCanvas().parentElement.getBoundingClientRect();
        return Math.min(Math.max(150, rect.width - 16) / doc.width, Math.max(150, rect.height - 16) / doc.height, 1);
    }

    function fitImageToScreen() {
        if (!getCanvas()?.parentElement || !doc) return;

        viewRevision++;
        zoom = fitZoom();
        panOffset = { x: 0, y: 0 };

        const zoomInput = el('photo-editor-zoom');
        const zoomVal = el('photo-editor-zoom-val');
        if (zoomInput) zoomInput.value = String(zoom);
        if (zoomVal) zoomVal.textContent = Math.round(zoom * 100) + '%';

        applyCanvasTransform();
    }

    let cursorIndicator = null;

    /** The ring at the pointer: as large as the brush for the tools that have one, else the size from Settings. */
    function syncIndicator() {
        if (!cursorIndicator) return;
        const brush = !mode && (['draw', 'retouch'].includes(currentTool) || (currentTool === 'select' && selectMode === 'brush'));
        cursorIndicator.style.setProperty('--indicator-size', `${brush ? Math.max(3, brushSize * zoom) : indicatorSize}px`);
    }

    // ── Tool Options Panel ──────────────────────────────────────────────────
    function toolOptionsHost() {
        return el('photo-editor-tool-options');
    }

    function setToolOptions(html) {
        const host = toolOptionsHost();
        if (host) host.innerHTML = html || '';
    }

    const setHardness = value => { brushHardness = Math.min(1, Math.max(0, value)); };
    const asPercent = value => `${Math.round(value * 100)}%`;
    const BRUSH_MAX = 500;

    /** The sliders of a brush; `strength` names the last one, or leaves it out. */
    function addBrushSliders(host, { hardness = true, strength = 'Opacity' } = {}) {
        Panel.slider(host, 'Size', {
            label: 'Brush size', min: 1, max: BRUSH_MAX, value: brushSize, set: v => { brushSize = v; syncIndicator(); },
        });
        if (hardness) Panel.slider(host, 'Hardness', { min: 0, max: 1, step: 0.01, value: brushHardness, format: asPercent, set: setHardness });
        if (strength) Panel.slider(host, strength, { min: 0.01, max: 1, step: 0.01, value: brushOpacity, format: asPercent, set: v => { brushOpacity = v; } });
    }

    function addColors(host, { background = true } = {}) {
        Panel.color(host, 'Color', { label: 'Brush color', value: brushColor, set: v => { brushColor = v; } });
        if (background) Panel.color(host, 'Background', { label: 'Background color', value: bgColor, set: v => { bgColor = v; } });
    }

    function showBrushControls() {
        setToolOptions('');
        const host = toolOptionsHost();
        addColors(host);
        addBrushSliders(host);
        if (editingMask) Panel.note(host, 'Painting on the layer mask: dark hides, light shows.');
    }

    function showFillControls() {
        setToolOptions('');
        const host = toolOptionsHost();
        Panel.select(host, 'Fill', {
            label: 'Fill mode', value: fillMode, set: value => { fillMode = value; showFillControls(); },
            options: [['bucket', 'Paint bucket'], ['linear', 'Linear gradient'], ['radial', 'Radial gradient']],
        });
        addColors(host);
        if (fillMode === 'bucket') {
            Panel.slider(host, 'Tolerance', { label: 'Fill tolerance', max: 255, value: fillTolerance, set: v => { fillTolerance = v; } });
            Panel.checkbox(host, 'Contiguous', { value: fillContiguous, set: v => { fillContiguous = v; } });
        } else Panel.checkbox(host, 'Fade to nothing', { value: fillFades, set: v => { fillFades = v; } });
        Panel.slider(host, 'Opacity', { min: 0.01, max: 1, step: 0.01, value: brushOpacity, format: asPercent, set: v => { brushOpacity = v; } });
        Panel.note(host, fillMode === 'bucket' ? 'Click where the color goes.' : 'Drag from the first color to the second.');
    }

    // ── Text and shapes: the panel changes the layer in hand, or what the next one starts with ──
    const activeOf = type => {
        const layer = doc?.getActiveLayer();
        return layer?.type === type ? layer : null;
    };

    let editedObject = null;    // the layer and setting that already have their undo step
    function changeObject(type, changes) {
        const layer = activeOf(type);
        if (!layer || layer.locked) return;
        const what = `${layer.id}:${Object.keys(changes)}`;
        if (editedObject !== `${what}:${history.snapshotId}`) pushHistory(type === 'text' ? 'Edit text' : 'Edit shape');
        editedObject = `${what}:${history.snapshotId}`;
        Objects.change(layer, changes);
        renderCanvas();
    }

    function shapeSpec(from, to) {
        const reach = { x: to.x - from.x, y: to.y - from.y };
        if (dragSquare) {
            if (shapeKind === 'line' || shapeKind === 'arrow') {
                const step = Math.PI / 4, length = Math.hypot(reach.x, reach.y), angle = Math.round(Math.atan2(reach.y, reach.x) / step) * step;
                Object.assign(reach, { x: length * Math.cos(angle), y: length * Math.sin(angle) });
            } else {
                const side = Math.max(Math.abs(reach.x), Math.abs(reach.y));
                Object.assign(reach, { x: Math.sign(reach.x || 1) * side, y: Math.sign(reach.y || 1) * side });
            }
        }
        return {
            kind: shapeKind, x1: from.x, y1: from.y, x2: from.x + reach.x, y2: from.y + reach.y,
            strokeColor: brushColor, fillColor: shapeFilled ? bgColor : 'transparent', strokeWidth: shapeWidth,
        };
    }

    const SHAPES = [['rect', 'Rectangle'], ['ellipse', 'Ellipse'], ['line', 'Line'], ['arrow', 'Arrow'], ['callout', 'Callout']];

    function showShapeControls() {
        setToolOptions('');
        const host = toolOptionsHost();
        const layer = activeOf('shape');
        if (layer) {
            const { kind, strokeColor, fillColor, strokeWidth } = layer.shapeMeta;
            shapeKind = kind;
            brushColor = strokeColor;
            shapeWidth = strokeWidth;
            shapeFilled = !['transparent', 'none', ''].includes(fillColor);
            if (shapeFilled) bgColor = fillColor;
        }
        Panel.select(host, 'Shape', { options: SHAPES, value: shapeKind, set: v => { shapeKind = v; changeObject('shape', { kind: v }); showShapeControls(); } });
        Panel.color(host, 'Line color', { value: brushColor, set: v => { brushColor = v; changeObject('shape', { strokeColor: v }); } });
        Panel.slider(host, 'Line width', { min: 1, max: 100, value: shapeWidth, set: v => { shapeWidth = v; changeObject('shape', { strokeWidth: v }); } });
        if (!['line', 'arrow'].includes(shapeKind)) {
            Panel.checkbox(host, 'Filled', { value: shapeFilled, set: v => {
                shapeFilled = v;
                changeObject('shape', { fillColor: v ? bgColor : 'transparent' });
                showShapeControls();
            } });
            if (shapeFilled) Panel.color(host, 'Fill color', { value: bgColor, set: v => { bgColor = v; changeObject('shape', { fillColor: v }); } });
        }
        if (layer?.shapeMeta.kind === 'callout') {
            Panel.text(host, 'Label', { value: layer.shapeMeta.label, set: v => changeObject('shape', { label: v }) });
        }
        if (layer) Panel.note(host, 'These settings change the shape in hand. Drag to draw another one.');
    }

    const defaultFontSize = () => textStyle.fontSize || Math.max(16, Math.round(doc.width / 20));

    function showTextControls() {
        setToolOptions('');
        const host = toolOptionsHost();
        const layer = activeOf('text');
        const style = layer ? layer.textMeta : { ...textStyle, fontSize: doc ? defaultFontSize() : 32, color: brushColor };
        const set = (key, remember = true) => value => {
            if (remember) textStyle[key] = value;
            changeObject('text', { [key]: value });
        };
        if (layer) {
            selectedFont = style.fontFamily;
            const fonts = el('font-select');
            if (![...fonts.options].some(option => option.value === selectedFont)) fonts.add(new Option(selectedFont, selectedFont));
            fonts.value = selectedFont;
            Panel.text(host, 'Text', { lines: 3, value: style.text, set: set('text', false) });
        }
        Panel.slider(host, 'Size', {
            label: 'Text size', min: 6, max: doc ? Math.max(200, Math.round(doc.height / 2)) : 200, value: Math.round(style.fontSize), set: set('fontSize'),
        });
        Panel.color(host, 'Color', { label: 'Text color', value: ColorEngine.rgbToHex(...ColorEngine.hexToRgb(style.color)), set: v => { brushColor = v; changeObject('text', { color: v }); } });
        Panel.checkbox(host, 'Bold', { value: Number(style.fontWeight) >= 600, set: on => set('fontWeight')(on ? '700' : '400') });
        Panel.checkbox(host, 'Italic', { value: style.fontStyle === 'italic', set: on => set('fontStyle')(on ? 'italic' : 'normal') });
        Panel.select(host, 'Alignment', { options: [['left', 'Left'], ['center', 'Center'], ['right', 'Right']], value: style.align, set: set('align') });
        Panel.slider(host, 'Outline', { max: 40, value: style.strokeWidth, set: set('strokeWidth') });
        Panel.color(host, 'Outline color', { value: /^#/.test(style.strokeColor) ? style.strokeColor : '#000000', set: set('strokeColor') });
        if (layer) Panel.note(host, 'These settings change the text in hand. Click elsewhere to add another one.');
    }

    function showSelectControls() {
        setToolOptions('');
        const host = toolOptionsHost();
        if (!host) return;

        Panel.select(host, '', {
            label: 'Selection mode', options: Object.entries(SELECT_LABELS), value: selectMode,
            set: value => { selectMode = value; showSelectControls(); },
        });
        Panel.select(host, '', {
            label: 'Selection operation', value: selectBoolean, set: value => { selectBoolean = value; },
            options: [['replace', 'Replace'], ['add', 'Add'], ['subtract', 'Subtract'], ['intersect', 'Intersect']],
        });
        if (selectMode === 'object') showObjectControls(host);
        if (selectMode === 'wand' || selectMode === 'smart') {
            Panel.slider(host, 'Tolerance', { label: 'Selection tolerance', min: 1, max: 120, value: selectTolerance, set: v => { selectTolerance = v; } });
        }
        if (selectMode === 'wand') Panel.checkbox(host, 'Contiguous', { value: selectContiguous, set: v => { selectContiguous = v; } });
        if (selectMode === 'brush') addBrushSliders(host, { strength: '' });
        else Panel.slider(host, 'Feather', { label: 'Selection feather', max: 50, value: selectFeather, set: v => { selectFeather = v; } });
        Panel.buttons(host, [
            ['Invert', () => commands.run('inverse')], ['Clear', () => commands.run('deselect')], ['To mask', () => commands.run('to-mask')],
            ['Select and Mask…', () => commands.run('select-and-mask')],
        ]);
    }

    // ── Object selection (Vision) ───────────────────────────────────────────
    const pictureKey = () => `${docSession}:${history.contentId}`;

    /** The service remembers a picture it has seen, so it gets the very same one until the document changes. */
    function pictureForAi() {
        const key = pictureKey();
        if (aiPicture?.key !== key) aiPicture = { key, image: aiController.prepareImage(visiblePixels(), doc.width, doc.height) };
        return aiPicture.image;
    }

    /** `prompt` is a point or a box, as `runSamSegmentation` takes them. */
    function selectObject(prompt, operation) {
        return runAiAction('Object selection', async (commit, check) => {
            const { mask8 } = await aiController.runSamSegmentation(doc, null, { ...prompt, image: pictureForAi() });
            check();
            if (!mask8.some(v => v >= 128)) throw new Error('no object was found there');
            applyObject(SelectTools.removeSpecks(mask8, doc.width, doc.height), operation);
        });
    }

    const applyObject = (mask, operation) =>
        applySelection(SelMod.blurAlpha1D(mask, doc.width, doc.height, selectFeather), 'Object selection', operation);

    /** A found object: its outline came with it, which is instant; only a detector without outlines needs a second call. */
    function selectFound({ polygons, bbox }, operation) {
        if (!polygons?.length) { selectObject({ box: bbox }, operation); return; }
        // The detector's outline is a rough one: bring it to the edge in the photo
        const radius = Math.max(4, Math.round(Math.max(doc.width, doc.height) / 160));
        const rough = Paths.fillPolygons(polygons, doc.width, doc.height);
        applyObject(SelectTools.removeSpecks(
            SelMod.refineMask(rough, doc.width, doc.height, visiblePixels(), { radius, smooth: radius / 4 }), doc.width, doc.height), operation);
    }

    function findObjects() {
        return runAiAction('Find objects', async (commit, check) => {
            const items = await aiController.detectObjects(doc, null, { image: pictureForAi() });
            check();
            foundObjects = { key: pictureKey(), items };
            if (currentTool === 'select' && selectMode === 'object' && !mode) showSelectControls();
            if (!items.length) throw new Error('no object was found there');
        });
    }

    function showObjectControls(host) {
        Panel.note(host, 'Click an object, or drag a box around it.');
        const [find, cancel] = Panel.buttons(host, [
            ['Find objects', findObjects], ['Cancel', () => aiController.cancelActiveJob()],
        ]).children;
        find.dataset.aiAction = 'Find objects';
        find.disabled = aiBusy;
        cancel.dataset.aiCancel = '';
        cancel.hidden = !aiBusy;
        if (foundObjects?.key !== pictureKey() || !foundObjects.items.length) return;
        const chips = Panel.buttons(host, foundObjects.items.map(item => [
            item.label, event => selectFound(item, booleanMode(event, selectBoolean)),
            { disabled: aiBusy, title: `${Math.round(item.confidence * 100)}%` },
        ]));
        for (const chip of chips.children) chip.dataset.aiAction = 'Object selection';
    }

    /** The retouch tools: name, hint, and what their last slider is called (`null`: it has none). */
    const RETOUCH = {
        eraser: ['Eraser', 'Rub out the pixels of the layer.', 'Opacity'],
        remove: ['Remove object', 'Paint over what should go. Vision fills it in.', null],
        heal: ['Spot heal', 'Click or paint over a blemish.', null],
        clone: ['Clone stamp', 'Alt-click the area to copy from, then paint.', 'Opacity'],
        redeye: ['Red-eye', 'Click a red eye.', null],
        dodge: ['Dodge', 'Paint to lighten.', 'Strength'],
        burn: ['Burn', 'Paint to darken.', 'Strength'],
        saturate: ['Saturate', 'Paint to strengthen the colors.', 'Strength'],
        desaturate: ['Desaturate', 'Paint to weaken the colors.', 'Strength'],
        blur: ['Blur', 'Paint to soften.', 'Strength'],
        sharpen: ['Sharpen', 'Paint to sharpen.', 'Strength'],
        smudge: ['Smudge', 'Drag to smear the pixels.', 'Strength'],
        push: ['Push', 'Drag to push the pixels.', 'Strength'],
        bloat: ['Bloat', 'Hold and move to swell what is under the brush.', 'Strength'],
        pucker: ['Pucker', 'Hold and move to shrink what is under the brush.', 'Strength'],
        twirl: ['Twirl', 'Hold and move to turn what is under the brush.', 'Strength'],
    };
    const LIQUIFY = ['push', 'bloat', 'pucker', 'twirl'];

    function showRetouchControls() {
        setToolOptions('');
        const host = toolOptionsHost();
        Panel.select(host, 'Tool', {
            label: 'Retouch tool', value: retouchMode, set: v => { retouchMode = v; showRetouchControls(); },
            options: Object.entries(RETOUCH).map(([key, [name]]) => [key, name]),
        });
        const [, hint, strength] = RETOUCH[retouchMode];
        if (retouchMode === 'dodge' || retouchMode === 'burn') {
            Panel.select(host, 'Tones', {
                value: retouchTones, set: v => { retouchTones = v; },
                options: [['shadows', 'Shadows'], ['midtones', 'Midtones'], ['highlights', 'Highlights']],
            });
        }
        addBrushSliders(host, { hardness: !['remove', 'redeye', ...LIQUIFY].includes(retouchMode), strength });
        Panel.note(host, hint);
        if (retouchMode === 'remove') {
            const cancel = Panel.buttons(host, [['Cancel', () => aiController.cancelActiveJob()]]).firstChild;
            cancel.dataset.aiCancel = '';
            cancel.hidden = !aiBusy;
        }
    }

    // ── Text and painting ───────────────────────────────────────────────────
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
        input.focus();
        // The press that got us here would take the focus away again
        window.addEventListener('mousedown', event => event.preventDefault(), { once: true, capture: true });

        let over = false;   // taking the box away makes it lose the focus, which ends it too
        const end = keep => {
            if (over) return;
            over = true;
            const text = input.value.trim();
            input.remove();
            if (!text || !keep) return;
            pushHistory('Text');
            doc.addLayer(Objects.make('text', {
                ...textStyle, text, tx: pt.x, ty: pt.y, fontFamily: selectedFont, fontSize: defaultFontSize(), color: brushColor,
            }, { name: text.slice(0, 24) }), true);
            showTextControls();
            renderCanvas();
        };
        input.addEventListener('keydown', e => {
            if (e.key === 'Enter') end(true);
            if (e.key === 'Escape') end(false);
            e.stopPropagation();
        });
        input.addEventListener('blur', () => end(true));
    }

    // ── Selecting ───────────────────────────────────────────────────────────
    function selectionChanged() {
        renderOverlay();
        if (selection.hasSelection() && !selection.bounds(128)) {
            if (window.showToast) window.showToast('No pixel is more than half selected, so the outline is hidden', 'info');
        }
    }

    function applySelection(mask, label, mode) {
        pushHistory(label, { content: false });
        ensureSelection().applyIncoming(mask, mode);
        selectionChanged();
    }

    const SELECT_LABELS = {
        rect: 'Rectangle', ellipse: 'Ellipse', lasso: 'Lasso', object: 'Object', wand: 'Fuzzy wand', smart: 'Smart select', brush: 'Selection brush',
    };
    /** Shift adds, Alt subtracts, both together intersect. */
    const booleanMode = (ev, otherwise) => (ev.shiftKey && ev.altKey ? 'intersect' : ev.shiftKey ? 'add' : ev.altKey ? 'subtract' : otherwise);

    function beginSelect(ev, pt) {
        const sel = ensureSelection();
        const operation = booleanMode(ev, selectBoolean);
        if (selectMode === 'wand' || selectMode === 'smart') {
            if (pt.x < 0 || pt.y < 0 || pt.x >= doc.width || pt.y >= doc.height) return;
            const pixels = visiblePixels();
            const mask = selectMode === 'wand'
                ? SelectTools.magicWandSelect(pixels, doc.width, doc.height, pt.x, pt.y, {
                    tolerance: selectTolerance, contiguous: selectContiguous, feather: selectFeather,
                })
                : SelMod.blurAlpha1D(SelectTools.quickSmartSelect(pixels, doc.width, doc.height, [pt], {
                    tolerance: selectTolerance,
                }), doc.width, doc.height, selectFeather);
            applySelection(mask, SELECT_LABELS[selectMode], operation);
            return;
        }
        const inside = operation === 'replace' && sel.hasSelection() && sel.alphaAt(pt.x, pt.y) >= 0.5;
        const kind = selectMode === 'brush' ? 'brush' : inside ? 'outline' : selectMode === 'lasso' ? 'lasso' : 'marquee';
        selectDrag = { kind, mode: operation, start: pt, cur: pt, points: [pt], shiftHeld: ev.shiftKey, altHeld: ev.altKey, dx: 0, dy: 0 };
        renderOverlay();
    }

    function continueSelect(ev, pt) {
        const drag = selectDrag;
        // The Shift and Alt that chose the operation do not shape the marquee until they are pressed again
        if (!ev.shiftKey) drag.shiftHeld = false;
        if (!ev.altKey) drag.altHeld = false;
        drag.square = ev.shiftKey && !drag.shiftHeld;
        drag.centred = ev.altKey && !drag.altHeld;
        drag.cur = pt;
        drag.dx = Math.round(pt.x - drag.start.x);
        drag.dy = Math.round(pt.y - drag.start.y);
        if (drag.kind === 'lasso' || drag.kind === 'brush') drag.points.push(pt);
        renderOverlay();
    }

    function paintSelection(points) {
        const mask = new Uint8Array(doc.width * doc.height);
        points.forEach((p, i) => {
            const from = points[Math.max(0, i - 1)];
            SelectTools.paintSelectionBrush(mask, doc.width, doc.height, from.x, from.y, p.x, p.y, { radius: brushSize / 2, hardness: brushHardness });
        });
        return mask;
    }

    function finishSelect() {
        const drag = selectDrag;
        selectDrag = null;
        const { width: w, height: h } = doc;
        if (drag.removes) {
            const area = new SelMod.SelectionMask(w, h, paintSelection(drag.points));
            renderOverlay();
            runAiAction('Remove object', commit => aiController.inpaintSelection(doc, compositePixels({ live: false }), area, { commit }));
            return;
        }
        if (drag.kind === 'brush') {
            applySelection(paintSelection(drag.points), quickMask ? 'Quick mask' : SELECT_LABELS.brush, drag.mode);
            return;
        }
        const travelled = Math.hypot(drag.cur.x - drag.start.x, drag.cur.y - drag.start.y) * zoom;
        if (selectMode === 'object' && drag.kind === 'marquee' && (travelled >= 3 || drag.mode !== 'replace' || !selection.hasSelection())) {
            const { x0, y0, x1, y1 } = marqueeBox(drag);
            const inX = x => Math.min(w, Math.max(0, x)), inY = y => Math.min(h, Math.max(0, y));
            selectObject(travelled < 3 ? { points: [[inX(drag.cur.x), inY(drag.cur.y)]] }
                : { box: [inX(Math.min(x0, x1)), inY(Math.min(y0, y1)), inX(Math.max(x0, x1)), inY(Math.max(y0, y1))] }, drag.mode);
            renderOverlay();
            return;
        }
        if (travelled < 3) {
            // A click: outside or inside, it drops the selection
            renderOverlay();
            if (drag.mode === 'replace') commands.deselect();
            return;
        }
        if (drag.kind === 'outline') {
            pushHistory('Move selection outline', { content: false });
            selection.translate(drag.dx, drag.dy);
            selectionChanged();
            return;
        }
        let mask;
        if (drag.kind === 'lasso') {
            mask = SelectTools.createPolygonSelection(w, h, drag.points, selectFeather);
        } else {
            const { x0, y0, x1, y1 } = marqueeBox(drag);
            const make = selectMode === 'ellipse' ? SelectTools.createEllipseSelection : SelectTools.createRectSelection;
            mask = make(w, h, x0, y0, x1, y1, selectFeather);
        }
        applySelection(mask, SELECT_LABELS[selectMode], drag.mode);
    }

    function toggleQuickMask() {
        const sel = ensureSelection();
        quickMask = !quickMask;
        // As in Photoshop, nothing selected starts with nothing masked; leaving without painting selects nothing
        if (quickMask && !sel.hasSelection()) sel.selectAll();
        else if (!quickMask && sel.data.every(v => v === 255)) sel.clear();
        if (quickMask) {
            setActiveTool('draw');
            const hint = el('photo-editor-tool-hint');
            if (hint) hint.textContent = 'Quick mask: paint to mask, hold Alt to unmask, Q to finish.';
        } else setActiveTool('select');
        renderOverlay();
    }

    // ── Moving layers and selected pixels ───────────────────────────────────
    /** Start moving, or go on with the last move when nothing happened since (so the pixels stay afloat). */
    function beginMove({ duplicate = false } = {}) {
        const layer = doc.getActiveLayer();
        const refuse = message => { if (window.showToast) window.showToast(message, 'info'); return null; };
        if (!layer?.pixels) return refuse('This layer has no pixels to move');
        if (layer.locked) return refuse('This layer is locked');
        const area = ensureSelection().hasSelection() ? selection : null;
        if (!duplicate && lastMove && lastMove.step === history.snapshotId && lastMove.session.layerId === layer.id) {
            return { session: lastMove.session, fromX: lastMove.session.dx, fromY: lastMove.session.dy };
        }
        if (area) {
            const session = new Clipboard.MoveSession(doc, layer, area, { duplicate });
            if (session.empty) return refuse('The selected area is empty on this layer');
            pushHistory(duplicate ? 'Duplicate selection' : 'Move selection');
            if (layer.type !== 'raster') doc.rasterizeLayerById(layer.id);
            return { session, fromX: 0, fromY: 0, recorded: true };
        }
        pushHistory(duplicate ? 'Duplicate layer' : 'Move layer');
        const moved = duplicate ? doc.duplicateLayer() : layer;
        return { session: new Clipboard.MoveSession(doc, moved), fromX: 0, fromY: 0, recorded: true };
    }

    function applyMoveDrag() {
        if (!moveDrag?.session || !moveDrag.pending) return;
        moveDrag.pending = false;
        moveDrag.session.moveTo(moveDrag.fromX + moveDrag.dx, moveDrag.fromY + moveDrag.dy);
    }

    function continueMove(ev, pt) {
        let dx = Math.round(pt.x - moveDrag.start.x), dy = Math.round(pt.y - moveDrag.start.y);
        if (ev.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
        if (!moveDrag.session) {
            if (!dx && !dy) return;
            const begun = beginMove({ duplicate: moveDrag.duplicate });
            if (!begun) { moveDrag = null; return; }
            if (!begun.recorded) pushHistory(begun.session.clip ? 'Move selection' : 'Move layer');
            Object.assign(moveDrag, begun);
        }
        Object.assign(moveDrag, { dx, dy, pending: true });
        requestRender();
    }

    function finishMove() {
        const drag = moveDrag;
        moveDrag = null;
        if (!drag.session) return;
        drag.session.moveTo(drag.fromX + drag.dx, drag.fromY + drag.dy, selection);
        lastMove = { session: drag.session, step: history.snapshotId };
        renderCanvas();
    }

    /** Arrow keys: a run of them is one undo step. */
    function nudge(dx, dy) {
        if (currentTool === 'select') {
            if (!ensureSelection().hasSelection()) return false;
            if (lastMove?.outline !== history.snapshotId) pushHistory('Move selection outline', { content: false });
            selection.translate(dx, dy);
            lastMove = { outline: history.snapshotId };
            renderOverlay();
            return true;
        }
        if (currentTool !== 'move-layer') return false;
        const begun = beginMove();
        if (!begun) return true;
        if (!begun.recorded && !lastMove.nudged) pushHistory(begun.session.clip ? 'Move selection' : 'Move layer');
        begun.session.moveTo(begun.fromX + dx, begun.fromY + dy, selection);
        lastMove = { session: begun.session, step: history.snapshotId, nudged: true };
        requestRender();
        return true;
    }

    // ── Pointer Handling ────────────────────────────────────────────────────
    const brushIsDark = () => {
        const [r, g, b] = ColorEngine.hexToRgb(brushColor);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
    };

    const selectedArea = () => (selection?.hasSelection() ? selection : null);

    /** True, with a word about it, when the layer in hand cannot be painted on. */
    function refusesPaint() {
        const locked = !!doc.getActiveLayer()?.locked;
        if (locked) window.showToast('This layer is locked', 'info');
        return locked;
    }

    function beginStroke(erase) {
        const active = doc.getActiveLayer();
        const onMask = editingMask && !!active?.mask;
        stroke = new PaintRetouch.BrushStroke(onMask ? active : ensureActiveRasterLayer(), {
            size: brushSize, hardness: brushHardness, opacity: brushOpacity, color: brushColor, onMask,
            // On a mask, a dark colour hides and a light one shows
            erase: onMask ? erase || brushIsDark() : erase, selection: selectedArea(),
        });
    }

    function onPointerDown(ev) {
        if (!doc) return;
        const pt = canvasPoint(ev);

        if ((currentTool === 'move' && !mode) || spaceHeld || ev.button === 1) {
            panStart = { x: ev.clientX - panOffset.x, y: ev.clientY - panOffset.y };
            return;
        }
        const holder = canvasHolder();
        if (holder) {
            holding = true;
            holder.down?.(ev, pt);
            return;
        }

        if (currentTool === 'move-layer' || (ev.ctrlKey && currentTool !== 'text')) {
            moveDrag = { start: pt, duplicate: ev.altKey, session: null, dx: 0, dy: 0 };
            return;
        }

        if (currentTool === 'sample') {
            const sampled = TransformAnnotate.sampleEyedropper(visiblePixels(), doc.width, doc.height, pt.x, pt.y, sampleSize);
            brushColor = sampled.hex;
            setActiveTool('draw');
            return;
        }

        if (currentTool === 'markup' || (currentTool === 'fill' && fillMode !== 'bucket')) {
            if (currentTool === 'fill' && refusesPaint()) return;
            dragging = true;
            dragStart = pt;
            dragCur = null;
            return;
        }

        if (currentTool === 'fill') {
            if (refusesPaint() || pt.x < 0 || pt.y < 0 || pt.x >= doc.width || pt.y >= doc.height) return;
            pushHistory('Paint bucket');
            PaintRetouch.floodFillBucket(ensureActiveRasterLayer(), pt.x, pt.y, {
                color: brushColor, tolerance: fillTolerance, contiguous: fillContiguous, opacity: brushOpacity, selectionMask: selectedArea(),
            });
            renderCanvas();
            return;
        }

        if (currentTool === 'select') {
            beginSelect(ev, pt);
            return;
        }

        if (currentTool === 'draw') {
            if (quickMask) {
                const mode = brushIsDark() !== ev.altKey ? 'subtract' : 'add';
                selectDrag = { kind: 'brush', mode, start: pt, cur: pt, points: [pt], dx: 0, dy: 0 };
                renderOverlay();
                return;
            }
            if (refusesPaint()) return;
            dragging = true;
            pushHistory(editingMask ? 'Paint mask' : 'Brush');
            beginStroke(false);
            stroke.to(pt.x, pt.y);
            renderCanvas();
            return;
        }

        if (currentTool === 'retouch') {
            if (refusesPaint()) return;
            if (retouchMode === 'clone') {
                if (ev.altKey) {
                    cloneSource = pt;
                    if (window.showToast) window.showToast('Clone source set', 'info');
                    return;
                }
                if (!cloneSource) {
                    if (window.showToast) window.showToast('Alt-click the area to copy from first', 'info');
                    return;
                }
            }
            if (retouchMode === 'remove') {
                if (aiBusy) { window.showToast('Another AI job is still running', 'info'); return; }
                selectDrag = { kind: 'brush', mode: 'subtract', removes: true, start: pt, cur: pt, points: [pt], dx: 0, dy: 0 };
                renderOverlay();
                return;
            }
            dragging = true;
            dragStart = pt;
            lastDrawnPt = pt;
            pushHistory(RETOUCH[retouchMode][0]);
            if (retouchMode === 'eraser') beginStroke(true);
            if (retouchMode === 'clone') {
                const layer = ensureActiveRasterLayer();
                cloneSnapshot = new Uint8ClampedArray(layer.pixels);
                cloneSnapshotW = layer.width;
                cloneSnapshotH = layer.height;
            }
            retouchTo(pt);
            renderCanvas();
            return;
        }

        if (currentTool === 'text') {
            const layer = Objects.hit(doc, 'text', pt);
            if (!layer) { placeTextAt(pt, ev); return; }
            doc.activeLayerId = layer.id;
            showTextControls();
            renderLayerList();
            moveDrag = { start: pt, duplicate: ev.altKey, session: null, dx: 0, dy: 0 };
        }
    }

    /** Take the retouch tool from the last point to this one, without gaps when the pointer is fast. */
    function retouchTo(pt) {
        if (retouchMode === 'eraser') { stroke.to(pt.x, pt.y); return; }
        const from = lastDrawnPt;
        const distance = Math.hypot(pt.x - from.x, pt.y - from.y);
        if (retouchMode === 'redeye' && distance < brushSize / 2 && distance > 0) return;
        const steps = Math.max(1, Math.min(60, Math.ceil(distance / Math.max(1, brushSize * 0.2))));
        for (let i = 1; i <= steps; i++) {
            const next = { x: from.x + ((pt.x - from.x) * i) / steps, y: from.y + ((pt.y - from.y) * i) / steps };
            retouchDab(next, lastDrawnPt);
            lastDrawnPt = next;
        }
    }

    function retouchDab(pt, last) {
        const layer = ensureActiveRasterLayer();
        const brush = { size: brushSize, hardness: brushHardness, opacity: brushOpacity, strength: brushOpacity, selectionMask: selectedArea() };
        if (retouchMode === 'heal') PaintRetouch.spotHealDab(layer, pt.x, pt.y, brush);
        else if (retouchMode === 'clone') {
            PaintRetouch.cloneStampDab(layer, cloneSnapshot, cloneSnapshotW, cloneSnapshotH, pt.x, pt.y,
                cloneSource.x + pt.x - dragStart.x - (layer.x || 0), cloneSource.y + pt.y - dragStart.y - (layer.y || 0), brush);
        } else if (retouchMode === 'dodge' || retouchMode === 'burn') {
            PaintRetouch.dodgeBurnSpongeDab(layer, pt.x, pt.y, { ...brush, mode: retouchMode, range: retouchTones, exposure: brushOpacity * 0.25 });
        } else if (retouchMode === 'saturate' || retouchMode === 'desaturate') {
            PaintRetouch.dodgeBurnSpongeDab(layer, pt.x, pt.y, { ...brush, mode: 'sponge', spongeMode: retouchMode, exposure: brushOpacity * 0.25 });
        } else if (['smudge', 'blur', 'sharpen'].includes(retouchMode)) {
            PaintRetouch.smudgeBlurSharpenDab(layer, pt.x, pt.y, last.x, last.y, { ...brush, mode: retouchMode, strength: brushOpacity * (retouchMode === 'sharpen' ? 0.15 : 0.9) });
        } else if (LIQUIFY.includes(retouchMode)) {
            PaintRetouch.warpDab(layer, pt.x, pt.y, pt.x - last.x, pt.y - last.y, { mode: retouchMode, size: brushSize, strength: brushOpacity, selection: brush.selectionMask });
        } else if (retouchMode === 'redeye') {
            const r = brushSize / 2;
            PaintRetouch.redEyeReduceRect(layer, pt.x - r, pt.y - r, pt.x + r, pt.y + r);
        }
    }

    function onPointerMove(ev) {
        if (panStart) {
            viewRevision++;
            panOffset = { x: ev.clientX - panStart.x, y: ev.clientY - panStart.y };
            applyCanvasTransform();
            return;
        }
        const holder = doc && canvasHolder();
        if (holder) {
            const pt = canvasPoint(ev);
            if (holding || holder === pen) holder.move?.(ev, pt);
            else if (overViewport && holder.hover) setCursor(holder.hover(pt), true);
            return;
        }
        if (!doc || !gestureActive()) return;
        const pt = canvasPoint(ev);
        if (selectDrag) { continueSelect(ev, pt); return; }
        if (moveDrag) { continueMove(ev, pt); return; }
        if (currentTool === 'markup' || currentTool === 'fill') {
            dragCur = pt;
            dragSquare = ev.shiftKey;
            renderOverlay();
        } else if (currentTool === 'draw') {
            stroke.to(pt.x, pt.y);
            requestRender();
        } else if (currentTool === 'retouch') {
            retouchTo(pt);
            requestRender();
        }
    }

    function onPointerUp() {
        if (panStart) { panStart = null; return; }
        if (!doc) return;
        if (holding) { holding = false; canvasHolder()?.up?.(); return; }
        if (selectDrag) { finishSelect(); return; }
        if (moveDrag) { finishMove(); return; }
        if (!dragging) return;
        dragging = false;
        const dragged = dragStart && dragCur ? Math.hypot(dragCur.x - dragStart.x, dragCur.y - dragStart.y) : 0;
        if (currentTool === 'markup' && dragged > 4) {
            const [, name] = SHAPES.find(([kind]) => kind === shapeKind);
            pushHistory(name);
            doc.addLayer(Objects.make('shape', shapeSpec(dragStart, dragCur), { name }), true);
            showShapeControls();
        } else if (currentTool === 'fill' && dragged > 2) {
            pushHistory('Gradient');
            PaintRetouch.renderGradientFill(ensureActiveRasterLayer(), dragStart.x, dragStart.y, dragCur.x, dragCur.y, {
                type: fillMode, startColor: brushColor, endColor: fillFades ? brushColor : bgColor, endTransparent: fillFades, opacity: brushOpacity,
                selectionMask: selectedArea(),
            });
        }
        dragStart = dragCur = null;
        cloneSnapshot = stroke = null;
        lastDrawnPt = null;
        renderCanvas();
    }

    /** Esc, or the system taking the pointer away: put things back as they were before the drag. */
    function cancelGesture() {
        const recorded = moveDrag?.session || (dragging && ['draw', 'retouch'].includes(currentTool));
        if (holding) canvasHolder()?.up?.();
        dragging = holding = false;
        panStart = dragStart = dragCur = selectDrag = moveDrag = lastDrawnPt = cloneSnapshot = stroke = null;
        if (recorded) dropLastHistory();
        else renderOverlay();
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

        openDocument(new DocMod.EditorDocument({
            name,
            width: w,
            height: h,
            layers: [Layers.createRasterLayer({ name: 'Photo', width: w, height: h, pixels })],
        }), pixels);
    }

    function loadPhoto(item) {
        const revision = ++loadRevision;
        docSession++;
        cancelGesture();
        const c = getCanvas();
        if (!c || !item) return;
        doc = null;
        resetHistory('Open');
        dragStart = dragCur = null;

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

    // ── Tool Switching ──────────────────────────────────────────────────────
    const TOOLS_WITHOUT_OPTIONS = ['move', 'move-layer'];

    /** The options column is there only while the tool, or a mode, has options. The photo keeps its place on screen. */
    function showDock(show) {
        const dock = el('photo-editor-panel');
        if (dock.hidden === !show) return;
        const viewport = getCanvas().parentElement;
        const middle = () => { const r = viewport.getBoundingClientRect(); return r.left + r.width / 2; };
        const fitted = !!doc && !panOffset.x && !panOffset.y && zoom === fitZoom();
        const before = middle();
        dock.hidden = !show;
        if (!doc) return;
        if (fitted) { fitImageToScreen(); return; }
        panOffset.x += before - middle();
        applyCanvasTransform();
    }

    function setPanelsHidden(hidden) {
        const modal = el('photo-editor-modal');
        const button = el('photo-editor-panels');
        if (modal) modal.classList.toggle('editor-panels-hidden', hidden);
        if (button) {
            button.setAttribute('aria-pressed', String(hidden));
            const label = hidden ? 'Show layers and history' : 'Hide layers and history';
            button.title = `${label} (\\)`;
            button.setAttribute('aria-label', label);
        }
        if (window.appSettings && window.appSettings.editorPanelsHidden !== hidden) {
            window.appSettings.editorPanelsHidden = hidden;
            window.electronAPI?.saveSettings?.(window.appSettings);
        }
        requestAnimationFrame(() => { if (doc) fitImageToScreen(); });
    }

    function setActiveTool(tool) {
        if (mode) endMode(true);
        if (tool === 'rotate') {
            rotateCanvas(true);
            return;
        }
        if (tool === 'flip') {
            flipCanvas(true);
            return;
        }
        if (tool === 'fit-screen') {
            fitImageToScreen();
            return;
        }
        if (gestureActive()) cancelGesture();
        if (currentTool === 'pen' && tool !== 'pen') pen.finish();
        const sameTool = currentTool === tool;
        currentTool = tool;
        dragStart = dragCur = null;
        const info = TOOL_INFO[tool] || { name: tool, hint: '' };
        const title = el('photo-editor-tool-name');
        const hint = el('photo-editor-tool-hint');
        if (title) title.textContent = info.name;
        if (hint) hint.textContent = info.hint;
        document.querySelectorAll('.photo-tool').forEach(btn => {
            const isActive = btn.dataset.tool === tool;
            btn.classList.toggle('is-active', isActive);
            btn.setAttribute('aria-pressed', String(isActive));
        });

        el('photo-editor-adjustments').hidden = tool !== 'adjust';
        el('photo-editor-effects').hidden = tool !== 'effects';
        el('photo-editor-ai').hidden = tool !== 'ai-tools';
        if (tool === 'ai-tools') {
            if (!el('photo-editor-ai').childElementCount) aiPanel.build(el('photo-editor-ai'));
            aiPanel.refresh();
        }

        document.querySelectorAll('#photo-editor-modal [data-options]').forEach(group => {
            group.hidden = !group.dataset.options.split(' ').includes(tool);
        });

        setCursor({
            move: 'grab', 'move-layer': 'move', crop: 'crosshair', select: 'crosshair', draw: 'crosshair', pen: 'crosshair',
            retouch: 'crosshair', fill: 'crosshair', markup: 'crosshair', text: 'text', sample: 'crosshair',
        }[tool] || 'default');

        if (tool === 'crop') {
            if (doc && !sameTool) crop.start();
            showCropControls();
        } else if (tool === 'select') showSelectControls();
        else if (tool === 'retouch') showRetouchControls();
        else if (tool === 'draw') showBrushControls();
        else if (tool === 'fill') showFillControls();
        else if (tool === 'markup') showShapeControls();
        else if (tool === 'text') showTextControls();
        else if (tool === 'pen') refreshPenPanel();
        else setToolOptions('');
        showDock(!TOOLS_WITHOUT_OPTIONS.includes(tool));
        if (tool === 'adjust' || tool === 'effects') adjustPanel.sync();
        if (tool === 'adjust') renderHistogramAndCurves();
        renderSavedList();
        syncIndicator();
        renderOverlay();
    }

    // ── Save & Document Actions ─────────────────────────────────────────────
    async function saveImage() {
        if (!doc) return false;
        if (mode) endMode(true);
        const item = currentPhotos[currentPhotoIndex];
        try {
            const res = await window.electronAPI.saveEditedImage({
                originalPath: item ? item.path : null,
                dataUrl: outputDataUrl(),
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
                openDocument(parsedDoc, parsedDoc.composite(null));
            }
        } catch (err) {
            if (window.showToast) window.showToast(`Open failed: ${err.message}`, 'error');
        }
    }

    async function handleExport(projectOnly = false) {
        if (!doc || !window.electronAPI?.editorExportDialog) return;
        if (mode) endMode(true);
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
                    dataUrl: outputDataUrl(),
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
        if (mode) endMode(true);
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
        Menu.closeMenu();
        docSession++;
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

    // ── Edit and Select commands, keyboard ──────────────────────────────────
    const commands = Commands.createCommands({
        getDoc: () => doc,
        getSelection: ensureSelection,
        pushHistory,
        selectionChanged,
        render: renderCanvas,
        crop: cropDocument,
        composite: compositePixels,
        applyLiveAdjustments: (pixels, w, h) => adjust(pixels, w, h, getAdjustments()),
        rasterLayer: ensureActiveRasterLayer,
        colors: () => ({ foreground: brushColor, background: bgColor }),
        setTool: setActiveTool,
        aiFill: () => runAiAction('Inpaint selection', inpaintSelection),
        isQuickMask: () => quickMask,
        toggleQuickMask,
        openMode,
        savedChanged,
        toast: (message, type) => { if (window.showToast) window.showToast(message, type); },
    });

    const modes = Modes.createModes({
        getDoc: () => doc,
        getSelection: ensureSelection,
        start: startMode,
        isRunning: candidate => mode === candidate,
        showPanel: () => { if (mode) showModePanel(); },
        pushHistory,
        undoStep: dropLastHistory,
        px: () => 1 / Math.max(1e-4, zoom),
        render: renderCanvas,
        requestRender,
        renderOverlay,
        selectionChanged,
        visiblePixels,
        runAiAction,
        ai: aiController,
        toast: (message, type) => { if (window.showToast) window.showToast(message, type); },
    });

    const pen = Pen.createPen({
        getDoc: () => doc,
        getSelection: () => selection,
        pushHistory,
        stepId: () => history.snapshotId,
        pathsChanged: savedChanged,
        renderOverlay,
        px: () => 1 / Math.max(1e-4, zoom),
        usePath,
        runCommand: id => commands.run(id),
    });

    /** Change the whole canvas in one undo step. */
    function wholeCanvas(label, change) {
        if (!doc) return;
        pushHistory(label);
        change();
        renderCanvas();
        fitImageToScreen();
        if (currentTool === 'crop') { crop.start(); showCropControls(); }
    }
    const rotateCanvas = clockwise => wholeCanvas('Rotate', () => { doc.rotate90(clockwise); selection.rotate90(clockwise); });
    const flipCanvas = horizontal => wholeCanvas('Flip', () => { doc.flip(horizontal); selection.flip(horizontal); });

    const crop = Crop.createCrop({
        getDoc: () => doc,
        canvas: getCanvas,
        px: () => 1 / Math.max(1e-4, zoom),
        pushHistory,
        turn: angle => { Transform.turnDocument(doc, angle); selection.clear(); },
        crop: cropDocument,
        rotate: rotateCanvas,
        flip: flipCanvas,
        imageSize: () => el('pe-act-resize-img').click(),
        canvasSize: () => el('pe-act-resize-canvas').click(),
        renderOverlay,
        showPanel: showCropControls,
        leave: () => setActiveTool('move'),
    });
    function showCropControls() {
        setToolOptions('');
        crop.panel(toolOptionsHost());
    }

    const selectWith = (first, second = first) => () => {
        selectMode = currentTool === 'select' && selectMode === first ? second : first;
        setActiveTool('select');
    };
    const setColors = (foreground, background) => {
        brushColor = foreground;
        bgColor = background;
        setActiveTool(currentTool);
    };
    const setBrushSize = size => {
        brushSize = Math.min(BRUSH_MAX, Math.max(1, Math.round(size)));
        setActiveTool(currentTool);
    };
    /** Photoshop's single-key tools; a second press of M or W switches to the other tool of the group. */
    const TOOL_KEYS = {
        v: () => setActiveTool('move-layer'),
        h: () => setActiveTool('move'),
        m: selectWith('rect', 'ellipse'),
        l: selectWith('lasso'),
        w: selectWith('wand', 'smart'),
        b: () => setActiveTool('draw'),
        p: () => setActiveTool('pen'),
        c: () => setActiveTool('crop'),
        t: () => setActiveTool('text'),
        i: () => setActiveTool('sample'),
        e: () => { retouchMode = 'eraser'; setActiveTool('retouch'); },
        s: () => { retouchMode = 'clone'; setActiveTool('retouch'); },
        g: () => {
            if (currentTool === 'fill') fillMode = { bucket: 'linear', linear: 'radial', radial: 'bucket' }[fillMode];
            setActiveTool('fill');
        },
        u: () => setActiveTool('markup'),
        x: () => setColors(bgColor, brushColor),
        d: () => setColors('#000000', '#ffffff'),
        '[': () => setBrushSize(Math.min(brushSize - 1, brushSize * 0.8)),
        ']': () => setBrushSize(Math.max(brushSize + 1, brushSize * 1.25)),
        '{': () => { setHardness(brushHardness - 0.25); setActiveTool(currentTool); },
        '}': () => { setHardness(brushHardness + 0.25); setActiveTool(currentTool); },
    };
    const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

    /** True when the key was used. A focused list keeps its letters, a slider its arrows. */
    function handleEditorKey(e, focused, typing) {
        const chord = e.ctrlKey || e.metaKey || e.altKey;
        const inList = focused?.tagName === 'SELECT';
        if (typing && !(inList && chord)) return false;
        if (e.key === ' ' && overViewport) { spaceHeld = true; return true; }
        if (mode) {
            if (ARROWS[e.key] && ['INPUT', 'SELECT'].includes(focused?.tagName)) return false;
            return !!mode.key?.(e);
        }
        if (currentTool === 'pen' && pen.key(e)) return true;
        if (currentTool === 'crop' && crop.key(e)) return true;
        if (ARROWS[e.key]) {
            if (chord || ['INPUT', 'SELECT'].includes(focused?.tagName)) return false;
            const step = e.shiftKey ? 10 : 1;
            return nudge(ARROWS[e.key][0] * step, ARROWS[e.key][1] * step);
        }
        if (commands.handleKey(e)) return true;
        const tool = !chord && !e.repeat && TOOL_KEYS[e.key.toLowerCase()];
        if (tool) tool();
        return !!tool;
    }

    // ── Event Wiring ────────────────────────────────────────────────────────
    function setupListeners() {
        adjustPanel.build(el('photo-editor-adjustments'), el('photo-editor-effects'));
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
            setActiveTool('adjust');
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
            if (!layer.mask) {
                ensureSelection().toLayerMask(layer);
                selection.clear();
            }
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
            const blank = new DocMod.EditorDocument({
                name: cfg.name,
                width: cfg.width,
                height: cfg.height,
                dpi: cfg.dpi,
                colorSpace: cfg.colorSpace,
                background: cfg.background || 'white',
            });
            openDocument(blank, blank.composite(null), 'New');
        });
        el('pe-act-open')?.addEventListener('click', () => handleOpenOrImport(false));
        el('pe-act-import-layer')?.addEventListener('click', () => handleOpenOrImport(true));
        el('pe-act-resize-img')?.addEventListener('click', async () => {
            if (!doc) return;
            const cfg = await Dialogs.showResizeImageDialog(doc);
            if (!cfg) return;
            pushHistory('Resize image');
            doc.resizeImage(cfg.width, cfg.height, cfg.method);
            selection.resize(doc.width, doc.height);
            renderCanvas();
            fitImageToScreen();
        });
        el('pe-act-resize-canvas')?.addEventListener('click', async () => {
            if (!doc) return;
            const cfg = await Dialogs.showResizeCanvasDialog(doc);
            if (!cfg) return;
            pushHistory('Resize canvas');
            const { ox, oy } = DocMod.anchorOffset(doc.width, doc.height, cfg.width, cfg.height, cfg.anchor);
            doc.resizeCanvas(cfg.width, cfg.height, cfg.anchor, cfg.fill);
            selection.reframe(-ox, -oy, doc.width, doc.height);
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

        // Using anything else in the editor applies the mode first, so that it starts from the finished picture
        for (const type of ['pointerdown', 'click']) {
            el('photo-editor-modal').addEventListener(type, event => {
                if (mode && !event.target.closest(KEEPS_MODE)) endMode(true);
            }, true);
        }

        // Canvas pointer events & drag-and-drop
        const c = getCanvas();
        if (c) {
            c.addEventListener('pointerdown', event => {
                if (event.button > 1) return;
                event.preventDefault();
                c.setPointerCapture(event.pointerId);
                onPointerDown(event);
            });
            const viewport = c.parentElement;
            viewport.addEventListener('pointerdown', event => {
                const fromOutside = ['move', 'move-layer', 'select', 'crop', 'pen', 'fill', 'markup'].includes(currentTool) || mode || event.button === 1;
                if (event.button > 1 || event.target !== viewport || !fromOutside || !doc) return;
                event.preventDefault();
                viewport.setPointerCapture(event.pointerId);
                onPointerDown(event);
            });
            viewport.addEventListener('contextmenu', event => {
                if (!doc || mode || currentTool !== 'select') return;
                event.preventDefault();
                Menu.openMenu(commands.contextMenu(), {
                    x: event.clientX, y: event.clientY, label: 'Selection', container: el('photo-editor-modal'),
                });
            });
            viewport.addEventListener('pointerenter', () => { overViewport = true; });
            viewport.addEventListener('pointerleave', () => { overViewport = false; });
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
            window.addEventListener('pointercancel', cancelGesture);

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
            cursorIndicator = indicator;
            const setIndicator = () => {
                indicatorSize = window.markerSize('editorIndicatorSize');
                syncIndicator();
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
        fontSelect?.addEventListener('change', () => { selectedFont = fontSelect.value; changeObject('text', { fontFamily: selectedFont }); });
        fontSearch?.addEventListener('input', renderFonts);
        window.electronAPI.listFonts().then(result => { fonts = result; renderFonts(); })
            .catch(error => window.showToast(`Could not load installed fonts: ${error.message}`));

        window.addEventListener('keydown', e => {
            const modal = el('photo-editor-modal');
            if (!editorOpen() || document.querySelector('dialog[open]')) return;
            if (Menu.isOpen()) return;
            const focused = document.activeElement;
            const typing = ['INPUT', 'SELECT', 'TEXTAREA'].includes(focused?.tagName) &&
                !['range', 'color', 'checkbox'].includes(focused?.type);
            const onButton = focused?.matches('#photo-editor-tool-options button:focus-visible');
            if (mode && (e.key === 'Escape' || (e.key === 'Enter' && !onButton))) {
                e.stopPropagation();
                e.preventDefault();
                // Enter in a field takes its number first; the next one applies
                if (e.key === 'Enter' && typing) focused.blur();
                else endMode(e.key === 'Enter');
                return;
            }
            if (currentTool === 'pen' && e.key === 'Escape' && !typing && pen.key(e)) {
                e.stopPropagation();
                e.preventDefault();
                return;
            }
            if (e.key === 'Escape') {
                if (typing) return;
                e.stopPropagation();
                e.preventDefault();
                if (gestureActive() || dragStart) cancelGesture();
                else if (currentTool === 'crop' && crop.cancel()) return;
                else if (quickMask) toggleQuickMask();
                else if (selection && selection.hasSelection()) commands.deselect();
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
            } else if (doc && !gestureActive() && handleEditorKey(e, focused, typing)) {
                e.preventDefault();
                e.stopPropagation();
            }
        }, true);
        window.addEventListener('keyup', e => { if (e.key === ' ') spaceHeld = false; }, true);
        window.addEventListener('blur', () => { spaceHeld = false; });

        const modal = el('photo-editor-modal');
        Menu.attachMenu(el('pe-menu-edit'), 'Edit', () => commands.editMenu(), modal);
        Menu.attachMenu(el('pe-menu-select'), 'Select', () => commands.selectMenu(), modal);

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
