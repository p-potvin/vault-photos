'use strict';

/**
 * Vector paths. A path is `{ id, name, subpaths: [{ closed, points }] }`; a point is an anchor with a handle on each
 * side, `{ x, y, inX, inY, outX, outY }` in document pixels. A handle on its anchor makes a corner.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else {
        root.VaultEditor = root.VaultEditor || {};
        root.VaultEditor.Paths = factory();
    }
})(typeof window !== 'undefined' ? window : globalThis, function () {
    let nextId = 1;
    const newPathId = () => `path-${Date.now().toString(36)}-${nextId++}`;

    const corner = (x, y) => ({ x, y, inX: x, inY: y, outX: x, outY: y });
    const createPath = (name, subpaths = []) => ({ id: newPathId(), name, subpaths });
    const clonePath = path => ({
        ...path, subpaths: path.subpaths.map(sub => ({ closed: sub.closed, points: sub.points.map(p => ({ ...p })) })),
    });

    /** Move every anchor and handle of a path through `fn(x, y) -> [x, y]`. */
    function mapPath(path, fn) {
        for (const { points } of path.subpaths) {
            for (const p of points) {
                [p.x, p.y] = fn(p.x, p.y);
                [p.inX, p.inY] = fn(p.inX, p.inY);
                [p.outX, p.outY] = fn(p.outX, p.outY);
            }
        }
        return path;
    }

    /** The curves of a subpath, each as `[x0, y0, x1, y1, x2, y2, x3, y3]`. */
    function curvesOf({ points, closed }) {
        const curves = [];
        for (let i = 0; i + 1 < points.length + (closed && points.length > 1 ? 1 : 0); i++) {
            const a = points[i], b = points[(i + 1) % points.length];
            curves.push([a.x, a.y, a.outX, a.outY, b.inX, b.inY, b.x, b.y]);
        }
        return curves;
    }

    function pointAt([x0, y0, x1, y1, x2, y2, x3, y3], t) {
        const s = 1 - t, a = s * s * s, b = 3 * s * s * t, c = 3 * s * t * t, d = t * t * t;
        return [a * x0 + b * x1 + c * x2 + d * x3, a * y0 + b * y1 + c * y2 + d * y3];
    }

    /** A subpath as straight pieces no longer than a couple of pixels where it bends. */
    function flatten(sub) {
        const out = sub.points.length ? [[sub.points[0].x, sub.points[0].y]] : [];
        for (const c of curvesOf(sub)) {
            const straight = c[0] === c[2] && c[1] === c[3] && c[4] === c[6] && c[5] === c[7];
            const length = Math.hypot(c[2] - c[0], c[3] - c[1]) + Math.hypot(c[4] - c[2], c[5] - c[3]) + Math.hypot(c[6] - c[4], c[7] - c[5]);
            const steps = straight ? 1 : Math.min(400, Math.max(4, Math.ceil(length / 2)));
            for (let i = 1; i <= steps; i++) out.push(pointAt(c, i / steps));
        }
        return out;
    }

    const ROWS = 4; // scan lines per pixel row; across a row the coverage is exact

    /** Fill polygons (`[[x, y], ...]` each, even-odd) into an 8-bit mask with soft edges. */
    function fillPolygons(polygons, w, h) {
        const mask = new Uint8Array(w * h);
        const edges = [];
        let top = h, bottom = 0;
        for (const polygon of polygons) {
            polygon.forEach(([x0, y0], i) => {
                const [x1, y1] = polygon[(i + 1) % polygon.length];
                if (y0 === y1) return;
                edges.push(y0 < y1 ? [y0, y1, x0, (x1 - x0) / (y1 - y0)] : [y1, y0, x1, (x1 - x0) / (y1 - y0)]);
                top = Math.min(top, y0, y1);
                bottom = Math.max(bottom, y0, y1);
            });
        }
        edges.sort((a, b) => a[0] - b[0]);
        const row = new Float32Array(w + 1);
        let next = 0, live = [];
        for (let y = Math.max(0, Math.floor(top)); y < Math.min(h, Math.ceil(bottom)); y++) {
            row.fill(0);
            while (next < edges.length && edges[next][0] < y + 1) live.push(edges[next++]);
            live = live.filter(edge => edge[1] > y);
            for (let k = 0; k < ROWS; k++) {
                const sy = y + (k + 0.5) / ROWS;
                const xs = live.filter(e => e[0] <= sy && e[1] > sy).map(e => e[2] + (sy - e[0]) * e[3]).sort((a, b) => a - b);
                for (let i = 0; i + 1 < xs.length; i += 2) {
                    const a = Math.max(0, xs[i]), b = Math.min(w, xs[i + 1]);
                    if (b <= a) continue;
                    const ia = Math.floor(a), ib = Math.floor(b);
                    if (ia === ib) row[ia] += b - a;
                    else {
                        row[ia] += ia + 1 - a;
                        for (let x = ia + 1; x < ib; x++) row[x] += 1;
                        row[ib] += b - ib;
                    }
                }
            }
            for (let x = 0; x < w; x++) if (row[x]) mask[y * w + x] = Math.min(255, Math.round((row[x] / ROWS) * 255));
        }
        return mask;
    }

    /** The area a path encloses; open subpaths are closed with a straight line. */
    const fillMask = (path, w, h) => fillPolygons(path.subpaths.filter(s => s.points.length > 1).map(flatten), w, h);

    /** A line of `width` pixels along a path, with round ends and joins. */
    function strokeMask(path, w, h, width) {
        const mask = new Uint8Array(w * h);
        const r = width / 2, reach = r + 1;
        for (const sub of path.subpaths) {
            const line = flatten(sub);
            for (let i = 0; i + 1 < line.length || (i === 0 && line.length === 1); i++) {
                const [ax, ay] = line[i], [bx, by] = line[i + 1] || line[i];
                const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
                const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - reach)), x1 = Math.min(w - 1, Math.ceil(Math.max(ax, bx) + reach));
                const y0 = Math.max(0, Math.floor(Math.min(ay, by) - reach)), y1 = Math.min(h - 1, Math.ceil(Math.max(ay, by) + reach));
                for (let y = y0; y <= y1; y++) {
                    for (let x = x0; x <= x1; x++) {
                        const px = x + 0.5 - ax, py = y + 0.5 - ay;
                        const t = len2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / len2)) : 0;
                        const value = Math.round(Math.max(0, Math.min(1, r + 0.5 - Math.hypot(px - t * dx, py - t * dy))) * 255);
                        if (value > mask[y * w + x]) mask[y * w + x] = value;
                    }
                }
            }
        }
        return mask;
    }

    /** What is under the pointer: `{ sub, index, part: 'anchor' | 'in' | 'out' }`, `{ sub, index, part: 'curve', t }` or null. */
    function hitTest(path, x, y, radius, selected = null) {
        const near = (px, py) => Math.hypot(px - x, py - y) <= radius;
        if (selected) {
            const p = path.subpaths[selected.sub]?.points[selected.index];
            if (p) {
                for (const part of ['out', 'in']) {
                    const px = p[`${part}X`], py = p[`${part}Y`];
                    if ((px !== p.x || py !== p.y) && near(px, py)) return { ...selected, part };
                }
            }
        }
        for (let sub = path.subpaths.length - 1; sub >= 0; sub--) {
            const index = path.subpaths[sub].points.findIndex(p => near(p.x, p.y));
            if (index >= 0) return { sub, index, part: 'anchor' };
        }
        let best = null, distance = radius;
        path.subpaths.forEach((subpath, sub) => curvesOf(subpath).forEach((c, index) => {
            const steps = Math.min(200, Math.max(16, Math.ceil(Math.hypot(c[6] - c[0], c[7] - c[1]) / 4)));
            for (let i = 1; i < steps; i++) {
                const [px, py] = pointAt(c, i / steps);
                const d = Math.hypot(px - x, py - y);
                if (d <= distance) { distance = d; best = { sub, index, part: 'curve', t: i / steps }; }
            }
        }));
        return best;
    }

    /** Add an anchor on a curve without changing its shape; returns the new anchor's index. */
    function splitCurve(sub, index, t) {
        const a = sub.points[index], b = sub.points[(index + 1) % sub.points.length];
        const mix = (p, q) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
        const p01 = mix([a.x, a.y], [a.outX, a.outY]), p12 = mix([a.outX, a.outY], [b.inX, b.inY]), p23 = mix([b.inX, b.inY], [b.x, b.y]);
        const p012 = mix(p01, p12), p123 = mix(p12, p23), p = mix(p012, p123);
        const straight = a.outX === a.x && a.outY === a.y && b.inX === b.x && b.inY === b.y;
        const added = straight ? corner(p[0], p[1])
            : { x: p[0], y: p[1], inX: p012[0], inY: p012[1], outX: p123[0], outY: p123[1] };
        if (!straight) {
            [a.outX, a.outY] = p01;
            [b.inX, b.inY] = p23;
        }
        sub.points.splice(index + 1, 0, added);
        return index + 1;
    }

    // ── From a selection to a path ──────────────────────────────────────────
    /** Join the edges of a selection's outline (`[x0, y0, x1, y1, ...]`) into closed loops of corner points. */
    function traceLoops(segments) {
        const at = new Map();
        const key = (x, y) => x * 65536 + y;
        for (let i = 0; i < segments.length; i += 4) {
            for (const end of [0, 2]) {
                const k = key(segments[i + end], segments[i + end + 1]);
                if (at.has(k)) at.get(k).push(i);
                else at.set(k, [i]);
            }
        }
        const used = new Set();
        const loops = [];
        for (let first = 0; first < segments.length; first += 4) {
            if (used.has(first)) continue;
            const loop = [];
            let seg = first, x = segments[first], y = segments[first + 1];
            while (seg !== undefined) {
                used.add(seg);
                loop.push([x, y]);
                const atStart = segments[seg] === x && segments[seg + 1] === y;
                x = segments[seg + (atStart ? 2 : 0)];
                y = segments[seg + (atStart ? 3 : 1)];
                seg = at.get(key(x, y)).find(s => !used.has(s));
            }
            loops.push(loop);
        }
        return loops;
    }

    const sub2 = (a, b) => [a[0] - b[0], a[1] - b[1]];
    const unit = v => { const l = Math.hypot(v[0], v[1]) || 1; return [v[0] / l, v[1] / l]; };
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1];

    /** Fit Bézier curves to a run of points within `tolerance` pixels (Schneider, Graphics Gems I). */
    function fitCurve(points, startTangent, endTangent, tolerance, out) {
        const last = points.length - 1;
        const p0 = points[0], p3 = points[last];
        const third = Math.hypot(p3[0] - p0[0], p3[1] - p0[1]) / 3;
        const curve = (a, b) => [...p0, p0[0] + startTangent[0] * a, p0[1] + startTangent[1] * a,
            p3[0] + endTangent[0] * b, p3[1] + endTangent[1] * b, ...p3];
        if (last === 1) { out.push(curve(third, third)); return; }

        const u = [0];
        for (let i = 1; i <= last; i++) u.push(u[i - 1] + Math.hypot(...sub2(points[i], points[i - 1])));
        const total = u[last] || 1;
        for (let i = 1; i <= last; i++) u[i] /= total;

        let best = null, worst = 0, split = last >> 1;
        for (let pass = 0; pass < 4; pass++) {
            let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
            for (let i = 0; i <= last; i++) {
                const t = u[i], s = 1 - t, b0 = s * s * s, b1 = 3 * s * s * t, b2 = 3 * s * t * t, b3 = t * t * t;
                const a0 = [startTangent[0] * b1, startTangent[1] * b1], a1 = [endTangent[0] * b2, endTangent[1] * b2];
                const rest = [points[i][0] - p0[0] * (b0 + b1) - p3[0] * (b2 + b3), points[i][1] - p0[1] * (b0 + b1) - p3[1] * (b2 + b3)];
                c00 += dot(a0, a0); c01 += dot(a0, a1); c11 += dot(a1, a1);
                x0 += dot(a0, rest); x1 += dot(a1, rest);
            }
            const det = c00 * c11 - c01 * c01;
            let a = det ? (x0 * c11 - x1 * c01) / det : 0, b = det ? (c00 * x1 - c01 * x0) / det : 0;
            if (a < third * 0.01 || b < third * 0.01) a = b = third;
            best = curve(a, b);
            worst = 0;
            for (let i = 1; i < last; i++) {
                const d = Math.hypot(...sub2(pointAt(best, u[i]), points[i]));
                if (d > worst) { worst = d; split = i; }
            }
            if (worst <= tolerance || worst > tolerance * 4) break;
            for (let i = 1; i < last; i++) { // Newton step towards the nearest place on the curve
                const [q0x, q0y, q1x, q1y, q2x, q2y, q3x, q3y] = best, t = u[i], s = 1 - t;
                const d = sub2(pointAt(best, t), points[i]);
                const d1 = [3 * (s * s * (q1x - q0x) + 2 * s * t * (q2x - q1x) + t * t * (q3x - q2x)),
                    3 * (s * s * (q1y - q0y) + 2 * s * t * (q2y - q1y) + t * t * (q3y - q2y))];
                const d2 = [6 * (s * (q2x - 2 * q1x + q0x) + t * (q3x - 2 * q2x + q1x)),
                    6 * (s * (q2y - 2 * q1y + q0y) + t * (q3y - 2 * q2y + q1y))];
                const slope = dot(d1, d1) + dot(d, d2);
                if (slope) u[i] = Math.max(0, Math.min(1, t - dot(d, d1) / slope));
            }
        }
        if (worst <= tolerance) { out.push(best); return; }
        const middle = unit(sub2(points[split - 1], points[split + 1]));
        fitCurve(points.slice(0, split + 1), startTangent, middle, tolerance, out);
        fitCurve(points.slice(split), [-middle[0], -middle[1]], endTangent, tolerance, out);
    }

    /** Turn one loop of pixel corners into a smooth subpath; long straight sides keep their exact corners. */
    function fitLoop(loop, tolerance) {
        const n = loop.length;
        const long = Math.max(3, tolerance * 3);
        const points = [], corners = [];
        const side = i => Math.hypot(...sub2(loop[(i + 1) % n], loop[i % n]));
        for (let i = 0; i < n; i++) {
            const isLong = side(i) > long;
            if (isLong) {
                if (side((i + n - 1) % n) > long) corners.push(points.length);
                points.push(loop[i]);
                if (side((i + 1) % n) <= long) points.push(loop[(i + 1) % n]);
            } else {
                const a = loop[i], b = loop[(i + 1) % n];
                points.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
            }
        }
        const count = points.length;
        if (count < 3) return null;
        const run = (from, to) => {
            const out = [];
            for (let i = from; i <= to; i++) out.push(points[i % count]);
            return out;
        };
        const curves = [];
        if (!corners.length) {
            const tangent = unit(sub2(points[1], points[count - 1]));
            fitCurve(run(0, count), tangent, [-tangent[0], -tangent[1]], tolerance, curves);
        } else {
            corners.forEach((from, k) => {
                const to = k + 1 < corners.length ? corners[k + 1] : corners[0] + count;
                const piece = run(from, to);
                fitCurve(piece, unit(sub2(piece[1], piece[0])), unit(sub2(piece.at(-2), piece.at(-1))), tolerance, curves);
            });
        }
        const anchors = curves.map((c, i) => {
            const before = curves[(i + curves.length - 1) % curves.length];
            return { x: c[0], y: c[1], inX: before[4], inY: before[5], outX: c[2], outY: c[3] };
        });
        anchors.forEach((a, i) => { // a straight side needs no handles
            const b = anchors[(i + 1) % anchors.length];
            const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
            const off = (x, y) => Math.abs((x - a.x) * (b.y - a.y) - (y - a.y) * (b.x - a.x)) / length;
            if (off(a.outX, a.outY) < 0.01 && off(b.inX, b.inY) < 0.01) { a.outX = a.x; a.outY = a.y; b.inX = b.x; b.inY = b.y; }
        });
        return { closed: true, points: anchors };
    }

    /** The outline of a selection as smooth subpaths, `tolerance` pixels off at most. */
    const fromSelection = (selection, tolerance = 2) =>
        traceLoops(selection.getContourSegments()).map(loop => fitLoop(loop, tolerance)).filter(Boolean);

    /** Draw a path's curves on a canvas context. */
    function trace(context, path) {
        for (const sub of path.subpaths) {
            if (!sub.points.length) continue;
            context.moveTo(sub.points[0].x, sub.points[0].y);
            for (const c of curvesOf(sub)) context.bezierCurveTo(c[2], c[3], c[4], c[5], c[6], c[7]);
        }
    }

    return { createPath, clonePath, corner, mapPath, flatten, fillPolygons, fillMask, strokeMask, hitTest, splitCurve, fromSelection, trace };
});
