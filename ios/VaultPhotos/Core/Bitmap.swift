import Foundation

/// An immutable picture: 8-bit RGBA, premultiplied, top row first. A document's undo steps share the ones that didn't change.
final class Bitmap: @unchecked Sendable {
    let width: Int
    let height: Int
    let data: Data

    init(width: Int, height: Int, data: Data) {
        precondition(data.count == width * height * 4 && data.startIndex == 0)
        self.width = width; self.height = height; self.data = data
    }

    convenience init(width: Int, height: Int, color: RGB = RGB(), alpha: Double = 0) {
        var data = Data(count: width * height * 4)
        if alpha > 0 {
            let px = Self.bytes(color, alpha)
            data.withUnsafeMutableBytes { (raw: UnsafeMutableRawBufferPointer) in
                let out = raw.bindMemory(to: UInt32.self)
                let value: UInt32 = px.withUnsafeBytes { $0.loadUnaligned(as: UInt32.self) }
                for i in 0..<out.count { out[i] = value }
            }
        }
        self.init(width: width, height: height, data: data)
    }

    var rect: IntRect { IntRect(x: 0, y: 0, width: width, height: height) }

    static func bytes(_ c: RGB, _ alpha: Double) -> [UInt8] {
        [c.x, c.y, c.z, 1].map { UInt8((clamp01($0) * clamp01(alpha) * 255).rounded()) }
    }

    /// The colour of a pixel without its alpha.
    func color(x: Int, y: Int) -> (color: RGB, alpha: Double) {
        let i = (clamp(y, 0, height - 1) * width + clamp(x, 0, width - 1)) * 4
        let a = Double(data[i + 3])
        guard a > 0 else { return (RGB(), 0) }
        return (RGB(Double(data[i]), Double(data[i + 1]), Double(data[i + 2])) / a, a / 255)
    }

    /// The average colour of a small square, which a grainy photo needs.
    func averageColor(x: Int, y: Int, radius: Int) -> RGB {
        var sum = RGB(), n = 0.0
        for yy in max(0, y - radius)...min(height - 1, max(0, y + radius)) {
            for xx in max(0, x - radius)...min(width - 1, max(0, x + radius)) {
                let c = color(x: xx, y: yy)
                sum += c.color * c.alpha; n += c.alpha
            }
        }
        return n > 0 ? sum / n : RGB()
    }

    /// A changed copy. `body` gets the pixels, 4 bytes each.
    func editing(_ body: (UnsafeMutablePointer<UInt8>) -> Void) -> Bitmap {
        var copy = data
        copy.withUnsafeMutableBytes { body($0.bindMemory(to: UInt8.self).baseAddress!) }
        return Bitmap(width: width, height: height, data: copy)
    }

    /// The opacity this picture has somewhere below full, or nil when it is solid everywhere.
    var transparency: Mask? {
        let see = data.withUnsafeBytes { (px: UnsafeRawBufferPointer) in stride(from: 3, to: px.count, by: 4).contains { px[$0] < 255 } }
        return see ? Mask.opacity(self) : nil
    }

    /// Undoes `onWhite` on a picture that a model gave back solid: the white that was put behind it is taken out again.
    func offWhite(_ opacity: Mask) -> Bitmap {
        let alpha = opacity.resized(width: width, height: height)
        return editing { px in
            for i in 0..<width * height {
                let own = Int(px[i * 4 + 3]), left = (Int(alpha.values[i]) * own + 127) / 255
                guard left < 255 else { continue }
                for c in 0..<3 { px[i * 4 + c] = UInt8(clamp(Int(px[i * 4 + c]) + left - own, 0, left)) }
                px[i * 4 + 3] = UInt8(left)
            }
        }
    }

