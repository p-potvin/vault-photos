import SwiftUI

enum Tool: String, CaseIterable, Identifiable {
    case move, select, crop, adjust, looks, effects, retouch, paint, text, shape, path, ai
    var id: String { rawValue }

    var title: LocalizedStringKey {
        switch self {
        case .move: return "Move"
        case .select: return "Select"
        case .crop: return "Crop"
        case .adjust: return "Adjust"
        case .looks: return "Looks"
        case .effects: return "Effects"
        case .retouch: return "Retouch"
        case .paint: return "Paint"
        case .text: return "Text"
        case .shape: return "Shapes"
        case .path: return "Pen"
        case .ai: return "AI"
        }
    }

    var icon: String {
        switch self {
        case .move: return "arrow.up.and.down.and.arrow.left.and.right"
        case .select: return "lasso"
        case .crop: return "crop.rotate"
        case .adjust: return "slider.horizontal.3"
        case .looks: return "camera.filters"
        case .effects: return "wand.and.rays"
        case .retouch: return "bandage"
        case .paint: return "paintbrush.pointed"
        case .text: return "textformat"
        case .shape: return "square.on.circle"
        case .path: return "point.topleft.down.to.point.bottomright.curvepath"
        case .ai: return "sparkles"
        }
    }
}

enum SelectMode: String, CaseIterable, Identifiable {
    case object = "Object", box = "Object in a box", lasso = "Lasso", magnetic = "Magnetic", wand = "Wand", brush = "Brush", rectangle = "Rectangle", ellipse = "Ellipse"
    var id: String { rawValue }
    var icon: String {
        switch self {
        case .object: return "hand.tap"
        case .box: return "viewfinder"
        case .lasso: return "lasso"
        case .magnetic: return "lasso.badge.sparkles"
        case .wand: return "wand.and.stars"
        case .brush: return "paintbrush"
        case .rectangle: return "rectangle.dashed"
        case .ellipse: return "circle.dashed"
        }
    }
}

enum RetouchMode: String, CaseIterable, Identifiable {
    case remove = "Remove", heal = "Heal", clone = "Clone", redEye = "Red eye", dodge = "Lighten", burn = "Darken", saturate = "Saturate", desaturate = "Desaturate"
    case blur = "Blur", sharpen = "Sharpen", smudge = "Smudge", push = "Push", bloat = "Bloat", pucker = "Pucker", twirl = "Twirl"
    var id: String { rawValue }
    var icon: String {
        switch self {
        case .remove: return "eraser.line.dashed"
        case .heal: return "bandage"
        case .clone: return "square.on.square"
        case .redEye: return "eye"
        case .dodge: return "sun.max"
        case .burn: return "moon"
        case .saturate: return "drop.fill"
        case .desaturate: return "drop"
        case .blur: return "aqi.medium"
        case .sharpen: return "triangle"
        case .smudge: return "hand.point.up.left"
        case .push: return "hand.draw"
        case .bloat: return "arrow.up.left.and.arrow.down.right"
        case .pucker: return "arrow.down.right.and.arrow.up.left"
        case .twirl: return "tornado"
        }
    }
}

enum PaintMode: String, CaseIterable, Identifiable {
    case brush = "Brush", eraser = "Eraser", bucket = "Bucket", gradient = "Gradient", radial = "Radial gradient", eyedropper = "Eyedropper", hide = "Mask: hide", reveal = "Mask: reveal"
    var id: String { rawValue }
    var icon: String {
        switch self {
        case .brush: return "paintbrush.pointed"
        case .eraser: return "eraser"
        case .bucket: return "paintbrush"
        case .gradient: return "square.lefthalf.filled"
        case .radial: return "circle.lefthalf.filled"
        case .eyedropper: return "eyedropper"
        case .hide: return "eye.slash"
        case .reveal: return "eye"
        }
    }
}

/// Where the document sits in the view, in points.
struct Viewport: Equatable {
    var scale = 1.0
    var origin = CGPoint.zero
    func toDocument(_ p: CGPoint) -> Point { Point((p.x - origin.x) / scale, (p.y - origin.y) / scale) }
    func toView(_ p: Point) -> CGPoint { CGPoint(x: p.x * scale + origin.x, y: p.y * scale + origin.y) }
}

/// One open picture: the document, the tool in hand, and everything a tool can ask for.
@MainActor @Observable
final class EditorModel {
    let app: AppModel
    let renderer = Renderer()
    /// Up to 24 MP is edited at full size: a layer takes 4 bytes a pixel and the phone has to hold several.
    static let maxPixels = 24_000_000

    var document: EditorDocument { didSet { if document != oldValue { canvasVersion += 1 } } }
    private(set) var history: History
    private(set) var savedAt: Int?
    private(set) var canvasVersion = 0
    var projectURL: URL?
    var reduced = false

    var tool = Tool.adjust { didSet { if tool != oldValue { toolChanged(from: oldValue) } } }
    var selectMode = SelectMode.object
    var combine = Mask.Combine.replace
    var tolerance = 32.0
    var contiguous = true
    var retouchMode = RetouchMode.heal
    var toneRange = Retouch.Range.midtones
    var paintMode = PaintMode.brush
    var brushSize = 40.0       // points on the screen: zooming in makes the brush finer
    var brushHardness = 0.6
    var brushOpacity = 1.0
    var color = Color.white
    var secondColor = Color.black
    var shape = ShapeSpec.Kind.arrow
    var shapeWidth = 8.0
    var shapeFilled = false
    var cloneSource: Point?
    var showMask = false

    var viewport = Viewport()
    var viewSize = CGSize.zero
    /// The line being drawn, in document pixels.
    private(set) var stroke: [Point] = []
    private(set) var dragStart: Point?
    private(set) var dragNow: Point?
    private var lastDab: Point?
    private var cloneOffset: Point?
    private var transformStart: Affine?

    var crop: CGRect?
    var cropAngle = 0.0
    var cropRatio: Double?
    private var cropHandle: (x: Int, y: Int)?
    private var cropStart: CGRect?

