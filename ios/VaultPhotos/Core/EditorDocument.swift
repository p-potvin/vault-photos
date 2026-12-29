import Foundation

/// Where a layer sits: maps its own pixels onto the document. x' = a x + c y + tx, y' = b x + d y + ty.
struct Affine: Hashable, Codable {
    var a = 1.0, b = 0.0, c = 0.0, d = 1.0, tx = 0.0, ty = 0.0

    static let identity = Affine()
    static func translation(_ x: Double, _ y: Double) -> Affine { Affine(tx: x, ty: y) }
    static func scale(_ x: Double, _ y: Double) -> Affine { Affine(a: x, d: y) }
    static func rotation(_ r: Double) -> Affine { Affine(a: cos(r), b: sin(r), c: -sin(r), d: cos(r)) }

    /// This, then `next`.
    func then(_ n: Affine) -> Affine {
        Affine(a: a * n.a + b * n.c, b: a * n.b + b * n.d, c: c * n.a + d * n.c, d: c * n.b + d * n.d,
               tx: tx * n.a + ty * n.c + n.tx, ty: tx * n.b + ty * n.d + n.ty)
    }

    /// The same change made around a point instead of the corner.
    func around(_ p: Point) -> Affine { Affine.translation(-p.x, -p.y).then(self).then(.translation(p.x, p.y)) }

    func apply(_ p: Point) -> Point { Point(a * p.x + c * p.y + tx, b * p.x + d * p.y + ty) }

    var determinant: Double { a * d - b * c }

    var inverse: Affine {
        let k = determinant
        guard abs(k) > 1e-12 else { return .identity }
        return Affine(a: d / k, b: -b / k, c: -c / k, d: a / k, tx: (c * ty - d * tx) / k, ty: (b * tx - a * ty) / k)
    }

    /// A move by whole pixels, which needs no resampling.
    var wholePixelOffset: (x: Int, y: Int)? {
        guard abs(a - 1) < 1e-9, abs(d - 1) < 1e-9, abs(b) < 1e-9, abs(c) < 1e-9, abs(tx - tx.rounded()) < 1e-6, abs(ty - ty.rounded()) < 1e-6 else { return nil }
        return (Int(tx.rounded()), Int(ty.rounded()))
    }

    var size: Double { abs(determinant).squareRoot() }
    var angle: Double { atan2(b, a) }
}

enum Blend: String, CaseIterable, Identifiable, Codable {
    case normal, multiply, screen, overlay, darken, lighten
    case colorDodge = "color-dodge", colorBurn = "color-burn", hardLight = "hard-light", softLight = "soft-light"
    case difference, exclusion, hue, saturation, color, luminosity
    var id: String { rawValue }
}

struct TextSpec: Hashable, Codable {
    var text = "Text"
    var font = "System"
    var size = 96.0
    var bold = true
    var italic = false
    var color = "#ffffff"
    var strokeColor = "#000000"
    var strokeWidth = 0.0
    var align = "left"
    /// Clear space around the words, so that an outline isn't cut.
    var padding: Double { max(4, strokeWidth + size * 0.15) }
}

struct ShapeSpec: Hashable, Codable {
    enum Kind: String, CaseIterable, Identifiable, Codable { case rect, ellipse, line, arrow, callout; var id: String { rawValue } }
    var kind = Kind.rect
    var a = Point(0, 0), b = Point(100, 100)
    var stroke = "#ff3355"
    var fill = "transparent"
    var width = 8.0
    var label = ""
    var padding: Double { max(4, width * 3) }
}

struct Layer: Identifiable, Hashable, @unchecked Sendable {
    enum Content: Hashable {
        case raster(Bitmap)
        case adjustment(AdjustParams)
        case text(TextSpec)
        case shape(ShapeSpec)

        static func == (l: Content, r: Content) -> Bool {
            switch (l, r) {
            case (.raster(let a), .raster(let b)): return a === b
            case (.adjustment(let a), .adjustment(let b)): return a == b
            case (.text(let a), .text(let b)): return a == b
            case (.shape(let a), .shape(let b)): return a == b
            default: return false
            }
        }

