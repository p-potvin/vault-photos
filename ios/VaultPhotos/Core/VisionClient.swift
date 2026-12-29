import Foundation

/// The Vision service on the PC (vault-commander's conductor, port 7717): every model runs there, on its graphics card.
struct VisionClient: Sendable {
    let link: ServiceLink

    init(address: String) throws {
        // A first call may load a model of several GB, and a large upscale takes minutes
        link = try ServiceLink(address, defaultPort: 7717, wait: 600, connections: 2)
    }

    struct Answer: Decodable, Sendable {
        var imageBase64: String?
        var maskBase64: String?
        var depthBase64: String?
        var sessionId: String?
        var detections: [Detection]?
        enum CodingKeys: String, CodingKey {
            case imageBase64 = "image_base64", maskBase64 = "mask_png_base64", depthBase64 = "depth_png_base64", sessionId = "session_id", detections
        }

        static func bytes(_ text: String?) throws -> Data {
            guard let text, let data = Data(base64Encoded: text.hasPrefix("data:") ? String(text[(text.firstIndex(of: ",") ?? text.startIndex)...].dropFirst()) : text), !data.isEmpty else {
                throw ServiceError(kind: .badAnswer, message: "The PC gave no picture back")
            }
            return data
        }
        func image() throws -> Data { try Self.bytes(imageBase64) }
        func mask() throws -> Data { try Self.bytes(maskBase64) }
        func depth() throws -> Data { try Self.bytes(depthBase64) }
    }

    struct Detection: Decodable, Hashable, Sendable {
        var label: String
        var confidence: Double
        var bbox: [Double]
    }

    struct Models: Decodable, Sendable {
        struct Model: Decodable, Hashable, Identifiable, Sendable { var id: String }
        var categories: [String: [Model]]
    }

    static func uri(_ data: Data) -> String {
        let png = data.starts(with: [0x89, 0x50, 0x4e, 0x47])
        return "data:image/\(png ? "png" : "jpeg");base64,\(data.base64EncodedString())"
    }

    func health() async throws { _ = try await link.data("/health", wait: 6) }

    func models() async throws -> Models { try await link.json(Models.self, "/models", query: ["available_only": "true"], wait: 20) }

    func run(_ op: String, _ body: [String: Any]) async throws -> Answer {
        var full = body
        full["return_base64"] = true
        return try link.decode(Answer.self, await link.data("/ops/\(op)", method: "POST", body: JSONSerialization.data(withJSONObject: full)))
    }

    // Selections. Coordinates are in the pixels of the picture that was sent.

    func openSession(_ image: Data) async throws -> String {
        guard let id = try await run("segment.encode", ["image": Self.uri(image), "model": "sam3"]).sessionId else {
            throw ServiceError(kind: .badAnswer, message: "The PC opened no selection session")
        }
        return id
    }

    func select(session: String, points: [(Point, include: Bool)]) async throws -> Data {
        try await run("segment.points", ["session_id": session, "model": "sam3", "points": points.map { [$0.0.x, $0.0.y] }, "labels": points.map { $0.include ? 1 : 0 }]).mask()
    }

    func select(session: String, box a: Point, _ b: Point) async throws -> Data {
        try await run("segment.box", ["session_id": session, "model": "sam3", "box": [min(a.x, b.x), min(a.y, b.y), max(a.x, b.x), max(a.y, b.y)]]).mask()
    }

    func select(image: Data, words: String) async throws -> Data {
        try await run("segment.text", ["image": Self.uri(image), "model": "sam3", "text": words]).mask()
    }

    func objects(_ image: Data) async throws -> [Detection] { try await run("detect.objects", ["image": Self.uri(image)]).detections ?? [] }

    /// The subject's outline from BiRefNet lite, with its hair refined when asked.
    func subject(_ image: Data, model: String = "birefnet-lite", refine: Bool) async throws -> Data {
        try await run("background.remove", ["image": Self.uri(image), "model": model, "refine_matte": refine]).mask()
    }

