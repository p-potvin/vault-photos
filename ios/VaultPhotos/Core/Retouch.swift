import Foundation

/// A finger or pencil stroke in document pixels.
struct Stroke: Sendable {
    var points: [Point]
    var size: Double
    var hardness: Double
    var opacity: Double = 1
}

/// How much a stroke covers each pixel, only for the box around it.
struct Coverage: Sendable {
    let rect: IntRect
    var values: [Float]

    /// Brush falloff at `d`, 0 at the centre and 1 at the rim, as the desktop's `brushFalloff`.
    static func falloff(_ d: Double, hardness: Double) -> Double {
        if d >= 1 { return 0 }
        let hard = clamp(hardness, 0, 0.98)
        if d <= hard { return 1 }
        let t = 1 - (d - hard) / (1 - hard)
        return t * t * (3 - 2 * t)
    }

    init?(_ stroke: Stroke, width: Int, height: Int, selection: Mask? = nil) {
        guard let first = stroke.points.first else { return nil }
        let radius = max(0.5, stroke.size / 2)
        let left = stroke.points.map(\.x).min()! - radius, right = stroke.points.map(\.x).max()! + radius
        let top = stroke.points.map(\.y).min()! - radius, bottom = stroke.points.map(\.y).max()! + radius
        guard left.isFinite, right.isFinite, top.isFinite, bottom.isFinite else { return nil }
        let limit = 1e6
        let r = IntRect(x: Int(clamp(left, -limit, limit).rounded(.down)), y: Int(clamp(top, -limit, limit).rounded(.down)),
                        width: Int(clamp(right - left, 0, limit).rounded(.up)) + 1, height: Int(clamp(bottom - top, 0, limit).rounded(.up)) + 1)
            .intersection(IntRect(x: 0, y: 0, width: width, height: height))
        guard !r.isEmpty else { return nil }
        rect = r
        let segments: [(Point, Point)] = stroke.points.count == 1 ? [(first, first)] : Array(zip(stroke.points, stroke.points.dropFirst()))
        var out = [Float](repeating: 0, count: r.width * r.height)
        out.withUnsafeMutableBufferPointer { target in
            let base = UncheckedPointer(target.baseAddress!)
            parallelRows(0..<r.height) { row in
                let y = Double(row + r.y) + 0.5
                for (a, b) in segments where min(a.y, b.y) - radius <= y && y <= max(a.y, b.y) + radius {
                    let from = max(0, Int((min(a.x, b.x) - radius).rounded(.down)) - r.x), to = min(r.width - 1, Int((max(a.x, b.x) + radius).rounded(.up)) - r.x)
                    guard from <= to else { continue }
                    let d = b - a, squared = d.x * d.x + d.y * d.y
                    for column in from...to {
                        let p = Point(Double(column + r.x) + 0.5, y)
                        let t = squared == 0 ? 0 : clamp01(((p.x - a.x) * d.x + (p.y - a.y) * d.y) / squared)
                        let distance = (p - (a + d * t)).length / radius
                        let i = row * r.width + column, v = Float(Coverage.falloff(distance, hardness: stroke.hardness) * stroke.opacity)
                        if v > base.pointer[i] { base.pointer[i] = v }
                    }
                }
                if let selection {
                    for column in 0..<r.width { base.pointer[row * r.width + column] *= Float(selection.values[(row + r.y) * selection.width + column + r.x]) / 255 }
                }
            }
        }
        values = out
    }

    /// The stroke as a whole-picture mask.
    func mask(width: Int, height: Int) -> Mask {
        var out = Mask(width: width, height: height)
        out.write { target in
            for y in 0..<rect.height { for x in 0..<rect.width { target[(y + rect.y) * width + x + rect.x] = UInt8(min(255, values[y * rect.width + x] * 255)) } }
        }
        return out
    }
}

enum Retouch {
    enum Range: String, CaseIterable, Identifiable { case shadows, midtones, highlights; var id: String { rawValue } }

    enum Effect: Sendable {
        case paint(RGB)
        case erase
        case dodge(Range), burn(Range)
        case saturate, desaturate
        case blur, sharpen
        case clone(Point)
        case heal
        case smudge
        case push, bloat, pucker, twirl(clockwise: Bool)
    }