        func hash(into hasher: inout Hasher) {
            switch self {
            case .raster(let image): hasher.combine(ObjectIdentifier(image))
            case .adjustment(let params): hasher.combine(params)
            case .text(let spec): hasher.combine(spec)
            case .shape(let spec): hasher.combine(spec)
            }
        }
    }

    var id = UUID().uuidString
    var name: String
    var content: Content
    var transform = Affine.identity
    var visible = true
    var opacity = 1.0
    var blend = Blend.normal
    var clipped = false
    var locked = false
    /// As big as the document, and in its pixels.
    var mask: Mask?
    var maskEnabled = true

    init(id: String = UUID().uuidString, name: String, content: Content, transform: Affine = .identity) {
        self.id = id; self.name = name; self.content = content; self.transform = transform
    }

    var bitmap: Bitmap? { if case .raster(let image) = content { return image } else { return nil } }
    var isAdjustment: Bool { if case .adjustment = content { return true } else { return false } }

    // A mask is millions of bytes: hashing one for SwiftUI would cost more than drawing it
    static func == (l: Layer, r: Layer) -> Bool {
        l.id == r.id && l.name == r.name && l.content == r.content && l.transform == r.transform && l.visible == r.visible && l.opacity == r.opacity
            && l.blend == r.blend && l.clipped == r.clipped && l.locked == r.locked && l.maskEnabled == r.maskEnabled && l.mask == r.mask
    }
    func hash(into hasher: inout Hasher) { hasher.combine(id); hasher.combine(content); hasher.combine(transform) }
}

struct SavedSelection: Identifiable, Hashable { var id = UUID().uuidString; var name: String; var mask: Mask }

// MARK: - Paths

struct PathPoint: Codable, Hashable {
    var x, y, inX, inY, outX, outY: Double
    init(_ p: Point) { x = p.x; y = p.y; inX = p.x; inY = p.y; outX = p.x; outY = p.y }
    var anchor: Point { Point(x, y) }

    mutating func map(_ t: Affine) {
        let p = t.apply(anchor), i = t.apply(Point(inX, inY)), o = t.apply(Point(outX, outY))
        x = p.x; y = p.y; inX = i.x; inY = i.y; outX = o.x; outY = o.y
    }

    /// Pulls a smooth handle out of the anchor; the other side mirrors it.
    mutating func pull(to p: Point) { outX = p.x; outY = p.y; inX = 2 * x - p.x; inY = 2 * y - p.y }
}

struct Subpath: Codable, Hashable {
    var closed = false
    var points: [PathPoint] = []

    var flattened: [Point] {
        guard let first = points.first else { return [] }
        var out = [first.anchor]
        for i in 0..<(closed ? points.count : points.count - 1) {
            let a = points[i], b = points[(i + 1) % points.count]
            let p0 = a.anchor, p1 = Point(a.outX, a.outY), p2 = Point(b.inX, b.inY), p3 = b.anchor
            let straight = p0 == p1 && p2 == p3
            let steps = straight ? 1 : clamp(Int(((p1 - p0).length + (p2 - p1).length + (p3 - p2).length) / 2), 4, 400)
            for step in 1...steps {
                let t = Double(step) / Double(steps), s = 1 - t
                out.append(p0 * (s * s * s) + p1 * (3 * s * s * t) + p2 * (3 * s * t * t) + p3 * (t * t * t))
            }
        }
        return out
    }
}

struct VectorPath: Codable, Hashable, Identifiable {
    var id = UUID().uuidString
    var name: String
    var subpaths: [Subpath] = []

    mutating func map(_ t: Affine) { for s in subpaths.indices { for p in subpaths[s].points.indices { subpaths[s].points[p].map(t) } } }
}

// MARK: - Document

