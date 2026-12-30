/* Our own tooltips in place of the system's. Markup keeps its `title`: the text is taken off an element (and off the
   ones around it) only while the pointer or the keyboard is on it, so the system never draws one, and translations and
   screen readers keep reading the attribute. The tip is a popover, so it also shows over open dialogs. */
(function () {
    const FIRST_MS = 450;           // before the first tip; moving on to a neighbour shows its tip at once
    const KEEP_MS = 400;
    const GAP = 8;
    const KEYS = /^(.+?) \(((?:Ctrl|Shift|Alt|Space|Esc|Enter|Del|Home|End|Left arrow|Right arrow|F\d+|[A-Z0-9\\[\]+,.-])(?:\s?\+\s?\S+)*)\)$/;

    let tip = null, owner = null, timer = null, hiddenAt = 0;
    const taken = new Map();        // element -> its title, while it is off

    const watcher = new MutationObserver(records => {
        for (const { target } of records) {
            const title = target.getAttribute('title');
            if (!title || !taken.has(target)) continue;
            taken.set(target, title);           // the app changed it while it was off (Hide panels -> Show panels)
            target.removeAttribute('title');
            if (target === owner && tip.matches(':popover-open')) show();
        }
    });
    function take(element) {
        for (let node = element; node; node = node.parentElement) {
            const title = node.getAttribute('title');
            if (!title) continue;
            taken.set(node, title);
            node.removeAttribute('title');
            watcher.observe(node, { attributeFilter: ['title'] });
        }
    }
    function giveBack() {
        watcher.disconnect();
        for (const [node, title] of taken) if (!node.hasAttribute('title')) node.setAttribute('title', title);
        taken.clear();
    }
    function hide() {
        clearTimeout(timer);
        if (tip?.matches(':popover-open')) { tip.hidePopover(); hiddenAt = performance.now(); }
    }
    function leave() { hide(); giveBack(); owner = null; }

    function show() {
        const text = taken.get(owner);
        if (!text || !owner.isConnected) return;
        if (!tip) {
            tip = document.createElement('div');
            tip.className = 'vp-tip';
            tip.setAttribute('popover', 'manual');
            tip.setAttribute('aria-hidden', 'true');        // the element's own label already says it
        }
        const keys = KEYS.exec(text);
        tip.replaceChildren(keys ? keys[1] : text);
        if (keys) {
            const key = document.createElement('kbd');
            key.textContent = keys[2];
            tip.append(key);
        }
        if (!tip.isConnected) document.body.append(tip);
        if (!tip.matches(':popover-open')) tip.showPopover();
        const at = owner.getBoundingClientRect(), size = tip.getBoundingClientRect();
        const wide = document.documentElement.clientWidth, high = document.documentElement.clientHeight;
        const middle = at.top + (at.height - size.height) / 2;
        let left, top;
        if (owner.closest('.app-rail, .editor-rail, .iv-rail')) [left, top] = [at.right + GAP, middle];      // beside a rail
        else {
            left = at.left + (at.width - size.width) / 2;
            top = at.bottom + GAP + size.height > high ? at.top - GAP - size.height : at.bottom + GAP;
        }
        tip.style.left = `${Math.max(4, Math.min(left, wide - size.width - 4))}px`;
        tip.style.top = `${Math.max(4, Math.min(top, high - size.height - 4))}px`;
    }
    function enter(target, wait) {
        const next = target.closest?.('[title]') || (owner?.contains(target) ? owner : null);
        if (next === owner) return;
        leave();
        if (!next) return;
        owner = next;
        take(next);
        timer = setTimeout(show, performance.now() - hiddenAt < KEEP_MS ? 0 : wait);
    }

    document.addEventListener('pointerover', event => { if (event.pointerType !== 'touch') enter(event.target, FIRST_MS); }, true);
    document.documentElement.addEventListener('pointerleave', leave);
    document.addEventListener('focusin', event => { if (event.target.matches(':focus-visible')) enter(event.target, FIRST_MS); });
    document.addEventListener('focusout', leave);
    document.addEventListener('pointerdown', hide, true);
    document.addEventListener('wheel', hide, { capture: true, passive: true });
    document.addEventListener('keydown', hide, true);
    window.addEventListener('blur', leave);
})();