    func refineEdges(_ image: Data, mask: Data, reach: Int) async throws -> Data {
        try await run("matte.refine", ["image": Self.uri(image), "mask": Self.uri(mask), "erode_px": reach, "dilate_px": reach + reach / 2]).mask()
    }

    func erase(_ image: Data, mask: Data, grow: Int = 9, feather: Double = 3) async throws -> Data {
        try await run("inpaint.remove", ["image": Self.uri(image), "mask": Self.uri(mask), "dilate": grow, "feather": feather]).image()
    }

    func edit(_ image: Data, words: String) async throws -> Data {
        try await run("image.edit", ["image": Self.uri(image), "prompt": words]).image()
    }

    func upscale(_ image: Data, times: Double, model: String?) async throws -> Data {
        var body: [String: Any] = ["image": Self.uri(image), "outscale": times]
        if let model { body["model"] = model }
        return try await run("upscale.image", body).image()
    }

    func enhance(_ image: Data, denoise: Bool, strength: Double) async throws -> Data {
        try await run(denoise ? "enhance.denoise" : "enhance.detail", ["image": Self.uri(image), "strength": strength]).image()
    }

    func restoreFaces(_ image: Data, model: String, strength: Double, fidelity: Double) async throws -> Data {
        try await run("face.restore", ["image": Self.uri(image), "model": model, "strength": strength, "fidelity": fidelity]).image()
    }

    struct Portrait: Hashable, Sendable { var skin = 0.45, blemishes = 0.25, eyes = 0.25, teeth = 0.25, lips = 0.0 }

    func portrait(_ image: Data, _ p: Portrait) async throws -> Data {
        try await run("portrait.retouch", ["image": Self.uri(image), "skin_smooth": p.skin, "blemish_heal": p.blemishes, "eye_brighten": p.eyes, "teeth_whiten": p.teeth, "lip_enhance": p.lips]).image()
    }

    func lensBlur(_ image: Data, radius: Double, focus: Point?, range: Double) async throws -> Data {
        var body: [String: Any] = ["image": Self.uri(image), "bokeh_blur": radius, "dof_range": range]
        if let focus { body["focus_point"] = [Int(focus.x), Int(focus.y)] }
        return try await run("depth.estimate", body).image()
    }
}

/// One-click hair fix: which pixels are flyaways. `hair` is the soft hair outline, `person` the whole subject's.
enum HairFix {
    /// Wisps are the thin strands the outlines mark just outside the hair's solid shape. The solid shape, the rest of the
    /// person and the plain background between the strands are never touched.
    static func flyaways(hair: Mask, person: Mask, strength: Double) -> Mask {
        let side = Double(max(hair.width, hair.height)), reach = max(3, Int(side * (0.012 + 0.028 * clamp01(strength)))), thin = max(1, reach / 3)
        let solidHair = hair.grown(by: -thin).grown(by: thin), solidPerson = person.grown(by: -thin).grown(by: thin)
        // The person's outline also holds fingers and glasses: there, only what is thinner still counts as a strand
        let strands = hair.thinParts(thin).combined(with: person.thinParts(max(1, thin / 3)), .add)
        // Faint strands count in full, the grain of a soft edge not at all; nor does a round edge, which leaves a pixel or so
        let marked = Mask(width: hair.width, height: hair.height, values: strands.values.map { UInt8(clamp((Int($0) - 24) * 255 / 72, 0, 255)) })
            .combined(with: solidHair.grown(by: 2), .subtract)
            .combined(with: solidPerson.grown(by: 2), .subtract)
        guard !marked.isEmpty else { return marked }
        return marked.combined(with: solidHair.grown(by: reach), .intersect)
            .grown(by: 2)
            .combined(with: solidHair, .subtract)
            .combined(with: solidPerson.grown(by: 1), .subtract)
            .feathered(1.2)
    }
}