    /// Red, green, blue and brightness counts, for the histogram.
    func histogram() -> [[Int]] {
        var out = Array(repeating: [Int](repeating: 0, count: 256), count: 4)
        data.withUnsafeBytes { (px: UnsafeRawBufferPointer) in
            for i in stride(from: 0, to: width * height, by: max(1, width * height / 65536)) where px[i * 4 + 3] > 16 {
                let r = Int(px[i * 4]), g = Int(px[i * 4 + 1]), b = Int(px[i * 4 + 2])
                out[0][r] += 1; out[1][g] += 1; out[2][b] += 1
                out[3][min(255, (r * 54 + g * 183 + b * 19) >> 8)] += 1
            }
        }
        return out
    }
}

struct IntRect: Hashable, Codable {
    var x = 0, y = 0, width = 0, height = 0
    var maxX: Int { x + width }
    var maxY: Int { y + height }
    var isEmpty: Bool { width <= 0 || height <= 0 }

    func intersection(_ o: IntRect) -> IntRect {
        let l = max(x, o.x), t = max(y, o.y)
        return IntRect(x: l, y: t, width: max(0, min(maxX, o.maxX) - l), height: max(0, min(maxY, o.maxY) - t))
    }

    func insetBy(_ d: Int) -> IntRect { IntRect(x: x + d, y: y + d, width: width - 2 * d, height: height - 2 * d) }
}

struct Point: Hashable, Codable {
    var x: Double, y: Double
    init(_ x: Double, _ y: Double) { self.x = x; self.y = y }
    static func + (a: Point, b: Point) -> Point { Point(a.x + b.x, a.y + b.y) }
    static func - (a: Point, b: Point) -> Point { Point(a.x - b.x, a.y - b.y) }
    static func * (a: Point, k: Double) -> Point { Point(a.x * k, a.y * k) }
    var length: Double { (x * x + y * y).squareRoot() }
}

/// Runs `body` for each row, on every core.
func parallelRows(_ range: Range<Int>, _ body: @Sendable (Int) -> Void) {
    guard !range.isEmpty else { return }
    let chunk = max(1, range.count / 32), chunks = (range.count + chunk - 1) / chunk
    DispatchQueue.concurrentPerform(iterations: chunks) { c in
        for y in range.lowerBound + c * chunk..<min(range.upperBound, range.lowerBound + (c + 1) * chunk) { body(y) }
    }
}

// MARK: - Masks

/// A selection or a layer mask: one byte a pixel, 255 is fully in.
struct Mask: Hashable, @unchecked Sendable {
    let width: Int
    let height: Int
    private(set) var values: [UInt8]

    init(width: Int, height: Int, fill: UInt8 = 0) {
        self.width = width; self.height = height
        values = [UInt8](repeating: fill, count: width * height)
    }

    init(width: Int, height: Int, values: [UInt8]) {
        precondition(values.count == width * height)
        self.width = width; self.height = height; self.values = values
    }

    enum Combine: String, CaseIterable, Identifiable { case replace, add, subtract, intersect; var id: String { rawValue } }

    var isEmpty: Bool { !values.contains { $0 > 0 } }

    /// The box around everything selected.
    var bounds: IntRect? {
        var left = width, right = -1, top = height, bottom = -1
        values.withUnsafeBufferPointer { v in
            for y in 0..<height {
                let row = y * width
                for x in 0..<width where v[row + x] > 0 {
                    left = min(left, x); right = max(right, x); top = min(top, y); bottom = y
                }
            }
        }
        return right < 0 ? nil : IntRect(x: left, y: top, width: right - left + 1, height: bottom - top + 1)
    }

    mutating func write(_ body: (UnsafeMutablePointer<UInt8>) -> Void) {
        values.withUnsafeMutableBufferPointer { body($0.baseAddress!) }
    }

    /// Where the values sit in memory: copies that were never changed share it.
    var address: UInt { values.withUnsafeBufferPointer { UInt(bitPattern: $0.baseAddress) } }

    /// Both at once: half of a half is a quarter.
    func times(_ other: Mask) -> Mask {
        guard other.width == width, other.height == height else { return self }
        return Mask(width: width, height: height, values: zip(values, other.values).map { UInt8((Int($0) * Int($1) + 127) / 255) })
    }

