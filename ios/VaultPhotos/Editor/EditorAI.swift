import SwiftUI
import ImageIO
import Vision
import CoreImage

/// Everything that needs a model. The PC does it when it answers; the few things an iPhone does acceptably itself are the
/// fallback, and always say so.
extension EditorModel {
    private struct Upload {
        var data: Data, width: Double, height: Double, scale: Double
        /// Where the picture is see-through. A JPEG can't say it, and the models work on solid pictures.
        var opacity: Mask?
    }

    /// The visible picture, at most `side` long.
    private func upload(side: Int = .max, _ document: EditorDocument? = nil) async throws -> Upload {
        let renderer = renderer, doc = document ?? self.document
        return try await Task.detached(priority: .userInitiated) {
            let image = side >= max(doc.width, doc.height) ? renderer.merged(doc) : renderer.preview(doc, side: side)
            // sRGB, which the models expect; the numbers of a wide picture are converted on the way
            guard let cg = Pictures.cgImage(image.onWhite, wideGamut: doc.wideGamut) else { throw FileProblem(errorDescription: String(localized: "This picture can't be read")) }
            let plain = doc.wideGamut ? Pictures.cgImage(try Pictures.bitmap(cg, wideGamut: false), wideGamut: false) ?? cg : cg
            return Upload(data: try Pictures.encode(plain, type: "public.jpeg", quality: 0.96), width: Double(image.width), height: Double(image.height), scale: Double(image.width) / Double(doc.width), opacity: image.transparency)
        }.value
    }

    private static let findSide = 2048

    private func mask(_ png: Data) async throws -> Mask {
        let w = document.width, h = document.height
        let out = try await Task.detached(priority: .userInitiated) {
            guard let source = CGImageSourceCreateWithData(png as CFData, nil), let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { throw FileProblem(errorDescription: String(localized: "This picture can't be read")) }
            return try Self.grey(image).resized(width: w, height: h)
        }.value
        // Stopped while it was being read: it must not land on whatever is open now
        try Task.checkCancellation()
        return out
    }

    /// A grey picture's stored values, without a trip through colour spaces.
    nonisolated static func grey(_ image: CGImage) throws -> Mask {
        let w = image.width, h = image.height
        var values = [UInt8](repeating: 0, count: w * h)
        let plain = image.colorSpace?.model == .monochrome ? image.copy(colorSpace: CGColorSpaceCreateDeviceGray()) ?? image : image
        let drawn = values.withUnsafeMutableBytes { (raw: UnsafeMutableRawBufferPointer) -> Bool in
            guard let context = CGContext(data: raw.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return false }
            context.draw(plain, in: CGRect(x: 0, y: 0, width: w, height: h))
            return true
        }
        guard drawn else { throw FileProblem(errorDescription: String(localized: "This picture can't be read")) }
        return Mask(width: w, height: h, values: values)
    }

    private func png(_ mask: Mask) async throws -> Data {
        try await Task.detached {
            guard let image = Pictures.cgImage(mask) else { throw FileProblem(errorDescription: String(localized: "The picture could not be written")) }
            return try Pictures.encode(image, type: "public.png")
        }.value
    }

    /// The PC's picture as a new layer: the one below stays as it was. Only what is selected shows, and what was
    /// see-through in the picture that was sent is again.
    private func addResult(_ data: Data, of sent: Upload, _ name: String, mask: Mask?) async throws {
        let wide = document.wideGamut, w = document.width, h = document.height
        let image = try await Task.detached(priority: .userInitiated) { () -> Bitmap in
            let solid = try Pictures.bitmap(data, maxPixels: 120_000_000, wideGamut: wide).0
            return sent.opacity.map(solid.offWhite) ?? solid
        }.value
        try Task.checkCancellation()
        var layer = Layer(name: name, content: .raster(image), transform: image.width == w && image.height == h ? .identity : .scale(Double(w) / Double(image.width), Double(h) / Double(image.height)))
        layer.mask = mask ?? document.selection
        document.activeID = document.layers.last?.id
        document.insert(layer)
        commit(name)
    }

