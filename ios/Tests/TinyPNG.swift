import Foundation
@testable import VaultPhotos

/// Just enough PNG for tests of the project files to run where there is no ImageIO.
enum TinyPNG {
    static func encode(_ image: Bitmap) -> Data {
        var raw = Data()
        for y in 0..<image.height {
            raw.append(0)
            for x in 0..<image.width {
                let c = image.color(x: x, y: y)
                raw += [c.color.x, c.color.y, c.color.z, c.alpha].map { UInt8((clamp01($0) * 255).rounded()) }
            }
        }
        func big(_ v: UInt32) -> Data { Data([24, 16, 8, 0].map { UInt8(truncatingIfNeeded: v >> $0) }) }
        func chunk(_ name: String, _ body: Data) -> Data { let all = Data(name.utf8) + body; return big(UInt32(body.count)) + all + big(Zip.crc32(all)) }
        var a: UInt32 = 1, b: UInt32 = 0
        for v in raw { a = (a + UInt32(v)) % 65521; b = (b + a) % 65521 }
        var z = Data([0x78, 1]), at = 0
        while at < raw.count {
            let n = min(65535, raw.count - at)
            z += [at + n == raw.count ? 1 : 0, UInt8(n & 255), UInt8(n >> 8), UInt8(~n & 255), UInt8(~n >> 8 & 255)]
            z += raw[at..<at + n]; at += n
        }
        z += big(b << 16 | a)
        return Data([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]) + chunk("IHDR", big(UInt32(image.width)) + big(UInt32(image.height)) + Data([8, 6, 0, 0, 0])) + chunk("IDAT", z) + chunk("IEND", Data())
    }

    static func decode(_ data: Data) throws -> Bitmap {
        var r = ByteReader(data), w = 0, h = 0, body: [UInt8] = []
        try r.seek(8)
        while r.at < r.bytes.count {
            let n = try r.big(4), name = String(decoding: try r.take(4), as: UTF8.self), part = Array(try r.take(n))
            _ = try r.take(4)
            if name == "IHDR" {
                var head = ByteReader(Data(part)); w = try head.big(4); h = try head.big(4)
                guard try head.big(2) == 0x0806 else { throw FileProblem(errorDescription: "Only RGBA here") }
            }
            if name == "IDAT" { body += part }
        }
        let stride = w * 4, raw = [UInt8](try Zip.inflate(body[2..<body.count - 4], size: h * (stride + 1)))
        var out = Data(count: h * stride)
        for y in 0..<h {
            let filter = raw[y * (stride + 1)]
            for i in 0..<stride {
                let v = Int(raw[y * (stride + 1) + 1 + i]), a = i >= 4 ? Int(out[y * stride + i - 4]) : 0, b = y > 0 ? Int(out[(y - 1) * stride + i]) : 0, c = i >= 4 && y > 0 ? Int(out[(y - 1) * stride + i - 4]) : 0
                let p = a + b - c, pa = abs(p - a), pb = abs(p - b), pc = abs(p - c)
                let guess = [0, a, b, (a + b) / 2, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][Int(filter)]
                out[y * stride + i] = UInt8((v + guess) & 255)
            }
        }
        for i in 0..<w * h { let a = Int(out[i * 4 + 3]); for c in 0..<3 { out[i * 4 + c] = UInt8((Int(out[i * 4 + c]) * a + 127) / 255) } }
        return Bitmap(width: w, height: h, data: out)
    }

    static let codec = PictureCodec(encodePNG: { image, _ in encode(image) }, decodePNG: decode,
                                    pixels: { layer, _ in
                                        let at = layer.transform.wholePixelOffset ?? (0, 0)
                                        return (layer.bitmap ?? Bitmap(width: 8, height: 8, color: RGB(1, 0, 0), alpha: 1), at.0, at.1)
                                    },
                                    merged: { doc in doc.layers.first?.bitmap ?? Bitmap(width: doc.width, height: doc.height, color: RGB(1, 1, 1), alpha: 1) })
}
