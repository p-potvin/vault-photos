import SwiftUI
import MetalKit
import CoreImage

/// The picture, drawn on the graphics chip, and the fingers on it: one works the tool, two move and zoom.
struct CanvasView: UIViewRepresentable {
    let model: EditorModel
    // Read here so that SwiftUI calls `updateUIView` when one changes
    let version: Int
    let viewport: Viewport
    let showMask: Bool
    let cropAngle: Double
    let coarse: Bool
    let cropping: Bool

    func makeCoordinator() -> Coordinator { Coordinator(model) }

    func makeUIView(context: Context) -> MTKView {
        let view = MTKView(frame: .zero, device: model.renderer.device), c = context.coordinator
        view.framebufferOnly = false
        view.isPaused = true
        view.enableSetNeedsDisplay = true
        view.colorPixelFormat = .bgra8Unorm
        (view.layer as? CAMetalLayer)?.colorspace = Pictures.space(model.document.wideGamut)
        view.isOpaque = true
        view.delegate = c
        view.isMultipleTouchEnabled = true
        view.accessibilityLabel = String(localized: "The picture being edited")
        c.attach(to: view)
        return view
    }

    func updateUIView(_ view: MTKView, context: Context) {
        context.coordinator.update()
        view.setNeedsDisplay()
    }

    static func dismantleUIView(_ view: MTKView, coordinator: Coordinator) { coordinator.ants?.invalidate() }

    @MainActor
    final class Coordinator: NSObject, MTKViewDelegate, UIGestureRecognizerDelegate {
        private let model: EditorModel
        private lazy var commands = model.renderer.device?.makeCommandQueue()
        private weak var view: MTKView?
        var ants: Timer?
        private var phase = 0.0
        private var transforming = false
        private var pinchBase = 1.0, turnBase = 0.0

        init(_ model: EditorModel) { self.model = model }

