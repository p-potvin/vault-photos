import Foundation

/// Photoshop files: 8-bit RGB with layers, masks, clipping, opacity and blend modes, both ways.
enum Psd {
    private static let modes: [(Blend, String)] = [
        (.normal, "norm"), (.multiply, "mul "), (.screen, "scrn"), (.overlay, "over"), (.darken, "dark"), (.lighten, "lite"), (.colorDodge, "div "), (.colorBurn, "idiv"),
        (.hardLight, "hLit"), (.softLight, "sLit"), (.difference, "diff"), (.exclusion, "smud"), (.hue, "hue "), (.saturation, "sat "), (.color, "colr"), (.luminosity, "lum "),
    ]

    private struct Writer {
        var data = Data()
        mutating func big(_ v: Int, _ n: Int) { for i in stride(from: n - 1, through: 0, by: -1) { data.append(UInt8(truncatingIfNeeded: v >> (8 * i))) } }
        mutating func text(_ s: String) { data += Data(s.utf8) }
        /// A block after its own length, padded to `multiple`.
        mutating func block(_ body: Data, multiple: Int = 1) {
            let pad = (multiple - body.count % multiple) % multiple
            big(body.count + pad, 4)
            data += body + Data(count: pad)
        }
    }

    static func packBits(_ row: [UInt8]) -> [UInt8] {
        var out: [UInt8] = [], i = 0
        while i < row.count {
            var run = 1
            while i + run < row.count, run < 128, row[i + run] == row[i] { run += 1 }
            if run >= 3 { out += [UInt8(truncatingIfNeeded: 1 - run), row[i]]; i += run; continue }
            let start = i
            while i < row.count, i - start < 128, !(i + 2 < row.count && row[i] == row[i + 1] && row[i] == row[i + 2]) { i += 1 }
            out.append(UInt8(i - start - 1))
            out += row[start..<i]
        }
        return out
    }

    private static func planes(_ image: Bitmap) -> [[UInt8]] {
        // Straight colours, as the format wants them: red, green, blue, opacity
        let n = image.width * image.height
        var out = Array(repeating: [UInt8](repeating: 0, count: n), count: 4)
        image.data.withUnsafeBytes { (px: UnsafeRawBufferPointer) in
            for i in 0..<n {
                let a = Int(px[i * 4 + 3])
                out[3][i] = UInt8(a)
                guard a > 0 else { continue }
                for c in 0..<3 { out[c][i] = UInt8(min(255, (Int(px[i * 4 + c]) * 255 + a / 2) / a)) }
            }
        }
        return out
    }

    private static func compressed(_ plane: [UInt8], _ width: Int, _ height: Int) -> (counts: Data, rows: Data) {
        var counts = Writer(), rows = Data()
        for y in 0..<height {
            let row = packBits(Array(plane[y * width..<(y + 1) * width]))
            counts.big(row.count, 2)
            rows += row
        }
        return (counts.data, rows)
    }

