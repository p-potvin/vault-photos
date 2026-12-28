'use strict';

/**
 * The pen tool. Click for a corner, drag for a curve, click the first anchor to close the path. On a finished path a
 * click on the line adds an anchor and a click on an anchor removes it; Ctrl moves anchors, Alt turns a corner into a
 * curve and back. The paths live in the document (`doc.paths`), so undo and project files cover them.
 */
(function (root) {
    const VE = root.VaultEditor = root.VaultEditor || {};

    function createPen(app) {
        const { Paths, Modes, Panel } = VE;
        let drawing = -1;       // the open subpath being drawn
        let selected = null;    // { sub, index }: the anchor whose handles show
        let drag = null;
        let pointer = null;

        const path = () => app.getDoc()?.getActivePath() || null;
        const reach = () => Modes.REACH * app.px();

        /** Undo and other commands may have changed the path since the last event. */
        function check() {
            const current = path();
            if (!current?.subpaths[drawing] || current.subpaths[drawing].closed) drawing = -1;
            if (!current?.subpaths[selected?.sub]?.points[selected.index]) selected = null;
            return current;
        }

        function constrain(from, to) {
            const angle = Math.round(Math.atan2(to.y - from.y, to.x - from.x) / (Math.PI / 4)) * (Math.PI / 4);
            const length = (to.x - from.x) * Math.cos(angle) + (to.y - from.y) * Math.sin(angle);
            return { x: from.x + Math.cos(angle) * length, y: from.y + Math.sin(angle) * length };
        }

        const mirror = (p, x, y) => Object.assign(p, { outX: x, outY: y, inX: 2 * p.x - x, inY: 2 * p.y - y });

        function startDrag(kind, sub, index, point, extra = {}) {
            selected = { sub, index };
            drag = { kind, sub, index, from: point, before: { ...path().subpaths[sub].points[index] }, ...extra };
        }

        function down(event, at) {
            let current = check();
            const hit = current && Paths.hitTest(current, at.x, at.y, reach(), selected);
            pointer = at;

            if (hit && (hit.part === 'in' || hit.part === 'out')) {
                app.pushHistory('Edit path');
                current = path();
                const p = current.subpaths[hit.sub].points[hit.index];
                const smooth = !event.altKey && Math.abs((p.inX - p.x) * (p.outY - p.y) - (p.inY - p.y) * (p.outX - p.x)) < 1e-3 *
                    Math.hypot(p.inX - p.x, p.inY - p.y) * Math.hypot(p.outX - p.x, p.outY - p.y);
                startDrag(hit.part, hit.sub, hit.index, at, { smooth });
                return;
            }
            if (event.ctrlKey) {
                if (!hit) { drawing = -1; selected = null; app.renderOverlay(); return; }
                app.pushHistory('Edit path');
                startDrag(hit.part === 'anchor' ? 'anchor' : 'subpath', hit.sub, hit.index, at,
                    { points: path().subpaths[hit.sub].points.map(p => ({ ...p })) });
                return;
            }
            if (hit && hit.part === 'anchor') {
                const sub = current.subpaths[hit.sub];
                const last = sub.points.length - 1;
                if (event.altKey) {
                    app.pushHistory('Edit path');
                    Object.assign(path().subpaths[hit.sub].points[hit.index], Paths.corner(sub.points[hit.index].x, sub.points[hit.index].y));
                    startDrag('pull', hit.sub, hit.index, at);
                    app.renderOverlay();
                    return;
                }
                if (hit.sub === drawing) {
                    if (hit.index === last) { startDrag('none', hit.sub, hit.index, at); return; }
                    if (hit.index === 0 && last > 1) {
                        app.pushHistory('Close path');
                        path().subpaths[drawing].closed = true;
                        startDrag('close', drawing, 0, at);
                        drawing = -1;
                        app.pathsChanged();
                        return;
                    }
                }
                if (drawing < 0 && !sub.closed && (hit.index === 0 || hit.index === last)) {
                    // Go on with an open line from either end
                    if (hit.index === 0 && last > 0) {
                        sub.points.reverse();
                        for (const p of sub.points) [p.inX, p.inY, p.outX, p.outY] = [p.outX, p.outY, p.inX, p.inY];
                    }
                    drawing = hit.sub;
                    startDrag('none', hit.sub, last, at);
                    app.renderOverlay();
                    return;
                }
                removeAnchor(hit);
                return;
            }
            if (hit && drawing < 0) {
                app.pushHistory('Add anchor');
                const index = Paths.splitCurve(path().subpaths[hit.sub], hit.index, hit.t);
                startDrag('anchor', hit.sub, index, at);
                app.pathsChanged();
                return;
            }

            app.pushHistory('Pen');
            const target = path() || app.getDoc().addPath();
            if (drawing < 0) {
                target.subpaths.push({ closed: false, points: [] });
                drawing = target.subpaths.length - 1;
            }
            const { points } = target.subpaths[drawing];
            const place = event.shiftKey && points.length ? constrain(points.at(-1), at) : at;
            points.push(Paths.corner(place.x, place.y));
            startDrag('pull', drawing, points.length - 1, place);
            app.pathsChanged();
        }

        function move(event, at) {
            pointer = at;
            if (!drag) { if (drawing >= 0) app.renderOverlay(); return; }
            const sub = path().subpaths[drag.sub];
            const p = sub.points[drag.index];
            const { before } = drag;
            const to = event.shiftKey && drag.kind !== 'anchor' && drag.kind !== 'subpath' ? constrain(p, at) : at;
            const near = Math.hypot(at.x - drag.from.x, at.y - drag.from.y) < 3 * app.px();
            if (near && !drag.moved) return;
            drag.moved = true;
            if (drag.kind === 'pull' || drag.kind === 'close') mirror(p, to.x, to.y);
            else if (drag.kind === 'in' || drag.kind === 'out') {
                const other = drag.kind === 'in' ? 'out' : 'in';
                p[`${drag.kind}X`] = to.x;
                p[`${drag.kind}Y`] = to.y;
                const length = Math.hypot(before[`${other}X`] - p.x, before[`${other}Y`] - p.y);
                const reachNow = Math.hypot(to.x - p.x, to.y - p.y);
                if (drag.smooth && length && reachNow) {
                    p[`${other}X`] = p.x - ((to.x - p.x) / reachNow) * length;
                    p[`${other}Y`] = p.y - ((to.y - p.y) / reachNow) * length;
                }
            } else if (drag.kind === 'anchor' || drag.kind === 'subpath') {
                const dx = at.x - drag.from.x, dy = at.y - drag.from.y;
                const shift = from => ({
                    x: from.x + dx, y: from.y + dy, inX: from.inX + dx, inY: from.inY + dy, outX: from.outX + dx, outY: from.outY + dy,
                });
                if (drag.kind === 'anchor') Object.assign(p, shift(before));
                else sub.points.forEach((point, i) => Object.assign(point, shift(drag.points[i])));
            }
            app.renderOverlay();
        }

        function up() {
            drag = null;
            app.renderOverlay();
        }

        function removeAnchor({ sub, index }) {
            app.pushHistory('Delete anchor');
            const current = path();
            const { points } = current.subpaths[sub];
            points.splice(index, 1);
            if (!points.length || (current.subpaths[sub].closed && points.length < 2)) {
                current.subpaths.splice(sub, 1);
                drawing = -1;
            }
            selected = points.length && sub === drawing ? { sub, index: points.length - 1 } : null;
            app.pathsChanged();
        }

        function finish() {
            drawing = -1;
            selected = null;
            drag = null;
            app.renderOverlay();
        }

        const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
        let nudged = null;

        /** True when the pen used the key. */
        function key(event) {
            check();
            if (event.ctrlKey || event.altKey || event.metaKey) return false;
            if ((event.key === 'Enter' || event.key === 'Escape') && (drawing >= 0 || selected)) { finish(); return true; }
            if ((event.key === 'Backspace' || event.key === 'Delete') && path()) {
                if (selected) removeAnchor(selected);
                return true;
            }
            if (ARROWS[event.key] && selected) {
                if (nudged !== app.stepId()) app.pushHistory('Edit path');
                nudged = app.stepId();
                const step = event.shiftKey ? 10 : 1;
                const [dx, dy] = ARROWS[event.key].map(v => v * step);
                const p = path().subpaths[selected.sub].points[selected.index];
                Object.assign(p, { x: p.x + dx, y: p.y + dy, inX: p.inX + dx, inY: p.inY + dy, outX: p.outX + dx, outY: p.outY + dy });
                app.renderOverlay();
                return true;
            }
            return false;
        }

        function draw(context, px) {
            const current = check();
            if (!current) return;
            const line = new Path2D();
            Paths.trace(line, current);
            const last = drawing >= 0 && !drag && current.subpaths[drawing].points.at(-1);
            if (last && pointer) {
                line.moveTo(last.x, last.y);
                line.bezierCurveTo(last.outX, last.outY, pointer.x, pointer.y, pointer.x, pointer.y);
            }
            context.lineWidth = 3 * px;
            context.strokeStyle = 'rgba(255, 255, 255, 0.8)';
            context.stroke(line);
            context.lineWidth = 1.5 * px;
            context.strokeStyle = Modes.ACCENT;
            context.stroke(line);
            if (selected) {
                const p = current.subpaths[selected.sub].points[selected.index];
                for (const [x, y] of [[p.inX, p.inY], [p.outX, p.outY]]) {
                    if (x === p.x && y === p.y) continue;
                    context.beginPath();
                    context.moveTo(p.x, p.y);
                    context.lineTo(x, y);
                    context.lineWidth = px;
                    context.strokeStyle = Modes.ACCENT;
                    context.stroke();
                    Modes.drawHandle(context, x, y, px, { round: true });
                }
            }
            current.subpaths.forEach(({ points }, sub) => points.forEach((p, index) => {
                Modes.drawHandle(context, p.x, p.y, px, { filled: selected?.sub === sub && selected.index === index });
            }));
        }

        function panel(host) {
            const has = !!path()?.subpaths.length;
            const doc = app.getDoc();
            if (doc?.paths.length) {
                Panel.select(host, 'Path', {
                    options: doc.paths.map(p => [p.id, p.name]), value: doc.activePathId || '', set: id => { finish(); app.usePath(id); },
                });
            }
            const run = id => () => app.runCommand(id);
            Panel.buttons(host, [
                ['New path', () => { finish(); app.usePath(null); }, { disabled: !path() }],
                ['Make selection', run('path-to-selection'), { accent: true, disabled: !has, title: 'Ctrl+Enter' }],
                ['Stroke path…', run('stroke-path'), { disabled: !has }],
                ['Fill path', run('fill-path'), { disabled: !has }],
                ['Path from selection…', run('selection-to-path'), { disabled: !app.getSelection()?.hasSelection() }],
            ]);
        }

        return { down, move, up, key, draw, panel, finish };
    }

    VE.Pen = { createPen };
})(window);