    var pen: [PathPoint] = []
    var penClosed = false

    struct Work: Identifiable { let id = UUID(); var title: LocalizedStringKey; var task: Task<Void, Never>? }
    private(set) var work: Work?
    /// Leaves by itself after a while; nothing is lost by missing it.
    var message: String? { didSet { fadeMessage() } }
    @ObservationIgnored private var fading: Task<Void, Never>?
    /// Where the messages lie over the picture: a finger there is not meant for the picture.
    @ObservationIgnored var noticeArea = CGRect.zero
    var editingText: String?
    var adjusting = false
    @ObservationIgnored var session: (picture: EditorDocument, id: String, scale: Double)?
    @ObservationIgnored private var edges: (picture: EditorDocument, map: EdgeMap, scale: Double)?
    @ObservationIgnored private var queue: Task<Void, Never>?
    /// The project being written, and the wait before the next time it is by itself.
    private(set) var writing: Task<Void, Error>?
    @ObservationIgnored private var saveWait: Task<Void, Never>?
    /// The last time a save is worth a word: one that was asked for, or the first by itself.
    private(set) var savedNote: String?
    @ObservationIgnored private var noteFade: Task<Void, Never>?
    /// Changes still being made, the last one at the end.
    private var pending: [(id: UUID, task: Task<Void, Never>)] = []
    /// A colour being picked, which becomes one step once it rests.
    private var settling: Task<Void, Never>?
    @ObservationIgnored private var closed = false
    /// Where unsaved work is kept while the app is in the background.
    @ObservationIgnored private var recovery = AppModel.newRecoveryFile()

    /// `saved`: the document is what a file holds already.
    init(app: AppModel, document: EditorDocument, saved: Bool = true) {
        self.app = app
        self.document = document
        history = History(document)
        savedAt = saved ? 0 : nil
    }

    // MARK: History

    var dirty: Bool { savedAt != history.index || !pending.isEmpty || settling != nil }

    func commit(_ name: String) {
        settling?.cancel(); settling = nil
        guard document != history.current else { return }
        if let savedAt, savedAt > history.index { self.savedAt = nil }
        let trimmedBefore = history.steps.count
        history.push(name, document)
        // Dropped old steps move every index, so a saved mark can no longer be trusted
        if history.steps.count <= trimmedBefore && history.index < trimmedBefore, savedAt != nil { savedAt = nil }
        renderer.trim(to: document)
        saveSoon()
    }

    var canUndo: Bool { work == nil && (history.canUndo || !pending.isEmpty || settling != nil) }
    var canRedo: Bool { work == nil && history.canRedo && pending.isEmpty && settling == nil }

    /// Takes back the last thing done, also when that is still being worked out.
    func undo() {
        guard canUndo else { return }
        flush()
        if let last = pending.popLast() {
            last.task.cancel()
            // A layer made for it goes too; which layer is active stays
            if pending.isEmpty { restore() }
            return
        }
        if history.canUndo { go(history.index - 1) }
    }

    func redo() { if canRedo { go(history.index + 1) } }

    func go(_ i: Int) {
        flush()
        pending.forEach { $0.task.cancel() }
        pending = []
        history.go(to: i)
        document = history.current
        resetCrop()
        saveSoon()
    }

    private func restore() {
        let active = document.activeID
        document = history.current
        if document.layers.contains(where: { $0.id == active }) { document.activeID = active }
    }

    /// Makes the step for a colour that was just picked.
    private func flush() { if settling != nil { commit(String(localized: "Adjust")) } }