/// The whole picture as a value: an undo step is simply an older one. Pictures inside are shared, never copied.
struct EditorDocument: Hashable, @unchecked Sendable {
    var width: Int
    var height: Int
    var name: String
    var wideGamut = false
    /// Bottom first.
    var layers: [Layer]
    var activeID: String?
    var selection: Mask?
    var savedSelections: [SavedSelection] = []
    var paths: [VectorPath] = []
    /// The original file's date, place and camera, packed by the app: an export gives them back.
    var origin: Data?

    init(name: String, image: Bitmap, wideGamut: Bool = false) {
        let layer = Layer(name: "Background", content: .raster(image))
        self.name = name; self.wideGamut = wideGamut
        width = image.width; height = image.height; layers = [layer]; activeID = layer.id
    }

    init(name: String, width: Int, height: Int, layers: [Layer] = []) {
        self.name = name; self.width = width; self.height = height; self.layers = layers; activeID = layers.last?.id
    }

    var rect: IntRect { IntRect(x: 0, y: 0, width: width, height: height) }
    var center: Point { Point(Double(width) / 2, Double(height) / 2) }
    var activeIndex: Int? { layers.firstIndex { $0.id == activeID } }
    var active: Layer? { activeIndex.map { layers[$0] } }

    mutating func update(_ id: String?, _ change: (inout Layer) -> Void) {
        if let i = layers.firstIndex(where: { $0.id == id }) { change(&layers[i]) }
    }

    /// Adds a layer above the active one and makes it the active one.
    mutating func insert(_ layer: Layer) {
        layers.insert(layer, at: activeIndex.map { $0 + 1 } ?? layers.count)
        activeID = layer.id
    }

    mutating func remove(_ id: String) {
        guard layers.count > 1, let i = layers.firstIndex(where: { $0.id == id }) else { return }
        layers.remove(at: i)
        if activeID == id { activeID = layers[max(0, i - 1)].id }
    }

    mutating func duplicate(_ id: String) {
        guard let i = layers.firstIndex(where: { $0.id == id }) else { return }
        var copy = layers[i]
        copy.id = UUID().uuidString
        copy.name += " copy"
        layers.insert(copy, at: i + 1)
        activeID = copy.id
    }

    /// Changes the canvas: everything on it moves with `t`, then it is cut or padded to the new size.
    mutating func transformCanvas(_ t: Affine, width newWidth: Int, height newHeight: Int) {
        for i in layers.indices {
            if !layers[i].isAdjustment { layers[i].transform = layers[i].transform.then(t) }
            layers[i].mask = layers[i].mask?.transformed(t, width: newWidth, height: newHeight, outside: 255)
        }
        selection = selection?.transformed(t, width: newWidth, height: newHeight, outside: 0)
        for i in savedSelections.indices { savedSelections[i].mask = savedSelections[i].mask.transformed(t, width: newWidth, height: newHeight, outside: 0) }
        for i in paths.indices { paths[i].map(t) }
        width = newWidth
        height = newHeight
    }

    /// Crops to a box after turning the picture by `angle` (radians) around its centre.
    mutating func crop(to box: IntRect, angle: Double = 0) {
        let turned = angle == 0 ? Affine.identity : Affine.rotation(angle).around(center)
        transformCanvas(turned.then(.translation(-Double(box.x), -Double(box.y))), width: max(1, box.width), height: max(1, box.height))
    }

    mutating func rotateRight() { transformCanvas(Affine(a: 0, b: 1, c: -1, d: 0, tx: Double(height), ty: 0), width: height, height: width) }
    mutating func rotateLeft() { transformCanvas(Affine(a: 0, b: -1, c: 1, d: 0, tx: 0, ty: Double(width)), width: height, height: width) }
    mutating func flip(horizontal: Bool) {
        transformCanvas(horizontal ? Affine(a: -1, tx: Double(width)) : Affine(d: -1, ty: Double(height)), width: width, height: height)
    }

    mutating func resize(width w: Int, height h: Int) {
        transformCanvas(.scale(Double(w) / Double(width), Double(h) / Double(height)), width: w, height: h)
    }

