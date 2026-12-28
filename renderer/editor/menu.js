'use strict';

/** Drop-down menus of the editor's top bar, and the same menu at the pointer. */
(function (root) {
    const VE = root.VaultEditor = root.VaultEditor || {};
    let open = null;

    function closeMenu(returnFocus = false) {
        if (!open) return;
        const { popup, button } = open;
        open = null;
        popup.remove();
        button?.setAttribute('aria-expanded', 'false');
        if (returnFocus) button?.focus();
    }

    function openMenu(items, { x, y, label, button = null, container }) {
        closeMenu();
        const popup = document.createElement('div');
        popup.className = 'pe-menu';
        popup.setAttribute('role', 'menu');
        popup.setAttribute('aria-label', label);
        for (const item of items) {
            if (item === '-') {
                const line = document.createElement('div');
                line.className = 'pe-menu__sep';
                line.setAttribute('role', 'separator');
                popup.append(line);
                continue;
            }
            const row = document.createElement('button');
            row.type = 'button';
            row.className = 'pe-menu__item';
            row.tabIndex = -1;
            row.dataset.command = item.id;
            row.setAttribute('role', item.checked === undefined ? 'menuitem' : 'menuitemcheckbox');
            if (item.checked !== undefined) row.setAttribute('aria-checked', String(item.checked));
            if (!item.enabled) row.setAttribute('aria-disabled', 'true');
            const name = document.createElement('span');
            name.textContent = item.label;
            row.append(name);
            if (item.shortcut) {
                const key = document.createElement('kbd');
                key.textContent = item.shortcut;
                row.append(key);
            }
            row.addEventListener('click', () => {
                if (!item.enabled) return;
                closeMenu(true);
                item.run();
            });
            popup.append(row);
        }
        popup.addEventListener('keydown', event => {
            const rows = [...popup.querySelectorAll('.pe-menu__item')];
            const at = rows.indexOf(document.activeElement);
            const go = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1 }[event.key];
            if (go !== undefined) rows[(go + rows.length) % rows.length].focus();
            else if (event.key === 'Escape') closeMenu(true);
            else if (event.key === 'Tab') closeMenu(true);
            else return;
            event.preventDefault();
            event.stopPropagation();
        });
        container.append(popup);
        const box = popup.getBoundingClientRect();
        popup.style.left = `${Math.max(4, Math.min(x, root.innerWidth - box.width - 4))}px`;
        popup.style.top = `${Math.max(4, Math.min(y, root.innerHeight - box.height - 4))}px`;
        button?.setAttribute('aria-expanded', 'true');
        open = { popup, button };
        popup.querySelector('.pe-menu__item')?.focus();
    }

    /** Make `button` open the menu `getItems()` returns. */
    function attachMenu(button, label, getItems, container) {
        button.setAttribute('aria-haspopup', 'menu');
        button.setAttribute('aria-expanded', 'false');
        button.addEventListener('click', () => {
            if (open?.button === button) { closeMenu(true); return; }
            const box = button.getBoundingClientRect();
            openMenu(getItems(), { x: box.left, y: box.bottom + 2, label, button, container });
        });
    }

    document.addEventListener('pointerdown', event => {
        if (open && !open.popup.contains(event.target) && !open.button?.contains(event.target)) closeMenu();
    }, true);
    root.addEventListener('blur', () => closeMenu());

    VE.Menu = { openMenu, closeMenu, attachMenu, isOpen: () => !!open };
})(window);
