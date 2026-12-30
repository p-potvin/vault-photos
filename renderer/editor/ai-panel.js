'use strict';

/** The AI Vision panel: what the picture models on the PC can do, with their settings. */
(function (root) {
    const VE = root.VaultEditor = root.VaultEditor || {};
    const { Panel } = VE;
    const percent = value => `${Math.round(value * 100)}%`;

    function createAiPanel(app) {
        const { ai } = app;
        const settings = {
            words: '', object: '', background: 'birefnet-lite', fineEdges: true, blur: 6, hair: 0.5,
            portrait: { skin_smooth: 0.45, blemish_heal: 0.25, eye_brighten: 0.25, teeth_whiten: 0.25, lip_enhance: 0 },
            face: '', faceStrength: 0.8, fidelity: 0.7, upscaler: '', strength: 0.6,
        };
        let status = null;
        let editNote = null, editButton = null;
        const modelLists = [];      // { input, category }: filled once Vision has said what it has

        const amount = (host, text, target, key) => Panel.slider(host, text, {
            min: 0, max: 1, step: 0.01, value: target[key], format: percent, set: value => { target[key] = value; },
        });

        /** A button that starts a job; all of them are off while one runs. */
        function action(host, text, run) {
            const button = Panel.buttons(host, [[text, () => app.run(text, run), { accent: true }]]).firstChild;
            button.dataset.aiAction = text;
            return button;
        }

        function model(host, category, key, set) {
            const input = Panel.select(host, 'Model', { options: [['', 'Recommended']], value: '', set: value => { settings[key] = value; }, label: set });
            modelLists.push({ input, category });
        }

        /** Put the answer of a whole-picture operation on its own layer, only over the selection if there is one. */
        const toLayer = (op, label, inputs) => commit => ai.enhanceToLayer(app.getDoc(), app.pixels(), op, label, inputs(), { commit, area: app.area() });

        function build(host) {
            const row = document.createElement('div');
            row.className = 'pe-ai-status';
            const dot = document.createElement('span');
            dot.className = 'pe-ai-dot';
            const text = document.createElement('span');
            const check = document.createElement('button');
            check.type = 'button';
            check.className = 'pe-chip-btn';
            check.textContent = 'Check';
            check.addEventListener('click', refresh);
            const said = document.createElement('span');
            said.append(dot, text);
            row.append(said, check);
            status = { dot, text };

            const progress = document.createElement('div');
            progress.className = 'pe-ai-progress';
            progress.id = 'pe-ai-progress';
            progress.hidden = true;
            const bar = document.createElement('div');
            bar.className = 'pe-ai-progress__bar';
            progress.append(bar);
            root.electronAPI?.onAiProgress?.(({ pct, progress: part } = {}) => {
                const done = typeof pct === 'number' ? pct : typeof part === 'number' ? part * 100 : null;
                if (done !== null && !progress.hidden) bar.style.width = `${Math.round(Math.min(100, Math.max(0, done)))}%`;
            });
            host.append(row, progress);
            const cancel = Panel.buttons(host, [['Cancel', () => ai.cancelActiveJob()]]).firstChild;
            cancel.dataset.aiCancel = '';
            cancel.hidden = true;

            const words = Panel.fold(host, 'Describe a change', { open: true }).body;
            Panel.text(words, '', { label: 'What should change?', lines: 3, value: '', set: value => { settings.words = value.trim(); sync(); } })
                .placeholder = 'What should change?';
            editNote = Panel.note(words, '');
            editButton = action(words, 'Change it', commit => ai.editWithWords(app.getDoc(), app.pixels(), settings.words, { commit, area: app.area() }));

            const find = Panel.fold(host, 'Select and remove', { open: true }).body;
            const object = Panel.text(find, '', { label: 'Object prompt', value: '', set: value => { settings.object = value.trim(); } });
            object.placeholder = 'What to select, in words';
            const select = action(find, 'Select object', (_commit, check) => app.selectWords(settings.object, check));
            object.addEventListener('keydown', event => { if (event.key === 'Enter') select.click(); });
            action(find, 'Remove what is selected', app.removeSelected);

            const back = Panel.fold(host, 'Background', { open: true }).body;
            Panel.select(back, 'Model', {
                label: 'Background removal model', options: [['birefnet-lite', 'BiRefNet-Lite'], ['rmbg-2.0', 'RMBG-2.0']], value: settings.background,
                set: value => { settings.background = value; },
            }).id = 'pe-ai-bg-model';
            Panel.checkbox(back, 'Fine edges for hair and fur', { value: settings.fineEdges, set: value => { settings.fineEdges = value; } });
            action(back, 'Remove background', commit => ai.removeBackground(app.getDoc(), { model: settings.background, refineMatte: settings.fineEdges, commit }));
            Panel.slider(back, 'Blur', { label: 'Background blur', min: 1, max: 40, value: settings.blur, set: value => { settings.blur = value; } });
            action(back, 'Blur background', async commit => {
                await ai.estimateDepthForBokeh(app.getDoc(), app.pixels(), { blur: settings.blur, commit });
                app.adjusted();
            });
            Panel.note(back, 'The blur and what is sharp can be changed afterwards under Effects.');

            const hair = Panel.fold(host, 'Hair').body;
            amount(hair, 'Reach', settings, 'hair');
            action(hair, 'Fix flyaway hair', commit => ai.fixHair(app.getDoc(), app.pixels(), { strength: settings.hair, area: app.area(), commit }));

            const portrait = Panel.fold(host, 'Portrait').body;
            for (const [key, name] of [['skin_smooth', 'Smooth skin'], ['blemish_heal', 'Blemishes'], ['eye_brighten', 'Eyes'], ['teeth_whiten', 'Teeth'], ['lip_enhance', 'Lips']]) {
                amount(portrait, name, settings.portrait, key);
            }
            action(portrait, 'Retouch portrait', toLayer('portrait.retouch', 'Portrait retouch', () => settings.portrait));

            const faces = Panel.fold(host, 'Faces').body;
            model(faces, 'face_restore', 'face', 'Face model');
            amount(faces, 'Strength', settings, 'faceStrength');
            amount(faces, 'True to original', settings, 'fidelity');
            action(faces, 'Restore faces', toLayer('face.restore', 'Restore faces',
                () => ({ model: settings.face || 'CodeFormer', strength: settings.faceStrength, fidelity: settings.fidelity })));

            const size = Panel.fold(host, 'Upscale').body;
            model(size, 'upscale', 'upscaler', 'Upscale model');
            for (const times of [2, 4]) {
                action(size, `Upscale ${times}×`, async commit => {
                    await ai.upscaleDocument(app.getDoc(), app.pixels(), { scale: times, model: settings.upscaler, commit });
                    app.resized();
                });
            }
            Panel.note(size, 'The layers are merged.');

            const detail = Panel.fold(host, 'Detail and noise').body;
            amount(detail, 'Strength', settings, 'strength');
            action(detail, 'Enhance details', toLayer('enhance.detail', 'Enhance details', () => ({ strength: settings.strength })));
            action(detail, 'Remove noise', toLayer('enhance.denoise', 'Remove noise', () => ({ strength: settings.strength })));
            sync();
        }

        /** What depends on the selection and on the words. */
        function sync() {
            if (!editNote) return;
            const known = ai.models?.models?.categories;
            const canEdit = !known || (known.edit || []).some(one => one.available !== false);
            editNote.textContent = !canEdit ? 'The PC has no model for this yet.'
                : app.hasArea() ? 'Changes only what is selected.' : 'Changes the whole picture. Select a part first to change only that.';
            editButton.disabled = app.busy() || !canEdit || !settings.words;
        }

        async function refresh() {
            status.text.textContent = 'Checking vision service…';
            const online = !!(await ai.refreshStatus())?.vision;
            status.dot.classList.toggle('is-online', online);
            status.text.textContent = online ? 'Vision service online' : 'Vision service offline';
            const known = ai.models?.models?.categories || {};
            for (const { input, category } of modelLists) {
                const chosen = input.value;
                const names = (known[category] || []).filter(one => one.available !== false).map(one => one.id).sort();
                input.replaceChildren(new Option('Recommended', ''), ...names.map(name => new Option(name, name)));
                input.value = names.includes(chosen) ? chosen : '';
                input.closest('.pe-control-row').hidden = !names.length;
            }
            sync();
        }

        return { build, refresh, sync };
    }

    VE.AiPanel = { createAiPanel };
})(window);
