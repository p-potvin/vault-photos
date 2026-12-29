import CoreImage
import CoreImage.CIFilterBuiltins
import ImageIO
import Metal
import UIKit

/// Draws a document with Core Image. Colours are blended as they are encoded, like the desktop's canvas, so there is no
/// colour management inside; the document's space is only named on the way out.
final class Renderer: @unchecked Sendable {
    let device = MTLCreateSystemDefaultDevice()
    private let context: CIContext
    private let lock = NSLock()
    /// Each with its bitmap: as long as that is held, no other one can take its address and be mistaken for it.
    private var pictures: [ObjectIdentifier: (bitmap: Bitmap, image: CIImage)] = [:]
    private var masks: [String: (mask: Mask, image: CIImage)] = [:]
    /// Words and shapes as pixels, the last used at the end.
    private var drawn: [(key: AnyHashable, bitmap: Bitmap)] = []
    private var tables: [(params: AdjustParams, size: Int, data: Data)] = []

    init() {
        let options: [CIContextOption: Any] = [.workingColorSpace: NSNull(), .outputColorSpace: NSNull(), .cacheIntermediates: false]
        context = device.map { CIContext(mtlDevice: $0, options: options) } ?? CIContext(options: options)
    }

    var ci: CIContext { context }

    // MARK: Sources

    private func image(_ bitmap: Bitmap) -> CIImage {
        lock.lock(); defer { lock.unlock() }
        let key = ObjectIdentifier(bitmap)
        if let ready = pictures[key] { return ready.image }
        let made = CIImage(bitmapData: bitmap.data, bytesPerRow: bitmap.width * 4, size: CGSize(width: bitmap.width, height: bitmap.height), format: .RGBA8, colorSpace: nil)
        pictures[key] = (bitmap, made)
        return made
    }

    func image(_ mask: Mask, id: String) -> CIImage {
        lock.lock(); defer { lock.unlock() }
        if let ready = masks[id], ready.mask == mask { return ready.image }
        let made = CIImage(bitmapData: Data(mask.values), bytesPerRow: mask.width, size: CGSize(width: mask.width, height: mask.height), format: .L8, colorSpace: nil)
        masks[id] = (mask, made)
        return made
    }

    /// Forgets pictures that `document` no longer uses.
    func trim(to document: EditorDocument) {
        lock.lock(); defer { lock.unlock() }
        let shown = Set(document.layers.compactMap { Self.key($0.content) })
        drawn.removeAll { !shown.contains($0.key) }
        let used = document.pictures.union(drawn.map { ObjectIdentifier($0.bitmap) })
        pictures = pictures.filter { used.contains($0.key) }
        let ids = Set(document.layers.map(\.id) + ["selection"])
        masks = masks.filter { ids.contains($0.key) }
    }

    private static func key(_ content: Layer.Content) -> AnyHashable? {
        switch content {
        case .raster, .adjustment: return nil
        case .text(let spec): return AnyHashable(spec)
        case .shape(let spec): return AnyHashable(spec)
        }
    }

    /// A layer's own pixels: words and shapes are drawn at their real size first.
    func content(_ layer: Layer) -> Bitmap? {
        let draw: () -> Bitmap?
        switch layer.content {
        case .raster(let bitmap): return bitmap
        case .adjustment: return nil
        case .text(let spec): draw = { Self.draw(spec) }
        case .shape(let spec): draw = { Self.draw(spec) }
        }
        guard let key = Self.key(layer.content) else { return nil }
        if let ready = recall(key) { return ready }
        guard let made = draw() else { return nil }
        lock.lock(); defer { lock.unlock() }
        drawn.append((key, made))
        // Typing or a size slider draws the words anew at every step: only the last few of those are kept
        var bytes = drawn.reduce(0) { $0 + $1.bitmap.data.count }
        while drawn.count > 64 || (drawn.count > 4 && bytes > 160_000_000) {
            let old = drawn.removeFirst()
            bytes -= old.bitmap.data.count
            pictures[ObjectIdentifier(old.bitmap)] = nil
        }
        return made
    }

    private func recall(_ key: AnyHashable) -> Bitmap? {
        lock.lock(); defer { lock.unlock() }
        guard let i = drawn.lastIndex(where: { $0.key == key }) else { return nil }
        let found = drawn.remove(at: i)
        drawn.append(found)
        return found.bitmap
    }