    /// Adjustment layers can't be carried as such: their effect is in the merged picture that the file also holds.
    static func write(_ doc: EditorDocument, codec: PictureCodec) throws -> Data {
        guard doc.width <= 30_000, doc.height <= 30_000 else { throw FileProblem(errorDescription: "Too big for a PSD") }
        var out = Writer()
        out.text("8BPS"); out.big(1, 2); out.data += Data(count: 6); out.big(3, 2); out.big(doc.height, 4); out.big(doc.width, 4); out.big(8, 2); out.big(3, 2)
        out.big(0, 4)
        var resources = Writer()
        if let profile = codec.profile(doc.wideGamut) {
            resources.text("8BIM"); resources.big(profileID, 2); resources.big(0, 2); resources.big(profile.count, 4)
            resources.data += profile + Data(count: profile.count % 2)
        }
        out.block(resources.data)

        var records = Writer(), pixels = Data()
        let layers = doc.layers.filter { !$0.isAdjustment }
        records.big(layers.count, 2)
        for layer in layers {
            let drawn = try codec.pixels(layer, doc), image = drawn.image, all = planes(image)
            var channels: [(Int, Data)] = []
            for (id, plane) in [(-1, all[3]), (0, all[0]), (1, all[1]), (2, all[2])] {
                let packed = compressed(plane, image.width, image.height)
                channels.append((id, Data([0, 1]) + packed.counts + packed.rows))
            }
            var extra = Writer()
            if let mask = layer.mask {
                let packed = compressed(mask.values, mask.width, mask.height)
                channels.append((-2, Data([0, 1]) + packed.counts + packed.rows))
                var m = Writer()
                m.big(0, 4); m.big(0, 4); m.big(mask.height, 4); m.big(mask.width, 4); m.big(255, 1); m.big(layer.maskEnabled ? 0 : 2, 1); m.big(0, 2)
                extra.block(m.data)
            } else { extra.big(0, 4) }
            extra.big(0, 4)
            // The short name in its padded box, then the real one
            let short = Array(layer.name.utf8.filter { $0 < 128 }.prefix(31))
            var pascal = Data([UInt8(short.count)] + short)
            while pascal.count % 4 != 0 { pascal.append(0) }
            extra.data += pascal
            let units = Array(layer.name.utf16)
            var name = Writer()
            name.big(units.count, 4)
            for u in units { name.big(Int(u), 2) }
            extra.text("8BIMluni"); extra.block(name.data, multiple: 4)

            for v in [drawn.y, drawn.x, drawn.y + image.height, drawn.x + image.width] { records.big(v, 4) }
            records.big(channels.count, 2)
            for (id, body) in channels { records.big(id, 2); records.big(body.count, 4); pixels += body }
            records.text("8BIM" + (modes.first { $0.0 == layer.blend }?.1 ?? "norm"))
            records.big(Int((layer.opacity * 255).rounded()), 1); records.big(layer.clipped ? 1 : 0, 1); records.big(layer.visible ? 8 : 10, 1); records.big(0, 1)
            records.block(extra.data)
        }
        var section = Writer()
        section.block(records.data + pixels, multiple: 2)
        section.big(0, 4)
        out.block(section.data)

        let merged = planes(try codec.merged(doc).onWhite)
        out.big(1, 2)
        let packed = merged[0..<3].map { compressed($0, doc.width, doc.height) }
        for p in packed { out.data += p.counts }
        for p in packed { out.data += p.rows }
        return out.data
    }

    private static let profileID = 1039

    /// The ICC profile among a file's image resources.
    private static func iccProfile(_ resources: Data) throws -> Data? {
        var r = ByteReader(resources)
        while r.at + 12 <= r.bytes.count {
            guard String(decoding: try r.take(4), as: UTF8.self) == "8BIM" else { return nil }
            let id = try r.big(2), name = try r.u8()
            _ = try r.take(name + (name + 1) % 2)
            let size = try r.big(4), body = try r.take(size)
            if id == profileID { return Data(body) }
            if size % 2 == 1 && r.at < r.bytes.count { _ = try r.u8() }
        }
        return nil
    }