    /// Strokes thinner than about twice `radius`, without the solid shape they stick out of.
    func thinParts(_ radius: Int) -> Mask {
        let solid = grown(by: -radius).grown(by: radius)
        return Mask(width: width, height: height, values: zip(values, solid.values).map { $0 > $1 ? $0 - $1 : 0 })
    }

    func inverted() -> Mask { Mask(width: width, height: height, values: values.map { 255 - $0 }) }

    func combined(with other: Mask, _ mode: Combine) -> Mask {
        guard other.width == width, other.height == height, mode != .replace else { return other }
        var out = self
        out.write { a in
            other.values.withUnsafeBufferPointer { b in
                for i in 0..<b.count {
                    switch mode {
                    case .replace: a[i] = b[i]
                    case .add: a[i] = max(a[i], b[i])
                    case .subtract: a[i] = min(a[i], 255 - b[i])
                    case .intersect: a[i] = min(a[i], b[i])
                    }
                }
            }
        }
        return out
    }

    // Shapes, with smooth edges

    static func rectangle(width: Int, height: Int, from a: Point, to b: Point) -> Mask {
        polygon(width: width, height: height, [a, Point(b.x, a.y), b, Point(a.x, b.y)])
    }

    static func ellipse(width: Int, height: Int, from a: Point, to b: Point) -> Mask {
        let c = Point((a.x + b.x) / 2, (a.y + b.y) / 2), rx = abs(b.x - a.x) / 2, ry = abs(b.y - a.y) / 2
        let steps = clamp(Int((rx + ry) * 2), 24, 720)
        return polygon(width: width, height: height, (0..<steps).map {
            let t = Double($0) / Double(steps) * 2 * .pi
            return Point(c.x + rx * cos(t), c.y + ry * sin(t))
        })
    }

    /// Even-odd fill of a closed outline, with 4 lines a row and exact horizontal coverage.
    static func polygon(width: Int, height: Int, _ points: [Point]) -> Mask { polygons(width: width, height: height, [points]) }

    static func polygons(width: Int, height: Int, _ outlines: [[Point]]) -> Mask {
        var mask = Mask(width: width, height: height)
        var edges: [(Point, Point)] = []
        for points in outlines where points.count > 2 {
            for (i, a) in points.enumerated() {
                let b = points[(i + 1) % points.count]
                if a.y != b.y { edges.append(a.y < b.y ? (a, b) : (b, a)) }
            }
        }
        let sides = edges
        guard let top = edges.map(\.0.y).min(), let bottom = edges.map(\.1.y).max() else { return mask }
        let lines = 4
        mask.write { out in
            let base = UncheckedPointer(out)
            parallelRows(clamp(Int(top.rounded(.down)), 0, height)..<max(clamp(Int(top.rounded(.down)), 0, height), clamp(Int(bottom.rounded(.up)), 0, height))) { y in
                var cover = [Double](repeating: 0, count: width)
                for line in 0..<lines {
                    let yy = Double(y) + (Double(line) + 0.5) / Double(lines)
                    let crossings = sides.filter { $0.0.y <= yy && yy < $0.1.y }
                        .map { $0.0.x + (yy - $0.0.y) / ($0.1.y - $0.0.y) * ($0.1.x - $0.0.x) }.sorted()
                    for pair in stride(from: 0, to: crossings.count - 1, by: 2) {
                        let l = clamp(crossings[pair], 0, Double(width)), r = clamp(crossings[pair + 1], 0, Double(width))
                        guard r > l else { continue }
                        let first = Int(l), last = min(width - 1, Int(r))
                        for x in first...last { cover[x] += max(0, min(r, Double(x + 1)) - max(l, Double(x))) }
                    }
                }
                for x in 0..<width where cover[x] > 0 { base.pointer[y * width + x] = UInt8(min(255, (cover[x] / Double(lines) * 255).rounded())) }
            }
        }
        return mask
    }

    // By colour