    static func font(_ spec: TextSpec) -> UIFont {
        var font = UIFont.systemFont(ofSize: spec.size, weight: spec.bold ? .bold : .regular)
        if spec.font != "System", let named = UIFont(name: spec.font, size: spec.size) ?? UIFont(descriptor: UIFontDescriptor(fontAttributes: [.family: spec.font]), size: spec.size) as UIFont? { font = named }
        var traits = font.fontDescriptor.symbolicTraits
        if spec.bold { traits.insert(.traitBold) }
        if spec.italic { traits.insert(.traitItalic) }
        return font.fontDescriptor.withSymbolicTraits(traits).map { UIFont(descriptor: $0, size: spec.size) } ?? font
    }

    private static func draw(_ spec: TextSpec) -> Bitmap? {
        let paragraph = NSMutableParagraphStyle()
        paragraph.alignment = spec.align == "center" ? .center : spec.align == "right" ? .right : .left
        var attributes: [NSAttributedString.Key: Any] = [.font: font(spec), .foregroundColor: UIColor(css: spec.color), .paragraphStyle: paragraph]
        let words = spec.text.isEmpty ? " " : spec.text
        let size = NSAttributedString(string: words, attributes: attributes).size(), pad = spec.padding
        let box = CGRect(x: pad, y: pad, width: ceil(size.width), height: ceil(size.height))
        return render(CGSize(width: box.maxX + pad, height: box.maxY + pad)) { _ in
            if spec.strokeWidth > 0 {
                // The outline first and the letters over it, so that it never eats into them
                var outline = attributes
                outline[.strokeColor] = UIColor(css: spec.strokeColor)
                outline[.strokeWidth] = spec.strokeWidth * 2 / spec.size * 100
                NSAttributedString(string: words, attributes: outline).draw(in: box)
            }
            attributes[.strokeWidth] = 0
            NSAttributedString(string: words, attributes: attributes).draw(in: box)
        }
    }

    private static func draw(_ s: ShapeSpec) -> Bitmap? {
        let a = CGPoint(x: s.a.x, y: s.a.y), b = CGPoint(x: s.b.x, y: s.b.y), pad = s.padding
        return render(CGSize(width: max(a.x, b.x) + pad, height: max(a.y, b.y) + pad)) { cg in
            let box = CGRect(x: min(a.x, b.x), y: min(a.y, b.y), width: abs(b.x - a.x), height: abs(b.y - a.y)), path = UIBezierPath()
            switch s.kind {
            case .rect: path.append(UIBezierPath(rect: box))
            case .callout: path.append(UIBezierPath(roundedRect: box, cornerRadius: min(box.width, box.height) * 0.12))
            case .ellipse: path.append(UIBezierPath(ovalIn: box))
            case .line, .arrow: path.move(to: a); path.addLine(to: b)
            }
            if s.kind == .arrow {
                let angle = atan2(b.y - a.y, b.x - a.x), head = max(s.width * 3, 10)
                for side in [-0.5, 0.5] {
                    path.move(to: b)
                    path.addLine(to: CGPoint(x: b.x - head * cos(angle + side), y: b.y - head * sin(angle + side)))
                }
            }
            path.lineWidth = s.width; path.lineCapStyle = .round; path.lineJoinStyle = .round
            if s.kind != .line && s.kind != .arrow { UIColor(css: s.fill).setFill(); path.fill() }
            UIColor(css: s.stroke).setStroke()
            path.stroke()
            if s.kind == .callout && !s.label.isEmpty {
                let style = NSMutableParagraphStyle()
                style.alignment = .center
                let text = NSAttributedString(string: s.label, attributes: [.font: UIFont.systemFont(ofSize: max(10, box.height * 0.3), weight: .semibold), .foregroundColor: UIColor(css: s.stroke), .paragraphStyle: style])
                let height = text.size().height
                text.draw(in: CGRect(x: box.minX, y: box.midY - height / 2, width: box.width, height: height))
            }
            _ = cg
        }
    }

    private static func render(_ size: CGSize, _ body: (CGContext) -> Void) -> Bitmap? {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1; format.opaque = false; format.preferredRange = .standard
        let size = CGSize(width: min(12_000, max(1, ceil(size.width))), height: min(12_000, max(1, ceil(size.height))))
        let image = UIGraphicsImageRenderer(size: size, format: format).image { body($0.cgContext) }
        return image.cgImage.flatMap { try? Pictures.bitmap($0, wideGamut: false) }
    }