    /// `profile` makes sense of the file's own colour profile; without it the numbers are taken as sRGB.
    static func read(_ data: Data, maxPixels: Int = 60_000_000, profile: (Data) -> ColorProfile? = { _ in nil }) throws -> (EditorDocument, warnings: [FileNote]) {
        var r = ByteReader(data), warnings: [FileNote] = []
        guard String(decoding: try r.take(4), as: UTF8.self) == "8BPS", try r.big(2) == 1 else { throw FileProblem(errorDescription: "This isn't a PSD this app can read") }
        _ = try r.take(6)
        let channelCount = try r.big(2), height = try r.big(4), width = try r.big(4), depth = try r.big(2), mode = try r.big(2)
        guard depth == 8, mode == 3 || mode == 1 else { throw FileProblem(errorDescription: "Only 8-bit RGB Photoshop files can be opened here") }
        guard width > 0, height > 0, width <= 30_000, height <= 30_000, width * height <= maxPixels else { throw FileProblem(errorDescription: "The picture is too big for this phone") }
        _ = try r.take(try r.big(4))
        let resources = Data(try r.take(try r.big(4))), colors = (try? iccProfile(resources)).flatMap(profile)

        func plane(_ w: Int, _ h: Int, _ length: Int) throws -> [UInt8] {
            let end = r.at + length, kind = try r.big(2)
            defer { r.at = min(end, r.bytes.count) }
            if w <= 0 || h <= 0 { return [] }
            if kind == 0 { return Array(try r.take(w * h)) }
            guard kind == 1 else { throw FileProblem(errorDescription: "This Photoshop file is packed in a way this app can't read") }
            let counts = try (0..<h).map { _ in try r.big(2) }
            var out = [UInt8]()
            out.reserveCapacity(w * h)
            for n in counts { out += try unpack(try r.take(n), w) }
            return out
        }

        var doc = EditorDocument(name: "Photoshop file", width: width, height: height)
        let sectionLength = try r.big(4), sectionEnd = r.at + sectionLength
        if sectionLength > 0, try r.big(4) > 0 {
            struct Record { var box = IntRect(), channels: [(Int, Int)] = [], mode = "norm", opacity = 255, clipped = false, visible = true, name = "Layer", maskBox: IntRect?, maskOutside = 255, maskEnabled = true, divider = 0 }
            var records: [Record] = []
            for _ in 0..<abs(try r.i16()) {
                var item = Record()
                let t = try r.i32(), l = try r.i32(), b = try r.i32(), ri = try r.i32()
                item.box = IntRect(x: l, y: t, width: ri - l, height: b - t)
                guard item.box.width >= 0, item.box.height >= 0, item.box.width <= 30_000, item.box.height <= 30_000, item.box.width * item.box.height <= maxPixels * 2 else { throw FileProblem(errorDescription: "The Photoshop file is damaged") }
                for _ in 0..<(try r.big(2)) { item.channels.append((try r.i16(), try r.big(4))) }
                _ = try r.take(4)
                item.mode = String(decoding: try r.take(4), as: UTF8.self)
                item.opacity = try r.u8(); item.clipped = try r.u8() == 1; item.visible = try r.u8() & 2 == 0; _ = try r.u8()
                let extraLength = try r.big(4), extraEnd = r.at + extraLength
                let maskLength = try r.big(4), maskEnd = r.at + maskLength
                if maskLength >= 18 {
                    let mt = try r.i32(), ml = try r.i32(), mb = try r.i32(), mr = try r.i32()
                    if mr - ml >= 0, mb - mt >= 0, mr - ml <= 30_000, mb - mt <= 30_000, (mr - ml) * (mb - mt) <= maxPixels * 2 { item.maskBox = IntRect(x: ml, y: mt, width: mr - ml, height: mb - mt) }
                    item.maskOutside = try r.u8(); item.maskEnabled = try r.u8() & 2 == 0
                }
                try r.seek(maskEnd)
                _ = try r.take(try r.big(4))
                let nameLength = try r.u8()
                item.name = String(decoding: try r.take(nameLength), as: UTF8.self)
                _ = try r.take((4 - (nameLength + 1) % 4) % 4)
                while r.at + 12 <= extraEnd {
                    _ = try r.take(4)
                    let key = String(decoding: try r.take(4), as: UTF8.self), length = try r.big(4), next = r.at + length
                    if key == "luni" { let n = try r.big(4); item.name = String(decoding: try (0..<min(n, 1024)).map { _ in UInt16(try r.big(2)) }, as: UTF16.self).replacingOccurrences(of: "\0", with: "") }
                    if key == "lsct" { item.divider = try r.big(4) }
                    try r.seek(min(next, extraEnd))
                }
                try r.seek(extraEnd)
                records.append(item)
            }
            for item in records {
                var planes: [Int: [UInt8]] = [:]
                for (id, length) in item.channels {
                    let start = r.at, box = id == -2 ? item.maskBox ?? IntRect() : item.box
                    if id >= -2 { planes[id] = try plane(box.width, box.height, length) }
                    try r.seek(start + length)
                }
                if item.divider > 0 { if !warnings.contains(.groups) { warnings.append(.groups) }; continue }
                guard !item.box.isEmpty, let red = planes[0] else { warnings.append(FileNote(text: "%@ was left out", name: item.name)); continue }
                let image = joined(red, planes[1] ?? red, planes[2] ?? red, planes[-1], item.box.width, item.box.height)
                var layer = Layer(name: item.name, content: .raster(image), transform: .translation(Double(item.box.x), Double(item.box.y)))
                layer.opacity = Double(item.opacity) / 255; layer.clipped = item.clipped; layer.visible = item.visible
                if let blend = modes.first(where: { $0.1 == item.mode })?.0 { layer.blend = blend } else { warnings.append(FileNote(text: "%@: blend mode became normal", name: item.name)) }
                if let box = item.maskBox, let values = planes[-2], values.count == box.width * box.height {
                    layer.mask = Mask(width: box.width, height: box.height, values: values)
                        .cropped(to: IntRect(x: -box.x, y: -box.y, width: width, height: height), fill: UInt8(clamp(item.maskOutside, 0, 255)))
                    layer.maskEnabled = item.maskEnabled
                }
                doc.layers.append(layer)
            }
        }
        if doc.layers.isEmpty {
            try r.seek(sectionEnd)
            let used = min(channelCount, 4), kind = try r.big(2)
            var all: [[UInt8]] = []
            if kind == 0 { for _ in 0..<used { all.append(Array(try r.take(width * height))) } }
            else if kind == 1 {
                let counts = try (0..<channelCount * height).map { _ in try r.big(2) }
                for c in 0..<used { all.append(try (0..<height).flatMap { try unpack(try r.take(counts[c * height + $0]), width) }) }
            } else { throw FileProblem(errorDescription: "This Photoshop file is packed in a way this app can't read") }
            let rgb = used >= 3
            doc.layers = [Layer(name: "Background", content: .raster(joined(all[0], rgb ? all[1] : all[0], rgb ? all[2] : all[0], used == 4 ? all[3] : nil, width, height)))]
        }
        if let colors {
            doc.wideGamut = colors.wideGamut
            for i in doc.layers.indices { if let image = doc.layers[i].bitmap { doc.layers[i].content = .raster(try colors.convert(image)) } }
        }
        doc.activeID = doc.layers.last?.id
        return (doc, warnings)
    }