    /// The largest upright box that a turn by `angle` leaves full.
    static func straightenedSize(width: Double, height: Double, angle: Double) -> (Double, Double) {
        let s = abs(sin(angle)), c = abs(cos(angle)), long = max(width, height), short = min(width, height)
        guard long > 0, short > 0 else { return (0, 0) }
        if short <= 2 * s * c * long || abs(s - c) < 1e-10 {
            let half = short / 2
            return width >= height ? (half / s, half / c) : (half / c, half / s)
        }
        let k = c * c - s * s
        return ((width * c - height * s) / k, (height * c - width * s) / k)
    }

    /// The pictures of its layers.
    var pictures: Set<ObjectIdentifier> { Set(layers.compactMap { $0.bitmap.map(ObjectIdentifier.init) }) }

    /// The bytes of its pictures and masks, by where they sit in memory: what two documents share has the same place.
    var storage: [UInt: Int] {
        var out: [UInt: Int] = [:]
        for case .raster(let image) in layers.map(\.content) { out[UInt(bitPattern: ObjectIdentifier(image))] = image.data.count }
        for mask in layers.compactMap(\.mask) + [selection].compactMap({ $0 }) + savedSelections.map(\.mask) { out[mask.address] = mask.values.count }
        return out
    }
}

extension Mask {
    /// Moved by `t` into a box of another size.
    func transformed(_ t: Affine, width w: Int, height h: Int, outside: UInt8) -> Mask {
        if t == .identity && w == width && h == height { return self }
        if let offset = t.wholePixelOffset { return cropped(to: IntRect(x: -offset.x, y: -offset.y, width: w, height: h), fill: outside) }
        let back = t.inverse, sw = width, sh = height
        var out = Mask(width: w, height: h, fill: outside)
        values.withUnsafeBufferPointer { source in
            let input = UncheckedPointer(UnsafeMutablePointer(mutating: source.baseAddress!))
            out.write { target in
                let base = UncheckedPointer(target)
                parallelRows(0..<h) { y in
                    for x in 0..<w {
                        let p = back.apply(Point(Double(x) + 0.5, Double(y) + 0.5)) - Point(0.5, 0.5)
                        guard p.x > -1, p.y > -1, p.x < Double(sw), p.y < Double(sh) else { continue }
                        let x0 = Int(p.x.rounded(.down)), y0 = Int(p.y.rounded(.down)), tx = p.x - Double(x0), ty = p.y - Double(y0)
                        func at(_ xx: Int, _ yy: Int) -> Double { Double(input.pointer[clamp(yy, 0, sh - 1) * sw + clamp(xx, 0, sw - 1)]) }
                        base.pointer[y * w + x] = UInt8(mix(mix(at(x0, y0), at(x0 + 1, y0), tx), mix(at(x0, y0 + 1), at(x0 + 1, y0 + 1), tx), ty).rounded())
                    }
                }
            }
        }
        return out
    }
}

/// Undo and redo, with a ceiling on the pixels it keeps alive.
struct History {
    struct Step: Identifiable { let id = UUID(); var name: String; var document: EditorDocument }
    private(set) var steps: [Step]
    private(set) var index = 0
    var byteLimit = 700_000_000

    init(_ document: EditorDocument) { steps = [Step(name: "Open", document: document)] }

    var canUndo: Bool { index > 0 }
    var canRedo: Bool { index < steps.count - 1 }
    var current: EditorDocument { steps[index].document }

    mutating func push(_ name: String, _ document: EditorDocument) {
        steps.removeLast(steps.count - 1 - index)
        steps.append(Step(name: name, document: document))
        while steps.count > 2 && (steps.count > 60 || bytes > byteLimit) { steps.removeFirst() }
        index = steps.count - 1
    }

    /// A slider being dragged stays one step.
    mutating func replaceCurrent(_ document: EditorDocument) { steps[index].document = document }

    mutating func go(to i: Int) { if steps.indices.contains(i) { index = i } }

    private var bytes: Int {
        var all: [UInt: Int] = [:]
        for step in steps { all.merge(step.document.storage) { a, _ in a } }
        return all.values.reduce(0, +)
    }
}
