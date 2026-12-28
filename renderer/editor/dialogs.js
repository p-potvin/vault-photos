'use strict';

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        const ColorEngine = require('./color-engine');
        const Document = require('./document');
        module.exports = factory(ColorEngine, Document);
    } else {
        root.VaultEditor = root.VaultEditor || {};
        root.VaultEditor.Dialogs = factory(root.VaultEditor.ColorEngine, root.VaultEditor.Document);
    }
})(typeof window !== 'undefined' ? window : globalThis, function (ColorEngine, Document) {
    const { COLOR_SPACES } = ColorEngine;
    const { NEW_CANVAS_PRESETS, ANCHORS_9 } = Document;

    function openModalSheet(titleText, buildBodyFn) {
        return new Promise(resolve => {
            const dlg = document.createElement('dialog');
            dlg.className = 'pl-dialog pe-modal-dialog';
            const titleId = `pe-dlg-${Math.random().toString(36).slice(2, 8)}`;
            dlg.setAttribute('aria-labelledby', titleId);

            const form = document.createElement('form');
            form.method = 'dialog';
            form.className = 'pe-dialog-form';

            const h3 = document.createElement('h3');
            h3.id = titleId;
            h3.className = 'pe-dialog-title';
            h3.textContent = titleText;
            form.appendChild(h3);

            const body = document.createElement('div');
            body.className = 'pe-dialog-body';
            form.appendChild(body);

            let collectResult = () => null;
            collectResult = buildBodyFn(body, dlg) || (() => null);

            const actions = document.createElement('div');
            actions.className = 'vp-confirm__actions pe-dialog-actions';

            const cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.textContent = 'Cancel';
            cancelBtn.addEventListener('click', () => dlg.close('cancel'));

            const okBtn = document.createElement('button');
            okBtn.type = 'submit';
            okBtn.className = 'pe-btn-accent';
            okBtn.textContent = 'Confirm';

            actions.append(cancelBtn, okBtn);
            form.appendChild(actions);
            dlg.appendChild(form);
            document.body.appendChild(dlg);

            let submittedValue = null;
            form.addEventListener('submit', ev => {
                ev.preventDefault();
                submittedValue = collectResult();
                dlg.close('ok');
            });

            dlg.addEventListener('close', () => {
                const ok = dlg.returnValue === 'ok';
                dlg.remove();
                resolve(ok ? submittedValue : null);
            });

            dlg.showModal();
        });
    }

    function makeField(labelText, controlEl) {
        const label = document.createElement('label');
        label.className = 'pe-dialog-field';
        const span = document.createElement('span');
        span.textContent = labelText;
        label.append(span, controlEl);
        return label;
    }

    /**
     * A short form: `fields` are `{ key, label, type, value, min, max, step }`; resolves to `{ [key]: value }`,
     * or null when cancelled.
     */
    function showFieldsDialog(title, fields) {
        return openModalSheet(title, body => {
            const inputs = fields.map(field => {
                const input = document.createElement(field.type === 'select' ? 'select' : 'input');
                if (field.type === 'select') for (const [value, text] of field.options) input.add(new Option(text, value));
                else input.type = field.type;
                for (const name of ['min', 'max', 'step']) if (field[name] !== undefined) input[name] = String(field[name]);
                input.value = String(field.value);
                input.required = true;
                body.appendChild(makeField(field.label, input));
                return input;
            });
            inputs[0].autofocus = true;
            inputs[0].select?.();
            return () => Object.fromEntries(fields.map((field, i) => [
                field.key, field.type === 'number' ? Number(inputs[i].value) : inputs[i].value,
            ]));
        });
    }

    /**
     * 1. New Blank / Preset Canvas Dialog
     */
    function showNewCanvasDialog() {
        return openModalSheet('New canvas', body => {
            const presetSel = document.createElement('select');
            const customOpt = new Option('Custom', 'custom');
            presetSel.add(customOpt);
            for (const p of NEW_CANVAS_PRESETS) {
                presetSel.add(new Option(`${p.name} (${p.width}×${p.height})`, p.id));
            }
            presetSel.value = 'hd-1080p';

            const nameIn = document.createElement('input');
            nameIn.type = 'text';
            nameIn.value = 'Untitled';

            const widthIn = document.createElement('input');
            widthIn.type = 'number';
            widthIn.min = '1';
            widthIn.max = '16384';
            widthIn.value = '1920';

            const heightIn = document.createElement('input');
            heightIn.type = 'number';
            heightIn.min = '1';
            heightIn.max = '16384';
            heightIn.value = '1080';

            const dpiIn = document.createElement('input');
            dpiIn.type = 'number';
            dpiIn.min = '36';
            dpiIn.max = '1200';
            dpiIn.value = '72';

            const csSel = document.createElement('select');
            for (const cs of Object.values(COLOR_SPACES)) {
                csSel.add(new Option(cs.name, cs.id));
            }

            const bgSel = document.createElement('select');
            bgSel.add(new Option('White', 'white'));
            bgSel.add(new Option('Black', 'black'));
            bgSel.add(new Option('Transparent', 'transparent'));

            presetSel.addEventListener('change', () => {
                const p = NEW_CANVAS_PRESETS.find(item => item.id === presetSel.value);
                if (!p) return;
                widthIn.value = String(p.width);
                heightIn.value = String(p.height);
                dpiIn.value = String(p.dpi);
                csSel.value = p.colorSpace;
            });

            body.append(
                makeField('Preset', presetSel),
                makeField('Document name', nameIn),
                makeField('Width (px)', widthIn),
                makeField('Height (px)', heightIn),
                makeField('Resolution (DPI)', dpiIn),
                makeField('Color profile', csSel),
                makeField('Background', bgSel)
            );

            return () => ({
                name: nameIn.value.trim() || 'Untitled',
                width: Math.max(1, Math.min(16384, parseInt(widthIn.value, 10) || 1920)),
                height: Math.max(1, Math.min(16384, parseInt(heightIn.value, 10) || 1080)),
                dpi: Math.max(1, parseInt(dpiIn.value, 10) || 72),
                colorSpace: csSel.value,
                background: bgSel.value,
            });
        });
    }

    /**
     * 2. Resize Image Dialog (Lanczos-3, Bicubic, Bilinear, Nearest)
     */
    function showResizeImageDialog(doc) {
        const aspect = doc.width / Math.max(1, doc.height);
        return openModalSheet('Resize image', body => {
            const widthIn = document.createElement('input');
            widthIn.type = 'number';
            widthIn.min = '1';
            widthIn.max = '16384';
            widthIn.value = String(doc.width);

            const heightIn = document.createElement('input');
            heightIn.type = 'number';
            heightIn.min = '1';
            heightIn.max = '16384';
            heightIn.value = String(doc.height);

            const lockChk = document.createElement('input');
            lockChk.type = 'checkbox';
            lockChk.checked = true;

            const methodSel = document.createElement('select');
            methodSel.add(new Option('Lanczos-3 (detail)', 'lanczos'));
            methodSel.add(new Option('Bicubic (smooth)', 'bicubic'));
            methodSel.add(new Option('Bilinear', 'bilinear'));
            methodSel.add(new Option('Nearest neighbor (hard edges)', 'nearest'));

            widthIn.addEventListener('input', () => {
                if (lockChk.checked) {
                    const w = Math.max(1, parseInt(widthIn.value, 10) || 1);
                    heightIn.value = String(Math.max(1, Math.round(w / aspect)));
                }
            });
            heightIn.addEventListener('input', () => {
                if (lockChk.checked) {
                    const h = Math.max(1, parseInt(heightIn.value, 10) || 1);
                    widthIn.value = String(Math.max(1, Math.round(h * aspect)));
                }
            });

            body.append(
                makeField('Width (px)', widthIn),
                makeField('Height (px)', heightIn),
                makeField('Keep aspect ratio', lockChk),
                makeField('Resample', methodSel)
            );

            return () => ({
                width: Math.max(1, Math.min(16384, parseInt(widthIn.value, 10) || doc.width)),
                height: Math.max(1, Math.min(16384, parseInt(heightIn.value, 10) || doc.height)),
                method: methodSel.value,
            });
        });
    }

    /**
     * 3. Resize Canvas Dialog (9-Anchor Direction Grid)
     */
    function showResizeCanvasDialog(doc) {
        return openModalSheet('Resize canvas', body => {
            const widthIn = document.createElement('input');
            widthIn.type = 'number';
            widthIn.min = '1';
            widthIn.max = '16384';
            widthIn.value = String(doc.width);

            const heightIn = document.createElement('input');
            heightIn.type = 'number';
            heightIn.min = '1';
            heightIn.max = '16384';
            heightIn.value = String(doc.height);

            let selectedAnchor = 'c';
            const anchorGrid = document.createElement('div');
            anchorGrid.className = 'pe-anchor-grid';
            anchorGrid.setAttribute('role', 'radiogroup');
            anchorGrid.setAttribute('aria-label', 'Anchor position');

            const anchorLabels = {
                nw: 'Top left', n: 'Top center', ne: 'Top right',
                w: 'Middle left', c: 'Center', e: 'Middle right',
                sw: 'Bottom left', s: 'Bottom center', se: 'Bottom right',
            };
            for (const a of ANCHORS_9) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'pe-anchor-btn' + (a === 'c' ? ' is-active' : '');
                btn.setAttribute('role', 'radio');
                btn.setAttribute('aria-checked', String(a === 'c'));
                btn.setAttribute('aria-label', anchorLabels[a]);
                btn.textContent = a === 'c' ? '●' : '·';
                btn.addEventListener('click', () => {
                    selectedAnchor = a;
                    anchorGrid.querySelectorAll('.pe-anchor-btn').forEach(b => {
                        const on = b === btn;
                        b.classList.toggle('is-active', on);
                        b.setAttribute('aria-checked', String(on));
                    });
                });
                anchorGrid.appendChild(btn);
            }

            const fillSel = document.createElement('select');
            fillSel.add(new Option('Transparent', 'transparent'));
            fillSel.add(new Option('White', 'white'));
            fillSel.add(new Option('Black', 'black'));
            fillSel.value = doc.background || 'transparent';

            body.append(
                makeField('Width (px)', widthIn),
                makeField('Height (px)', heightIn),
                makeField('Anchor', anchorGrid),
                makeField('Canvas fill', fillSel)
            );

            return () => ({
                width: Math.max(1, Math.min(16384, parseInt(widthIn.value, 10) || doc.width)),
                height: Math.max(1, Math.min(16384, parseInt(heightIn.value, 10) || doc.height)),
                anchor: selectedAnchor,
                fill: fillSel.value,
            });
        });
    }

    /**
     * 4. Color Profile & Soft-Proof Gamut Dialog
     */
    function showColorProfileDialog(doc) {
        return openModalSheet('Color profile', body => {
            const actionSel = document.createElement('select');
            actionSel.add(new Option('Convert to profile (preserve appearance)', 'convert'));
            actionSel.add(new Option('Assign profile (keep numbers)', 'assign'));

            const targetSel = document.createElement('select');
            const proofSel = document.createElement('select');
            for (const cs of Object.values(COLOR_SPACES)) {
                targetSel.add(new Option(cs.name, cs.id));
                proofSel.add(new Option(cs.name, cs.id));
            }
            targetSel.value = doc.colorSpace || 'srgb';
            proofSel.value = doc.softProofSpace || 'srgb';

            const gamutChk = document.createElement('input');
            gamutChk.type = 'checkbox';
            gamutChk.checked = !!doc.gamutWarning;

            body.append(
                makeField('Operation', actionSel),
                makeField('Color space', targetSel),
                makeField('Soft-proof target', proofSel),
                makeField('Gamut warning overlay', gamutChk)
            );

            return () => ({
                operation: actionSel.value,
                colorSpace: targetSel.value,
                softProofSpace: proofSel.value,
                gamutWarning: gamutChk.checked,
            });
        });
    }

    /**
     * 5. Export As Dialog (Flattened Rasters + Layered PSD / ORA / VPDOC)
     */
    function showExportDialog(doc) {
        return openModalSheet('Export image or project', body => {
            const fmtSel = document.createElement('select');
            const exportFormats = [
                { id: 'png', label: 'PNG — Lossless image (.png)' },
                { id: 'jpg', label: 'JPEG — Photo (.jpg)' },
                { id: 'webp', label: 'WebP — Modern web (.webp)' },
                { id: 'avif', label: 'AVIF — Next-gen HDR/8-bit (.avif)' },
                { id: 'tiff', label: 'TIFF — Archival (.tiff)' },
                { id: 'bmp', label: 'BMP — Bitmap (.bmp)' },
                { id: 'psd', label: 'PSD — Adobe Photoshop layered (.psd)' },
                { id: 'ora', label: 'ORA — OpenRaster layered (.ora)' },
                { id: 'vpdoc', label: 'VPDOC — Vault Photos project (.vpdoc)' },
            ];
            for (const f of exportFormats) {
                fmtSel.add(new Option(f.label, f.id));
            }

            const qualityIn = document.createElement('input');
            qualityIn.type = 'range';
            qualityIn.min = '10';
            qualityIn.max = '100';
            qualityIn.value = '92';

            const bitDepthSel = document.createElement('select');
            bitDepthSel.add(new Option('8-bit / channel', '8'));
            bitDepthSel.add(new Option('16-bit / channel (PNG/TIFF/PSD)', '16'));

            const iccChk = document.createElement('input');
            iccChk.type = 'checkbox';
            iccChk.checked = true;

            body.append(
                makeField('Format', fmtSel),
                makeField('Quality', qualityIn),
                makeField('Bit depth', bitDepthSel),
                makeField('Embed ICC color profile', iccChk)
            );

            return () => ({
                format: fmtSel.value,
                quality: parseInt(qualityIn.value, 10) || 92,
                bitDepth: parseInt(bitDepthSel.value, 10) || 8,
                embedIcc: iccChk.checked,
            });
        });
    }

    return {
        showFieldsDialog,
        showNewCanvasDialog,
        showResizeImageDialog,
        showResizeCanvasDialog,
        showColorProfileDialog,
        showExportDialog,
    };
});
