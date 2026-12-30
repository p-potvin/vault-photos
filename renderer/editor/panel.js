'use strict';

/** The controls of the tool options panel. Each function adds one row to `host`. */
(function (root) {
    const VE = root.VaultEditor = root.VaultEditor || {};

    function row(host, text, control) {
        const label = document.createElement('label');
        label.className = 'pe-control-row';
        const span = document.createElement('span');
        span.textContent = text;
        label.append(span, control);
        host.append(label);
        return control;
    }

    function slider(host, text, { label = text, min = 0, max = 100, step = 1, value, unit = '', set, done = null }) {
        const input = document.createElement('input');
        Object.assign(input, { type: 'range', min: String(min), max: String(max), step: String(step), value: String(value) });
        input.setAttribute('aria-label', label);
        const output = document.createElement('output');
        const show = () => { output.textContent = `${input.value}${unit}`; };
        show();
        input.addEventListener('input', () => { show(); set(Number(input.value)); });
        if (done) input.addEventListener('change', done);
        row(host, text, input).after(output);
        return input;
    }

    function number(host, text, { label = text, min, max, step = 1, value, set }) {
        const input = document.createElement('input');
        Object.assign(input, { type: 'number', min: String(min), max: String(max), step: String(step), value: String(value) });
        input.setAttribute('aria-label', label);
        input.addEventListener('change', () => { if (input.value !== '' && input.validity.valid) set(Number(input.value)); });
        return row(host, text, input);
    }

    function color(host, text, { label = text, value, set }) {
        const input = document.createElement('input');
        Object.assign(input, { type: 'color', value });
        input.setAttribute('aria-label', label);
        input.addEventListener('input', () => set(input.value));
        return row(host, text, input);
    }

    function checkbox(host, text, { value, set }) {
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = value;
        input.addEventListener('change', () => set(input.checked));
        return row(host, text, input);
    }

    /** A list; with `text` it gets a visible name, else only `label`. `options` are `[value, text]`. */
    function select(host, text, { label = text, options, value, set }) {
        const input = document.createElement('select');
        for (const [key, name] of options) input.add(new Option(name, key));
        input.value = value;
        input.setAttribute('aria-label', label);
        input.addEventListener('change', () => set(input.value));
        if (text) row(host, text, input);
        else host.append(input);
        return input;
    }

    /** Buttons side by side, each `[text, run, { accent, disabled, title }]`. */
    function buttons(host, list) {
        const group = document.createElement('div');
        group.className = 'pe-chip-row';
        for (const [text, run, { accent = false, disabled = false, title = '' } = {}] of list) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = accent ? 'pe-chip-btn pe-btn-accent' : 'pe-chip-btn';
            button.textContent = text;
            button.disabled = disabled;
            if (title) button.title = title;
            button.addEventListener('click', run);
            group.append(button);
        }
        host.append(group);
        return group;
    }

    function note(host, text) {
        const p = document.createElement('p');
        p.className = 'pe-note';
        p.textContent = text;
        host.append(p);
        return p;
    }

    VE.Panel = { slider, number, color, checkbox, select, buttons, note };
})(window);
