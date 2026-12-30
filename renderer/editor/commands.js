'use strict';

/**
 * The editor's Edit, Select and Layer commands: one table that feeds the menus and the keyboard, with Photoshop's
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

        // ── Layers ──────────────────────────────────────────────────────────
        /** Do something to the layers in one undo step; `change` gets the document and the layer in hand. */
        const onLayers = (label, change) => () => {
            app.pushHistory(label);
            change(doc(), active());
            app.render();
        };
        const isGroup = () => active()?.type === 'group';
        const entry = () => (active() ? doc().findLayerEntry(active().id) : null);
        const hasMask = () => !!active()?.mask;
        const hasBelow = () => entry()?.index > 0;
        const move = (label, by) => onLayers(label, d => {
            const { list, index } = entry();
            d.reorderLayer(d.activeLayerId, by === Infinity ? list.length - 1 : by === -Infinity ? 0 : index + by);
        });
        const canMove = up => () => { const at = entry(); return !!at && (up ? at.index < at.list.length - 1 : at.index > 0); };

        async function layerOpacity() {
            const layer = active();
            const answer = await Dialogs.showFieldsDialog('Layer opacity', [
                { key: 'opacity', label: 'Opacity (%)', type: 'number', min: 0, max: 100, value: Math.round((layer.opacity ?? 1) * 100) },
            ]);
            if (!answer || active() !== layer) return;
            onLayers('Layer opacity', () => { layer.opacity = answer.opacity / 100; })();
        }

        /** Make what a mask hides really transparent. */
        function applyMask(d, layer) {
            const made = layer.type === 'raster' ? layer : d.rasterizeLayerById(layer.id);
            const { data, enabled, inverted } = made.mask;
            if (enabled !== false) {
                for (let i = 0; i < data.length; i++) made.pixels[i * 4 + 3] = Math.round((made.pixels[i * 4 + 3] * (inverted ? 255 - data[i] : data[i])) / 255);
            }
            made.mask = null;
        }

        let copiedStyle = null;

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

            'layer-new': { label: 'New layer', key: 'Ctrl+Shift+N', enabled: always, run: onLayers('New layer', d => d.addLayer(Layers.createRasterLayer({ width: d.width, height: d.height }), true)) },
            'layer-duplicate': { label: 'Duplicate layer', enabled: always, run: onLayers('Duplicate layer', d => d.duplicateLayer()) },
            'layer-rename': { label: 'Rename layer…', key: 'F2', enabled: always, run: () => app.renameLayer() },
            'layer-delete': { label: 'Delete layer', enabled: () => !!doc() && (doc().layers.length > 1 || doc().activeLayerId !== doc().layers[0]?.id), run: onLayers('Delete layer', d => d.removeLayer(d.activeLayerId)) },
            'layer-group': { label: 'Group layer', key: 'Ctrl+G', enabled: always, run: onLayers('Group layer', d => d.groupLayer()) },
            'layer-ungroup': { label: 'Ungroup', key: 'Ctrl+Shift+G', enabled: isGroup, run: onLayers('Ungroup', d => d.ungroup()) },
            'layer-lock': { label: 'Lock', enabled: always, checked: () => !!active()?.locked, run: onLayers('Lock layer', (_d, layer) => { layer.locked = !layer.locked; }) },
            'layer-clip': { label: 'Clip to the layer below', key: 'Ctrl+Alt+G', enabled: () => hasBelow() || !!active()?.clipToBelow, checked: () => !!active()?.clipToBelow, run: onLayers('Clip to the layer below', (_d, layer) => { layer.clipToBelow = !layer.clipToBelow; }) },
            'layer-opacity': { label: 'Opacity…', enabled: always, run: layerOpacity },
            'layer-style': { label: 'Layer style…', enabled: () => !!active() && active().type !== 'adjustment', run: () => app.openMode('layerStyle') },
            'layer-style-copy': { label: 'Copy layer style', enabled: () => VE.LayerStyles.has(active()), run: () => { copiedStyle = active().styles; } },
            'layer-style-paste': { label: 'Paste layer style', enabled: () => !!copiedStyle && !!active() && active().type !== 'adjustment', run: onLayers('Paste layer style', (_d, layer) => { layer.styles = copiedStyle; }) },
            'layer-style-clear': { label: 'Clear layer style', enabled: () => VE.LayerStyles.has(active()), run: onLayers('Clear layer style', (_d, layer) => { layer.styles = null; }) },
            'mask-add': { label: 'Add mask', enabled: () => !!active() && !hasMask(), run: () => {
                if (hasSel()) layerMask();
                else onLayers('Add mask', (d, layer) => new Selection.SelectionMask(d.width, d.height).toLayerMask(layer))();
            } },
            'mask-enabled': { label: 'Mask on', enabled: hasMask, checked: () => hasMask() && active().mask.enabled !== false, run: onLayers('Mask on or off', (_d, { mask }) => { mask.enabled = mask.enabled === false; }) },
            'mask-invert': { label: 'Invert mask', enabled: hasMask, run: onLayers('Invert mask', (_d, { mask }) => { mask.data = mask.data.map(v => 255 - v); }) },
            'mask-select': { label: 'Selection from mask', enabled: hasMask, run: () => selectLayerPixels(active(), true) },
            'mask-apply': { label: 'Apply mask', enabled: () => hasMask() && hasPixels(), run: onLayers('Apply mask', applyMask) },
            'mask-delete': { label: 'Delete mask', enabled: hasMask, run: onLayers('Delete mask', (_d, layer) => { layer.mask = null; }) },
            'layer-rasterize': { label: 'Turn into pixels', enabled: () => ['text', 'shape'].includes(active()?.type), run: onLayers('Turn into pixels', d => d.rasterizeLayerById()) },
            'layer-raise': { label: 'Move up', key: 'Ctrl+]', enabled: canMove(true), run: move('Reorder layers', 1) },
            'layer-lower': { label: 'Move down', key: 'Ctrl+[', enabled: canMove(false), run: move('Reorder layers', -1) },
            'layer-top': { label: 'Move to the top', key: 'Ctrl+Shift+}', enabled: canMove(true), run: move('Reorder layers', Infinity) },
            'layer-bottom': { label: 'Move to the bottom', key: 'Ctrl+Shift+{', enabled: canMove(false), run: move('Reorder layers', -Infinity) },
            'layer-merge': { label: 'Merge down', key: 'Ctrl+E', enabled: () => isGroup() || hasBelow(), run: () => {
                if (!isGroup() && (active().locked || entry().list[entry().index - 1].locked)) { app.toast('This layer is locked', 'info'); return; }
                onLayers(isGroup() ? 'Merge group' : 'Merge down', d => (isGroup() ? d.mergeGroup(undefined, app.adjust) : d.mergeDown(undefined, app.adjust)))();
            } },
            'layer-merge-visible': { label: 'Merge visible', key: 'Ctrl+Shift+E', enabled: () => doc()?.layers.some(layer => layer.visible !== false), run: onLayers('Merge visible', d => d.mergeVisible(app.adjust)) },
            'layer-flatten': { label: 'Flatten picture', enabled: always, run: onLayers('Flatten picture', d => d.flatten(app.adjust)) },
        };

        const EDIT_MENU = ['cut', 'copy', 'copy-merged', 'paste', 'paste-in-place', 'paste-into', 'clear', '-',
            'fill-foreground', 'fill-background', 'fill-ai', 'stroke', 'fill-path', 'stroke-path', '-', 'free-transform', 'layer-via-copy', 'layer-via-cut', 'crop-to-selection'];
        const SELECT_MENU = ['select-all', 'deselect', 'reselect', 'inverse', 'select-layer', 'color-range', '-',
            'select-and-mask', 'feather', 'sharpen-edge', 'smooth', 'expand', 'contract', 'border', 'fill-holes', 'rounded-rectangle', 'transform-selection', '-',
            'quick-mask', 'to-mask', 'save-selection', 'load-selection', '-', 'path-to-selection', 'selection-to-path'];
        const LAYER_MENU = ['layer-new', 'layer-duplicate', 'layer-rename', 'layer-delete', '-', 'layer-style', 'layer-style-copy', 'layer-style-paste', 'layer-style-clear', '-',
            'mask-add', 'mask-enabled', 'mask-invert', 'mask-select', 'mask-apply', 'mask-delete', '-', 'layer-group', 'layer-ungroup', 'layer-clip', 'layer-lock', 'layer-opacity', 'layer-rasterize', '-',
            'layer-raise', 'layer-lower', 'layer-top', 'layer-bottom', '-', 'layer-merge', 'layer-merge-visible', 'layer-flatten'];
        const CONTEXT_MENU = ['deselect', 'inverse', 'feather', 'select-and-mask', 'transform-selection', '-', 'cut', 'copy', 'paste', 'layer-via-copy', 'layer-via-cut', 'free-transform', '-',
            'fill-ai', 'to-mask', 'crop-to-selection'];

        const items = ids => ids.map(id => (id === '-' ? '-' : {
            id,
            label: commands[id].label,
            shortcut: commands[id].key?.replace('}', ']').replace('{', '['), // the keys as they are printed
            enabled: commands[id].enabled(),
            checked: commands[id].checked?.(),
            run: () => run(id),
        }));

        function run(id) {
            const command = commands[id];
            if (!command.enabled()) {
                if (!doc() || id === 'deselect' || /^(layer|mask)-/.test(id)) return;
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
            layerMenu: () => items(LAYER_MENU),
            contextMenu: () => items(CONTEXT_MENU),
            forgetSelection: () => { lastSelection = null; },
        };
    }

    VE.Commands = { createCommands };
})(window);