    /// The picture with one stroke applied. Nothing outside the stroke changes.
    static func apply(_ effect: Effect, stroke: Stroke, to image: Bitmap, selection: Mask? = nil) -> Bitmap {
        guard let cover = Coverage(stroke, width: image.width, height: image.height, selection: selection) else { return image }
        switch effect {
        case .heal: return heal(image, cover)
        case .smudge: return smudge(image, stroke, selection)
        case .push, .bloat, .pucker, .twirl: return liquify(image, stroke, effect, selection)
        case .blur, .sharpen: return soften(image, cover, sharpen: { if case .sharpen = effect { return true } else { return false } }(), radius: max(1, Int(stroke.size / 24)))
        default: break
        }
        let w = image.width, h = image.height, r = cover.rect
        return image.data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
            let source = UncheckedPointer(UnsafeMutablePointer(mutating: raw.bindMemory(to: UInt8.self).baseAddress!))
            return image.editing { out in
                let base = UncheckedPointer(out)
                parallelRows(0..<r.height) { row in
                    for column in 0..<r.width {
                        let t = Double(cover.values[row * r.width + column])
                        guard t > 0 else { continue }
                        let x = column + r.x, y = row + r.y, p = base.pointer + (y * w + x) * 4
                        switch effect {
                        case .paint(let color):
                            let target = [color.x, color.y, color.z, 1]
                            for i in 0..<4 { p[i] = UInt8(mix(Double(p[i]), target[i] * 255, t).rounded()) }
                        case .erase:
                            for i in 0..<4 { p[i] = UInt8((Double(p[i]) * (1 - t)).rounded()) }
                        case .clone(let offset):
                            let sx = x + Int(offset.x.rounded()), sy = y + Int(offset.y.rounded())
                            guard sx >= 0, sy >= 0, sx < w, sy < h else { continue }
                            let s = source.pointer + (sy * w + sx) * 4
                            for i in 0..<4 { p[i] = UInt8(mix(Double(p[i]), Double(s[i]), t).rounded()) }
                        default:
                            let a = Double(p[3])
                            guard a > 0 else { continue }
                            let c = toned(RGB(Double(p[0]), Double(p[1]), Double(p[2])) / a, effect, t)
                            p[0] = UInt8((clamp01(c.x) * a).rounded()); p[1] = UInt8((clamp01(c.y) * a).rounded()); p[2] = UInt8((clamp01(c.z) * a).rounded())
                        }
                    }
                }
            }
        }
    }

    private static func toned(_ c: RGB, _ effect: Effect, _ t: Double) -> RGB {
        func weight(_ range: Range) -> Double {
            let l = luma(c)
            switch range {
            case .shadows: return pow(1 - min(1, l), 1.5)
            case .highlights: return pow(l, 1.5)
            case .midtones: return max(0.15, 1 - abs(l - 0.5) * 1.8)
            }
        }
        switch effect {
        case .dodge(let range): return c + (RGB(repeating: 1) - c) * (t * weight(range) * 0.45)
        case .burn(let range): return c * (1 - t * weight(range) * 0.45)
        case .saturate, .desaturate:
            var hsl = ColorMath.rgbToHsl(clamp01(c))
            if case .saturate = effect { hsl.y = hsl.y < 0.02 ? hsl.y : clamp01(hsl.y + t * 0.6) } else { hsl.y = clamp01(hsl.y - t * 0.6) }
            return ColorMath.hslToRgb(hsl.x, hsl.y, hsl.z)
        default: return c
        }
    }

    private static func soften(_ image: Bitmap, _ cover: Coverage, sharpen: Bool, radius: Int) -> Bitmap {
        let w = image.width, h = image.height, r = cover.rect
        return image.data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
            let source = UncheckedPointer(UnsafeMutablePointer(mutating: raw.bindMemory(to: UInt8.self).baseAddress!))
            return image.editing { out in
                let base = UncheckedPointer(out), reach = min(radius, 12)
                parallelRows(0..<r.height) { row in
                    for column in 0..<r.width {
                        let t = Double(cover.values[row * r.width + column])
                        guard t > 0 else { continue }
                        let x = column + r.x, y = row + r.y
                        var sum = (0, 0, 0, 0), n = 0
                        for yy in max(0, y - reach)...min(h - 1, y + reach) {
                            var s = source.pointer + (yy * w + max(0, x - reach)) * 4
                            for _ in max(0, x - reach)...min(w - 1, x + reach) {
                                sum.0 += Int(s[0]); sum.1 += Int(s[1]); sum.2 += Int(s[2]); sum.3 += Int(s[3]); n += 1; s += 4
                            }
                        }
                        let p = base.pointer + (y * w + x) * 4, mean = [sum.0, sum.1, sum.2, sum.3].map { Double($0) / Double(n) }, a = Double(p[3])
                        for i in 0..<4 {
                            let v = Double(p[i])
                            if sharpen { if i < 3 { p[i] = UInt8(clamp(v + (v - mean[i]) * t * 1.5, 0, a).rounded()) } }
                            else { p[i] = UInt8(mix(v, mean[i], t).rounded()) }
                        }
                    }
                }
            }
        }
    }

    /// Covers a blemish: detail from the best matching patch nearby, on the shading that surrounds the hole.
    private static func heal(_ image: Bitmap, _ cover: Coverage) -> Bitmap {
        let w = image.width, h = image.height, r = cover.rect, pad = 2
        let box = r.insetBy(-pad).intersection(image.rect)
        return image.data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
            let px = raw.bindMemory(to: UInt8.self)
            func at(_ x: Int, _ y: Int) -> SIMD4<Double> { let i = (y * w + x) * 4; return SIMD4(Double(px[i]), Double(px[i + 1]), Double(px[i + 2]), Double(px[i + 3])) }
            func covered(_ x: Int, _ y: Int) -> Double {
                let cx = x - r.x, cy = y - r.y
                return cx >= 0 && cy >= 0 && cx < r.width && cy < r.height ? Double(cover.values[cy * r.width + cx]) : 0
            }
            // The rim: uncovered pixels touching the hole
            var rim: [(Int, Int)] = []
            for y in box.y..<box.maxY { for x in box.x..<box.maxX where covered(x, y) < 0.02 {
                if covered(x - 1, y) >= 0.02 || covered(x + 1, y) >= 0.02 || covered(x, y - 1) >= 0.02 || covered(x, y + 1) >= 0.02 { rim.append((x, y)) }
            } }
            guard !rim.isEmpty else { return image }
            let sample = stride(from: 0, to: rim.count, by: max(1, rim.count / 160)).map { rim[$0] }
            // The patch whose own rim looks most like this one; it may not overlap the hole
            var best: (dx: Int, dy: Int)?, bestScore = Double.infinity
            for ring in 1...4 {
                for step in 0..<16 {
                    let angle = Double(step) / 16 * 2 * .pi + Double(ring) * 0.2, k = 0.6 + 0.5 * Double(ring)
                    let dx = Int(cos(angle) * Double(box.width) * k), dy = Int(sin(angle) * Double(box.height) * k)
                    let moved = IntRect(x: box.x + dx, y: box.y + dy, width: box.width, height: box.height)
                    guard moved.x >= 0, moved.y >= 0, moved.maxX <= w, moved.maxY <= h, moved.intersection(r).isEmpty else { continue }
                    var score = 0.0
                    for (x, y) in sample { let d = at(x, y) - at(x + dx, y + dy); score += (d * d).sum() }
                    score *= 1 + 0.05 * Double(ring)
                    if score < bestScore { bestScore = score; best = (dx, dy) }
                }
            }
            let (dx, dy) = best ?? (0, 0)
            // Difference at the rim, carried inside by the smoothest surface through it
            var diff = [SIMD4<Float>](repeating: SIMD4(), count: box.width * box.height), kind = [Cell](repeating: .outside, count: diff.count), hole = [Int]()
            for (x, y) in rim {
                let i = (y - box.y) * box.width + x - box.x
                diff[i] = SIMD4<Float>(at(x, y) - (best == nil ? SIMD4() : at(x + dx, y + dy))); kind[i] = .fixed
            }
            for y in box.y..<box.maxY { for x in box.x..<box.maxX where covered(x, y) >= 0.02 {
                let i = (y - box.y) * box.width + x - box.x
                kind[i] = .open; hole.append(i)
            } }
            fillSmoothly(&diff, kind, box.width, box.height)
            return image.editing { out in
                for i in hole {
                    let x = i % box.width + box.x, y = i / box.width + box.y, p = out + (y * w + x) * 4
                    let value = (best == nil ? SIMD4() : at(x + dx, y + dy)) + SIMD4<Double>(diff[i]), alpha = clamp(value.w, 0, 255)
                    let t = min(1, covered(x, y) * 1.6)
                    for c in 0..<4 { p[c] = UInt8(clamp(mix(Double(p[c]), c == 3 ? alpha : clamp(value[c], 0, alpha), t), 0, 255).rounded()) }
                }
            }
        }
    }

    private enum Cell: UInt8 { case outside, fixed, open }

    /// Gives the open cells the smoothest surface through the fixed ones. A quarter of the cells is solved first and
    /// enlarged, so that even a large hole takes only a few rounds at full size.
    private static func fillSmoothly(_ values: inout [SIMD4<Float>], _ kind: [Cell], _ w: Int, _ h: Int) {
        let small = max(w, h) <= 12
        if small {
            var sum = SIMD4<Float>(), n: Float = 0
            for i in values.indices where kind[i] == .fixed { sum += values[i]; n += 1 }
            if n > 0 { for i in values.indices where kind[i] == .open { values[i] = sum / n } }
        } else {
            let cw = (w + 1) / 2, ch = (h + 1) / 2
            var coarse = [SIMD4<Float>](repeating: SIMD4(), count: cw * ch), counts = [Float](repeating: 0, count: cw * ch), kinds = [Cell](repeating: .outside, count: cw * ch)
            for y in 0..<h { for x in 0..<w {
                let i = y * w + x, c = (y / 2) * cw + x / 2
                if kind[i] == .fixed { coarse[c] += values[i]; counts[c] += 1; kinds[c] = .fixed } else if kind[i] == .open && kinds[c] == .outside { kinds[c] = .open }
            } }
            for c in coarse.indices where counts[c] > 0 { coarse[c] /= counts[c] }
            fillSmoothly(&coarse, kinds, cw, ch)
            for y in 0..<h { for x in 0..<w where kind[y * w + x] == .open { values[y * w + x] = coarse[(y / 2) * cw + x / 2] } }
        }
        values.withUnsafeMutableBufferPointer { v in
            kind.withUnsafeBufferPointer { k in
                for _ in 0..<(small ? 60 : 14) {
                    for y in 0..<h { for x in 0..<w {
                        let i = y * w + x
                        guard k[i] == .open else { continue }
                        var sum = SIMD4<Float>(), n: Float = 0
                        if x > 0, k[i - 1] != .outside { sum += v[i - 1]; n += 1 }
                        if x + 1 < w, k[i + 1] != .outside { sum += v[i + 1]; n += 1 }
                        if y > 0, k[i - w] != .outside { sum += v[i - w]; n += 1 }
                        if y + 1 < h, k[i + w] != .outside { sum += v[i + w]; n += 1 }
                        if n > 0 { v[i] += (sum / n - v[i]) * 1.4 }
                    } }
                }
            }
        }
    }

    private static func resampled(_ stroke: Stroke, every spacing: Double) -> [Point] {
        guard var last = stroke.points.first else { return [] }
        var out = [last]
        for p in stroke.points.dropFirst() {
            let d = p - last, n = Int(d.length / spacing)
            guard n > 0 else { continue }
            for i in 1...n { out.append(last + d * (Double(i) * spacing / d.length)) }
            last = out[out.count - 1]
        }
        return out
    }

    private static func smudge(_ image: Bitmap, _ stroke: Stroke, _ selection: Mask?) -> Bitmap {
        let points = resampled(stroke, every: max(1, stroke.size / 10)), radius = max(1.5, stroke.size / 2), w = image.width, h = image.height
        guard points.count > 1, let start = points.first else { return image }
        let side = Int(radius.rounded(.up)) * 2 + 1, half = side / 2
        return image.editing { px in
            // The finger carries what it picked up and leaves some of it behind
            var carried = [Double](repeating: 0, count: side * side * 4)
            func each(_ c: Point, _ body: (Int, UnsafeMutablePointer<UInt8>, Double, Int, Int) -> Void) {
                for j in 0..<side { for i in 0..<side {
                    let x = Int(c.x) + i - half, y = Int(c.y) + j - half
                    guard x >= 0, y >= 0, x < w, y < h else { continue }
                    let d = Point(Double(i - half), Double(j - half)).length / radius
                    body((j * side + i) * 4, px + (y * w + x) * 4, Coverage.falloff(d, hardness: stroke.hardness), x, y)
                } }
            }
            each(start) { k, p, _, _, _ in for c in 0..<4 { carried[k + c] = Double(p[c]) } }
            for point in points.dropFirst() {
                each(point) { k, p, t, x, y in
                    let chosen = selection.map { Double($0.values[y * w + x]) / 255 } ?? 1, amount = t * stroke.opacity * chosen
                    for c in 0..<4 {
                        let now = Double(p[c]), left = mix(now, carried[k + c], amount)
                        p[c] = UInt8(clamp(left, 0, 255).rounded())
                        carried[k + c] = mix(now, carried[k + c], 0.85)
                    }
                }
            }
        }
    }

    /// Push, bloat, pucker, twirl: moves are added up for the whole stroke, then the picture is read once.
    private static func liquify(_ image: Bitmap, _ stroke: Stroke, _ effect: Effect, _ selection: Mask?) -> Bitmap {
        let radius = max(4, stroke.size / 2), points = resampled(stroke, every: max(1, radius / 8)), w = image.width, h = image.height
        var wide = stroke
        wide.size = stroke.size * 1.02
        guard let area = Coverage(wide, width: w, height: h)?.rect, let start = points.first else { return image }
        var field = [SIMD2<Float>](repeating: SIMD2(), count: area.width * area.height)
        var previous = start
        for (n, c) in points.enumerated() {
            let move = c - previous
            previous = c
            if case .push = effect, n == 0 { continue }
            let box = IntRect(x: Int(c.x - radius), y: Int(c.y - radius), width: Int(radius * 2) + 2, height: Int(radius * 2) + 2).intersection(area)
            for y in box.y..<max(box.y, box.maxY) { for x in box.x..<max(box.x, box.maxX) {
                let d = Point(Double(x), Double(y)) - c, t = d.length / radius
                guard t < 1 else { continue }
                let weight = (1 - t * t) * (1 - t * t) * stroke.opacity
                var shift = Point(0, 0)
                switch effect {
                case .push: shift = move * -weight
                case .bloat: shift = d * (-0.12 * weight)
                case .pucker: shift = d * (0.12 * weight)
                case .twirl(let clockwise): shift = Point(d.y, -d.x) * (0.1 * weight * (clockwise ? 1 : -1))
                default: break
                }
                field[(y - area.y) * area.width + x - area.x] += SIMD2(Float(shift.x), Float(shift.y))
            } }
        }
        let moves = field
        return image.data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
            let source = UncheckedPointer(UnsafeMutablePointer(mutating: raw.bindMemory(to: UInt8.self).baseAddress!))
            return image.editing { out in
                let base = UncheckedPointer(out)
                parallelRows(0..<area.height) { row in
                    for column in 0..<area.width {
                        let m = moves[row * area.width + column]
                        guard m != SIMD2() else { continue }
                        let x = column + area.x, y = row + area.y, chosen = selection.map { Float($0.values[y * w + x]) / 255 } ?? 1
                        read(source.pointer, w, h, Double(x) + Double(m.x * chosen), Double(y) + Double(m.y * chosen), into: base.pointer + (y * w + x) * 4)
                    }
                }
            }
        }
    }

    private static func read(_ px: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ x: Double, _ y: Double, into p: UnsafeMutablePointer<UInt8>) {
        let fx = clamp(x, 0, Double(w - 1)), fy = clamp(y, 0, Double(h - 1)), x0 = Int(fx), y0 = Int(fy), x1 = min(w - 1, x0 + 1), y1 = min(h - 1, y0 + 1)
        let tx = fx - Double(x0), ty = fy - Double(y0)
        for c in 0..<4 {
            let top = mix(Double(px[(y0 * w + x0) * 4 + c]), Double(px[(y0 * w + x1) * 4 + c]), tx)
            let bottom = mix(Double(px[(y1 * w + x0) * 4 + c]), Double(px[(y1 * w + x1) * 4 + c]), tx)
            p[c] = UInt8(mix(top, bottom, ty).rounded())
        }
    }

    // MARK: Whole areas

    /// Takes the red out of pupils inside a box, and keeps the white glint.
    static func redEye(_ image: Bitmap, from a: Point, to b: Point) -> Bitmap {
        let box = IntRect(x: Int(min(a.x, b.x)), y: Int(min(a.y, b.y)), width: Int(abs(b.x - a.x)) + 1, height: Int(abs(b.y - a.y)) + 1).intersection(image.rect)
        let cx = Double(box.x) + Double(box.width) / 2, cy = Double(box.y) + Double(box.height) / 2, rx = max(2, Double(box.width) / 2), ry = max(2, Double(box.height) / 2)
        return image.editing { px in
            for y in box.y..<max(box.y, box.maxY) { for x in box.x..<max(box.x, box.maxX) {
                let d = Point((Double(x) - cx) / rx, (Double(y) - cy) / ry).length, p = px + (y * image.width + x) * 4
                let r = Double(p[0]), g = Double(p[1]), b = Double(p[2])
                if d > 1.05 || (r > 230 && g > 215 && b > 215) { continue }
                let grey = max(8, (g + b) / 2), ratio = r / grey
                guard ratio >= 1.5, r > 40 else { continue }
                let t = clamp01((ratio - 1.5) / 1.2 + 0.35) * clamp01((1.05 - d) * 3), target = grey * (1 - 0.65 * 0.55)
                p[0] = UInt8(clamp(mix(r, target, t), 0, 255)); p[1] = UInt8(clamp(mix(g, target, t * 0.5), 0, 255)); p[2] = UInt8(clamp(mix(b, target, t * 0.5), 0, 255))
            } }
        }
    }

    /// Fills through a mask (or everywhere) with one colour, or with a gradient from `a` to `b`.
    static func fill(_ image: Bitmap, _ from: RGB, to: RGB? = nil, a: Point = Point(0, 0), b: Point = Point(0, 0), radial: Bool = false,
                     alphas: (Double, Double) = (1, 1), through mask: Mask?) -> Bitmap {
        let w = image.width, d = b - a, squared = max(1e-6, d.x * d.x + d.y * d.y), length = squared.squareRoot()
        return image.editing { px in
            let base = UncheckedPointer(px)
            parallelRows(0..<image.height) { y in
                for x in 0..<w {
                    let chosen = mask.map { Double($0.values[y * w + x]) / 255 } ?? 1
                    guard chosen > 0 else { continue }
                    var c = from, alpha = alphas.0
                    if let to {
                        let p = Point(Double(x), Double(y)) - a, t = clamp01(radial ? p.length / length : (p.x * d.x + p.y * d.y) / squared)
                        c = from + (to - from) * t
                        alpha = mix(alphas.0, alphas.1, t)
                    }
                    let k = alpha * chosen, p = base.pointer + (y * w + x) * 4
                    p[0] = UInt8(mix(Double(p[0]), c.x * 255, k).rounded()); p[1] = UInt8(mix(Double(p[1]), c.y * 255, k).rounded())
                    p[2] = UInt8(mix(Double(p[2]), c.z * 255, k).rounded()); p[3] = UInt8(mix(Double(p[3]), 255, k).rounded())
                }
            }
        }
    }

    /// Clears what the mask covers.
    static func clear(_ image: Bitmap, through mask: Mask) -> Bitmap {
        image.editing { px in
            for i in 0..<image.width * image.height where mask.values[i] > 0 {
                for c in 0..<4 { px[i * 4 + c] = UInt8((Double(px[i * 4 + c]) * (1 - Double(mask.values[i]) / 255)).rounded()) }
            }
        }
    }

    /// `over` where the mask is white, `under` where it is black.
    static func blend(_ under: Bitmap, _ over: Bitmap, through mask: Mask?, amount: Double = 1) -> Bitmap {
        guard under.width == over.width, under.height == over.height else { return over }
        return over.data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
            let top = UncheckedPointer(UnsafeMutablePointer(mutating: raw.bindMemory(to: UInt8.self).baseAddress!)), w = under.width
            return under.editing { px in
                let base = UncheckedPointer(px)
                parallelRows(0..<under.height) { y in
                    for i in y * w..<(y + 1) * w {
                        let t = (mask.map { Double($0.values[i]) / 255 } ?? 1) * amount
                        guard t > 0 else { continue }
                        for c in i * 4..<i * 4 + 4 { base.pointer[c] = UInt8(mix(Double(base.pointer[c]), Double(top.pointer[c]), t).rounded()) }
                    }
                }
            }
        }
    }

    enum Stylize: String, CaseIterable, Identifiable { case oilPaint, wave, glitch, polar; var id: String { rawValue } }

    static func stylize(_ image: Bitmap, _ kind: Stylize, amount: Double) -> Bitmap {
        let w = image.width, h = image.height
        return image.data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
            let source = UncheckedPointer(UnsafeMutablePointer(mutating: raw.bindMemory(to: UInt8.self).baseAddress!))
            return image.editing { out in
                let base = UncheckedPointer(out)
                parallelRows(0..<h) { y in
                    for x in 0..<w {
                        let p = base.pointer + (y * w + x) * 4
                        switch kind {
                        case .oilPaint: kuwahara(source.pointer, w, h, x, y, clamp(Int((amount * 6).rounded()), 1, 6), p)
                        case .wave:
                            let reach = amount * Double(min(w, h)) * 0.04
                            read(source.pointer, w, h, Double(x) + sin(Double(y) / Double(h) * 8 * .pi) * reach, Double(y) + sin(Double(x) / Double(w) * 8 * .pi) * reach, into: p)
                        case .polar:
                            let dx = Double(x) - Double(w) / 2, dy = Double(y) - Double(h) / 2, radius = Double(min(w, h)) / 2
                            read(source.pointer, w, h, (atan2(dx, -dy) / (2 * .pi) + 0.5) * Double(w - 1), (1 - min(1, Point(dx, dy).length / radius)) * Double(h - 1), into: p)
                        case .glitch:
                            let band = y / max(4, h / 40), noise = Double((band &* 7919 &+ band &* band &* 104729) % 1000) / 1000
                            let slide = noise > 0.7 ? Int((noise - 0.85) * amount * Double(w) * 0.5) : 0, split = Int(amount * Double(w) * 0.012) + 1
                            func column(_ v: Int) -> Int { (y * w + clamp(v, 0, w - 1)) * 4 }
                            p[0] = source.pointer[column(x + slide - split)]; p[1] = source.pointer[column(x + slide) + 1]
                            p[2] = source.pointer[column(x + slide + split) + 2]; p[3] = source.pointer[column(x + slide) + 3]
                            for c in 0..<3 { p[c] = min(p[c], p[3]) }
                        }
                    }
                }
            }
        }
    }

    /// Of the four squares around a pixel, the average of the calmest: flat strokes with sharp edges.
    private static func kuwahara(_ px: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ x: Int, _ y: Int, _ r: Int, _ out: UnsafeMutablePointer<UInt8>) {
        var best = Double.infinity, color = SIMD4<Double>()
        for (ox, oy) in [(-r, -r), (0, -r), (-r, 0), (0, 0)] {
            var sum = SIMD4<Double>(), light = 0.0, squares = 0.0, n = 0.0
            for yy in max(0, y + oy)...min(h - 1, max(0, y + oy + r)) { for xx in max(0, x + ox)...min(w - 1, max(0, x + ox + r)) {
                let i = (yy * w + xx) * 4, c = SIMD4(Double(px[i]), Double(px[i + 1]), Double(px[i + 2]), Double(px[i + 3]))
                let l = c.x * 0.2126 + c.y * 0.7152 + c.z * 0.0722
                sum += c; light += l; squares += l * l; n += 1
            } }
            let variance = squares / n - (light / n) * (light / n)
            if variance < best { best = variance; color = sum / n }
        }
        for c in 0..<4 { out[c] = UInt8(clamp(color[c], 0, 255).rounded()) }
    }
}