    private func unreachable(_ error: Error) -> Bool { !Task.isCancelled && (error as? ServiceError)?.kind == .unreachable }

    // MARK: Selecting

    private var picture: EditorDocument { var d = document; d.selection = nil; d.savedSelections = []; d.paths = []; d.activeID = nil; d.name = ""; return d }

    /// Runs `ask` in the PC's session for this picture. A session the PC has forgotten is opened once more.
    private func inSession(_ ask: (VisionClient, String, Double) async throws -> Data) async throws -> Data {
        let client = try app.vision(), now = picture
        if let session, session.picture == now {
            do { return try await ask(client, session.id, session.scale) }
            catch let error as ServiceError where [.notFound, .refused, .server].contains(error.kind) { self.session = nil }
        }
        let sent = try await upload(side: Self.findSide), id = try await client.openSession(sent.data)
        session = (now, id, sent.scale)
        return try await ask(client, id, sent.scale)
    }

    func selectObject(at p: Point, include: Bool) {
        let mode = combine
        run("Finding the object") { [self] in
            do {
                let png = try await inSession { client, id, k in try await client.select(session: id, points: [(p * k, true)]) }
                select(try await mask(png), include ? mode : .subtract)
            } catch where unreachable(error) {
                guard let found = try await localSubject(at: p) else { throw error }
                select(found, include ? mode : .subtract)
                message = String(localized: "The PC doesn't answer: the iPhone found this itself, less precisely.")
            }
        }
    }

    func selectObject(in a: Point, _ b: Point) {
        run("Finding the object") { [self] in
            let png = try await inSession { client, id, k in try await client.select(session: id, box: a * k, b * k) }
            select(try await mask(png))
        }
    }

    func selectWords(_ words: String) {
        run("Finding “\(words)”") { [self] in
            let found = try await mask(try await app.vision().select(image: try await upload(side: Self.findSide).data, words: words))
            guard !found.isEmpty else { return message = String(localized: "Nothing like that was found") }
            select(found)
        }
    }

    func objects() async throws -> [(VisionClient.Detection, scale: Double)] {
        let sent = try await upload(side: Self.findSide)
        return try await app.vision().objects(sent.data).map { ($0, sent.scale) }
    }

    /// The subject's outline: BiRefNet lite on the PC, or Apple's own on the iPhone.
    private func subjectMask(refine: Bool) async throws -> Mask {
        do { return try await mask(try await app.vision().subject(try await upload(side: 3072).data, refine: refine)) }
        catch where unreachable(error) {
            guard let found = try await localSubject(at: nil) else { throw error }
            message = String(localized: "The PC doesn't answer: the iPhone found this itself, less precisely.")
            return found
        }
    }

    func selectSubject(refine: Bool) { run("Finding the subject") { [self] in select(try await subjectMask(refine: refine), .replace, name: String(localized: "Select subject")) } }

    /// Hides the background behind a mask, so it can always be painted back.
    func removeBackground(refine: Bool) {
        run("Removing the background") { [self] in
            let found = try await subjectMask(refine: refine)
            guard !found.isEmpty else { return message = String(localized: "No subject was found") }
            try Task.checkCancellation()
            let renderer = renderer
            if document.layers.filter(\.visible).count > 1 || document.active?.isAdjustment != false {
                // Several layers make this picture: the cutout is of all of them together
                let doc = document, merged = await Task.detached { renderer.merged(doc) }.value
                var layer = Layer(name: String(localized: "Cutout"), content: .raster(merged))
                layer.mask = found
                change(String(localized: "Remove background")) { d in
                    for i in d.layers.indices { d.layers[i].visible = false }
                    d.activeID = d.layers.last?.id
                    d.insert(layer)
                }
            } else {
                let id = document.layers.last(where: \.visible)?.id
                change(String(localized: "Remove background")) { d in d.update(id) { $0.mask = $0.mask.map { $0.combined(with: found, .intersect) } ?? found; $0.maskEnabled = true }; d.activeID = id }
            }
        }
    }

