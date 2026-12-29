import Foundation

/// What the project formats need from the system: PNG both ways, and a layer drawn as plain pixels.
struct PictureCodec {
    var encodePNG: (Bitmap, _ wideGamut: Bool) throws -> Data
    var decodePNG: (Data) throws -> Bitmap
    /// Any layer but an adjustment, as pixels and the place of their top left corner.
    var pixels: (Layer, EditorDocument) throws -> (image: Bitmap, x: Int, y: Int)
    var merged: (EditorDocument) throws -> Bitmap
    /// The colour profile that names a document's space.
    var profile: (_ wideGamut: Bool) -> Data? = { _ in nil }
}

/// What a file's colour profile asks for: the space to work in, and how its numbers get there.
struct ColorProfile {
    var wideGamut: Bool
    var convert: (Bitmap) throws -> Bitmap
}

/// Something in a file that didn't come along as it was. `text` is looked up in the reader's language; %@ is `name`.
struct FileNote: Hashable, Sendable {
    var text: String
    var name: String?
    static let groups = FileNote(text: "Groups were opened up")
}

/// Vault Photos' own project file, as the desktop editor reads and writes it (src/editor/formats/vpdoc.js).
enum Vpdoc {
    static let mimetype = "application/x-vault-photos-document"
    private static let originKey = "iPhoneOrigin"

    static func write(_ doc: EditorDocument, codec: PictureCodec) throws -> Data {
        var files: [(name: String, data: Data)] = [("mimetype", Data(mimetype.utf8))]
        func add(_ name: String, _ image: Bitmap) throws -> String {
            files.append((name, try codec.encodePNG(image, doc.wideGamut)))
            return name
        }
        var layers: [[String: Any]] = []
        for (n, layer) in doc.layers.enumerated() {
            var item: [String: Any] = [
                "id": layer.id, "name": layer.name, "visible": layer.visible, "opacity": layer.opacity, "blendMode": layer.blend.rawValue,
                "clipping": layer.clipped, "locked": layer.locked, "mask": NSNull(), "src": NSNull(), "x": 0, "y": 0, "width": doc.width, "height": doc.height,
            ]
            if let mask = layer.mask {
                item["mask"] = ["src": try add("masks/mask_\(n + 1).png", Bitmap(grey: mask)), "enabled": layer.maskEnabled, "x": 0, "y": 0,
                                "width": mask.width, "height": mask.height, "defaultColor": 255, "invert": false] as [String: Any]
            }
            if case .adjustment(let params) = layer.content {
                item["type"] = "adjustment"
                item["params"] = params.json
            } else {
                let drawn = try codec.pixels(layer, doc)
                item["type"] = "raster"
                item["src"] = try add("layers/layer_\(n + 1).png", drawn.image)
                item["x"] = drawn.x; item["y"] = drawn.y; item["width"] = drawn.image.width; item["height"] = drawn.image.height
                let offset = layer.transform.wholePixelOffset != nil
                if case .text(let t) = layer.content, offset {
                    item["type"] = "text"
                    item["textMeta"] = ["text": t.text, "fontFamily": t.font == "System" ? "sans-serif" : t.font, "fontSize": t.size, "fontWeight": t.bold ? "700" : "400",
                                        "fontStyle": t.italic ? "italic" : "normal", "color": t.color, "strokeColor": t.strokeColor, "strokeWidth": t.strokeWidth,
                                        "align": t.align, "tx": t.padding, "ty": t.padding + t.size * 0.95] as [String: Any]
                } else if case .shape(let s) = layer.content, offset {
                    item["type"] = "shape"
                    item["shapeMeta"] = ["kind": s.kind.rawValue, "x1": s.a.x, "y1": s.a.y, "x2": s.b.x, "y2": s.b.y, "strokeColor": s.stroke,
                                         "fillColor": s.fill, "strokeWidth": s.width, "label": s.label] as [String: Any]
                }
            }
            layers.append(item)
        }
        var channels: [[String: Any]] = []
        for (n, saved) in doc.savedSelections.enumerated() {
            channels.append(["id": saved.id, "name": saved.name, "src": try add("channels/channel_\(n + 1).png", Bitmap(grey: saved.mask))])
        }
        let merged = try codec.merged(doc)
        _ = try add("preview/merged.png", merged)
        _ = try add("Thumbnails/thumbnail.png", merged.fitted(256))
        let manifest: [String: Any] = [
            "schemaVersion": 1, "application": "vault-photos", "width": doc.width, "height": doc.height, "dpi": 72, "colorSpace": doc.wideGamut ? "Display P3" : "sRGB",
            "bitDepth": 8, "hasHdrFloat": false, "layers": layers, "guides": [Any](), "channels": channels, "history": [Any](), "metadata": doc.origin.map { [originKey: $0.base64EncodedString()] } ?? [:],
            "paths": try JSONSerialization.jsonObject(with: JSONEncoder().encode(doc.paths)), "name": doc.name, "activeLayerId": doc.activeID ?? NSNull(),
        ]
        files.insert(("manifest.json", try JSONSerialization.data(withJSONObject: manifest, options: [.sortedKeys])), at: 1)
        return Zip.write(files)
    }

