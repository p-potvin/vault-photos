'use strict';

/**
 * The Adjust and Effects panels. A section lists the settings it shows; they are written straight into the parameters
 * `app.params()` returns: those of the active adjustment layer, or of the whole picture.
 */
(function (root) {
    const VE = root.VaultEditor = root.VaultEditor || {};
    const { HSL_BAND_NAMES, HSL_BAND_CENTERS } = VE.ShadersTonalColor;

    /** Settings that are `null` until used, and what they start from. */
    const PARTS = {
        colorBalance: { shadows: [0, 0, 0], midtones: [0, 0, 0], highlights: [0, 0, 0] },
        channelMixer: { r: [1, 0, 0], g: [0, 1, 0], b: [0, 0, 1] },
        splitToning: { shadowHue: 220, shadowSat: 0, midHue: 0, midSat: 0, highlightHue: 45, highlightSat: 0, balance: 0 },
        bwMixer: { enabled: false, r: 0.3, y: 0.59, g: 0.4, c: 0.5, b: 0.2, m: 0.3 },
        duotone: { dark: '#1a1033', light: '#f6d365', amount: 1 },
        frame: { width: 0, color: '#ffffff', watermark: '' },
        hslBands: Object.fromEntries(HSL_BAND_NAMES.map(name => [name, { h: 0, s: 0, l: 0 }])),
    };
    const copy = value => (value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value);
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

    /** `path` is a setting, or a value inside one: 'exposure', 'levels.inBlack', 'colorBalance.shadows.0'. */
    function read(params, path) {
        const [key, ...rest] = path.split('.');
        return rest.reduce((value, name) => value?.[name], params[key] ?? PARTS[key]);
    }

    function write(params, path, value) {
        const [key, ...rest] = path.split('.');
        if (!rest.length) { params[key] = value; return; }
        const whole = { ...copy(PARTS[key]), ...copy(params[key]) };
        const last = rest.pop();
        rest.reduce((part, name) => part[name], whole)[last] = value;
        params[key] = PARTS[key] && same(whole, PARTS[key]) ? null : whole;
    }

    const signed = value => (value > 0 ? `+${value}` : String(value));
    const percent = neutral => value => signed(Math.round((value - neutral) * 100));
    const whole = value => String(Math.round(value * 10) / 10);

    /** A slider: path, name, range, and where it does nothing. `raw` shows the number itself instead of a percentage. */
    const knob = (path, text, min, max, { neutral = 0, step = 0.01, raw = false } = {}) => ({ path, text, min, max, neutral, step, raw });
    const count = (path, text, min, max, options = {}) => knob(path, text, min, max, { step: 1, raw: true, ...options });

    const LIGHT = [
        knob('exposure', 'Exposure', -2, 2, { step: 0.05 }), knob('brightness', 'Brightness', 0.5, 1.5, { neutral: 1 }),
        knob('contrast', 'Contrast', 0.5, 1.5, { neutral: 1 }), knob('highlights', 'Highlights', -1, 1), knob('shadows', 'Shadows', -1, 1),
        knob('whites', 'Whites', -1, 1), knob('blacks', 'Blacks', -1, 1), knob('gamma', 'Gamma', 0.3, 2.5, { neutral: 1 }),
        knob('luminosity', 'Luminosity', -1, 1), knob('hdrLook', 'HDR look', 0, 1), knob('sdrRolloff', 'Highlight rolloff', 0, 1),
    ];
    const COLOR = [
        knob('warmth', 'Warmth', -1, 1), knob('tint', 'Tint', -1, 1), knob('saturate', 'Saturation', 0, 2, { neutral: 1 }),
        knob('vibrance', 'Vibrance', -1, 1), count('hue', 'Hue', -180, 180), knob('sepia', 'Sepia', 0, 1),
        knob('grayscale', 'Grayscale', 0, 1), knob('invert', 'Invert', 0, 1),
    ];
    const DETAIL = [
        knob('sharpen', 'Sharpen', 0, 3), knob('lumaSharpen', 'Luma sharpen', 0, 3), knob('clarity', 'Clarity', -1, 1),
        knob('texture', 'Structure', -1, 1), knob('dehaze', 'Dehaze', -1, 1), count('highPass', 'High pass', 0, 10, { step: 0.5 }),
        knob('denoiseLuma', 'Noise', 0, 1), knob('denoiseColor', 'Color noise', 0, 1),
    ];
    const BLURS = ['gaussian', 'box', 'motion', 'radial', 'surface', 'tilt-shift', 'bokeh'];

    function createAdjust(app) {
        const { Panel, Presets, Histogram, Layers } = VE;
        const controls = [];    // { sync(params) }: brings a control up to date
        const sections = [];
        let gesture = null;     // the control that already has its undo step

        /** Change a setting: one undo step for as long as the same control is being dragged. */
        function edit(control, label, change, { last = false } = {}) {
            if (!app.ready()) return;
            if (last || gesture !== control) app.pushHistory(label);
            gesture = last ? null : control;
            change(app.params());
            app.render({ sliding: !last });
            sync();
        }

        function settle() {
            gesture = null;
            app.settled();
        }

        function addSlider(host, spec, { label = spec.text } = {}) {
            const { path, text, min, max, step, neutral, raw } = spec;
            const input = Panel.slider(host, text, {
                label, min, max, step, value: neutral, format: raw ? whole : percent(neutral),
                set: value => edit(input, label, params => write(params, path, value)),
                done: settle,
            });
            const row = input.closest('.pe-control-row');
            row.firstChild.addEventListener('dblclick', () => {
                edit(null, label, params => write(params, path, neutral), { last: true });
            });
            input.dataset.path = path;
            controls.push({ sync: params => input.put(read(params, path) ?? neutral) });
            return input;
        }

        function addChoice(host, path, text, options, after = null) {
            const input = Panel.select(host, text, {
                options, value: options[0][0],
                set: value => edit(input, text, params => { write(params, path, value); after?.(params, value); }, { last: true }),
            });
            controls.push({ sync: params => { input.value = read(params, path) ?? options[0][0]; } });
            return input;
        }

        function addColor(host, path, text) {
            const input = Panel.color(host, text, { value: '#ffffff', set: value => edit(input, text, params => write(params, path, value)) });
            input.addEventListener('change', settle);
            controls.push({ sync: params => { input.value = read(params, path); } });
            return input;
        }

        /** A row of buttons of which one is chosen; `show(value)` shows what belongs to it. */
        function addTabs(host, label, options, chosen, show) {
            const row = document.createElement('div');
            row.className = 'pe-tabs';
            row.setAttribute('role', 'group');
            row.setAttribute('aria-label', label);
            for (const [value, text, color] of options) {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = color ? 'pe-tab pe-tab--color' : 'pe-tab';
                if (color) { button.style.setProperty('--tab-color', color); button.title = text; button.setAttribute('aria-label', text); }
                else button.textContent = text;
                button.setAttribute('aria-pressed', String(value === chosen));
                button.addEventListener('click', () => {
                    for (const other of row.children) other.setAttribute('aria-pressed', String(other === button));
                    show(value);
                    sync();
                });
                row.append(button);
            }
            host.append(row);
        }

        /** The same sliders for several parts of a setting, picked with tabs. */
        function addPagedSliders(host, label, parts, names, specOf) {
            const pages = parts.map(([part]) => {
                const page = document.createElement('div');
                page.className = 'pe-page';
                page.hidden = part !== parts[0][0];
                page.dataset.part = part;
                return page;
            });
            addTabs(host, label, parts, parts[0][0], part => { for (const page of pages) page.hidden = page.dataset.part !== part; });
            parts.forEach(([part, partName], i) => names.forEach((name, n) => {
                addSlider(pages[i], specOf(part, name, n), { label: `${partName}: ${specOf(part, name, n).text}` });
            }));
            host.append(...pages);
        }

        // ── Sections ────────────────────────────────────────────────────────
        const OPEN = ['looks', 'light', 'color', 'blur', 'style'];

        function addSection(host, { id, title, keys, build }) {
            const { body, head, toggle } = Panel.fold(host, title, { id, open: OPEN.includes(id), toggled: () => { app.shown(); sync(); } });
            const reset = document.createElement('button');
            reset.type = 'button';
            reset.className = 'pe-fold__reset';
            reset.textContent = 'Reset';
            reset.hidden = true;
            reset.addEventListener('click', () => {
                edit(null, `Reset ${title}`, params => {
                    const neutral = Layers.defaultAdjustmentParams();
                    for (const key of keys) params[key] = neutral[key];
                }, { last: true });
                toggle.focus();
            });
            head.append(reset);
            build(body);
            sections.push({ keys, reset });
        }

        const sliders = list => host => { for (const spec of list) addSlider(host, spec); };
        const keysOf = list => list.map(spec => spec.path);

        // ── Looks ───────────────────────────────────────────────────────────
        let looks = null;       // { key, buttons }: the samples are drawn again when the picture changed

        function buildLooks(host) {
            Panel.buttons(host, [['Auto Enhance', autoEnhance, { accent: true }], ['Load LUT', loadLut], ['Remove LUT', removeLut]]);
            const without = host.lastChild.lastChild;
            const grid = document.createElement('div');
            grid.className = 'pe-looks';
            grid.setAttribute('role', 'group');
            grid.setAttribute('aria-label', 'Looks');
            const buttons = Presets.EXPRESS_PRESETS.map(preset => {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'pe-look';
                button.dataset.preset = preset.id;
                const sample = document.createElement('canvas');
                sample.width = sample.height = 1;
                const name = document.createElement('span');
                name.textContent = preset.name;
                button.append(sample, name);
                button.addEventListener('click', () => edit(null, `Look: ${preset.name}`, params => { params.preset = preset.id; }, { last: true }));
                grid.append(button);
                return button;
            });
            looks = { key: null, buttons };
            host.append(grid);
            const strength = addSlider(host, knob('presetIntensity', 'Strength', 0, 1, { neutral: 1 }), { label: 'Look strength' });
            const lut = addSlider(host, knob('lutIntensity', 'LUT strength', 0, 1, { neutral: 1 }));
            strength.id = 'pe-preset-intensity';
            lut.id = 'pe-lut-strength';
            controls.push({
                sync: params => {
                    for (const button of buttons) button.setAttribute('aria-pressed', String((params.preset || 'none') === button.dataset.preset));
                    strength.disabled = (params.preset || 'none') === 'none';
                    lut.disabled = !params.lut;
                    without.hidden = !params.lut;
                    if (grid.offsetParent) drawLooks();
                },
            });
        }

        const SAMPLE = 72;
        function drawLooks() {
            const key = app.contentKey();
            if (looks.key === key) return;
            looks.key = key;
            const small = app.thumbnail(SAMPLE);
            for (const button of looks.buttons) {
                const canvas = button.querySelector('canvas');
                canvas.width = small.width;
                canvas.height = small.height;
                const pixels = VE.WebGLEngine.applyAdjustmentsCpu(small.data, small.width, small.height,
                    { ...Layers.defaultAdjustmentParams(), preset: button.dataset.preset });
                canvas.getContext('2d').putImageData(new ImageData(pixels, small.width, small.height), 0, 0);
            }
        }

        function autoEnhance() {
            const { data, width, height } = app.thumbnail(512);
            edit(null, 'Auto Enhance', params => Object.assign(params, Presets.analyzeAutoEnhance(data, width, height)), { last: true });
        }

        async function loadLut() {
            const text = await app.askForLut();
            if (!text) return;
            const lut = Presets.loadCubeLutText(text);
            edit(null, 'Load LUT', params => { params.lut = lut; params.lutIntensity = 1; }, { last: true });
        }

        const removeLut = () => edit(null, 'Remove LUT', params => { params.lut = null; params.lutIntensity = 1; }, { last: true });

        // ── Curves ──────────────────────────────────────────────────────────
        let curve = null;       // { canvas, channel, held }

        function buildCurves(host) {
            curve = { channel: 'rgb', held: -1 };
            addTabs(host, 'Curves channel', [['rgb', 'RGB'], ['r', 'Red'], ['g', 'Green'], ['b', 'Blue']], 'rgb', channel => {
                curve.channel = channel;
                app.shown();
            });
            const canvas = curve.canvas = document.createElement('canvas');
            Object.assign(canvas, { id: 'pe-curves-canvas', className: 'pe-curves-box', width: 212, height: 160 });
            canvas.setAttribute('role', 'img');
            canvas.setAttribute('aria-label', 'Curves');
            host.append(canvas);
            Panel.note(host, 'Click to add a point, double-click to remove it.');
            const at = event => {
                const box = canvas.getBoundingClientRect();
                const inside = value => Math.min(1, Math.max(0, value));
                return { x: inside((event.clientX - box.left) / box.width), y: inside(1 - (event.clientY - box.top) / box.height) };
            };
            const points = params => Histogram.normalizeCurvePoints(params.curves?.[curve.channel]);
            const set = (params, list) => {
                params.curves = { ...params.curves, [curve.channel]: list };
                const straight = Object.values(params.curves).every(each => !each || same(Histogram.normalizeCurvePoints(each), Histogram.defaultCurvePoints()));
                if (straight) params.curves = null;
            };
            const near = (list, x) => list.findIndex(p => Math.abs(p.x - x) < 0.04);
            canvas.addEventListener('pointerdown', event => {
                if (!app.ready()) return;
                canvas.setPointerCapture(event.pointerId);
                const { x, y } = at(event);
                const list = points(app.params());
                curve.held = near(list, x);
                const next = Histogram.addOrUpdateCurvePoint(list, x, y, curve.held);
                if (curve.held < 0) curve.held = near(next, x);
                edit(canvas, 'Curves', params => set(params, next));
            });
            canvas.addEventListener('pointermove', event => {
                if (curve.held < 0) return;
                const { x, y } = at(event);
                edit(canvas, 'Curves', params => set(params, Histogram.addOrUpdateCurvePoint(points(params), x, y, curve.held)));
            });
            const drop = () => { if (curve.held >= 0) { curve.held = -1; settle(); } };
            canvas.addEventListener('pointerup', drop);
            canvas.addEventListener('pointercancel', drop);
            canvas.addEventListener('dblclick', event => {
                const list = points(app.params());
                const index = near(list, at(event).x);
                if (index > 0 && index < list.length - 1) {
                    edit(null, 'Curves', params => set(params, Histogram.removeCurvePoint(list, index)), { last: true });
                }
            });
        }

        /** Draw the curve over the histogram of the picture. */
        function drawCurve(histogram) {
            if (!curve?.canvas.offsetParent) return;
            const points = app.params().curves?.[curve.channel] || Histogram.defaultCurvePoints();
            Histogram.renderCurveEditorToCanvas(curve.canvas, points, histogram, curve.channel);
        }

        // ── The other sections ──────────────────────────────────────────────
        function buildLevels(host) {
            addPagedSliders(host, 'Levels channel', [['', 'RGB'], ['r', 'Red'], ['g', 'Green'], ['b', 'Blue']], ['InBlack', 'InWhite'], (channel, name) => (
                knob(`levels.${channel ? channel + name : name === 'InBlack' ? 'inBlack' : 'inWhite'}`, name === 'InBlack' ? 'Black point' : 'White point', 0, 1, { neutral: name === 'InBlack' ? 0 : 1 })));
            addSlider(host, knob('levels.inGamma', 'Midtones', 0.2, 3, { neutral: 1 }));
            addSlider(host, knob('levels.outBlack', 'Darkest output', 0, 1));
            addSlider(host, knob('levels.outWhite', 'Lightest output', 0, 1, { neutral: 1 }));
        }

        function buildMix(host) {
            const bands = HSL_BAND_NAMES.map((name, i) => [name, name[0].toUpperCase() + name.slice(1), `hsl(${HSL_BAND_CENTERS[i]} 80% 55%)`]);
            addPagedSliders(host, 'Colors', bands, ['h', 's', 'l'], (band, key) => (key === 'h'
                ? count(`hslBands.${band}.h`, 'Hue', -60, 60) : knob(`hslBands.${band}.${key}`, key === 's' ? 'Saturation' : 'Lightness', -1, 1)));
        }

        const TONES = [['shadows', 'Shadows'], ['midtones', 'Midtones'], ['highlights', 'Highlights']];
        const buildBalance = host => addPagedSliders(host, 'Tones', TONES, ['Cyan / red', 'Magenta / green', 'Yellow / blue'],
            (tone, name, i) => knob(`colorBalance.${tone}.${i}`, name, -1, 1));

        function buildSplit(host) {
            addPagedSliders(host, 'Toned part', [['shadow', 'Shadows'], ['mid', 'Midtones'], ['highlight', 'Highlights']], ['Hue', 'Sat'], (tone, name) => (
                name === 'Hue' ? count(`splitToning.${tone}Hue`, 'Hue', 0, 360, { neutral: PARTS.splitToning[`${tone}Hue`] }) : knob(`splitToning.${tone}Sat`, 'Amount', 0, 1)));
            addSlider(host, knob('splitToning.balance', 'Balance', -1, 1));
        }

        /** A checkbox that turns a part on, and what it shows while it is on. */
        function addSwitch(host, text, isOn, set, build) {
            const box = Panel.checkbox(host, text, { value: false, set: on => edit(null, text, params => set(params, on), { last: true }) });
            const page = document.createElement('div');
            page.className = 'pe-page';
            build(page);
            host.append(page);
            controls.push({ sync: params => { box.checked = isOn(params); page.hidden = !box.checked; } });
        }

        const buildDuotone = host => addSwitch(host, 'Duotone', p => !!p.duotone, (p, on) => { p.duotone = on ? copy(PARTS.duotone) : null; }, page => {
            // Not through `write`: it would turn the duotone off again while it still has its first colors
            const input = (key, text) => {
                const color = Panel.color(page, text, { value: '#ffffff', set: value => edit(color, text, params => { params.duotone = { ...params.duotone, [key]: value }; }) });
                color.addEventListener('change', settle);
                controls.push({ sync: params => { color.value = read(params, `duotone.${key}`); } });
            };
            input('dark', 'Dark tone');
            input('light', 'Light tone');
            const amount = Panel.slider(page, 'Amount', {
                label: 'Duotone amount', min: 0, max: 1, step: 0.01, value: 1, format: value => String(Math.round(value * 100)),
                set: value => edit(amount, 'Duotone', params => { params.duotone = { ...params.duotone, amount: value }; }), done: settle,
            });
            controls.push({ sync: params => amount.put(read(params, 'duotone.amount')) });
        });

        const buildMixer = host => addPagedSliders(host, 'Output channel', [['r', 'Red'], ['g', 'Green'], ['b', 'Blue']], ['From red', 'From green', 'From blue'],
            (out, name, i) => knob(`channelMixer.${out}.${i}`, name, -2, 2, { neutral: PARTS.channelMixer[out][i] }));

        const buildMono = host => addSwitch(host, 'Black & white', p => !!p.bwMixer?.enabled, (p, on) => { p.bwMixer = on ? { ...PARTS.bwMixer, enabled: true } : null; }, page => {
            for (const [key, text] of [['r', 'Red'], ['y', 'Yellow'], ['g', 'Green'], ['c', 'Cyan'], ['b', 'Blue'], ['m', 'Magenta']]) {
                addSlider(page, knob(`bwMixer.${key}`, text, -1, 2, { neutral: PARTS.bwMixer[key] }), { label: `Black & white: ${text}` });
            }
        });

        function buildBlur(host) {
            const title = name => name[0].toUpperCase() + name.slice(1).replace('-', ' ');
            addChoice(host, 'blurMode', 'Blur mode', BLURS.map(name => [name, title(name)]), params => { if (!params.blur) params.blur = 8; });
            addSlider(host, count('blur', 'Blur', 0, 50, { step: 0.5 })).id = 'pe-blur';
            const angle = addSlider(host, count('blurAngle', 'Angle', 0, 360));
            const focus = addSlider(host, knob('blurFocus', 'Focus height', 0, 1, { neutral: 0.5 }));
            const only = (input, modes) => controls.push({ sync: params => { input.closest('.pe-control-row').hidden = !modes.includes(params.blurMode); } });
            only(angle, ['motion', 'tilt-shift']);
            only(focus, ['radial', 'tilt-shift', 'bokeh']);
        }

        function buildWarp(host) {
            sliders([
                knob('lensDistortion', 'Lens distortion', -1, 1), knob('swirl', 'Swirl', -3.14, 3.14), knob('pinch', 'Pinch / bulge', -1, 1),
                count('waveAmp', 'Wave', 0, 50), count('waveFreq', 'Waves', 1, 20, { neutral: 4 }),
            ])(host);
            addChoice(host, 'polarCoords', 'Polar', [['none', 'None'], ['rect-to-polar', 'To polar'], ['polar-to-rect', 'From polar']]);
        }

        function buildStyle(host) {
            sliders([
                knob('vignette', 'Vignette', -1, 1), knob('grain', 'Film grain', 0, 1), count('chromaticAberration', 'Color fringe', -10, 10, { step: 0.5 }),
                count('pixelate', 'Pixelate', 0, 64), count('halftone', 'Halftone', 0, 24), count('oilPaint', 'Oil paint', 0, 6), knob('emboss', 'Emboss', 0, 1),
                knob('glitch', 'Glitch', 0, 1), count('posterize', 'Posterize', 0, 32), count('threshold', 'Threshold', 0, 254),
            ])(host);
            addChoice(host, 'edgeDetect', 'Edge detect', [['none', 'None'], ['sobel', 'Sobel'], ['canny', 'Canny']]);
        }

        function buildFrame(host) {
            const width = addSlider(host, count('frame.width', 'Width', 0, 100), { label: 'Frame width' });
            controls.push({ sync: () => { width.max = String(Math.max(20, Math.round(app.shortSide() / 5))); } });
            addColor(host, 'frame.color', 'Frame color');
        }

        const ADJUST = [
            { id: 'looks', title: 'Looks', keys: ['preset', 'presetIntensity', 'lut', 'lutIntensity'], build: buildLooks },
            { id: 'light', title: 'Light', keys: [...keysOf(LIGHT), 'hdrToneMap'], build: host => {
                sliders(LIGHT)(host);
                addChoice(host, 'hdrToneMap', 'Tone map', [['none', 'None'], ['reinhard', 'Reinhard'], ['aces', 'ACES'], ['filmic', 'Filmic']]);
            } },
            { id: 'color', title: 'Color', keys: keysOf(COLOR), build: sliders(COLOR) },
            { id: 'curves', title: 'Curves', keys: ['curves'], build: buildCurves },
            { id: 'levels', title: 'Levels', keys: ['levels'], build: buildLevels },
            { id: 'mix', title: 'Color mix', keys: ['hslBands'], build: buildMix },
            { id: 'balance', title: 'Color balance', keys: ['colorBalance'], build: buildBalance },
            { id: 'split', title: 'Split toning', keys: ['splitToning', 'duotone'], build: host => { buildSplit(host); buildDuotone(host); } },
            { id: 'mixer', title: 'Channel mixer', keys: ['channelMixer'], build: buildMixer },
            { id: 'mono', title: 'Black & white', keys: ['bwMixer'], build: buildMono },
            { id: 'detail', title: 'Detail', keys: keysOf(DETAIL), build: sliders(DETAIL) },
        ];
        const EFFECTS = [
            { id: 'blur', title: 'Blur', keys: ['blur', 'blurMode', 'blurAngle', 'blurFocus', 'depthMap'], build: buildBlur },
            { id: 'warp', title: 'Warp', keys: ['lensDistortion', 'swirl', 'pinch', 'waveAmp', 'waveFreq', 'polarCoords'], build: buildWarp },
            { id: 'style', title: 'Style', keys: ['vignette', 'grain', 'chromaticAberration', 'pixelate', 'halftone', 'oilPaint', 'emboss', 'glitch', 'posterize', 'threshold', 'edgeDetect'], build: buildStyle },
            { id: 'frame', title: 'Frame', keys: ['frame'], build: buildFrame },
        ];

        /** What the settings apply to, and what can be done with all of them. */
        function buildTarget(host) {
            const box = document.createElement('div');
            box.className = 'pe-target';
            const where = document.createElement('span');
            box.append(where);
            const [toLayer, reset] = Panel.buttons(box, [['Make it a layer', app.toLayer, { title: 'Keep these settings on a layer of their own' }], ['Reset all', () => edit(null, 'Reset adjustments', params => {
                Object.assign(params, Layers.defaultAdjustmentParams());
            }, { last: true })]]).children;
            host.append(box);
            controls.push({
                sync: params => {
                    const name = app.targetName();
                    const neutral = Layers.isNeutralAdjustments(params);
                    where.textContent = name || 'Whole picture';
                    where.toggleAttribute('data-no-i18n', !!name);
                    toLayer.hidden = !!name || neutral;
                    reset.hidden = neutral;
                },
            });
        }

        function build(adjustHost, effectsHost) {
            buildTarget(adjustHost);
            const histogram = document.createElement('canvas');
            Object.assign(histogram, { id: 'pe-histogram', className: 'pe-hist-box', width: 212, height: 64 });
            histogram.setAttribute('role', 'img');
            histogram.setAttribute('aria-label', 'Histogram');
            adjustHost.append(histogram);
            for (const section of ADJUST) addSection(adjustHost, section);
            buildTarget(effectsHost);
            for (const section of EFFECTS) addSection(effectsHost, section);
            for (const { path } of [...LIGHT, ...COLOR, ...DETAIL]) {
                const input = [...adjustHost.querySelectorAll('input')].find(each => each.dataset.path === path);
                if (input) input.id = `pe-${path.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`;
            }
        }

        /** Show the settings as they are now: after undo, another layer, another photo. */
        function sync() {
            const params = app.params();
            for (const control of controls) control.sync(params);
            const neutral = Layers.defaultAdjustmentParams();
            for (const { keys, reset } of sections) reset.hidden = keys.every(key => same(params[key] ?? null, neutral[key] ?? null));
        }

        return { build, sync, drawCurve, needsHistogram: () => !!curve?.canvas.offsetParent };
    }

    VE.Adjust = { createAdjust, read, write };
})(window);