    /// Everything near the colour at `seed`: only what touches it (`contiguous`) or the whole picture.
    static func wand(_ image: Bitmap, seed: Point, tolerance: Double, contiguous: Bool) -> Mask {
        let w = image.width, h = image.height
        var mask = Mask(width: w, height: h)
        let sx = clamp(Int(seed.x), 0, w - 1), sy = clamp(Int(seed.y), 0, h - 1), band = max(2, tolerance * 0.15)
        image.data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
            let px = raw.bindMemory(to: UInt8.self), s = (sy * w + sx) * 4
            let ref = (Double(px[s]), Double(px[s + 1]), Double(px[s + 2]), Double(px[s + 3]))
            func value(_ i: Int) -> UInt8 {
                let dr = Double(px[i * 4]) - ref.0, dg = Double(px[i * 4 + 1]) - ref.1, db = Double(px[i * 4 + 2]) - ref.2
                let distance = ((dr * dr + dg * dg + db * db) / 3).squareRoot() + abs(Double(px[i * 4 + 3]) - ref.3)
                if distance <= tolerance { return 255 }
                return distance <= tolerance + band ? UInt8((1 - (distance - tolerance) / band) * 255) : 0
            }
            mask.write { out in
                if !contiguous {
                    let base = UncheckedPointer(out)
                    for i in 0..<w * h { base.pointer[i] = value(i) }
                    return
                }
                var stack = [sy * w + sx]
                out[stack[0]] = 255
                while let i = stack.popLast() {
                    let x = i % w
                    for n in [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w < w * h ? i + w : -1] where n >= 0 && out[n] == 0 {
                        let v = value(n)
                        if v == 0 { continue }
                        out[n] = v
                        if v == 255 { stack.append(n) }   // the soft band is an edge: it isn't walked through
                    }
                }
            }
        }
        return mask
    }

    enum Tones: String, CaseIterable, Identifiable { case highlights, midtones, shadows; var id: String { rawValue } }

    static func colorRange(_ image: Bitmap, samples: [RGB], fuzziness: Double) -> Mask {
        let soft = max(1, fuzziness)
        return map(image) { c, a in
            let nearest = samples.map { s in let d = (c - s) * 255; return (d * d).sum() }.min() ?? .infinity
            return clamp01(1.5 - nearest.squareRoot() / soft) * a
        }
    }

    static func tones(_ image: Bitmap, _ tones: Tones, fuzziness: Double) -> Mask {
        let soft = max(1, fuzziness)
        return map(image) { c, a in
            let l = luma(c) * 255, bright = clamp01((l - 170) / soft + 0.5), dark = clamp01((85 - l) / soft + 0.5)
            switch tones {
            case .highlights: return bright * a
            case .shadows: return dark * a
            case .midtones: return (1 - max(bright, dark)) * a
            }
        }
    }

    /// The picture's own brightness as a mask, or its opacity.
    static func luminosity(_ image: Bitmap) -> Mask { map(image) { luma($0) * $1 } }
    static func opacity(_ image: Bitmap) -> Mask { map(image) { $1 } }

    private static func map(_ image: Bitmap, _ value: @Sendable (RGB, Double) -> Double) -> Mask {
        var mask = Mask(width: image.width, height: image.height)
        let w = image.width
        image.data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
            let px = UncheckedPointer(UnsafeMutablePointer(mutating: raw.bindMemory(to: UInt8.self).baseAddress!))
            mask.write { out in
                let base = UncheckedPointer(out)
                parallelRows(0..<image.height) { y in
                    for i in y * w..<(y + 1) * w {
                        let p = px.pointer + i * 4, a = Double(p[3])
                        guard a > 0 else { continue }
                        let c = RGB(Double(p[0]), Double(p[1]), Double(p[2])) / a
                        base.pointer[i] = UInt8((clamp01(value(clamp01(c), a / 255)) * 255).rounded())
                    }
                }
            }
        }
        return mask
    }

    // Edges

    /// Grow (positive) or shrink (negative) by whole pixels.
    func grown(by amount: Int) -> Mask {
        guard amount != 0 else { return self }
        // One running-extreme pass a direction (van Herk): the cost doesn't depend on the radius
        return extreme(abs(amount), amount > 0, rows: true).extreme(abs(amount), amount > 0, rows: false)
    }

    private func extreme(_ r: Int, _ largest: Bool, rows: Bool) -> Mask {
        let count = rows ? width : height, lines = rows ? height : width, step = rows ? 1 : width, lineStep = rows ? width : 1, size = 2 * r + 1
        let outside: UInt8 = largest ? 0 : 255
        var out = self
        values.withUnsafeBufferPointer { source in
            let input = UncheckedPointer(UnsafeMutablePointer(mutating: source.baseAddress!))
            out.write { target in
                let base = UncheckedPointer(target)
                parallelRows(0..<lines) { line in
                    let n = count + 2 * r, start = line * lineStep
                    let pick: (UInt8, UInt8) -> UInt8 = largest ? { $0 > $1 ? $0 : $1 } : { $0 < $1 ? $0 : $1 }
                    var padded = [UInt8](repeating: outside, count: n)
                    for i in 0..<count { padded[i + r] = input.pointer[start + i * step] }
                    var forward = padded, back = padded
                    for i in 1..<n where i % size != 0 { forward[i] = pick(forward[i - 1], padded[i]) }
                    for i in stride(from: n - 2, through: 0, by: -1) where (i + 1) % size != 0 { back[i] = pick(back[i + 1], padded[i]) }
                    for i in 0..<count { base.pointer[start + i * step] = pick(back[i], forward[i + size - 1]) }
                }
            }
        }
        return out
    }

    /// Soft edges: three box blurs, which is close to a Gaussian of this radius.
    func feathered(_ sigma: Double) -> Mask {
        guard sigma > 0.3 else { return self }
        let r = max(1, Int((sigma * 1.05).rounded()))
        var out = self
        for _ in 0..<3 { out = out.boxed(r, rows: true).boxed(r, rows: false) }
        return out
    }

    private func boxed(_ r: Int, rows: Bool) -> Mask {
        let count = rows ? width : height, lines = rows ? height : width, step = rows ? 1 : width, lineStep = rows ? width : 1, size = 2 * r + 1
        var out = self
        values.withUnsafeBufferPointer { source in
            let input = UncheckedPointer(UnsafeMutablePointer(mutating: source.baseAddress!))
            out.write { target in
                let base = UncheckedPointer(target)
                parallelRows(0..<lines) { line in
                    let start = line * lineStep
                    func at(_ i: Int) -> Int { Int(input.pointer[start + clamp(i, 0, count - 1) * step]) }
                    var sum = 0
                    for i in -r...r { sum += at(i) }
                    for i in 0..<count {
                        base.pointer[start + i * step] = UInt8((sum + r) / size)
                        sum += at(i + r + 1) - at(i - r)
                    }
                }
            }
        }
        return out
    }

    struct Refine: Hashable { var smooth = 0.0, feather = 0.0, contrast = 0.0, shift = 0.0 }

    /// Select and Mask's edge sliders. Contrast and shift are 0...1 and -1...1.
    func refined(_ r: Refine) -> Mask {
        var out = self
        if r.smooth > 0 { out = out.feathered(r.smooth).contrasted(0.9, 0) }
        if r.shift != 0 { out = out.grown(by: Int((r.shift * 20).rounded())) }
        if r.feather > 0 { out = out.feathered(r.feather) }
        return r.contrast > 0 ? out.contrasted(r.contrast, 0) : out
    }

    private func contrasted(_ amount: Double, _ shift: Double) -> Mask {
        let gain = 1 / max(0.02, 1 - amount)
        let table = (0..<256).map { UInt8((clamp01((Double($0) / 255 - 0.5 + shift) * gain + 0.5) * 255).rounded()) }
        return Mask(width: width, height: height, values: values.map { table[Int($0)] })
    }

    /// A band along the edge.
    func border(_ size: Int) -> Mask { grown(by: max(1, size / 2)).combined(with: grown(by: -max(1, size - size / 2)), .subtract) }

    /// Another size, by nearest pixel going up and average-free bilinear otherwise.
    func resized(width w: Int, height h: Int) -> Mask {
        guard w != width || h != height else { return self }
        var out = Mask(width: w, height: h)
        let sx = Double(width) / Double(w), sy = Double(height) / Double(h), sw = width, sh = height
        values.withUnsafeBufferPointer { source in
            let input = UncheckedPointer(UnsafeMutablePointer(mutating: source.baseAddress!))
            out.write { target in
                let base = UncheckedPointer(target)
                parallelRows(0..<h) { y in
                    let fy = clamp((Double(y) + 0.5) * sy - 0.5, 0, Double(sh - 1)), y0 = Int(fy), y1 = min(sh - 1, y0 + 1), ty = fy - Double(y0)
                    for x in 0..<w {
                        let fx = clamp((Double(x) + 0.5) * sx - 0.5, 0, Double(sw - 1)), x0 = Int(fx), x1 = min(sw - 1, x0 + 1), tx = fx - Double(x0)
                        let top = mix(Double(input.pointer[y0 * sw + x0]), Double(input.pointer[y0 * sw + x1]), tx)
                        let bottom = mix(Double(input.pointer[y1 * sw + x0]), Double(input.pointer[y1 * sw + x1]), tx)
                        base.pointer[y * w + x] = UInt8(mix(top, bottom, ty).rounded())
                    }
                }
            }
        }
        return out
    }

    /// The mask with everything moved, cropped or padded into another box of the same scale.
    func cropped(to r: IntRect, fill: UInt8 = 0) -> Mask {
        var out = Mask(width: r.width, height: r.height, fill: fill)
        let part = r.intersection(IntRect(x: 0, y: 0, width: width, height: height))
        guard !part.isEmpty else { return out }
        out.write { target in
            for y in part.y..<part.maxY {
                for x in part.x..<part.maxX { target[(y - r.y) * r.width + x - r.x] = values[y * width + x] }
            }
        }
        return out
    }
}

