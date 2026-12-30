'use strict';

/** The list of layers: a tree, topmost layer first, with groups that fold and layers that are dragged into place. */
(function (root) {
    const VE = root.VaultEditor = root.VaultEditor || {};

    const ICONS = {
        lock: '<path d="M4 7h8v6H4z"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>',
        clip: '<path d="M11 3v5a2 2 0 0 1-2 2H4"/><path d="m6.5 7.5-2.5 2.5 2.5 2.5"/>',
        style: '<path d="M2.5 2.5h7v7h-7z"/><path d="M12 5.5v6.5H5.5"/>',
        group: '<path d="M2 4.5h4l1.5 1.5H14v7H2z"/>',
    };
    const svg = name => `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${ICONS[name]}</svg>`;
    const icon = (name, label) => {
        const span = document.createElement('span');
        span.className = 'editor-layer__sign';
        span.innerHTML = svg(name);
        span.setAttribute('role', 'img');
        span.setAttribute('aria-label', label);
        span.title = label;
        return span;
    };

    function createLayersPanel(app) {
        const { LayerStyles, Menu } = VE;
        const list = () => document.getElementById('photo-editor-layers');
        let drag = null;        // { id, from, row, where }
        let dropped = false;    // the click that follows a drag chooses nothing
        let renaming = false;

        const rowOf = id => list().querySelector(`[data-layer="${CSS.escape(id)}"]`);

        /** The rows on show, as `{ layer, depth }`. */
        function rows(layers = app.getDoc().layers, depth = 0) {
            return [...layers].reverse().flatMap(layer => [
                { layer, depth },
                ...(layer.type === 'group' && layer.expanded !== false ? rows(layer.children, depth + 1) : []),
            ]);
        }

        function button(className, label, text, run, pressed) {
            const made = document.createElement('button');
            made.type = 'button';
            made.className = className;
            made.textContent = text;
            made.setAttribute('aria-label', label);
            if (pressed !== undefined) made.setAttribute('aria-pressed', String(pressed));
            made.addEventListener('click', event => { event.stopPropagation(); run(event); });
            return made;
        }

        function rename(id) {
            const row = rowOf(id);
            const layer = app.getDoc().findLayer(id);
            if (!row || !layer) return;
            const input = document.createElement('input');
            input.type = 'text';
            input.className = 'editor-layer__rename';
            input.value = layer.name;
            input.setAttribute('aria-label', 'Layer name');
            const end = keep => {
                if (!renaming) return;
                renaming = false;
                const name = input.value.trim();
                if (keep && name && name !== layer.name) {
                    app.pushHistory('Rename layer');
                    layer.name = name;
                }
                render();
            };
            input.addEventListener('keydown', event => {
                event.stopPropagation();
                if (event.key === 'Enter') end(true);
                if (event.key === 'Escape') end(false);
            });
            input.addEventListener('blur', () => end(true));
            for (const kind of ['click', 'dblclick', 'pointerdown']) input.addEventListener(kind, event => event.stopPropagation());
            renaming = true;
            row.querySelector('.editor-layer__name').replaceWith(input);
            input.focus();
            input.select();
        }

        function createRow({ layer, depth }) {
            const doc = app.getDoc();
            const active = layer.id === doc.activeLayerId;
            const row = document.createElement('li');
            row.className = active ? 'editor-layer is-active' : 'editor-layer';
            row.dataset.layer = layer.id;
            row.tabIndex = active ? 0 : -1;
            row.style.paddingLeft = `${6 + depth * 14}px`;
            if (active) row.setAttribute('aria-current', 'true');
            row.addEventListener('click', () => {
                if (dropped) return;
                app.choose(layer);
                rowOf(layer.id)?.focus();
            });
            row.addEventListener('dblclick', event => { if (!event.target.closest('button, canvas')) rename(layer.id); });
            row.addEventListener('contextmenu', event => {
                event.preventDefault();
                if (!active) app.choose(layer);
                Menu.openMenu(app.menu(), { x: event.clientX, y: event.clientY, label: 'Layer', container: app.container() });
            });

            row.append(button('pe-layer-vis', layer.visible ? 'Hide layer' : 'Show layer', layer.visible ? '●' : '○', () => {
                app.pushHistory(layer.visible ? 'Hide layer' : 'Show layer');
                layer.visible = !layer.visible;
                app.render();
            }, layer.visible));
            if (layer.clipToBelow) row.append(icon('clip', 'Clipped to the layer below'));
            if (layer.type === 'group') {
                const open = layer.expanded !== false;
                const fold = button('pe-layer-fold', open ? 'Close group' : 'Open group', '', () => { layer.expanded = !open; render(); });
                fold.setAttribute('aria-expanded', String(open));
                row.append(fold, icon('group', 'Group'));
            } else {
                const thumb = document.createElement('canvas');
                thumb.className = 'editor-layer__thumb';
                thumb.width = thumb.height = 40;
                thumb.setAttribute('aria-hidden', 'true');
                if (active) thumb.id = 'photo-editor-layer-thumb';
                thumb.addEventListener('click', event => {
                    if (!event.ctrlKey && !event.metaKey) return;
                    event.stopPropagation();
                    app.selectPixels(layer);
                });
                app.drawThumb(thumb, layer);
                row.append(thumb);
            }

            const name = document.createElement('span');
            name.className = 'editor-layer__name';
            name.textContent = layer.name || 'Layer';
            row.append(name);
            if (layer.locked) row.append(icon('lock', 'Locked'));
            if (LayerStyles.has(layer)) {
                const style = button('pe-layer-mask-badge', 'Layer style', '', () => { app.choose(layer); app.openStyle(); });
                style.innerHTML = svg('style');
                row.append(style);
            }
            if (layer.mask) {
                const mask = button(`pe-layer-mask-badge${active && app.isEditingMask() ? ' is-editing' : ''}${layer.mask.enabled === false ? ' is-off' : ''}`,
                    'Edit layer mask', 'M', event => {
                        if (event.ctrlKey || event.metaKey) app.selectPixels(layer, true);
                        else app.editMask(layer);
                    });
                row.append(mask);
            }
            if (active && layer.type !== 'group') {
                const size = document.createElement('span');
                size.className = 'editor-layer__size';
                size.id = 'photo-editor-layer-size';
                size.textContent = `${layer.width || doc.width}×${layer.height || doc.height}`;
                row.append(size);
            }
            return row;
        }

        function render() {
            if (!list() || !app.getDoc() || renaming) return;
            const focused = list().contains(document.activeElement) && document.activeElement.matches('.editor-layer');
            list().replaceChildren(...rows().map(createRow));
            if (focused) list().querySelector('.is-active')?.focus();
            app.shown();
        }

        // ── Dragging ────────────────────────────────────────────────────────
        function mark(row, where) {
            for (const other of list().querySelectorAll('[data-drop]')) delete other.dataset.drop;
            if (row) row.dataset.drop = where;
        }

        function start(event) {
            const row = event.target.closest('.editor-layer');
            dropped = false;
            if (!row || event.button || event.target.closest('button, input')) return;
            drag = { id: row.dataset.layer, from: event.clientY, moving: false };
        }

        function move(event) {
            if (!drag) return;
            if (!drag.moving && Math.abs(event.clientY - drag.from) < 5) return;
            drag.moving = true;
            list().classList.add('is-dragging');
            const row = document.elementFromPoint(event.clientX, event.clientY)?.closest('#photo-editor-layers .editor-layer');
            drag.target = null;
            if (row && row.dataset.layer !== drag.id) {
                const box = row.getBoundingClientRect(), part = (event.clientY - box.top) / box.height;
                const group = app.getDoc().findLayer(row.dataset.layer)?.type === 'group';
                drag.target = { id: row.dataset.layer, where: group ? (part < 0.3 ? 'above' : part > 0.8 ? 'below' : 'into') : part < 0.5 ? 'above' : 'below' };
            }
            mark(drag.target && row, drag.target?.where);
        }

        function end() {
            if (!drag) return;
            const { id, moving, target } = drag;
            drag = null;
            if (!moving) return;
            list().classList.remove('is-dragging');
            mark(null);
            dropped = true;
            setTimeout(() => { dropped = false; });
            const doc = app.getDoc();
            if (!target || !doc.canPlace(id, target.id, target.where)) return;
            app.pushHistory('Reorder layers');
            doc.placeLayer(id, target.id, target.where);
            app.render();
        }

        function key(event) {
            if (!event.target.matches('.editor-layer')) return;
            const shown = rows(), at = shown.findIndex(({ layer }) => layer.id === app.getDoc().activeLayerId);
            const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
            if (step && !event.ctrlKey && !event.altKey) {
                const next = shown[at + step];
                if (next) app.choose(next.layer);
                rowOf(app.getDoc().activeLayerId)?.focus();
            } else if (event.key === 'F2' || event.key === 'Enter') rename(app.getDoc().activeLayerId);
            else return;
            event.preventDefault();
            event.stopPropagation();
        }

        function attach() {
            list().addEventListener('pointerdown', start);
            root.addEventListener('pointermove', move);
            root.addEventListener('pointerup', end);
            root.addEventListener('pointercancel', () => { if (drag) { drag.target = null; end(); } });
            list().addEventListener('keydown', key);
        }

        return { attach, render, rename };
    }

    VE.LayersPanel = { createLayersPanel };
})(window);