    // MARK: Composing

    private func flip(_ height: Double) -> CGAffineTransform { CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: 0, ty: height) }

    /// A layer in the document's place, `scale` times its size. Core Image counts up from the bottom, the document down from the top.
    private func placed(_ layer: Layer, _ doc: EditorDocument, _ scale: Double) -> CIImage? {
        guard let bitmap = content(layer) else { return nil }
        let t = layer.transform, own = CGAffineTransform(a: t.a, b: t.b, c: t.c, d: t.d, tx: t.tx, ty: t.ty)
        let all = flip(Double(bitmap.height)).concatenating(own).concatenating(flip(Double(doc.height))).concatenating(CGAffineTransform(scaleX: scale, y: scale))
        let source = image(bitmap)
        if all.isIdentity { return source }
        return source.transformed(by: all, highQualityDownsample: abs(all.a * all.d - all.b * all.c) < 0.25)
    }

    private func placed(_ mask: Mask, _ id: String, _ scale: Double) -> CIImage {
        let source = image(mask, id: id)
        return scale == 1 ? source : source.transformed(by: CGAffineTransform(scaleX: scale, y: scale), highQualityDownsample: scale < 0.5)
    }

    /// The visible picture, `scale` times the document's size. `coarse` trades a finer colour table for speed while a slider moves.
    func compose(_ doc: EditorDocument, scale: Double = 1, coarse: Bool = false, only: ((Layer) -> Bool)? = nil) -> CIImage {
        let canvas = CGRect(x: 0, y: 0, width: Double(doc.width) * scale, height: Double(doc.height) * scale), clear = CIImage(color: .clear).cropped(to: canvas)
        var result = clear, base: CIImage?, baseHidden = false
        for layer in doc.layers {
            // What a clipped layer shows through: the nearest one below that isn't clipped itself
            let limit = layer.clipped ? base : nil
            if !layer.clipped { baseHidden = !layer.visible; base = nil }
            guard layer.visible, layer.opacity > 0, only?(layer) ?? true, !(layer.clipped && baseHidden) else { continue }
            let mask = layer.maskEnabled ? layer.mask.map { placed($0, layer.id, scale) } : nil

            if case .adjustment(let params) = layer.content {
                var changed = adjust(result, params, canvas: canvas, scale: scale, coarse: coarse)
                if layer.blend != .normal { changed = blend(changed, over: result, layer.blend) }
                var amount = mask ?? CIImage(color: .white).cropped(to: canvas)
                if let limit { amount = amount.applyingFilter("CIMultiplyCompositing", parameters: [kCIInputBackgroundImageKey: opacityAsGrey(limit)]) }
                if layer.opacity < 1 { amount = scaled(amount, layer.opacity) }
                result = changed.applyingFilter("CIBlendWithMask", parameters: [kCIInputBackgroundImageKey: result, kCIInputMaskImageKey: amount]).cropped(to: canvas)
                continue
            }
            guard var picture = placed(layer, doc, scale) else { continue }
            if let mask { picture = picture.applyingFilter("CIBlendWithMask", parameters: [kCIInputBackgroundImageKey: clear, kCIInputMaskImageKey: mask]) }
            if !layer.clipped { base = picture }
            if let limit { picture = picture.applyingFilter("CISourceInCompositing", parameters: [kCIInputBackgroundImageKey: limit]) }
            if layer.opacity < 1 { picture = picture.applyingFilter("CIColorMatrix", parameters: ["inputAVector": CIVector(x: 0, y: 0, z: 0, w: layer.opacity)]) }
            result = blend(picture, over: result, layer.blend).cropped(to: canvas)
        }
        return result.cropped(to: canvas)
    }

    private static let blendFilters: [Blend: String] = [
        .multiply: "CIMultiplyBlendMode", .screen: "CIScreenBlendMode", .overlay: "CIOverlayBlendMode", .darken: "CIDarkenBlendMode", .lighten: "CILightenBlendMode",
        .colorDodge: "CIColorDodgeBlendMode", .colorBurn: "CIColorBurnBlendMode", .hardLight: "CIHardLightBlendMode", .softLight: "CISoftLightBlendMode",
        .difference: "CIDifferenceBlendMode", .exclusion: "CIExclusionBlendMode", .hue: "CIHueBlendMode", .saturation: "CISaturationBlendMode", .color: "CIColorBlendMode", .luminosity: "CILuminosityBlendMode",
    ]

    private func blend(_ top: CIImage, over bottom: CIImage, _ mode: Blend) -> CIImage {
        top.applyingFilter(Self.blendFilters[mode] ?? "CISourceOverCompositing", parameters: [kCIInputBackgroundImageKey: bottom])
    }

    private func opacityAsGrey(_ image: CIImage) -> CIImage {
        let a = CIVector(x: 0, y: 0, z: 0, w: 1)
        // Over black first: a grey made from a see-through pixel would be see-through itself
        return image.applyingFilter("CIColorMatrix", parameters: ["inputRVector": a, "inputGVector": a, "inputBVector": a, "inputAVector": a]).composited(over: CIImage(color: .black))
    }

    private func scaled(_ image: CIImage, _ k: Double) -> CIImage {
        image.applyingFilter("CIColorMatrix", parameters: ["inputRVector": CIVector(x: k, y: 0, z: 0, w: 0), "inputGVector": CIVector(x: 0, y: k, z: 0, w: 0), "inputBVector": CIVector(x: 0, y: 0, z: k, w: 0)])
    }

    // MARK: Adjustments

    private func table(_ params: AdjustParams, _ size: Int) -> Data {
        lock.lock()
        if let ready = tables.first(where: { $0.size == size && $0.params == params }) { lock.unlock(); return ready.data }
        lock.unlock()
        let made = ColorTransform(params).cube(size: size)
        lock.lock()
        tables.append((params, size, made))
        if tables.count > 8 { tables.removeFirst() }
        lock.unlock()
        return made
    }

    /// The desktop's haze formula, which looks at one colour at a time and so fits a colour table.
    private static func dehaze(_ amount: Double, _ size: Int) -> Data {
        var out = [Float]()
        out.reserveCapacity(size * size * size * 4)
        for b in 0..<size { for g in 0..<size { for r in 0..<size {
            let c = RGB(Double(r), Double(g), Double(b)) / Double(size - 1)
            let t = clamp(1 - amount * 0.75 * min(c.x, c.y, c.z), 0.15, 1.8), haze = (1 - t) * 0.88
            let clear = clamp01((c - RGB(repeating: haze)) / t)
            out.append(Float(clear.x)); out.append(Float(clear.y)); out.append(Float(clear.z)); out.append(1)
        } } }
        return out.withUnsafeBytes { Data($0) }
    }

    func adjust(_ input: CIImage, _ params: AdjustParams, canvas: CGRect, scale: Double, coarse: Bool) -> CIImage {
        let p = params.resolved
        var image = input
        /// Sizes are in document pixels; an edge filter reads past the border, so the border is stretched first.
        func filter(_ name: String, _ parameters: [String: Any], edges: Bool = true) {
            image = (edges ? image.clampedToExtent() : image).applyingFilter(name, parameters: parameters).cropped(to: canvas)
        }
        func fade(_ changed: CIImage, _ amount: Double) {
            image = image.applyingFilter("CIDissolveTransition", parameters: [kCIInputTargetImageKey: changed.cropped(to: canvas), kCIInputTimeKey: clamp01(amount)]).cropped(to: canvas)
        }
        func blurred(_ radius: Double) -> CIImage { image.clampedToExtent().applyingGaussianBlur(sigma: max(0.1, radius * scale)).cropped(to: canvas) }
        /// Contrast at one size of detail: positive brings it out, negative softens it.
        func detail(_ radius: Double, _ amount: Double) {
            if amount > 0 { filter("CIUnsharpMask", [kCIInputRadiusKey: radius * scale, kCIInputIntensityKey: amount]) } else if amount < 0 { fade(blurred(radius), -amount) }
        }
        let side = max(canvas.width, canvas.height) / scale, center = CIVector(x: canvas.midX, y: canvas.midY)

        if p.denoiseLuma > 0 { filter("CINoiseReduction", ["inputNoiseLevel": p.denoiseLuma * 0.08, "inputSharpness": 0.3]) }
        if p.denoiseColor > 0 {
            let soft = blurred(side / 700)
            fade(soft.applyingFilter("CIColorBlendMode", parameters: [kCIInputBackgroundImageKey: image]), p.denoiseColor)
        }
        if p.hasColorWork {
            let color = p.colorOnly, size = coarse ? 25 : 64
            filter("CIColorCube", ["inputCubeDimension": size, "inputCubeData": table(color, size)], edges: false)
        }
        if p.posterize >= 2 { filter("CIColorPosterize", ["inputLevels": p.posterize.rounded(.down)], edges: false) }
        if p.threshold >= 1 {
            let l = CIVector(x: 0.2126, y: 0.7152, z: 0.0722, w: 0)
            filter("CIColorMatrix", ["inputRVector": l, "inputGVector": l, "inputBVector": l], edges: false)
            filter("CIColorThreshold", ["inputThreshold": p.threshold / 255], edges: false)
        }
        // Radii are the desktop's, in document pixels, so a project looks alike on both
        if p.sharpen > 0 { filter("CIUnsharpMask", [kCIInputRadiusKey: max(0.1, 0.9 * scale), kCIInputIntensityKey: p.sharpen]) }
        if p.lumaSharpen > 0 { filter("CISharpenLuminance", [kCIInputSharpnessKey: p.lumaSharpen * 0.6]) }
        detail(0.9, p.texture * 0.85)
        detail(2.5, p.clarity * 0.75)
        if p.highPass > 0 { filter("CIUnsharpMask", [kCIInputRadiusKey: p.highPass * scale, kCIInputIntensityKey: 1.25]) }
        if p.dehaze != 0 { filter("CIColorCube", ["inputCubeDimension": 64, "inputCubeData": Self.dehaze(p.dehaze, 64)], edges: false) }

        if p.blur > 0 {
            let radius = p.blur * scale, angle = p.blurAngle * .pi / 180
            switch p.blurMode {
            case "box": filter("CIBoxBlur", [kCIInputRadiusKey: radius * 1.6])
            case "motion": filter("CIMotionBlur", [kCIInputRadiusKey: radius * 2, kCIInputAngleKey: -angle])
            case "radial": filter("CIZoomBlur", [kCIInputCenterKey: CIVector(x: canvas.midX, y: canvas.minY + canvas.height * (1 - p.blurFocus)), "inputAmount": radius])
            case "bokeh": filter("CIBokehBlur", [kCIInputRadiusKey: radius, "inputRingAmount": 0.1, "inputRingSize": 0.1, "inputSoftness": 0.5])
            case "surface": filter("CINoiseReduction", ["inputNoiseLevel": min(0.1, p.blur / 500), "inputSharpness": 0.0])
            case "tilt-shift":
                // Sharp along a band through the focus, blurred away from it
                let along = CGVector(dx: -sin(angle), dy: cos(angle)), focus = CGPoint(x: canvas.midX, y: canvas.minY + canvas.height * (1 - p.blurFocus)), reach = canvas.height * 0.35
                func ramp(_ sign: Double) -> CIImage {
                    CIFilter(name: "CILinearGradient", parameters: [
                        "inputPoint0": CIVector(x: focus.x + along.dx * reach * 0.25 * sign, y: focus.y + along.dy * reach * 0.25 * sign), "inputColor0": CIColor.black,
                        "inputPoint1": CIVector(x: focus.x + along.dx * reach * sign, y: focus.y + along.dy * reach * sign), "inputColor1": CIColor.white,
                    ])?.outputImage ?? CIImage(color: .black)
                }
                let mask = ramp(1).applyingFilter("CIMaximumCompositing", parameters: [kCIInputBackgroundImageKey: ramp(-1)]).cropped(to: canvas)
                filter("CIMaskedVariableBlur", ["inputMask": mask, kCIInputRadiusKey: radius])
            default: filter("CIGaussianBlur", [kCIInputRadiusKey: radius])
            }
        }

        let half = hypot(canvas.width, canvas.height) / 2
        if p.lensDistortion != 0 { filter("CIBumpDistortion", [kCIInputCenterKey: center, kCIInputRadiusKey: half, kCIInputScaleKey: p.lensDistortion * 0.5]) }
        if p.pinch != 0 { filter("CIBumpDistortion", [kCIInputCenterKey: center, kCIInputRadiusKey: half * 0.6, kCIInputScaleKey: p.pinch * 0.8]) }
        if p.swirl != 0 { filter("CITwirlDistortion", [kCIInputCenterKey: center, kCIInputRadiusKey: half * 0.8, kCIInputAngleKey: p.swirl]) }
        if p.chromaticAberration != 0 {
            // Red and blue are enlarged and shrunk around the middle, more towards the edges
            let zero = CIVector(x: 0, y: 0, z: 0, w: 0), w = canvas.width / scale, h = canvas.height / scale, whole = image.clampedToExtent()
            func only(_ channel: String, _ grow: Double) -> CIImage {
                var keep: [String: Any] = ["inputRVector": zero, "inputGVector": zero, "inputBVector": zero]
                keep[channel] = channel == "inputRVector" ? CIVector(x: 1, y: 0, z: 0, w: 0) : channel == "inputGVector" ? CIVector(x: 0, y: 1, z: 0, w: 0) : CIVector(x: 0, y: 0, z: 1, w: 0)
                let t = CGAffineTransform(translationX: canvas.midX, y: canvas.midY).scaledBy(x: w / (w + grow), y: h / (h + grow)).translatedBy(x: -canvas.midX, y: -canvas.midY)
                return whole.transformed(by: t).applyingFilter("CIColorMatrix", parameters: keep)
            }
            let shift = max(-min(w, h) / 2, p.chromaticAberration)
            let two = only("inputRVector", shift).applyingFilter("CIMaximumCompositing", parameters: [kCIInputBackgroundImageKey: only("inputGVector", 0)])
            image = two.applyingFilter("CIMaximumCompositing", parameters: [kCIInputBackgroundImageKey: only("inputBVector", -shift)]).cropped(to: canvas)
        }
        if p.pixelate >= 2 { filter("CIPixellate", [kCIInputCenterKey: center, kCIInputScaleKey: max(1, p.pixelate * scale)]) }
        if p.halftone >= 2 { filter("CIDotScreen", [kCIInputCenterKey: center, kCIInputAngleKey: 0, kCIInputWidthKey: max(1, p.halftone * scale), kCIInputSharpnessKey: 0.9]) }
        if p.emboss > 0 {
            let raised = image.clampedToExtent().applyingFilter("CIConvolutionRGB3X3", parameters: [kCIInputWeightsKey: CIVector(values: [-2, 0, 0, 0, 0, 0, 0, 0, 2], count: 9), kCIInputBiasKey: 0.5])
            fade(raised, p.emboss)
        }
        if p.edgeDetect == "sobel" { filter("CIEdges", [kCIInputIntensityKey: 4]) }
        if p.edgeDetect == "canny" { filter("CICannyEdgeDetector", ["inputGaussianSigma": 1.6, "inputThresholdLow": 0.03, "inputThresholdHigh": 0.08, "inputHysteresisPasses": 1]) }

        if p.vignette != 0 {
            // A unit circle stretched over the picture's own shape, added to its light or taken from it
            let k = min(1, abs(p.vignette) * 0.65), edge = CIColor(red: k, green: k, blue: k)
            let ring = CIFilter(name: "CIRadialGradient", parameters: [kCIInputCenterKey: CIVector(x: 0, y: 0), "inputRadius0": 0.177, "inputRadius1": 0.742, "inputColor0": CIColor.black, "inputColor1": edge])?.outputImage
            if let ring {
                let over = ring.transformed(by: CGAffineTransform(translationX: canvas.midX, y: canvas.midY).scaledBy(x: canvas.width, y: canvas.height)).cropped(to: canvas)
                    .applyingFilter(p.vignette < 0 ? "CISubtractBlendMode" : "CILinearDodgeBlendMode", parameters: [kCIInputBackgroundImageKey: image])
                image = over.applyingFilter("CISourceInCompositing", parameters: [kCIInputBackgroundImageKey: image]).cropped(to: canvas)
            }
        }
        if p.grain > 0, let noise = CIFilter(name: "CIRandomGenerator")?.outputImage {
            let k = p.grain * 0.35, bias = 0.5 - k / 2, row = CIVector(x: k, y: 0, z: 0, w: 0)
            let grey = noise.transformed(by: CGAffineTransform(scaleX: max(0.5, scale * 1.4), y: max(0.5, scale * 1.4)))
                .applyingFilter("CIColorMatrix", parameters: ["inputRVector": row, "inputGVector": row, "inputBVector": row, "inputAVector": CIVector(x: 0, y: 0, z: 0, w: 0), "inputBiasVector": CIVector(x: bias, y: bias, z: bias, w: 1)])
                .cropped(to: canvas)
            let grained = grey.applyingFilter("CIOverlayBlendMode", parameters: [kCIInputBackgroundImageKey: image])
            image = grained.applyingFilter("CISourceInCompositing", parameters: [kCIInputBackgroundImageKey: image]).cropped(to: canvas)
        }
        if let frame = p.frame, frame.width > 0 {
            let inner = canvas.insetBy(dx: min(canvas.width / 2.1, frame.width * scale), dy: min(canvas.height / 2.1, frame.width * scale))
            image = image.cropped(to: inner).composited(over: CIImage(color: CIColor(color: UIColor(css: frame.color))).cropped(to: canvas))
        }
        return image
    }

    // MARK: Pixels out

    /// `rect` of an image drawn with `compose`, in document pixels from the top left.
    func bitmap(_ image: CIImage, _ rect: IntRect, documentHeight: Int) -> Bitmap {
        var data = Data(count: rect.width * rect.height * 4)
        let bounds = CGRect(x: rect.x, y: documentHeight - rect.maxY, width: rect.width, height: rect.height)
        data.withUnsafeMutableBytes { (raw: UnsafeMutableRawBufferPointer) in
            context.render(image, toBitmap: raw.baseAddress!, rowBytes: rect.width * 4, bounds: bounds, format: .RGBA8, colorSpace: nil)
        }
        return Bitmap(width: rect.width, height: rect.height, data: data)
    }

    func merged(_ doc: EditorDocument) -> Bitmap { bitmap(compose(doc), doc.rect, documentHeight: doc.height) }

    /// The merged picture at most `side` long: enough for finding things, histograms and thumbnails.
    func preview(_ doc: EditorDocument, side: Int) -> Bitmap {
        let k = min(1, Double(side) / Double(max(doc.width, doc.height))), w = max(1, Int(Double(doc.width) * k)), h = max(1, Int(Double(doc.height) * k))
        return bitmap(compose(doc, scale: k, coarse: true), IntRect(x: 0, y: 0, width: w, height: h), documentHeight: h)
    }

    /// A layer as pixels as big as the document, which is what brushes work on.
    func baked(_ layer: Layer, _ doc: EditorDocument) -> Bitmap {
        if let bitmap = layer.bitmap, layer.transform == .identity, bitmap.width == doc.width, bitmap.height == doc.height { return bitmap }
        guard let image = placed(layer, doc, 1) else { return Bitmap(width: doc.width, height: doc.height) }
        return bitmap(image, doc.rect, documentHeight: doc.height)
    }

    func bake(_ layer: inout Layer, _ doc: EditorDocument) {
        layer.content = .raster(baked(layer, doc))
        layer.transform = .identity
    }

    var codec: PictureCodec {
        PictureCodec(
            encodePNG: { try Pictures.png($0, wideGamut: $1) },
            decodePNG: { data in
                guard let source = CGImageSourceCreateWithData(data as CFData, nil), let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { throw FileProblem(errorDescription: String(localized: "This picture can't be read")) }
                // Drawn in the space the file names: the numbers stay as they were saved
                return try Pictures.bitmap(image, wideGamut: image.colorSpace?.isWideGamutRGB ?? false)
            },
            pixels: { layer, doc in
                if let at = layer.transform.wholePixelOffset, let bitmap = self.content(layer) { return (bitmap, at.x, at.y) }
                return (self.baked(layer, doc), 0, 0)
            },
            merged: { self.merged($0) },
            profile: { Pictures.space($0).copyICCData() as Data? })
    }
}

extension UIColor {
    convenience init(css: String) {
        let (c, a) = ColorMath.parse(css)
        self.init(red: c.x, green: c.y, blue: c.z, alpha: a)
    }

    var css: String {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        getRed(&r, green: &g, blue: &b, alpha: &a)
        return a < 0.01 ? "transparent" : ColorMath.hex(RGB(r, g, b))
    }
}