        func attach(to view: MTKView) {
            self.view = view
            let draw = UIPanGestureRecognizer(target: self, action: #selector(Coordinator.draw(_:)))
            draw.maximumNumberOfTouches = 1
            let move = UIPanGestureRecognizer(target: self, action: #selector(Coordinator.move(_:)))
            move.minimumNumberOfTouches = 2
            let pinch = UIPinchGestureRecognizer(target: self, action: #selector(Coordinator.pinch(_:))), turn = UIRotationGestureRecognizer(target: self, action: #selector(Coordinator.turn(_:)))
            let tap = UITapGestureRecognizer(target: self, action: #selector(Coordinator.tap(_:)))
            let fit = UITapGestureRecognizer(target: self, action: #selector(Coordinator.fit(_:)))
            fit.numberOfTapsRequired = 2; fit.numberOfTouchesRequired = 2
            let undo = UITapGestureRecognizer(target: self, action: #selector(Coordinator.undo(_:)))
            undo.numberOfTouchesRequired = 3
            for gesture in [draw, move, pinch, turn, tap, fit, undo] { gesture.delegate = self; view.addGestureRecognizer(gesture) }
        }

        func gestureRecognizer(_ a: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith b: UIGestureRecognizer) -> Bool {
            // Two-finger moves go together; a one-finger line goes alone
            func two(_ g: UIGestureRecognizer) -> Bool { g is UIPinchGestureRecognizer || g is UIRotationGestureRecognizer || (g as? UIPanGestureRecognizer)?.minimumNumberOfTouches == 2 }
            return two(a) && two(b)
        }

        /// A finger on a message is not meant for the picture under it.
        func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool { !model.noticeArea.contains(touch.location(in: view)) }

        // MARK: Fingers

        @objc private func draw(_ g: UIPanGestureRecognizer) {
            guard let view else { return }
            guard model.fingerDraws else {
                let d = g.translation(in: view)
                g.setTranslation(.zero, in: view)
                return model.pan(d)
            }
            let p = model.viewport.toDocument(g.location(in: view))
            switch g.state {
            case .began:
                // A pan is only noticed some points in: the line starts where the finger went down
                let d = g.translation(in: view), at = g.location(in: view)
                model.pointerDown(model.viewport.toDocument(CGPoint(x: at.x - d.x, y: at.y - d.y)))
                model.pointerMoved(p)
            case .changed: model.pointerMoved(p)
            case .ended: model.pointerUp(p)
            default: model.pointerCancelled()
            }
        }

        @objc private func tap(_ g: UITapGestureRecognizer) {
            guard model.fingerDraws || model.tool == .move || model.tool == .text else { return }
            let p = model.viewport.toDocument(g.location(in: view))
            model.pointerDown(p)
            model.pointerUp(p)
        }

        @objc private func move(_ g: UIPanGestureRecognizer) {
            let d = g.translation(in: view)
            g.setTranslation(.zero, in: view)
            if g.state == .changed && !transforming { model.pan(d) }
        }

        /// With the move tool the pinch works on the layer; in every other tool on the view.
        private var onLayer: Bool { (model.tool == .move || model.tool == .text) && model.fingerDraws && model.document.layers.count > 1 && model.document.activeIndex != 0 }

        @objc private func pinch(_ g: UIPinchGestureRecognizer) {
            if g.state == .began { pinchBase = 1; turnBase = 0; transforming = onLayer; if transforming { model.transformActive(scale: 1, rotation: 0, began: true, ended: false) } }
            if transforming {
                pinchBase = g.scale
                model.transformActive(scale: pinchBase, rotation: turnBase, began: false, ended: g.state == .ended || g.state == .cancelled)
                if g.state == .ended || g.state == .cancelled { transforming = false }
            } else if g.state == .changed {
                model.zoom(by: g.scale, around: g.location(in: view))
                g.scale = 1
            }
        }

        @objc private func turn(_ g: UIRotationGestureRecognizer) { if transforming && g.state == .changed { turnBase = g.rotation; model.transformActive(scale: pinchBase, rotation: turnBase, began: false, ended: false) } }
        @objc private func fit(_ g: UITapGestureRecognizer) { model.fit() }
        @objc private func undo(_ g: UITapGestureRecognizer) { model.undo() }

        // MARK: Drawing

        func update() {
            let wanted = model.document.selection != nil
            if wanted && ants == nil {
                let timer = Timer(timeInterval: 0.12, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.phase += 1.5; self?.view?.setNeedsDisplay() } }
                RunLoop.main.add(timer, forMode: .common)
                ants = timer
            } else if !wanted { ants?.invalidate(); ants = nil }
        }

        func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {
            let points = view.bounds.size
            guard points != model.viewSize else { return }
            Task { @MainActor in self.model.resized(to: points) }
        }

        func draw(in view: MTKView) {
            guard let drawable = view.currentDrawable, let buffer = commands?.makeCommandBuffer() else { return }
            let size = view.drawableSize, k = view.contentScaleFactor, port = model.viewport, doc = model.document, renderer = model.renderer
            let pixels = port.scale * k, scale = min(1, pixels), bounds = CGRect(origin: .zero, size: size)
            // From the document at `scale`, counted from its bottom, to the screen counted from its own
            let place = CGAffineTransform(scaleX: pixels / scale, y: pixels / scale)
                .concatenating(CGAffineTransform(translationX: port.origin.x * k, y: size.height - port.origin.y * k - Double(doc.height) * pixels))
            var picture = renderer.compose(doc, scale: scale, coarse: model.adjusting)
            if pixels > 3 { picture = picture.samplingNearest() }
            picture = picture.transformed(by: place)
            if model.tool == .crop && model.cropAngle != 0 {
                let middle = CGPoint(x: picture.extent.midX, y: picture.extent.midY)
                picture = picture.transformed(by: CGAffineTransform(translationX: middle.x, y: middle.y).rotated(by: -model.cropAngle * .pi / 180).translatedBy(x: -middle.x, y: -middle.y))
            }
            let dark = view.traitCollection.userInterfaceStyle == .dark, table = dark ? 0.07 : 0.93
            let squares = CIFilter(name: "CICheckerboardGenerator", parameters: ["inputColor0": CIColor(red: 0.8, green: 0.8, blue: 0.8), "inputColor1": CIColor.white, "inputWidth": 10 * k, "inputSharpness": 1])?.outputImage
            var out = picture.composited(over: squares?.cropped(to: picture.extent) ?? CIImage.empty())
            if let selection = doc.selection {
                let mask = renderer.selectionImage(selection, scale: scale).transformed(by: place).cropped(to: bounds)
                if model.showMask {
                    let red = CIImage(color: CIColor(red: 1, green: 0, blue: 0.1, alpha: 0.5)).cropped(to: picture.extent)
                    out = out.applyingFilter("CIBlendWithMask", parameters: [kCIInputBackgroundImageKey: red.composited(over: out), kCIInputMaskImageKey: mask])
                } else if let stripes = CIFilter(name: "CIStripesGenerator", parameters: ["inputColor0": CIColor.white, "inputColor1": CIColor.black, "inputWidth": 4 * k, "inputSharpness": 1])?.outputImage {
                    let edge = mask.applyingFilter("CIColorThreshold", parameters: ["inputThreshold": 0.5]).applyingFilter("CIMorphologyGradient", parameters: [kCIInputRadiusKey: max(1, k / 2)])
                    let ants = stripes.transformed(by: CGAffineTransform(rotationAngle: .pi / 4).translatedBy(x: phase * k, y: 0)).cropped(to: bounds)
                    out = ants.applyingFilter("CIBlendWithMask", parameters: [kCIInputBackgroundImageKey: out, kCIInputMaskImageKey: edge])
                }
            }
            out = out.composited(over: CIImage(color: CIColor(red: table, green: table, blue: table))).cropped(to: bounds)
            let target = CIRenderDestination(width: Int(size.width), height: Int(size.height), pixelFormat: view.colorPixelFormat, commandBuffer: buffer) { drawable.texture }
            target.colorSpace = nil
            do { _ = try renderer.ci.startTask(toRender: out, from: bounds, to: target, at: .zero) } catch { return }
            buffer.present(drawable)
            buffer.commit()
        }
    }
}

extension Renderer {
    func selectionImage(_ mask: Mask, scale: Double) -> CIImage {
        let source = image(mask, id: "selection")
        return scale == 1 ? source : source.transformed(by: CGAffineTransform(scaleX: scale, y: scale), highQualityDownsample: scale < 0.5)
    }
}

/// What floats over the picture: the line being drawn, handles, the crop box, the pen.
struct CanvasOverlay: View {
    let model: EditorModel

    var body: some View {
        Canvas { context, size in
            let port = model.viewport, line = model.stroke
            func path(_ points: [Point], closed: Bool = false) -> Path { Path { p in p.addLines(points.map(port.toView)); if closed { p.closeSubpath() } } }
            func outline(_ p: Path, dash: [CGFloat] = []) {
                context.stroke(p, with: .color(.black.opacity(0.6)), style: StrokeStyle(lineWidth: 3))
                context.stroke(p, with: .color(.white), style: StrokeStyle(lineWidth: 1.5, dash: dash))
            }
            func dot(_ p: CGPoint, _ r: Double = 5) {
                let c = Path(ellipseIn: CGRect(x: p.x - r, y: p.y - r, width: 2 * r, height: 2 * r))
                context.fill(c, with: .color(.white)); context.stroke(c, with: .color(.black.opacity(0.6)), lineWidth: 1)
            }
            let brush = StrokeStyle(lineWidth: model.brushSize, lineCap: .round, lineJoin: .round)
            func brushed(_ color: Color, _ opacity: Double) {
                guard let first = line.first else { return }
                var layer = context
                layer.opacity = opacity
                layer.stroke(path(line.count == 1 ? [first, first + Point(0.01, 0)] : line), with: .color(color), style: brush)
            }
            func box(_ a: Point, _ b: Point) -> CGRect { let p = port.toView(a), q = port.toView(b); return CGRect(x: min(p.x, q.x), y: min(p.y, q.y), width: abs(p.x - q.x), height: abs(p.y - q.y)) }

            switch model.tool {
            case .select:
                if let a = model.dragStart, let b = model.dragNow {
                    switch model.selectMode {
                    case .rectangle, .box: outline(Path(box(a, b)), dash: [6, 4])
                    case .ellipse: outline(Path(ellipseIn: box(a, b)), dash: [6, 4])
                    case .lasso, .magnetic: outline(path(model.stroke))
                    case .brush: brushed(Color("AccentColor"), 0.45)
                    case .object, .wand: break
                    }
                }
            case .paint:
                if let a = model.dragStart, let b = model.dragNow, model.paintMode == .gradient || model.paintMode == .radial { outline(path([a, b])); dot(port.toView(a)); dot(port.toView(b)) }
                else if model.paintMode == .brush { brushed(model.color, model.brushOpacity) }
                else if model.paintMode != .bucket && model.paintMode != .eyedropper { brushed(.red, 0.35) }
            case .retouch:
                if model.retouchMode == .redEye, let a = model.dragStart, let b = model.dragNow { outline(Path(ellipseIn: box(a, b))) } else { brushed(Color("AccentColor"), 0.4) }
                if model.retouchMode == .clone, let p = model.cloneSource { let at = port.toView(p); outline(Path { $0.move(to: CGPoint(x: at.x - 9, y: at.y)); $0.addLine(to: CGPoint(x: at.x + 9, y: at.y)); $0.move(to: CGPoint(x: at.x, y: at.y - 9)); $0.addLine(to: CGPoint(x: at.x, y: at.y + 9)) }) }
            case .shape:
                if let a = model.dragStart, let b = model.dragNow {
                    let shape = model.shape == .ellipse ? Path(ellipseIn: box(a, b)) : model.shape == .line || model.shape == .arrow ? path([a, b]) : Path(box(a, b))
                    context.stroke(shape, with: .color(model.color), lineWidth: model.shapeWidth)
                }
            case .path:
                if !model.pen.isEmpty {
                    outline(path(Subpath(closed: model.penClosed, points: model.pen).flattened, closed: model.penClosed))
                    if let last = model.pen.last, last.outX != last.x || last.outY != last.y { outline(path([Point(last.inX, last.inY), last.anchor, Point(last.outX, last.outY)])) }
                    for point in model.pen { dot(port.toView(point.anchor)) }
                }
            case .move, .text:
                if let layer = model.document.active, !layer.isAdjustment, let image = model.renderer.content(layer) {
                    let w = Double(image.width), h = Double(image.height), corners = [Point(0, 0), Point(w, 0), Point(w, h), Point(0, h)].map(layer.transform.apply)
                    outline(path(corners, closed: true)); corners.forEach { dot(port.toView($0), 4) }
                }
            case .crop:
                if let crop = model.crop {
                    let r = box(Point(crop.minX, crop.minY), Point(crop.maxX, crop.maxY))
                    var shade = Path(CGRect(origin: .zero, size: size)); shade.addRect(r)
                    context.fill(shade, with: .color(.black.opacity(0.5)), style: FillStyle(eoFill: true))
                    for i in 1...2 {
                        let x = r.minX + r.width * Double(i) / 3, y = r.minY + r.height * Double(i) / 3
                        context.stroke(Path { $0.move(to: CGPoint(x: x, y: r.minY)); $0.addLine(to: CGPoint(x: x, y: r.maxY)); $0.move(to: CGPoint(x: r.minX, y: y)); $0.addLine(to: CGPoint(x: r.maxX, y: y)) }, with: .color(.white.opacity(0.5)), lineWidth: 0.7)
                    }
                    context.stroke(Path(r), with: .color(.white), lineWidth: 1.5)
                    for (x, y) in [(r.minX, r.minY), (r.maxX, r.minY), (r.minX, r.maxY), (r.maxX, r.maxY)] {
                        let dx = x == r.minX ? 20.0 : -20, dy = y == r.minY ? 20.0 : -20
                        context.stroke(Path { $0.move(to: CGPoint(x: x + dx, y: y)); $0.addLine(to: CGPoint(x: x, y: y)); $0.addLine(to: CGPoint(x: x, y: y + dy)) }, with: .color(.white), lineWidth: 4)
                    }
                }
            case .adjust, .looks, .effects, .ai: break
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}
