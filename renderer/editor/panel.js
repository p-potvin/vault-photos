'use strict';

/** The controls of the tool options panel. Each function adds one row to `host`. */
(function (root) {
    const VE = root.VaultEditor = root.VaultEditor || {};

    function row(host, text, control) {
        const label = document.createElement('label');
        label.className = 'pe-control-row';
        const span = document.createElement('span');
        span.textContent = text;
        if (text) label.append(span);
        else label.classList.add('pe-control-row--wide');
        label.append(control);
        host.append(label);
        return control;
    }

    function slider(host, text, { label = text, min = 0, max = 100, step = 1, value, unit = '', format = v => `${v}${unit}`, set, done = null }) {
        const input = document.createElement('input');
        Object.assign(input, { type: 'range', min: String(min), max: String(max), step: String(step), value: String(value) });
        input.setAttribute('aria-label', label);
        const output = document.createElement('output');
        const show = () => { output.textContent = format(Number(input.value)); };
        show();
        input.put = next => { input.value = String(next); show(); };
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

    /** A line of text, or with `lines` a box of that many. */
    function text(host, name, { label = name, value, lines = 0, set }) {
        const input = document.createElement(lines ? 'textarea' : 'input');
        if (lines) input.rows = lines; else input.type = 'text';
        input.value = value;
        input.setAttribute('aria-label', label);
        input.addEventListener('input', () => set(input.value));
        // The editor's shortcuts are not for someone who is typing
        input.addEventListener('keydown', event => { if (event.key !== 'Escape') event.stopPropagation(); else input.blur(); });
        const box = row(host, name, input);
        if (lines) box.closest('.pe-control-row').classList.add('pe-control-row--tall');
        return input;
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

    /** A section that opens and closes. Its content goes in `body`; `head` can hold another button. */
    function fold(host, title, { id = title, open = false, toggled = () => {} } = {}) {
        const section = document.createElement('section');
        section.className = 'pe-fold';
        section.dataset.section = id;
        const head = document.createElement('h3');
        head.className = 'pe-fold__head';
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'pe-fold__toggle';
        toggle.textContent = title;
        const body = document.createElement('div');
        body.className = 'pe-fold__body';
        const show = () => {
            toggle.setAttribute('aria-expanded', String(open));
            body.hidden = !open;
        };
        toggle.addEventListener('click', () => { open = !open; show(); toggled(); });
        show();
        head.append(toggle);
        section.append(head, body);
        host.append(section);
        return { body, head, toggle };
    }

    VE.Panel = { slider, number, color, text, checkbox, select, buttons, note, fold };
})(window);