/// Snaps a point to the strongest edge near it: the magnetic lasso.
struct EdgeMap: Sendable {
    let width: Int, height: Int
    private let strength: [UInt8]

    init(_ image: Bitmap) {
        let w = image.width, h = image.height
        width = w; height = h
        var out = [UInt8](repeating: 0, count: w * h)
        image.data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
            let px = UncheckedPointer(UnsafeMutablePointer(mutating: raw.bindMemory(to: UInt8.self).baseAddress!))
            out.withUnsafeMutableBufferPointer { target in
                let base = UncheckedPointer(target.baseAddress!)
                parallelRows(1..<max(1, h - 1)) { y in
                    func light(_ x: Int, _ y: Int) -> Int { let p = px.pointer + (y * w + x) * 4; return (Int(p[0]) * 54 + Int(p[1]) * 183 + Int(p[2]) * 19) >> 8 }
                    guard w > 2 else { return }
                    for x in 1..<w - 1 {
                        let gx = light(x + 1, y - 1) + 2 * light(x + 1, y) + light(x + 1, y + 1) - light(x - 1, y - 1) - 2 * light(x - 1, y) - light(x - 1, y + 1)
                        let gy = light(x - 1, y + 1) + 2 * light(x, y + 1) + light(x + 1, y + 1) - light(x - 1, y - 1) - 2 * light(x, y - 1) - light(x + 1, y - 1)
                        base.pointer[y * w + x] = UInt8(min(255, (abs(gx) + abs(gy)) / 3))
                    }
                }
            }
        }
        strength = out
    }

    func snap(_ p: Point, radius: Double) -> Point {
        let r = Int(radius.rounded(.up)), cx = Int(p.x), cy = Int(p.y)
        var best = p, score = 24.0
        for y in max(0, cy - r)..<max(max(0, cy - r), min(height, cy + r + 1)) {
            for x in max(0, cx - r)..<max(max(0, cx - r), min(width, cx + r + 1)) {
                let d = Point(Double(x) + 0.5, Double(y) + 0.5) - p
                guard d.length <= radius else { continue }
                let value = Double(strength[y * width + x]) * (1 - 0.5 * d.length / max(1, radius))
                if value > score { score = value; best = Point(Double(x) + 0.5, Double(y) + 0.5) }
            }
        }
        return best
    }
}