    func refineHair() {
        guard document.selection != nil else { return message = String(localized: "Select something first") }
        run("Refining the edge") { [self] in
            // Read here: a change of the selection may still have been on its way
            guard let selection = document.selection else { return }
            let sent = try await upload(side: 3072), small = selection.resized(width: Int(sent.width), height: Int(sent.height))
            select(try await mask(try await app.vision().refineEdges(sent.data, mask: try await png(small), reach: 12)), .replace, name: String(localized: "Refine edge"))
        }
    }

    private func localSubject(at p: Point?) async throws -> Mask? {
        let renderer = renderer, doc = document
        return try await Task.detached(priority: .userInitiated) { () -> Mask? in
            let image = renderer.preview(doc, side: 2048)
            guard let cg = Pictures.cgImage(image, wideGamut: doc.wideGamut) else { return nil }
            let handler = VNImageRequestHandler(cgImage: cg), request = VNGenerateForegroundInstanceMaskRequest()
            try handler.perform([request])
            guard let found = request.results?.first else { return nil }
            var wanted = found.allInstances
            if let p {
                // The label under the finger; 0 is the background
                let labels = found.instanceMask
                CVPixelBufferLockBaseAddress(labels, .readOnly)
                defer { CVPixelBufferUnlockBaseAddress(labels, .readOnly) }
                let w = CVPixelBufferGetWidth(labels), h = CVPixelBufferGetHeight(labels)
                guard let base = CVPixelBufferGetBaseAddress(labels) else { return nil }
                let x = clamp(Int(p.x / Double(doc.width) * Double(w)), 0, w - 1), y = clamp(Int(p.y / Double(doc.height) * Double(h)), 0, h - 1)
                let label = Int(base.load(fromByteOffset: y * CVPixelBufferGetBytesPerRow(labels) + x, as: UInt8.self))
                guard label > 0 else { return nil }
                wanted = IndexSet(integer: label)
            }
            let buffer = try found.generateScaledMaskForImage(forInstances: wanted, from: handler)
            CVPixelBufferLockBaseAddress(buffer, .readOnly)
            defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
            let w = CVPixelBufferGetWidth(buffer), h = CVPixelBufferGetHeight(buffer), row = CVPixelBufferGetBytesPerRow(buffer)
            guard let base = CVPixelBufferGetBaseAddress(buffer), CVPixelBufferGetPixelFormatType(buffer) == kCVPixelFormatType_OneComponent32Float else { return nil }
            var values = [UInt8](repeating: 0, count: w * h)
            for y in 0..<h { for x in 0..<w { values[y * w + x] = UInt8(clamp(base.load(fromByteOffset: y * row + x * 4, as: Float.self), 0, 1) * 255) } }
            return Mask(width: w, height: h, values: values).resized(width: doc.width, height: doc.height)
        }.value
    }

    // MARK: Words in the picture

    struct FoundText: Identifiable, Sendable { let id = UUID(); var text: String; var corners: [Point] }

    /// Read on the iPhone itself.
    func findText() async throws -> [FoundText] {
        let renderer = renderer, doc = document
        return try await Task.detached(priority: .userInitiated) {
            guard let cg = Pictures.cgImage(renderer.preview(doc, side: 3072), wideGamut: doc.wideGamut) else { return [] }
            let request = VNRecognizeTextRequest()
            request.recognitionLevel = .accurate
            request.automaticallyDetectsLanguage = true
            try VNImageRequestHandler(cgImage: cg).perform([request])
            let w = Double(doc.width), h = Double(doc.height)
            return (request.results ?? []).compactMap { line in
                guard let text = line.topCandidates(1).first?.string else { return nil }
                return FoundText(text: text, corners: [line.topLeft, line.topRight, line.bottomRight, line.bottomLeft].map { (p: CGPoint) in Point(Double(p.x) * w, (1 - Double(p.y)) * h) })
            }
        }.value
    }