    private static func unpack(_ input: ArraySlice<UInt8>, _ width: Int) throws -> [UInt8] {
        var out: [UInt8] = [], i = input.startIndex
        out.reserveCapacity(width)
        while i < input.endIndex, out.count < width {
            let n = Int(Int8(bitPattern: input[i]))
            i += 1
            if n >= 0 {
                guard i + n < input.endIndex else { break }
                out += input[i...i + n]; i += n + 1
            } else if n != -128, i < input.endIndex { out += [UInt8](repeating: input[i], count: 1 - n); i += 1 }
        }
        guard out.count == width else { throw FileProblem(errorDescription: "The Photoshop file is damaged") }
        return out
    }

    private static func joined(_ r: [UInt8], _ g: [UInt8], _ b: [UInt8], _ a: [UInt8]?, _ w: Int, _ h: Int) -> Bitmap {
        var data = Data(count: w * h * 4)
        data.withUnsafeMutableBytes { (out: UnsafeMutableRawBufferPointer) in
            for i in 0..<w * h {
                let alpha = Int(a?[i] ?? 255)
                out[i * 4] = UInt8((Int(r[i]) * alpha + 127) / 255); out[i * 4 + 1] = UInt8((Int(g[i]) * alpha + 127) / 255)
                out[i * 4 + 2] = UInt8((Int(b[i]) * alpha + 127) / 255); out[i * 4 + 3] = UInt8(alpha)
            }
        }
        return Bitmap(width: w, height: h, data: data)
    }
}

extension Bitmap {
    var onWhite: Bitmap {
        editing { px in
            for i in 0..<width * height where px[i * 4 + 3] < 255 {
                let rest = 255 - px[i * 4 + 3]
                for c in 0..<3 { px[i * 4 + c] = UInt8(min(255, Int(px[i * 4 + c]) + Int(rest))) }
                px[i * 4 + 3] = 255
            }
        }
    }
}
