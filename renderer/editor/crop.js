'use strict';

/**
 * The crop tool: a box with handles over the photo, which can also be turned to set a horizon straight. Nothing
 * changes until it is applied. The box always lies inside the picture, so no empty corners come in.
 */
(function (root) {
    const VE = root.VaultEditor = root.VaultEditor || {};
    const RATIOS = [
        ['free', 'Free'], ['original', 'Original'], ['1', '1:1'], ['1.25', '5:4'], ['1.3333', '4:3'], ['1.5', '3:2'], ['1.7778', '16:9'],
        ['0.8', '4:5'], ['0.75', '3:4'], ['0.6667', '2:3'], ['0.5625', '9:16'],
    ];
    const REACH = 9;
    const CURSORS = { '-1,-1': 'nwse-resize', '1,1': 'nwse-resize', '1,-1': 'nesw-resize', '-1,1': 'nesw-resize', '0,-1': 'ns-resize', '0,1': 'ns-resize', '-1,0': 'ew-resize', '1,0': 'ew-resize' };

    function createCrop(app) {
        const { Panel, TransformAnnotate, Transform } = VE;
        let box = null;         // { x, y, width, height } in the picture
        let wanted = null;      // the box as it was drawn; the angle may leave room for less of it
        let angle = 0;          // degrees
        let ratio = 'free';
        let drag = null;
        let drawn = false;      // the box was drawn by hand, so other proportions start from it
        let size = null;        // where the panel shows the size

        const doc = () => app.getDoc();
        const whole = () => ({ x: 0, y: 0, width: doc().width, height: doc().height });
        const isWhole = b => !b.x && !b.y && b.width === doc().width && b.height === doc().height;
        const ratioValue = () => (ratio === 'free' ? null : ratio === 'original' ? doc().width / doc().height : Number(ratio));

        /** Whether a box lies inside the turned picture. */
        function fits({ x, y, width, height }) {
            const { width: w, height: h } = doc();
            const turn = (-angle * Math.PI) / 180, cos = Math.cos(turn), sin = Math.sin(turn), near = 1e-6 * (w + h);
            return [[x, y], [x + width, y], [x, y + height], [x + width, y + height]].every(([px, py]) => {
                const dx = px - w / 2, dy = py - h / 2;
                const qx = dx * cos - dy * sin + w / 2, qy = dx * sin + dy * cos + h / 2;
                return qx >= -near && qy >= -near && qx <= w + near && qy <= h + near;
            });
        }

        /** As far from `from` towards `to` as stays inside the picture. */
        function towards(from, to) {
            if (fits(to)) return to;
            const between = t => Object.fromEntries(Object.keys(to).map(key => [key, from[key] + (to[key] - from[key]) * t]));
            let low = 0, high = 1;
            for (let i = 0; i < 24; i++) {
                const middle = (low + high) / 2;
                if (fits(between(middle))) low = middle; else high = middle;
            }
            return between(low);
        }

        /** The largest part of `wanted` around its middle that the turned picture still covers. */
        function settle() {
            const { width: w, height: h } = doc();
            const cx = wanted.x + wanted.width / 2, cy = wanted.y + wanted.height / 2;
            const at = (x, y) => ({ x, y, width: 0, height: 0 });
            const middle = towards(at(w / 2, h / 2), at(cx, cy));
            box = towards(middle, { x: middle.x - wanted.width / 2, y: middle.y - wanted.height / 2, width: wanted.width, height: wanted.height });
            changed();
        }

        function changed() {
            if (size) size.textContent = `${Math.round(box.width)} × ${Math.round(box.height)}`;
            app.renderOverlay();
        }

        /** The largest box of the chosen proportions inside `b`, around its middle. */
        function shaped(b) {
            const r = ratioValue();
            if (!r) return b;
            const width = Math.min(b.width, b.height * r), height = width / r;
            return { x: b.x + (b.width - width) / 2, y: b.y + (b.height - height) / 2, width, height };
        }

        function reset() {
            angle = 0;
            drawn = false;
            wanted = shaped(whole());
            settle();
        }

        /** The box after pulling the side or corner `[hx, hy]` of `start` to a point. */
        function pulled(start, [hx, hy], point) {
            const r = ratioValue();
            const from = { x: hx < 0 ? start.x + start.width : start.x, y: hy < 0 ? start.y + start.height : start.y };
            let width = hx ? Math.max(1, (point.x - from.x) * hx) : start.width;
            let height = hy ? Math.max(1, (point.y - from.y) * hy) : start.height;
            if (r && hx && hy) { width = Math.max(width, height * r); height = width / r; }
            else if (r && hx) height = width / r;
            else if (r) width = height * r;
            return {
                x: hx > 0 ? from.x : hx < 0 ? from.x - width : start.x + (start.width - width) / 2,
                y: hy > 0 ? from.y : hy < 0 ? from.y - height : start.y + (start.height - height) / 2,
                width, height,
            };
        }

        function handleAt({ x, y }) {
            const reach = REACH * app.px();
            for (const [hx, hy] of Object.values(Transform.HANDLES)) {
                const px = box.x + (box.width * (hx + 1)) / 2, py = box.y + (box.height * (hy + 1)) / 2;
                if (Math.abs(x - px) <= reach && Math.abs(y - py) <= reach) return [hx, hy];
            }
            const inside = x > box.x && y > box.y && x < box.x + box.width && y < box.y + box.height;
            // Nothing is cropped yet: a drag draws the box
            return inside && !isWhole(box) ? 'move' : 'new';
        }

        function apply() {
            const picked = Object.fromEntries(Object.entries(box).map(([key, value]) => [key, Math.round(value)]));
            if (!angle && isWhole(picked)) { app.leave(); return; }
            if (picked.width < 1 || picked.height < 1) return;
            app.pushHistory('Crop');
            if (angle) app.turn((angle * Math.PI) / 180);
            app.crop(Math.max(0, picked.x), Math.max(0, picked.y), picked.width, picked.height);
            start();
        }

        function start() {
            drag = null;
            if (doc()) reset();
        }

        return {
            start, apply,
            down(_event, point) {
                const handle = handleAt(point);
                drag = { handle, from: point, start: box };
            },
            move(_event, point) {
                if (!drag) return;
                const { handle, from, start: first } = drag;
                drawn = true;
                if (handle === 'move') {
                    const moved = { ...first, x: first.x + point.x - from.x, y: first.y + point.y - from.y };
                    // Along each side on its own, so the box slides along an edge instead of sticking to it
                    const across = towards(first, { ...first, x: moved.x });
                    wanted = box = towards(across, { ...across, y: moved.y });
                } else if (handle === 'new') {
                    if (Math.hypot(point.x - from.x, point.y - from.y) * (1 / app.px()) < 4 && !drag.drawing) return;
                    drag.drawing = true;
                    const { width: w, height: h } = doc();
                    const inside = { x: Math.min(w, Math.max(0, from.x)), y: Math.min(h, Math.max(0, from.y)), width: 0, height: 0 };
                    if (!fits(inside)) return;
                    wanted = box = towards(inside, pulled(inside, [point.x < from.x ? -1 : 1, point.y < from.y ? -1 : 1], point));
                } else wanted = box = towards(first, pulled(first, handle, point));
                changed();
            },
            up() { drag = null; },
            hover(point) {
                const handle = handleAt(point);
                return handle === 'move' ? 'move' : handle === 'new' ? 'crosshair' : CURSORS[String(handle)];
            },
            key(event) {
                if (event.key === 'Enter') { apply(); return true; }
                return false;
            },
            /** Esc: put the box back first, then leave the tool. */
            cancel() {
                if (!angle && isWhole(box)) return false;
                ratio = 'free';
                reset();
                app.showPanel();
                return true;
            },
            draw(context, px) {
                if (!box) return;
                const { width, height } = doc();
                if (angle) {
                    context.save();
                    context.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--ui-canvas') || '#d9d9dc';
                    context.fillRect(-px, -px, width + 2 * px, height + 2 * px);
                    context.translate(width / 2, height / 2);
                    context.rotate((angle * Math.PI) / 180);
                    context.drawImage(app.canvas(), -width / 2, -height / 2);
                    context.restore();
                }
                TransformAnnotate.drawCropOverlay(context, width, height, box, angle && drag === null ? 'grid' : 'thirds', 1 / px, (angle * Math.PI) / 180);
            },
            panel(host) {
                Panel.select(host, 'Proportions', {
                    options: RATIOS, value: ratio,
                    set: value => { ratio = value; wanted = shaped(drawn ? wanted : whole()); settle(); },
                });
                const slider = Panel.slider(host, 'Straighten', {
                    min: -45, max: 45, step: 0.1, value: angle, format: v => `${v}°`, set: value => { angle = value; settle(); },
                });
                slider.closest('.pe-control-row').firstChild.addEventListener('dblclick', () => { slider.put(0); angle = 0; settle(); });
                size = Panel.note(host, '');
                size.setAttribute('data-no-i18n', '');
                Panel.buttons(host, [['Apply Crop', apply, { accent: true }], ['Cancel', () => app.leave()]]);
                Panel.buttons(host, [
                    ['Rotate left', () => app.rotate(false)], ['Rotate right', () => app.rotate(true)],
                    ['Flip horizontal', () => app.flip(true)], ['Flip vertical', () => app.flip(false)],
                    ['Image size…', app.imageSize], ['Canvas size…', app.canvasSize],
                ]);
                if (box) changed();
            },
        };
    }

    VE.Crop = { createCrop };
})(window);