    func textMask(_ found: [FoundText]) -> Mask { Mask.polygons(width: document.width, height: document.height, found.map(\.corners)).grown(by: max(2, document.width / 400)) }

    // MARK: Taking things out

    func removeSelected() {
        guard let selection = document.selection else { return message = String(localized: "Select what to remove first") }
        run("Removing") { [self] in try await erase(selection, String(localized: "Remove")); document.selection = nil; commit(String(localized: "Deselect")) }
    }

    /// Fills the masked part from its surroundings, on a layer that covers only that part.
    private func erase(_ mask: Mask, _ name: String) async throws {
        let sent = try await upload(), png = try await png(mask)
        let result = try await app.vision().erase(sent.data, mask: png)
        let reach = 9 + 3
        let cover = await Task.detached { mask.grown(by: reach).feathered(2) }.value
        try await addResult(result, of: sent, name, mask: cover)
    }

    func removeWithStroke(_ stroke: Stroke) {
        guard let cover = Coverage(stroke, width: document.width, height: document.height, selection: document.selection) else { return }
        let area = cover.mask(width: document.width, height: document.height)
        run("Removing") { [self] in
            do { try await erase(area, String(localized: "Remove")) }
            catch where unreachable(error) {
                // Healing from nearby pixels does small things well enough
                let renderer = renderer, doc = document
                let healed = await Task.detached(priority: .userInitiated) { Retouch.apply(.heal, stroke: stroke, to: renderer.merged(doc)) }.value
                try Task.checkCancellation()
                var layer = Layer(name: String(localized: "Remove"), content: .raster(healed))
                layer.mask = area.grown(by: 2)
                change(String(localized: "Remove")) { $0.activeID = $0.layers.last?.id; $0.insert(layer) }
                message = String(localized: "The PC doesn't answer: the iPhone healed this itself. Large things need the PC.")
            }
        }
    }

    /// Finds the wisps around the hair and paints the background back over them.
    func fixHair(strength: Double) {
        run("Fixing the hair") { [self] in
            let client = try app.vision(), sent = try await upload(side: Self.findSide)
            let hair = try await mask(try await client.select(image: sent.data, words: "hair"))
            guard !hair.isEmpty else { return message = String(localized: "No hair was found") }
            let person = try await mask(try await client.subject(sent.data, refine: true))
            let strands = await Task.detached(priority: .userInitiated) { HairFix.flyaways(hair: hair.combined(with: person, .intersect).combined(with: hair, .add), person: person, strength: strength) }.value
            guard strands.values.contains(where: { $0 > 127 }) else { return message = String(localized: "No loose hair was found") }
            try Task.checkCancellation()
            try await erase(document.selection.map { strands.combined(with: $0, .intersect) } ?? strands, String(localized: "Hair fix"))
        }
    }

    // MARK: Whole-picture models

    private func transform(_ title: LocalizedStringKey, _ name: String, _ ask: @escaping (VisionClient, Data) async throws -> Data, fallback: (@Sendable (CIImage, Double) -> CIImage)? = nil) {
        run(title) { [self] in
            do {
                let sent = try await upload()
                try await addResult(try await ask(try app.vision(), sent.data), of: sent, name, mask: nil)
            }
            catch where fallback != nil && unreachable(error) {
                let renderer = renderer, doc = document
                let image = await Task.detached(priority: .userInitiated) {
                    let source = renderer.compose(doc)
                    return renderer.bitmap(fallback!(source.clampedToExtent(), Double(max(doc.width, doc.height))).cropped(to: source.extent), doc.rect, documentHeight: doc.height)
                }.value
                try Task.checkCancellation()
                var layer = Layer(name: name, content: .raster(image))
                layer.mask = doc.selection
                change(name) { $0.activeID = $0.layers.last?.id; $0.insert(layer) }
                message = String(localized: "The PC doesn't answer: the iPhone did a simpler version itself.")
            }
        }
    }