    static func read(_ data: Data, codec: PictureCodec, maxPixels: Int = 60_000_000) throws -> (EditorDocument, warnings: [FileNote]) {
        let files = try Zip.read(data)
        guard let raw = files["manifest.json"], let manifest = try JSONSerialization.jsonObject(with: raw) as? [String: Any] else {
            throw FileProblem(errorDescription: "The project has no contents list")
        }
        guard (manifest["schemaVersion"] as? Int ?? 0) == 1 else { throw FileProblem(errorDescription: "This project was made by a newer version") }
        guard let width = manifest["width"] as? Int, let height = manifest["height"] as? Int, width > 0, height > 0, width <= 30_000, height <= 30_000, width * height <= maxPixels else {
            throw FileProblem(errorDescription: "The project is too big for this phone")
        }
        var warnings: [FileNote] = []
        func note(_ text: FileNote) { if !warnings.contains(text) { warnings.append(text) } }
        func adjustment(_ json: [String: Any]) -> AdjustParams {
            if AdjustParams.hasUnknownEffect(json) { note(FileNote(text: "Some of the desktop's effects aren't shown here, such as wave, perspective or liquify. Saving here leaves them out.")) }
            return AdjustParams(json: json)
        }
        func picture(_ name: Any?) throws -> Bitmap? {
            guard let name = name as? String, let png = files[name] else { return nil }
            return try codec.decodePNG(png)
        }
        func number(_ v: Any?, _ fallback: Double) -> Double { (v as? NSNumber)?.doubleValue ?? fallback }

        func layers(_ items: [[String: Any]], _ hidden: Bool, _ groupOpacity: Double) throws -> [Layer] {
            try items.flatMap { item -> [Layer] in
                let visible = item["visible"] as? Bool ?? true, opacity = number(item["opacity"], 1)
                if let children = item["children"] as? [[String: Any]] {
                    note(.groups)
                    return try layers(children, hidden || !visible, groupOpacity * opacity)
                }
                let x = number(item["x"], 0), y = number(item["y"], 0), image = try picture(item["src"])
                var content: Layer.Content?, transform = Affine.translation(x, y)
                switch item["type"] as? String {
                case "adjustment":
                    content = .adjustment(adjustment(item["params"] as? [String: Any] ?? [:]))
                    transform = .identity
                case "text":
                    if let meta = item["textMeta"] as? [String: Any] {
                        var t = TextSpec()
                        t.text = meta["text"] as? String ?? "Text"
                        let family = meta["fontFamily"] as? String ?? "sans-serif"
                        t.font = family == "sans-serif" ? "System" : family
                        t.size = number(meta["fontSize"], 32)
                        t.bold = (Int("\(meta["fontWeight"] ?? "700")") ?? (meta["fontWeight"] as? String == "bold" ? 700 : 400)) >= 600
                        t.italic = meta["fontStyle"] as? String == "italic"
                        t.color = meta["color"] as? String ?? "#ffffff"
                        t.strokeColor = meta["strokeColor"] as? String ?? "#000000"
                        t.strokeWidth = number(meta["strokeWidth"], 0)
                        t.align = meta["align"] as? String ?? "left"
                        content = .text(t)
                        transform = .translation(x + number(meta["tx"], 16) - t.padding, y + number(meta["ty"], 48) - t.padding - t.size * 0.95)
                    }
                case "shape":
                    if let meta = item["shapeMeta"] as? [String: Any], let kind = ShapeSpec.Kind(rawValue: meta["kind"] as? String ?? "") {
                        content = .shape(ShapeSpec(kind: kind, a: Point(number(meta["x1"], 0), number(meta["y1"], 0)), b: Point(number(meta["x2"], 0), number(meta["y2"], 0)),
                                                   stroke: meta["strokeColor"] as? String ?? "#ff3355", fill: meta["fillColor"] as? String ?? "transparent",
                                                   width: number(meta["strokeWidth"], 4), label: meta["label"] as? String ?? ""))
                    }
                default: break
                }
                if content == nil, let image { content = .raster(image) }
                guard let content else { return [] }
                var layer = Layer(id: item["id"] as? String ?? UUID().uuidString, name: item["name"] as? String ?? "Layer", content: content, transform: transform)
                layer.visible = visible && !hidden
                layer.opacity = clamp01(opacity * groupOpacity)
                layer.locked = item["locked"] as? Bool ?? false
                layer.clipped = item["clipping"] as? Bool ?? false
                let mode = item["blendMode"] as? String ?? "normal"
                if let blend = Blend(rawValue: mode) { layer.blend = blend } else if mode != "pass-through" { note(FileNote(text: "Blend mode %@ became normal", name: mode)) }
                if let mask = item["mask"] as? [String: Any], let grey = try picture(mask["src"]) {
                    let mx = Int(number(mask["x"], x)), my = Int(number(mask["y"], y)), outside = UInt8(clamp(number(mask["defaultColor"], 255), 0, 255))
                    let placed = grey.greyMask.cropped(to: IntRect(x: -mx, y: -my, width: width, height: height), fill: outside)
                    layer.mask = mask["invert"] as? Bool == true ? placed.inverted() : placed
                    layer.maskEnabled = mask["enabled"] as? Bool ?? true
                }
                return [layer]
            }
        }
        var doc = EditorDocument(name: manifest["name"] as? String ?? "Project", width: width, height: height,
                                 layers: try layers(manifest["layers"] as? [[String: Any]] ?? [], false, 1))
        if doc.layers.isEmpty, let merged = try picture("preview/merged.png") { doc.layers = [Layer(name: "Background", content: .raster(merged))] }
        guard !doc.layers.isEmpty else { throw FileProblem(errorDescription: "The project has no layer this app can read") }
        let wanted = manifest["activeLayerId"] as? String
        doc.activeID = doc.layers.contains { $0.id == wanted } ? wanted : doc.layers.last?.id
        // The desktop's sliders work on the whole picture without a layer; here they are one, on top
        if let live = manifest["liveAdjustments"] as? [String: Any] {
            let params = adjustment(live)
            if params.resolved.isVisible { doc.layers.append(Layer(name: "Adjustments", content: .adjustment(params))) }
        }
        doc.origin = ((manifest["metadata"] as? [String: Any])?[originKey] as? String).flatMap { Data(base64Encoded: $0) }
        doc.wideGamut = (manifest["colorSpace"] as? String ?? "").lowercased().contains("p3")
        for channel in manifest["channels"] as? [[String: Any]] ?? [] {
            if let grey = try picture(channel["src"]), grey.width == width, grey.height == height {
                doc.savedSelections.append(SavedSelection(id: channel["id"] as? String ?? UUID().uuidString, name: channel["name"] as? String ?? "Selection", mask: grey.greyMask))
            }
        }
        if let paths = manifest["paths"], JSONSerialization.isValidJSONObject(paths) {
            doc.paths = (try? JSONDecoder().decode([VectorPath].self, from: JSONSerialization.data(withJSONObject: paths))) ?? []
        }
        return (doc, warnings)
    }
}