    /// The colour picker reports every colour the finger passes, and no end: the step is made when it has rested.
    func settleSoon() {
        settling?.cancel()
        settling = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(700))
            if !Task.isCancelled { self?.flush() }
        }
    }

    /// Waits for the changes still being made, so that a file has them.
    func settled() async {
        flush()
        while let last = pending.last { await last.task.value }
    }

    // MARK: Changing things

    /// Runs a change off the main thread on the latest document, one after the other. Should the document change meanwhile
    /// (a slider, another layer), the change is made again on the new one, so nothing is lost.
    /// `after` holds the title back for that long: a quick change shows none.
    func edit(_ name: String, _ title: LocalizedStringKey? = nil, after delay: Duration = .zero, _ change: @escaping @Sendable (EditorDocument) throws -> EditorDocument) {
        flush()
        let before = queue, id = UUID()
        let task = Task { [weak self] in
            await before?.value
            guard let self else { return }
            defer { pending.removeAll { $0.id == id } }
            do {
                for _ in 0..<5 where !Task.isCancelled {
                    let start = document
                    let out = try await Task.detached(priority: .userInitiated) { try change(start) }.value
                    guard !Task.isCancelled else { break }
                    if document == start { document = out; commit(name); break }
                }
            } catch { message = words(for: error) }
        }
        queue = task
        pending.append((id, task))
        if let title { show(title, task, after: delay) }
    }

    private func show(_ title: LocalizedStringKey, _ task: Task<Void, Never>, after delay: Duration = .zero) {
        let item = Work(title: title, task: task)
        if delay == .zero { work = item }
        Task {
            let late = Task { try? await Task.sleep(for: delay); if delay != .zero && !Task.isCancelled && work == nil { work = item } }
            await task.value
            late.cancel()
            if work?.id == item.id { work = nil }
        }
    }

    /// A call to the PC, or anything long: shown with a stop button.
    func run(_ title: LocalizedStringKey, _ body: @escaping @MainActor () async throws -> Void) {
        guard work == nil else { return }
        flush()
        message = nil
        let before = queue
        let task = Task { [weak self] in
            await before?.value
            do { try await body() } catch is CancellationError {} catch { if !Task.isCancelled { self?.message = words(for: error) } }
        }
        queue = task
        show(title, task)
    }

    func stop() { work?.task?.cancel(); work = nil; queue = nil }

    /// The editor is closing: nothing of it is wanted any more, and neither is the copy kept for a crash.
    func close() {
        closed = true
        stop()
        settling?.cancel()
        saveWait?.cancel()
        pending.forEach { $0.task.cancel() }
        app.dropRecovery(recovery)
    }

    /// Changes that are instant: names, order, opacity, a finished slider.
    func change(_ name: String, _ body: (inout EditorDocument) -> Void) { body(&document); commit(name) }

    func resetBrush() { brushSize = 40; brushHardness = 0.6; brushOpacity = 1; tolerance = 32 }

    // MARK: The adjustment in hand

    /// The adjustment layer the sliders work on: the active one, or the topmost that is directly above the active layer.
    var adjustmentID: String? {
        if let active = document.active, active.isAdjustment { return active.id }
        guard let i = document.activeIndex, i + 1 < document.layers.count, document.layers[i + 1].isAdjustment else { return nil }
        return document.layers[i + 1].id
    }

    var params: AdjustParams {
        get { if case .adjustment(let p)? = document.layers.first(where: { $0.id == adjustmentID })?.content { return p } else { return AdjustParams() } }
        set {
            if let id = adjustmentID { document.update(id) { $0.content = .adjustment(newValue) } } else {
                // The first slider makes the layer; what is selected becomes its mask
                var layer = Layer(name: String(localized: "Adjustments"), content: .adjustment(newValue))
                layer.mask = document.selection
                document.insert(layer)
            }
        }
    }

    func autoEnhance() {
        let below = document, renderer = renderer, id = adjustmentID
        run("Enhancing") { [self] in
            let auto = await Task.detached { AdjustParams.autoEnhance(renderer.preview({ var d = below; if let id { d.update(id) { $0.visible = false } }; return d }(), side: 512)) }.value
            params = params.enhanced(by: auto)
            commit(String(localized: "Auto enhance"))
        }
    }

    // MARK: Tool changes

    private func toolChanged(from old: Tool) {
        stroke = []; dragStart = nil; dragNow = nil
        if old == .crop { resetCrop() }
        if tool == .crop { crop = CGRect(x: 0, y: 0, width: document.width, height: document.height) }
        if old == .path && !pen.isEmpty { finishPath() }
    }

    /// A taller or shorter panel keeps what someone zoomed in on where it was.
    func resized(to size: CGSize) {
        let old = viewSize, fitted = old.width > 0 ? fittedScale(old) : 0
        viewSize = size
        if old.width <= 0 || viewport.scale <= fitted * 1.001 { return fit() }
        viewport.origin.x += (size.width - old.width) / 2
        viewport.origin.y += (size.height - old.height) / 2
    }

    private func fittedScale(_ size: CGSize) -> Double { max(0.001, min((size.width - 24) / Double(document.width), (size.height - 24) / Double(document.height))) }

    func fit() {
        guard viewSize.width > 0, viewSize.height > 0 else { return }
        let k = fittedScale(viewSize)
        viewport = Viewport(scale: k, origin: CGPoint(x: (viewSize.width - Double(document.width) * k) / 2, y: (viewSize.height - Double(document.height) * k) / 2))
    }

    func zoom(by k: Double, around p: CGPoint) {
        let smallest = min(viewSize.width / Double(document.width), viewSize.height / Double(document.height)) * 0.3
        let scale = min(40, max(smallest, viewport.scale * k)), real = scale / viewport.scale
        viewport.origin = CGPoint(x: p.x - (p.x - viewport.origin.x) * real, y: p.y - (p.y - viewport.origin.y) * real)
        viewport.scale = scale
    }

    func pan(_ d: CGPoint) {
        let w = Double(document.width) * viewport.scale, h = Double(document.height) * viewport.scale, keep = 60.0
        viewport.origin.x = min(viewSize.width - keep, max(keep - w, viewport.origin.x + d.x))
        viewport.origin.y = min(viewSize.height - keep, max(keep - h, viewport.origin.y + d.y))
    }

    // MARK: Pointer

    /// Whether one finger works the tool; otherwise it moves the picture.
    var fingerDraws: Bool {
        switch tool {
        case .select, .crop, .retouch, .paint, .shape, .path: return true
        case .move, .text: return document.active.map { !$0.isAdjustment && !$0.locked } ?? false
        case .adjust, .looks, .effects, .ai: return false
        }
    }

    var brushRadius: Double { brushSize / 2 / viewport.scale }

    func pointerDown(_ p: Point) {
        guard work == nil else { return }
        dragStart = p; dragNow = p; stroke = [p]
        switch tool {
        case .crop: beginCrop(p)
        case .move, .text: transformStart = document.active?.transform
        case .path: addPenPoint(p)
        default: break
        }
    }

    func pointerMoved(_ p: Point) {
        guard let start = dragStart else { return }
        dragNow = p
        switch tool {
        case .crop: dragCrop(p)
        case .move, .text:
            if let transformStart { let d = p - start; document.update(document.activeID) { $0.transform = transformStart.then(.translation(d.x.rounded(), d.y.rounded())) } }
        case .path:
            if !penClosed, var last = pen.popLast() { if (p - last.anchor).length * viewport.scale > 6 { last.pull(to: p) }; pen.append(last) }
        case .select where selectMode == .magnetic: stroke.append(snap(p))
        default:
            // A point less than a pixel on the screen away adds nothing
            if let last = stroke.last, (p - last).length * viewport.scale >= 1 { stroke.append(p) }
        }
    }

    func pointerCancelled() {
        if let transformStart { document.update(document.activeID) { $0.transform = transformStart } }
        if tool == .path && !pen.isEmpty { pen.removeLast() }
        if let cropStart { crop = cropStart }
        clearPointer()
    }

    private func clearPointer() { stroke = []; dragStart = nil; dragNow = nil; transformStart = nil; cropHandle = nil; cropStart = nil }

    func pointerUp(_ p: Point) {
        guard let start = dragStart else { return }
        let points = stroke, moved = (p - start).length * viewport.scale > 8
        defer { clearPointer() }
        switch tool {
        case .select: finishSelection(points, start, p, moved)
        case .retouch: finishRetouch(points, start, p, moved)
        case .paint: finishPaint(points, start, p, moved)
        case .shape: if moved { addShape(start, p) }
        case .move, .text: if moved { commit(String(localized: "Move")) } else { pick(p) }
        default: break
        }
    }

    /// A tap with the move tool takes the layer under the finger.
    private func pick(_ p: Point) {
        for layer in document.layers.reversed() where layer.visible && !layer.isAdjustment {
            guard let bitmap = renderer.content(layer) else { continue }
            let own = layer.transform.inverse.apply(p)
            if own.x >= 0, own.y >= 0, own.x < Double(bitmap.width), own.y < Double(bitmap.height), bitmap.color(x: Int(own.x), y: Int(own.y)).alpha > 0.1 {
                document.activeID = layer.id
                if tool == .text, case .text = layer.content { editingText = layer.id }
                return
            }
        }
    }

    /// Pinching with the move tool scales and turns the active layer around its middle.
    func transformActive(scale: Double, rotation: Double, began: Bool, ended: Bool) {
        guard let layer = document.active, !layer.isAdjustment, !layer.locked, let bitmap = renderer.content(layer) else { return }
        if began { transformStart = layer.transform }
        guard let transformStart else { return }
        let middle = transformStart.apply(Point(Double(bitmap.width) / 2, Double(bitmap.height) / 2))
        let turn = abs(rotation) < 0.05 ? 0 : rotation
        document.update(layer.id) { $0.transform = transformStart.then(Affine.scale(scale, scale).then(.rotation(turn)).around(middle)) }
        if ended { self.transformStart = nil; settleText(layer.id); commit(String(localized: "Transform")) }
    }

    /// Words that were scaled are drawn anew at their new size, so they stay sharp.
    private func settleText(_ id: String) {
        document.update(id) { layer in
            guard case .text(var spec) = layer.content else { return }
            let k = layer.transform.size
            guard abs(k - 1) > 0.01, k > 0.01, (6...4000).contains(spec.size * k) else { return }
            let corner = layer.transform.apply(Point(spec.padding, spec.padding))
            spec.size *= k; spec.strokeWidth *= k
            layer.content = .text(spec)
            let turned = Affine.scale(1 / k, 1 / k).then(layer.transform), now = turned.apply(Point(spec.padding, spec.padding))
            layer.transform = turned.then(.translation(corner.x - now.x, corner.y - now.y))
        }
    }

    // MARK: Selecting

    func select(_ mask: Mask, _ mode: Mask.Combine? = nil, name: String = String(localized: "Select")) {
        let mode = mode ?? combine
        document.selection = document.selection.map { $0.combined(with: mask, mode) } ?? (mode == .subtract || mode == .intersect ? nil : mask)
        if document.selection?.isEmpty ?? false { document.selection = nil }
        commit(name)
    }

    private func finishSelection(_ points: [Point], _ a: Point, _ b: Point, _ moved: Bool) {
        let w = document.width, h = document.height, mode = combine, renderer = renderer
        func add(_ make: @escaping @Sendable (EditorDocument) -> Mask) {
            edit(String(localized: "Select")) { doc in
                var out = doc
                let mask = make(doc), all = doc.selection.map { $0.combined(with: mask, mode) } ?? (mode == .subtract || mode == .intersect ? nil : mask)
                out.selection = all?.isEmpty ?? true ? nil : all
                return out
            }
        }
        switch selectMode {
        case .object: selectObject(at: b, include: mode != .subtract)
        case .box: if moved { selectObject(in: a, b) }
        case .rectangle: if moved { add { _ in .rectangle(width: w, height: h, from: a, to: b) } } else { deselect() }
        case .ellipse: if moved { add { _ in .ellipse(width: w, height: h, from: a, to: b) } } else { deselect() }
        case .lasso, .magnetic: if moved && points.count > 2 { add { _ in .polygon(width: w, height: h, points) } } else { deselect() }
        case .wand:
            let tolerance = tolerance, contiguous = contiguous
            add { doc in .wand(renderer.merged(doc), seed: b, tolerance: tolerance, contiguous: contiguous) }
        case .brush:
            let stroke = Stroke(points: points, size: brushRadius * 2, hardness: brushHardness), drawMode: Mask.Combine = mode == .replace ? .add : mode
            edit(String(localized: "Select")) { doc in
                var out = doc
                let mask = Coverage(stroke, width: w, height: h)?.mask(width: w, height: h) ?? Mask(width: w, height: h)
                let all = doc.selection.map { $0.combined(with: mask, drawMode) } ?? (drawMode == .add ? mask : nil)
                out.selection = all?.isEmpty ?? true ? nil : all
                return out
            }
        }
    }

    func deselect() { document.selection = nil; commit(String(localized: "Deselect")) }

    func changeSelection(_ name: String, _ body: @escaping @Sendable (Mask) -> Mask) {
        edit(name) { doc in
            var out = doc
            let mask = doc.selection.map(body)
            out.selection = mask?.isEmpty ?? true ? nil : mask
            return out
        }
    }

    private func snap(_ p: Point) -> Point {
        var plain = document
        plain.selection = nil
        if edges?.picture != plain {
            let small = renderer.preview(plain, side: 1600)
            edges = (plain, EdgeMap(small), Double(small.width) / Double(document.width))
        }
        guard let edges else { return p }
        return edges.map.snap(p * edges.scale, radius: max(3, 14 / viewport.scale * edges.scale)) * (1 / edges.scale)
    }

    // MARK: Painting

    /// The layer whose pixels a tool changes. New colour can go on an empty layer above words, a shape or an adjustment
    /// (`blank`); what works on pixels that are there takes the nearest ones below an adjustment.
    private func paintTarget(blank: Bool) -> String? {
        guard let i = document.activeIndex else { return nil }
        var layer = document.layers[i]
        if layer.isAdjustment, !blank, let below = document.layers[..<i].last(where: { $0.visible && $0.bitmap != nil }) { layer = below }
        if layer.locked { message = String(localized: "This layer is locked"); return nil }
        if layer.bitmap != nil { return layer.id }
        guard blank else { message = String(localized: "Choose a layer with pixels first"); return nil }
        document.insert(Layer(name: String(localized: "Paint"), content: .raster(Bitmap(width: document.width, height: document.height))))
        return document.activeID
    }

    private func makeStroke(_ points: [Point]) -> Stroke {
        Stroke(points: points, size: max(1, brushRadius * 2), hardness: brushHardness, opacity: brushOpacity)
    }

    private func apply(_ effect: Retouch.Effect, _ stroke: Stroke, to id: String, _ name: String, _ title: LocalizedStringKey? = nil) {
        let renderer = renderer
        edit(name, title, after: .milliseconds(500)) { doc in
            var out = doc
            guard let layer = doc.layers.first(where: { $0.id == id }) else { return doc }
            let done = Retouch.apply(effect, stroke: stroke, to: renderer.baked(layer, doc), selection: doc.selection)
            out.update(id) { $0.content = .raster(done); $0.transform = .identity }
            return out
        }
    }

    private func finishPaint(_ points: [Point], _ a: Point, _ b: Point, _ moved: Bool) {
        let ink = RGB(color), second = RGB(secondColor), renderer = renderer, opacity = brushOpacity
        switch paintMode {
        case .eyedropper: pickColor(b)
        case .hide, .reveal: paintMask(points, reveal: paintMode == .reveal)
        case .brush: if let id = paintTarget(blank: true) { apply(.paint(ink), makeStroke(points), to: id, String(localized: "Brush")) }
        case .eraser: if let id = paintTarget(blank: false) { apply(.erase, makeStroke(points), to: id, String(localized: "Eraser")) }
        case .bucket:
            guard let id = paintTarget(blank: true) else { return }
            let tolerance = tolerance, contiguous = contiguous
            edit(String(localized: "Fill")) { doc in
                var out = doc
                guard let layer = doc.layers.first(where: { $0.id == id }) else { return doc }
                var area = Mask.wand(renderer.merged(doc), seed: b, tolerance: tolerance, contiguous: contiguous)
                if let selection = doc.selection { area = area.combined(with: selection, .intersect) }
                let done = Retouch.fill(renderer.baked(layer, doc), ink, alphas: (opacity, opacity), through: area)
                out.update(id) { $0.content = .raster(done); $0.transform = .identity }
                return out
            }
        case .gradient, .radial:
            guard moved, let id = paintTarget(blank: true) else { return }
            let radial = paintMode == .radial
            edit(String(localized: "Gradient")) { doc in
                var out = doc
                guard let layer = doc.layers.first(where: { $0.id == id }) else { return doc }
                let done = Retouch.fill(renderer.baked(layer, doc), ink, to: second, a: a, b: b, radial: radial, alphas: (opacity, opacity), through: doc.selection)
                out.update(id) { $0.content = .raster(done); $0.transform = .identity }
                return out
            }
        }
    }

    private func pickColor(_ p: Point) {
        let small = renderer.bitmap(renderer.compose(document), IntRect(x: Int(p.x) - 2, y: Int(p.y) - 2, width: 5, height: 5), documentHeight: document.height)
        let c = small.averageColor(x: 2, y: 2, radius: 2)
        color = Color(red: c.x, green: c.y, blue: c.z)
        paintMode = .brush
    }

    private func paintMask(_ points: [Point], reveal: Bool) {
        guard let id = document.activeID else { return }
        let stroke = makeStroke(points)
        edit(String(localized: "Paint mask")) { doc in
            var out = doc
            out.update(id) { layer in
                guard let cover = Coverage(stroke, width: doc.width, height: doc.height, selection: doc.selection) else { return }
                layer.mask = (layer.mask ?? Mask(width: doc.width, height: doc.height, fill: 255)).combined(with: cover.mask(width: doc.width, height: doc.height), reveal ? .add : .subtract)
                layer.maskEnabled = true
            }
            return out
        }
    }

    // MARK: Retouching

    private func finishRetouch(_ points: [Point], _ a: Point, _ b: Point, _ moved: Bool) {
        if retouchMode == .clone && cloneSource == nil { cloneSource = b; cloneOffset = nil; return }
        if retouchMode == .remove { return removeWithStroke(makeStroke(points)) }
        guard let id = paintTarget(blank: false) else { return }
        let stroke = makeStroke(points), name = String(localized: String.LocalizationValue(retouchMode.rawValue))
        switch retouchMode {
        case .remove: break
        case .heal: apply(.heal, stroke, to: id, name, "Healing")
        case .clone:
            if cloneOffset == nil, let cloneSource { cloneOffset = cloneSource - a }
            if let cloneOffset { apply(.clone(cloneOffset), stroke, to: id, name) }
        case .redEye:
            let r = brushRadius, from = moved ? a : b - Point(r, r), to = moved ? b : b + Point(r, r), renderer = renderer
            edit(name) { doc in
                var out = doc
                guard let layer = doc.layers.first(where: { $0.id == id }) else { return doc }
                let done = Retouch.redEye(renderer.baked(layer, doc), from: from, to: to)
                out.update(id) { $0.content = .raster(done); $0.transform = .identity }
                return out
            }
        case .dodge: apply(.dodge(toneRange), stroke, to: id, name)
        case .burn: apply(.burn(toneRange), stroke, to: id, name)
        case .saturate: apply(.saturate, stroke, to: id, name)
        case .desaturate: apply(.desaturate, stroke, to: id, name)
        case .blur: apply(.blur, stroke, to: id, name)
        case .sharpen: apply(.sharpen, stroke, to: id, name)
        case .smudge: apply(.smudge, stroke, to: id, name)
        case .push: apply(.push, stroke, to: id, name)
        case .bloat: apply(.bloat, stroke, to: id, name)
        case .pucker: apply(.pucker, stroke, to: id, name)
        case .twirl: apply(.twirl(clockwise: true), stroke, to: id, name)
        }
    }

    // MARK: Words, shapes and paths

    func addText() {
        var spec = TextSpec()
        spec.size = (Double(min(document.width, document.height)) / 9).rounded()
        spec.color = UIColor(color).css
        spec.text = String(localized: "Text")
        var layer = Layer(name: spec.text, content: .text(spec))
        if let size = renderer.content(layer) { layer.transform = .translation(((Double(document.width) - Double(size.width)) / 2).rounded(), ((Double(document.height) - Double(size.height)) / 2).rounded()) }
        document.insert(layer)
        commit(String(localized: "Text"))
        editingText = layer.id
    }

    private func addShape(_ a: Point, _ b: Point) {
        let ink = UIColor(color).css
        var spec = ShapeSpec(kind: shape, stroke: ink, fill: shapeFilled ? UIColor(secondColor).css : "transparent", width: max(1, shapeWidth / viewport.scale))
        let pad = spec.padding, corner = Point((min(a.x, b.x) - pad).rounded(), (min(a.y, b.y) - pad).rounded())
        spec.a = a - corner; spec.b = b - corner
        if shape == .callout { spec.label = String(localized: "Note") }
        document.insert(Layer(name: String(localized: String.LocalizationValue(shape.title)), content: .shape(spec), transform: .translation(corner.x, corner.y)))
        commit(String(localized: "Shape"))
        if shape == .callout { editingText = document.activeID }
    }

    private func addPenPoint(_ p: Point) {
        if penClosed { pen = []; penClosed = false }
        if pen.count > 2, let first = pen.first, (first.anchor - p).length * viewport.scale < 22 { penClosed = true; return }
        pen.append(PathPoint(p))
    }

    @discardableResult func finishPath() -> VectorPath? {
        defer { pen = []; penClosed = false }
        guard pen.count > 1 else { return nil }
        let path = VectorPath(name: String(localized: "Path \(document.paths.count + 1)"), subpaths: [Subpath(closed: penClosed, points: pen)])
        document.paths.append(path)
        commit(String(localized: "Path"))
        return path
    }

    func selectPath(_ path: VectorPath) { select(.polygons(width: document.width, height: document.height, path.subpaths.map(\.flattened)), .replace) }

    func strokePath(_ path: VectorPath) {
        document.insert(Layer(name: path.name, content: .raster(Bitmap(width: document.width, height: document.height))))
        guard let id = document.activeID else { return }
        let ink = RGB(color), size = max(1, brushRadius * 2), hardness = brushHardness, opacity = brushOpacity
        edit(String(localized: "Stroke path")) { doc in
            var out = doc
            guard var image = doc.layers.first(where: { $0.id == id })?.bitmap else { return doc }
            for part in path.subpaths { image = Retouch.apply(.paint(ink), stroke: Stroke(points: part.flattened, size: size, hardness: hardness, opacity: opacity), to: image) }
            out.update(id) { $0.content = .raster(image) }
            return out
        }
    }

    // MARK: Crop

    func resetCrop() {
        cropAngle = 0
        crop = tool == .crop ? CGRect(x: 0, y: 0, width: document.width, height: document.height) : nil
    }

    func setCropAngle(_ degrees: Double) {
        cropAngle = degrees
        let (w, h) = EditorDocument.straightenedSize(width: Double(document.width), height: Double(document.height), angle: degrees * .pi / 180)
        crop = ratioed(CGRect(x: (Double(document.width) - w) / 2, y: (Double(document.height) - h) / 2, width: w, height: h))
    }

    func setCropRatio(_ ratio: Double?) { cropRatio = ratio; if let crop { self.crop = ratioed(crop) } }

    private func ratioed(_ box: CGRect) -> CGRect {
        guard let cropRatio else { return box }
        let w = min(box.width, box.height * cropRatio), h = w / cropRatio
        return CGRect(x: box.midX - w / 2, y: box.midY - h / 2, width: w, height: h)
    }

    private func beginCrop(_ p: Point) {
        guard let crop else { return }
        cropStart = crop
        let reach = 28 / viewport.scale
        func side(_ v: Double, _ low: Double, _ high: Double) -> Int { abs(v - low) < reach ? -1 : abs(v - high) < reach ? 1 : 0 }
        let inside = crop.insetBy(dx: -reach, dy: -reach).contains(CGPoint(x: p.x, y: p.y))
        cropHandle = inside ? (side(p.x, crop.minX, crop.maxX), side(p.y, crop.minY, crop.maxY)) : nil
    }

    private func dragCrop(_ p: Point) {
        guard let start = dragStart, let box = cropStart, let handle = cropHandle else { return }
        let d = p - start, w = Double(document.width), h = Double(document.height), least = 16.0
        if handle == (0, 0) {
            crop = CGRect(x: min(max(0, box.minX + d.x), max(0, w - box.width)), y: min(max(0, box.minY + d.y), max(0, h - box.height)), width: box.width, height: box.height)
            return
        }
        var left = box.minX, right = box.maxX, top = box.minY, bottom = box.maxY
        if handle.x < 0 { left = min(right - least, max(0, left + d.x)) }
        if handle.x > 0 { right = max(left + least, min(w, right + d.x)) }
        if handle.y < 0 { top = min(bottom - least, max(0, top + d.y)) }
        if handle.y > 0 { bottom = max(top + least, min(h, bottom + d.y)) }
        if let cropRatio {
            // The side being dragged leads; the other follows from the opposite corner
            var nw = right - left, nh = bottom - top
            if handle.x == 0 { nw = nh * cropRatio } else { nh = nw / cropRatio }
            let fit = min(1, (handle.x < 0 ? right : w - left) / nw, (handle.y < 0 ? bottom : h - top) / nh)
            nw *= fit; nh *= fit
            if handle.x < 0 { left = right - nw } else { right = left + nw }
            if handle.y < 0 { top = bottom - nh } else { bottom = top + nh }
        }
        crop = CGRect(x: left, y: top, width: right - left, height: bottom - top)
    }

    func applyCrop() {
        guard let crop else { return }
        let box = IntRect(x: Int(crop.minX.rounded()), y: Int(crop.minY.rounded()), width: max(1, Int(crop.width.rounded())), height: max(1, Int(crop.height.rounded()))), angle = cropAngle * .pi / 180
        guard box != document.rect || angle != 0 else { return }
        canvasChange("Cropping", String(localized: "Crop")) { $0.crop(to: box, angle: angle) }
    }

    func canvasChange(_ title: LocalizedStringKey, _ name: String, _ body: @escaping @Sendable (inout EditorDocument) -> Void) {
        run(title) { [self] in
            let start = document
            let out = await Task.detached(priority: .userInitiated) { var d = start; body(&d); return d }.value
            try Task.checkCancellation()
            document = out
            commit(name)
            resetCrop(); fit()
        }
    }

    // MARK: Layers

    func addEmptyLayer() { change(String(localized: "New layer")) { $0.insert(Layer(name: String(localized: "Layer \($0.layers.count)"), content: .raster(Bitmap(width: $0.width, height: $0.height)))) } }

    func addImage(_ data: Data) {
        run("Opening") { [self] in
            let wide = document.wideGamut, limit = min(Self.maxPixels, document.width * document.height * 2)
            let (image, _) = try await Task.detached { try Pictures.bitmap(data, maxPixels: limit, wideGamut: wide) }.value
            let k = min(1, Double(document.width) / Double(image.width), Double(document.height) / Double(image.height))
            let place = Affine.scale(k, k).then(.translation(((Double(document.width) - Double(image.width) * k) / 2).rounded(), ((Double(document.height) - Double(image.height) * k) / 2).rounded()))
            change(String(localized: "Place image")) { $0.insert(Layer(name: String(localized: "Image"), content: .raster(image), transform: place)) }
            tool = .move
        }
    }

    func mergeVisible() {
        let renderer = renderer, name = String(localized: "Merged")
        edit(String(localized: "Merge layers"), "Merging") { doc in
            var out = doc
            let layer = Layer(name: name, content: .raster(renderer.merged(doc)))
            out.layers = doc.layers.filter { !$0.visible } + [layer]
            out.activeID = layer.id
            return out
        }
    }

    func mergeDown(_ id: String) {
        let renderer = renderer
        guard let at = document.layers.firstIndex(where: { $0.id == id }), at > 0 else { return }
        if document.layers[at - 1].isAdjustment { return message = String(localized: "The layer below is an adjustment: use Merge visible instead") }
        // What is hidden isn't drawn, so merging it would throw it away
        if !document.layers[at].visible || !document.layers[at - 1].visible { return message = String(localized: "Show both layers before merging them") }
        edit(String(localized: "Merge down")) { doc in
            guard let i = doc.layers.firstIndex(where: { $0.id == id }), i > 0, !doc.layers[i - 1].isAdjustment, doc.layers[i].visible, doc.layers[i - 1].visible else { return doc }
            var pair = doc, out = doc
            pair.layers = Array(doc.layers[i - 1...i])
            pair.layers[0].opacity = 1; pair.layers[0].blend = .normal; pair.layers[0].clipped = false
            out.layers[i - 1].content = .raster(renderer.merged(pair)); out.layers[i - 1].transform = .identity; out.layers[i - 1].mask = nil
            out.layers.remove(at: i)
            out.activeID = out.layers[i - 1].id
            return out
        }
    }

    func rasterize(_ id: String) {
        let renderer = renderer
        edit(String(localized: "Turn into pixels")) { doc in var out = doc; out.update(id) { renderer.bake(&$0, doc) }; return out }
    }

    func maskFromSelection(_ id: String) {
        change(String(localized: "Add mask")) { doc in
            let mask = doc.selection ?? Mask(width: doc.width, height: doc.height, fill: 255)
            doc.update(id) { $0.mask = mask; $0.maskEnabled = true }
            doc.selection = nil
        }
    }

    /// What is selected on the active layer, as a layer of its own.
    func copyToLayer(cut: Bool) {
        let renderer = renderer, name = String(localized: "Cutout")
        guard document.selection != nil, let id = document.activeID, document.active?.isAdjustment == false else { return message = String(localized: "Select something on a layer with pixels first") }
        edit(cut ? String(localized: "Cut to layer") : String(localized: "Copy to layer")) { doc in
            guard let mask = doc.selection, let layer = doc.layers.first(where: { $0.id == id }) else { return doc }
            var out = doc
            let pixels = renderer.baked(layer, doc)
            if cut { out.update(id) { $0.content = .raster(Retouch.clear(pixels, through: mask)); $0.transform = .identity } }
            // Only what the layer shows is copied: what its mask hides stays hidden
            let taken = layer.maskEnabled ? layer.mask.map(mask.times) ?? mask : mask
            out.insert(Layer(name: name, content: .raster(Retouch.clear(pixels, through: taken.inverted()))))
            out.selection = nil
            return out
        }
    }

    func deleteSelected() {
        let renderer = renderer
        guard document.selection != nil, let id = document.activeID, document.active?.isAdjustment == false else { return message = String(localized: "Select something on a layer with pixels first") }
        edit(String(localized: "Delete")) { doc in
            guard let mask = doc.selection, let layer = doc.layers.first(where: { $0.id == id }) else { return doc }
            var out = doc
            let done = Retouch.clear(renderer.baked(layer, doc), through: mask)
            out.update(id) { $0.content = .raster(done); $0.transform = .identity }
            return out
        }
    }

    func fillSelected() {
        let renderer = renderer, ink = RGB(color), opacity = brushOpacity
        guard let id = paintTarget(blank: true) else { return }
        edit(String(localized: "Fill")) { doc in
            guard let layer = doc.layers.first(where: { $0.id == id }) else { return doc }
            var out = doc
            let done = Retouch.fill(renderer.baked(layer, doc), ink, alphas: (opacity, opacity), through: doc.selection)
            out.update(id) { $0.content = .raster(done); $0.transform = .identity }
            return out
        }
    }

    func stylize(_ kind: Retouch.Stylize, _ amount: Double) {
        let renderer = renderer
        guard let id = paintTarget(blank: false) else { return }
        edit(String(localized: String.LocalizationValue(kind.title)), "Working") { doc in
            guard let layer = doc.layers.first(where: { $0.id == id }) else { return doc }
            var out = doc
            let before = renderer.baked(layer, doc), after = Retouch.stylize(before, kind, amount: amount)
            out.update(id) { $0.content = .raster(doc.selection.map { Retouch.blend(before, after, through: $0) } ?? after); $0.transform = .identity }
            return out
        }
    }

    // MARK: Files

    static func open(_ source: AppModel.EditRequest.Source, app: AppModel) async throws -> EditorModel {
        switch source {
        case .photo(let photo):
            let data = try await app.images.original(photo), size = Pictures.size(data)
            let limit = maxPixels, (image, wide) = try await Task.detached(priority: .userInitiated) { try Pictures.bitmap(data, maxPixels: limit) }.value
            let name = photo.name.isEmpty ? String(localized: "Photo") : (photo.name as NSString).deletingPathExtension
            var document = EditorDocument(name: name, image: image, wideGamut: wide)
            document.layers[0].name = String(localized: "Background")
            document.origin = ImageStore.origin(photo, data).packed
            let model = EditorModel(app: app, document: document)
            model.reduced = size.map { $0.width * $0.height > maxPixels + 100_000 } ?? false
            return model
        case .recovered(let file, let project):
            // Not saved yet, whatever the project's own file holds
            let codec = Renderer().codec
            let (document, _) = try await Task.detached(priority: .userInitiated) { try Vpdoc.read(Data(contentsOf: file), codec: codec) }.value
            let model = EditorModel(app: app, document: document, saved: false)
            model.projectURL = project
            model.recovery = file
            return model
        case .project(let url):
            let codec = Renderer().codec
            let (document, warnings) = try await Task.detached(priority: .userInitiated) { () -> (EditorDocument, [FileNote]) in
                let data = try Data(contentsOf: url)
                if url.pathExtension.lowercased() == "psd" {
                    var (doc, warnings) = try Psd.read(data, profile: Pictures.profile)
                    doc.name = url.deletingPathExtension().lastPathComponent
                    return (doc, warnings)
                }
                return try Vpdoc.read(data, codec: codec)
            }.value
            let model = EditorModel(app: app, document: document)
            // What this app can't show would be lost from the file by saving over it: such a project is saved as a copy
            if url.pathExtension.lowercased() == "vpdoc" && warnings.isEmpty { model.projectURL = url }
            if !warnings.isEmpty { model.message = warnings.map(words(for:)).joined(separator: "\n") }
            return model
        }
    }

    /// Writes the project. One at a time: two at once would make two files of a new one.
    func saveProject(asked: Bool = true) async throws {
        saveWait?.cancel()
        while let other = writing { _ = await other.result; if writing == other { writing = nil } }
        guard dirty || projectURL == nil else { return }
        let first = projectURL == nil, task = Task { try await write(asked ? .userInitiated : .utility) }
        writing = task
        defer { if writing == task { writing = nil } }
        try await task.value
        if first { note(String(localized: "Saved in Collections > Projects")) } else if asked { note(String(localized: "Saved")) }
    }

    private func write(_ priority: TaskPriority) async throws {
        await settled()
        let codec = renderer.codec, url = projectURL ?? AppModel.freeURL(document.name, "vpdoc"), document = document, step = history.steps[history.index].id
        try await Task.detached(priority: priority) { try Vpdoc.write(document, codec: codec).write(to: url, options: AppModel.fileOptions) }.value
        projectURL = url
        // By name, not by number: a step may have been undone and another put in its place meanwhile
        savedAt = history.steps.firstIndex { $0.id == step }
        app.dropRecovery(recovery)
    }

    private func note(_ text: String) {
        savedNote = text
        noteFade?.cancel()
        noteFade = Task { [weak self] in
            try? await Task.sleep(for: .seconds(2.5))
            if !Task.isCancelled { self?.savedNote = nil }
        }
    }

    private func fadeMessage() {
        fading?.cancel()
        guard let message else { return }
        // Longer ones stay longer
        let time = Duration.seconds(min(14, 5 + Double(message.count) / 20))
        fading = Task { [weak self] in
            try? await Task.sleep(for: time)
            if !Task.isCancelled { self?.message = nil }
        }
    }

    /// Some seconds after the last change the project is saved. With that switched off, or when it can't be, the change is
    /// still kept apart, so that nothing that ends the app takes the work along.
    private func saveSoon() {
        saveWait?.cancel()
        guard !closed else { return }
        saveWait = Task { [weak self] in
            try? await Task.sleep(for: .seconds(4))
            // From here on a new change starts a new wait instead of stopping this
            guard let self, !Task.isCancelled, dirty, !closed else { return }
            await keep()
        }
    }

    /// Saves without being asked, the way the settings want it.
    func keep() async {
        guard dirty, !closed else { return }
        do {
            guard app.settings.autosave else { return try await saveRecovery() }
            do { try await saveProject(asked: false) } catch {
                try? await saveRecovery()
                throw error
            }
        } catch { message = words(for: error) }
    }

    /// A copy beside the project, in case the system ends the app while it is in the background. The project itself is
    /// only written when the person saves it.
    func saveRecovery() async throws {
        await settled()
        guard dirty, !closed else { return }
        let codec = renderer.codec, document = document, file = recovery
        try await Task.detached(priority: .userInitiated) { try Vpdoc.write(document, codec: codec).write(to: file, options: AppModel.fileOptions) }.value
        // Saved or closed while it was being written: there is nothing left to recover
        if dirty && !closed { app.keepRecovery(file, of: projectURL) } else { app.dropRecovery(file) }
    }
}

extension RGB {
    init(_ color: Color) {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        UIColor(color).getRed(&r, green: &g, blue: &b, alpha: &a)
        self = clamp01(RGB(r, g, b))
    }
}