    /// Changes what the words ask for. The model works on about a megapixel, so the result is softer than a large picture.
    func editWithWords(_ words: String) {
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return }
        run("Changing the picture") { [self] in
            let sent = try await upload(side: Self.findSide)
            try await addResult(try await app.vision().edit(sent.data, words: words), of: sent, words.count > 30 ? String(words.prefix(29)) + "…" : words, mask: nil)
        }
    }

    func retouchPortrait(_ settings: VisionClient.Portrait) {
        transform("Retouching", String(localized: "Portrait retouch"), { try await $0.portrait($1, settings) })
    }

    func restoreFaces(model: String, strength: Double, fidelity: Double) {
        transform("Restoring faces", String(localized: "Restore faces"), { try await $0.restoreFaces($1, model: model, strength: strength, fidelity: fidelity) })
    }

    func denoise(_ strength: Double) {
        transform("Removing noise", String(localized: "Denoise"), { try await $0.enhance($1, denoise: true, strength: strength) },
                  fallback: { image, _ in image.applyingFilter("CINoiseReduction", parameters: ["inputNoiseLevel": strength * 0.06, "inputSharpness": 0.4]) })
    }

    func enhanceDetail(_ strength: Double) {
        transform("Bringing out detail", String(localized: "Enhance detail"), { try await $0.enhance($1, denoise: false, strength: strength) },
                  fallback: { image, side in image.applyingFilter("CIUnsharpMask", parameters: [kCIInputRadiusKey: side / 1200, kCIInputIntensityKey: strength]) })
    }

    func blurBackground(_ radius: Double, focus: Point?) {
        transform("Blurring the background", String(localized: "Lens blur"), { try await $0.lensBlur($1, radius: radius, focus: focus, range: 0.15) })
    }

    /// The most a finished upscale may hold: more doesn't fit in the phone's memory.
    static let largestPixels = 50_000_000

    var upscaleLimit: Double { (Double(Self.largestPixels) / Double(document.width * document.height)).squareRoot() }

    /// The whole picture becomes one layer of the new size; the layers are a step back in the history.
    func upscale(_ times: Double, model: String?) {
        let times = min(times, upscaleLimit)
        guard times > 1.05 else { return message = String(localized: "This picture is already as large as the iPhone can hold") }
        run("Enlarging") { [self] in
            let w = Int(Double(document.width) * times), h = Int(Double(document.height) * times), wide = document.wideGamut
            var note: String?
            let image: Bitmap
            do {
                let sent = try await upload(), data = try await app.vision().upscale(sent.data, times: times, model: model)
                let limit = Self.largestPixels + 1_000_000
                image = try await Task.detached(priority: .userInitiated) { () -> Bitmap in
                    let solid = try Pictures.bitmap(data, maxPixels: limit, wideGamut: wide).0
                    return sent.opacity.map(solid.offWhite) ?? solid
                }.value
            } catch where unreachable(error) {
                let renderer = renderer, doc = document
                image = await Task.detached(priority: .userInitiated) {
                    let k = Double(w) / Double(doc.width), large = renderer.compose(doc).clampedToExtent().applyingFilter("CILanczosScaleTransform", parameters: [kCIInputScaleKey: k, kCIInputAspectRatioKey: 1])
                    return renderer.bitmap(large, IntRect(x: 0, y: 0, width: w, height: h), documentHeight: h)
                }.value
                note = String(localized: "The PC doesn't answer: the iPhone enlarged this itself, without adding detail.")
            }
            try Task.checkCancellation()
            var out = EditorDocument(name: document.name, image: image, wideGamut: wide)
            out.layers[0].name = String(localized: "Enlarged")
            out.origin = document.origin
            document = out
            commit(String(localized: "Enlarge"))
            fit()
            message = note
        }
    }
}