extension Bitmap {
    convenience init(grey mask: Mask) {
        var data = Data(count: mask.width * mask.height * 4)
        data.withUnsafeMutableBytes { (raw: UnsafeMutableRawBufferPointer) in
            let out = raw.bindMemory(to: UInt32.self)
            for (i, v) in mask.values.enumerated() { out[i] = (UInt32(v) * 0x010101 | 0xFF00_0000).littleEndian }
        }
        self.init(width: mask.width, height: mask.height, data: data)
    }

    /// The red channel: how a saved mask is read.
    var greyMask: Mask {
        Mask(width: width, height: height, values: data.withUnsafeBytes { (px: UnsafeRawBufferPointer) in (0..<width * height).map { px[$0 * 4] } })
    }

    /// Averaged down so that its long side is at most `side`.
    func fitted(_ side: Int) -> Bitmap {
        let k = Double(side) / Double(max(width, height))
        guard k < 1 else { return self }
        let w = max(1, Int(Double(width) * k)), h = max(1, Int(Double(height) * k))
        var out = Data(count: w * h * 4)
        data.withUnsafeBytes { (px: UnsafeRawBufferPointer) in
            out.withUnsafeMutableBytes { (target: UnsafeMutableRawBufferPointer) in
                for y in 0..<h { for x in 0..<w {
                    let y0 = y * height / h, y1 = max(y0 + 1, (y + 1) * height / h), x0 = x * width / w, x1 = max(x0 + 1, (x + 1) * width / w)
                    let sy = max(1, (y1 - y0) / 4), sx = max(1, (x1 - x0) / 4)
                    var sum = SIMD4<Int>(), n = 0
                    for yy in stride(from: y0, to: y1, by: sy) { for xx in stride(from: x0, to: x1, by: sx) {
                        let i = (yy * width + xx) * 4
                        sum = sum &+ SIMD4(Int(px[i]), Int(px[i + 1]), Int(px[i + 2]), Int(px[i + 3])); n += 1
                    } }
                    for c in 0..<4 { target[(y * w + x) * 4 + c] = UInt8(sum[c] / n) }
                } }
            }
        }
        return Bitmap(width: w, height: h, data: out)
    }
}
