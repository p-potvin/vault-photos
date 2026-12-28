'use strict';

/**
 * The editor's Edit and Select commands: one table that feeds the menus and the keyboard, with Photoshop's
 * shortcuts. `app` is how the commands reach the open document (see `createCommands` in photo-editor.js).
 */
(function (root) {
    const VE = root.VaultEditor = root.VaultEditor || {};

    function createCommands(app) {
        const { Clipboard, Selection, Dialogs, Layers, Paths } = VE;
        const api = root.electronAPI || {};
        let clip = null;            // the last thing copied here, with its place on the canvas
        let clipWrite = null;       // the system clipboard still being written
        let lastSelection = null;   // for Reselect

        const doc = () => app.getDoc();
        const sel = () => app.getSelection();
        const hasSel = () => !!doc() && sel().hasSelection();
        const active = () => doc()?.getActiveLayer() || null;
        const hasPixels = () => !!active()?.pixels;

        /** The active layer, ready to have its pixels changed; text and shapes become pixels first. */
        function editableLayer() {
            const layer = active();
            if (!layer?.pixels) { app.toast('This layer has no pixels to edit', 'info'); return null; }
            if (layer.locked) { app.toast('This layer is locked', 'info'); return null; }
            return layer;
        }

        const rasterized = layer => (layer.type === 'raster' ? layer : doc().rasterizeLayerById(layer.id));

        // ── Selection ───────────────────────────────────────────────────────
        function editSelection(label, change) {
            app.pushHistory(label, { content: false });
            change(sel());
            app.selectionChanged();
        }

        function deselect() {
            if (!hasSel()) return;
            lastSelection = sel().clone();
            editSelection('Deselect', s => s.clear());
        }

        function reselect() {
            const { width, height } = doc();
            if (!lastSelection || lastSelection.width !== width || lastSelection.height !== height) {
                app.toast('No earlier selection to bring back', 'info');
                return;
            }
            editSelection('Reselect', s => s.replaceWith(lastSelection));
        }

        /** Ask for one amount, then change the selection by it. */
        const askThen = (title, label, field, change) => async () => {
            const remembered = askThen.values[title] ?? field.value;
            const answer = await Dialogs.showFieldsDialog(title, [{ key: 'amount', label, ...field, value: remembered }]);
            if (!answer || !hasSel()) return;
            askThen.values[title] = answer.amount;
            editSelection(title, s => change(s, answer.amount));
        };
        askThen.values = {};

        function selectLayerPixels(layer = active(), maskOnly = false) {
            if (!layer) return;
            const { width, height } = doc();
            const made = Selection.SelectionMask.fromLayer(layer, width, height, maskOnly);
            editSelection(maskOnly ? 'Selection from mask' : 'Selection from layer', s => s.replaceWith(made));
        }

        // ── Clipboard ───────────────────────────────────────────────────────
        function writeSystemClipboard(image) {
            if (!api.editorClipboardWrite) return;
            const c = document.createElement('canvas');
            c.width = image.width;
            c.height = image.height;
            c.getContext('2d').putImageData(new ImageData(image.pixels, image.width, image.height), 0, 0);
            const job = new Promise(resolve => c.toBlob(resolve, 'image/png'))
                .then(async blob => api.editorClipboardWrite(new Uint8Array(await blob.arrayBuffer())))
                .catch(error => app.toast(`Clipboard failed: ${error.message}`, 'error'))
                .finally(() => { if (clipWrite === job) clipWrite = null; });
            clipWrite = job;
        }

        function copy(merged = false) {
            const d = doc();
            const area = hasSel() ? sel() : null;
            const next = merged
                ? Clipboard.copyFromPixels(app.composite({ live: false }), d.width, d.height, area)
                : Clipboard.copyFromLayer(active(), area);
            if (!next) {
                app.toast(area ? 'The selected area is empty on this layer' : 'This layer is empty', 'info');
                return false;
            }
            clip = next;
            // Other programs get the picture as it looks here; pasted back here, the adjustments apply again by themselves
            writeSystemClipboard(merged
                ? Clipboard.copyFromPixels(app.composite({ live: true }), d.width, d.height, area) || next
                : { ...next, pixels: app.applyLiveAdjustments(next.pixels, next.width, next.height) });
            return true;
        }

        function cut() {
            const layer = editableLayer();
            if (!layer || !copy()) return;
            app.pushHistory('Cut');
            Clipboard.clearSelected(rasterized(layer), sel());
            app.render();
        }

        /** What Paste should use: a picture copied in another program since, else our own copy. */
        async function clipboardContent() {
            if (clipWrite || !api.editorClipboardRead) return clip;
            const system = await api.editorClipboardRead();
            if (!system || system.own) return clip;
            const bitmap = await createImageBitmap(new Blob([system.png], { type: 'image/png' }));
            const c = document.createElement('canvas');
            c.width = bitmap.width;
            c.height = bitmap.height;
            const context = c.getContext('2d');
            context.drawImage(bitmap, 0, 0);
            return { x: 0, y: 0, width: c.width, height: c.height, pixels: context.getImageData(0, 0, c.width, c.height).data };
        }

        async function paste({ inPlace = false, into = false } = {}) {
            const target = doc();
            let content;
            try {
                content = await clipboardContent();
            } catch (error) {
                app.toast(`Paste failed: ${error.message}`, 'error');
                return;
            }
            if (!content) { app.toast('Nothing to paste', 'info'); return; }
            if (doc() !== target) return;
            const area = hasSel() ? sel() : null;
            app.pushHistory(inPlace ? 'Paste in place' : into ? 'Paste into' : 'Paste');
            const place = Clipboard.pastePosition(content, target.width, target.height, { inPlace, target: area?.bounds(1) });
            const layer = Clipboard.layerFromClip({ ...content, ...place }, { name: 'Pasted' });
            target.addLayer(layer, true);
            if (into && area) {
                // The mask is as large as the canvas so the pasted picture can still be moved behind it
                Clipboard.growLayer(layer, { x: 0, y: 0, width: target.width, height: target.height });
                area.toLayerMask(layer);
            }
            if (area) { lastSelection = area.clone(); area.clear(); }
            app.setTool('move-layer');
            app.render();
        }

        function clear() {
            const d = doc();
            if (!hasSel()) {
                if (d.layers.length < 2) { app.toast('Make a selection first', 'info'); return; }
                app.pushHistory('Delete layer');
                d.removeLayer(d.activeLayerId);
            } else {
                const layer = editableLayer();
                if (!layer) return;
                app.pushHistory('Clear');
                Clipboard.clearSelected(rasterized(layer), sel());
            }
            app.render();
        }

        function layerVia(isCut) {
            const d = doc();
            const source = isCut ? editableLayer() : active();
            if (!source) return;
            if (!hasSel()) {
                if (isCut) { app.toast('Make a selection first', 'info'); return; }
                app.pushHistory('Duplicate layer');
                d.duplicateLayer();
                app.render();
                return;
            }
            const part = Clipboard.copyFromLayer(source, sel());
            if (!part) { app.toast('The selected area is empty on this layer', 'info'); return; }
            app.pushHistory(isCut ? 'Layer via cut' : 'Layer via copy');
            if (isCut) Clipboard.clearSelected(rasterized(source), sel());
            d.addLayer(Clipboard.layerFromClip(part, {
                name: `${source.name} copy`, opacity: source.opacity, blendMode: source.blendMode,
            }), true);
            lastSelection = sel().clone();
            sel().clear();
            app.render();
        }

        function fill(color) {
            if (active()?.locked) { app.toast('This layer is locked', 'info'); return; }
            const d = doc();
            app.pushHistory('Fill');
            const area = sel().clone();
            if (!area.hasSelection()) area.selectAll();
            Clipboard.fillSelected(app.rasterLayer(), area, color, d.width, d.height);
            app.render();
        }

        async function stroke() {
            const answer = await Dialogs.showFieldsDialog('Stroke selection', [
                { key: 'width', label: 'Width (px)', type: 'number', min: 1, max: 250, value: 4 },
                { key: 'color', label: 'Color', type: 'color', value: app.colors().foreground },
            ]);
            if (!answer || !hasSel()) return;
            if (active()?.locked) { app.toast('This layer is locked', 'info'); return; }
            app.pushHistory('Stroke');
            Clipboard.strokeSelected(app.rasterLayer(), sel(), answer.color, answer.width, doc().width, doc().height);
            app.render();
        }

        function cropToSelection() {
            const box = sel().bounds(1);
            if (!box) return;
            app.pushHistory('Crop');
            app.crop(box.x, box.y, box.width, box.height);
        }

        function layerMask() {
            const layer = active();
            if (!layer) return;
            app.pushHistory('Selection to mask');
            sel().toLayerMask(layer);
            lastSelection = sel().clone();
            sel().clear();
            app.render();
        }

        // ── Saved selections and paths ──────────────────────────────────────
        const freeName = (base, list) => {
            let number = 1;
            while (list.some(item => item.name === `${base} ${number}`)) number++;
            return `${base} ${number}`;
        };

        async function saveSelection() {
            const answer = await Dialogs.showFieldsDialog('Save selection', [
                { key: 'name', label: 'Name', type: 'text', value: freeName('Selection', doc().channels) },
            ]);
            if (!answer?.name.trim() || !hasSel()) return;
            app.pushHistory('Save selection');
            doc().saveChannel(answer.name.trim(), sel().clone());
            app.savedChanged();
        }

        function loadChannel(id, mode = 'replace') {
            const channel = doc().channels.find(item => item.id === id);
            if (channel) editSelection('Load selection', s => s.applyIncoming(channel.mask.data.slice(), mode));
        }

        async function loadSelection() {
            const { channels } = doc();
            const answer = await Dialogs.showFieldsDialog('Load selection', [
                { key: 'id', label: 'Selection', type: 'select', options: channels.map(({ id, name }) => [id, name]), value: channels[0].id },
                { key: 'mode', label: 'Operation', type: 'select', value: 'replace',
                    options: [['replace', 'Replace'], ['add', 'Add'], ['subtract', 'Subtract'], ['intersect', 'Intersect']] },
            ]);
            if (answer) loadChannel(answer.id, answer.mode);
        }

        const activePath = () => doc()?.getActivePath();
        const hasPath = () => !!activePath()?.subpaths.some(sub => sub.points.length > 1);

        /** Paint in the shape of the path, inside the selection when there is one. */
        function paintPath(label, color, maskOf) {
            if (active()?.locked) { app.toast('This layer is locked', 'info'); return; }
            const { width, height } = doc();
            const area = new Selection.SelectionMask(width, height, maskOf(activePath(), width, height));
            if (hasSel()) area.applyIncoming(sel().data, 'intersect');
            app.pushHistory(label);
            Clipboard.fillSelected(app.rasterLayer(), area, color, width, height);
            app.render();
        }

        async function strokePath() {
            const answer = await Dialogs.showFieldsDialog('Stroke path', [
                { key: 'width', label: 'Width (px)', type: 'number', min: 1, max: 250, value: 4 },
                { key: 'color', label: 'Color', type: 'color', value: app.colors().foreground },
            ]);
            if (answer && hasPath()) paintPath('Stroke path', answer.color, (path, w, h) => Paths.strokeMask(path, w, h, answer.width));
        }

        async function selectionToPath() {
            const answer = await Dialogs.showFieldsDialog('Path from selection', [
                { key: 'tolerance', label: 'Tolerance (px)', type: 'number', min: 0.5, max: 20, step: 0.5, value: 2 },
            ]);
            if (!answer || !hasSel()) return;
            const subpaths = Paths.fromSelection(sel(), answer.tolerance);
            if (!subpaths.length) { app.toast('The selection is too small or too soft for a path', 'info'); return; }
            app.pushHistory('Path from selection');
            doc().addPath(subpaths);
            lastSelection = sel().clone();
            sel().clear();
            app.savedChanged();
            app.setTool('pen');
        }

        const pathToSelection = () => editSelection('Selection from path', s => {
            s.applyIncoming(Paths.fillMask(activePath(), s.width, s.height), 'replace');
        });

        // ── The table ───────────────────────────────────────────────────────
        const px = (value, max = 500) => ({ type: 'number', min: 1, max, value });
        const always = () => !!doc();
        const commands = {
            'copy': { label: 'Copy', key: 'Ctrl+C', enabled: hasPixels, run: () => copy() },
            'copy-merged': { label: 'Copy merged', key: 'Ctrl+Shift+C', enabled: always, run: () => copy(true) },
            'cut': { label: 'Cut', key: 'Ctrl+X', enabled: () => hasSel() && hasPixels(), run: cut },
            'paste': { label: 'Paste', key: 'Ctrl+V', enabled: always, run: () => paste() },
            'paste-in-place': { label: 'Paste in place', key: 'Ctrl+Shift+V', enabled: always, run: () => paste({ inPlace: true }) },
            'paste-into': { label: 'Paste into selection', key: 'Ctrl+Alt+Shift+V', enabled: hasSel, run: () => paste({ into: true }) },
            'clear': { label: 'Clear', key: 'Delete', alias: ['Backspace'], enabled: always, run: clear },
            'fill-foreground': { label: 'Fill with brush color', key: 'Alt+Backspace', alias: ['Alt+Delete'], enabled: always, run: () => fill(app.colors().foreground) },
            'fill-background': { label: 'Fill with background color', key: 'Ctrl+Backspace', alias: ['Ctrl+Delete'], enabled: always, run: () => fill(app.colors().background) },
            'fill-ai': { label: 'Remove object (AI fill)', key: 'Shift+F5', enabled: hasSel, run: () => app.aiFill() },
            'stroke': { label: 'Stroke selection…', enabled: hasSel, run: stroke },
            'layer-via-copy': { label: 'Layer via copy', key: 'Ctrl+J', enabled: always, run: () => layerVia(false) },
            'layer-via-cut': { label: 'Layer via cut', key: 'Ctrl+Shift+J', enabled: () => hasSel() && hasPixels(), run: () => layerVia(true) },
            'free-transform': { label: 'Free transform', key: 'Ctrl+T', enabled: hasPixels, run: () => app.openMode('freeTransform') },
            'stroke-path': { label: 'Stroke path…', enabled: hasPath, run: strokePath },
            'fill-path': { label: 'Fill path', enabled: hasPath, run: () => paintPath('Fill path', app.colors().foreground, Paths.fillMask) },
            'crop-to-selection': { label: 'Crop to selection', enabled: hasSel, run: cropToSelection },

            'select-all': { label: 'All', key: 'Ctrl+A', enabled: always, run: () => editSelection('Select all', s => s.selectAll()) },
            'deselect': { label: 'Deselect', key: 'Ctrl+D', enabled: hasSel, run: deselect },
            'reselect': { label: 'Reselect', key: 'Ctrl+Shift+D', enabled: () => !!doc() && !!lastSelection, run: reselect },
            'inverse': { label: 'Inverse', key: 'Ctrl+Shift+I', enabled: hasSel, run: () => editSelection('Inverse', s => s.invert()) },
            'select-layer': { label: 'Layer pixels', enabled: hasPixels, run: () => selectLayerPixels() },
            'feather': { label: 'Feather…', key: 'Shift+F6', enabled: hasSel, run: askThen('Feather', 'Radius (px)', px(5, 250), (s, n) => s.feather(n)) },
            'sharpen-edge': { label: 'Harden edge', enabled: hasSel, run: () => editSelection('Harden edge', s => s.sharpen()) },
            'smooth': { label: 'Smooth…', enabled: hasSel, run: askThen('Smooth', 'Radius (px)', px(5, 100), (s, n) => s.smooth(n)) },
            'expand': { label: 'Expand…', enabled: hasSel, run: askThen('Expand', 'By (px)', px(5), (s, n) => s.expand(n)) },
            'contract': { label: 'Contract…', enabled: hasSel, run: askThen('Contract', 'By (px)', px(5), (s, n) => s.contract(n)) },
            'border': { label: 'Border…', enabled: hasSel, run: askThen('Border', 'Width (px)', px(10), (s, n) => s.border(n)) },
            'fill-holes': { label: 'Remove holes', enabled: hasSel, run: () => editSelection('Remove holes', s => s.removeHoles()) },
            'rounded-rectangle': { label: 'Rounded rectangle…', enabled: hasSel, run: askThen('Rounded rectangle', 'Radius (%)', { type: 'number', min: 0, max: 100, value: 25 }, (s, n) => s.roundedRectangle(n)) },
            'color-range': { label: 'Color range…', enabled: always, run: () => app.openMode('colorRange') },
            'select-and-mask': { label: 'Select and Mask…', key: 'Ctrl+Alt+R', enabled: hasSel, run: () => app.openMode('selectAndMask') },
            'transform-selection': { label: 'Transform selection', enabled: hasSel, run: () => app.openMode('transformSelection') },
            'save-selection': { label: 'Save selection…', enabled: hasSel, run: saveSelection },
            'load-selection': { label: 'Load selection…', enabled: () => !!doc()?.channels.length, run: loadSelection },
            'path-to-selection': { label: 'Selection from path', key: 'Ctrl+Enter', enabled: hasPath, run: pathToSelection },
            'selection-to-path': { label: 'Path from selection…', enabled: hasSel, run: selectionToPath },
            'quick-mask': { label: 'Quick mask', key: 'Q', enabled: always, checked: () => app.isQuickMask(), run: () => app.toggleQuickMask() },
            'to-mask': { label: 'Layer mask from selection', enabled: hasSel, run: layerMask },
        };

        const EDIT_MENU = ['cut', 'copy', 'copy-merged', 'paste', 'paste-in-place', 'paste-into', 'clear', '-',
            'fill-foreground', 'fill-background', 'fill-ai', 'stroke', 'fill-path', 'stroke-path', '-', 'free-transform', 'layer-via-copy', 'layer-via-cut', 'crop-to-selection'];
        const SELECT_MENU = ['select-all', 'deselect', 'reselect', 'inverse', 'select-layer', 'color-range', '-',
            'select-and-mask', 'feather', 'sharpen-edge', 'smooth', 'expand', 'contract', 'border', 'fill-holes', 'rounded-rectangle', 'transform-selection', '-',
            'quick-mask', 'to-mask', 'save-selection', 'load-selection', '-', 'path-to-selection', 'selection-to-path'];
        const CONTEXT_MENU = ['deselect', 'inverse', 'feather', 'select-and-mask', 'transform-selection', '-', 'cut', 'copy', 'paste', 'layer-via-copy', 'layer-via-cut', 'free-transform', '-',
            'fill-ai', 'to-mask', 'crop-to-selection'];

        const items = ids => ids.map(id => (id === '-' ? '-' : {
            id,
            label: commands[id].label,
            shortcut: commands[id].key,
            enabled: commands[id].enabled(),
            checked: commands[id].checked?.(),
            run: () => run(id),
        }));

        function run(id) {
            const command = commands[id];
            if (!command.enabled()) {
                if (!doc() || id === 'deselect') return;
                app.toast(command.enabled === hasPath ? 'Draw a path with the pen first'
                    : hasPixels() || command.enabled === hasSel ? 'Make a selection first' : 'This layer has no pixels to edit', 'info');
                return;
            }
            return command.run();
        }

        const byKey = new Map();
        for (const [id, command] of Object.entries(commands)) {
            for (const key of [command.key, ...(command.alias || [])]) if (key) byKey.set(key, id);
        }

        /** Run the command of a key press; false when the key is nobody's. */
        function handleKey(event) {
            const name = event.key.length === 1 ? event.key.toUpperCase() : event.key;
            const pressed = [
                (event.ctrlKey || event.metaKey) && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', name,
            ].filter(Boolean).join('+');
            const id = byKey.get(pressed);
            if (!id) return false;
            run(id);
            return true;
        }

        return {
            run,
            handleKey,
            deselect,
            selectLayerPixels,
            loadChannel,
            editMenu: () => items(EDIT_MENU),
            selectMenu: () => items(SELECT_MENU),
            contextMenu: () => items(CONTEXT_MENU),
            forgetSelection: () => { lastSelection = null; },
        };
    }

    VE.Commands = { createCommands };
})(window);
