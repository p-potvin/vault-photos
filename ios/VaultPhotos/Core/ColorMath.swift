import Foundation

// The desktop editor's colour maths (renderer/editor/color-engine.js, shaders/tonal-color.js, presets.js), ported so that
// a slider gives the same colours on the phone as on the PC. `Tests/ColorMathTests.swift` holds values from the original.

typealias RGB = SIMD3<Double>

@inline(__always) func clamp01(_ v: Double) -> Double { v < 0 ? 0 : (v > 1 ? 1 : v) }
@inline(__always) func clamp<T: Comparable>(_ v: T, _ lo: T, _ hi: T) -> T { v < lo ? lo : (v > hi ? hi : v) }
@inline(__always) func clamp01(_ c: RGB) -> RGB { RGB(clamp01(c.x), clamp01(c.y), clamp01(c.z)) }
@inline(__always) func mix(_ a: Double, _ b: Double, _ t: Double) -> Double { a + (b - a) * t }
@inline(__always) func luma(_ c: RGB) -> Double { 0.2126 * c.x + 0.7152 * c.y + 0.0722 * c.z }

enum ColorMath {
    static func rgbToHsl(_ c: RGB) -> RGB {
        let hi = max(c.x, c.y, c.z), lo = min(c.x, c.y, c.z), l = (hi + lo) / 2
        if hi == lo { return RGB(0, 0, l) }
        let d = hi - lo
        let s = l > 0.5 ? d / (2 - hi - lo) : d / (hi + lo)
        let h: Double
        if hi == c.x { h = (c.y - c.z) / d + (c.y < c.z ? 6 : 0) }
        else if hi == c.y { h = (c.z - c.x) / d + 2 }
        else { h = (c.x - c.y) / d + 4 }
        return RGB(h / 6, s, l)
    }

    static func hslToRgb(_ hue: Double, _ sat: Double, _ light: Double) -> RGB {
        let h = hue - hue.rounded(.down), s = clamp01(sat), l = clamp01(light)
        if s == 0 { return RGB(l, l, l) }
        let q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q
        func channel(_ value: Double) -> Double {
            let t = value < 0 ? value + 1 : (value > 1 ? value - 1 : value)
            if t < 1.0 / 6 { return p + (q - p) * 6 * t }
            if t < 0.5 { return q }
            if t < 2.0 / 3 { return p + (q - p) * (2.0 / 3 - t) * 6 }
            return p
        }
        return RGB(channel(h + 1.0 / 3), channel(h), channel(h - 1.0 / 3))
    }

    static func srgbDecode(_ v: Double) -> Double {
        let c = clamp01(v)
        return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)
    }

    static func srgbEncode(_ v: Double) -> Double {
        let c = clamp01(v)
        return c <= 0.0031308 ? c * 12.92 : 1.055 * pow(c, 1 / 2.4) - 0.055
    }

    static func rgbToLab(_ c: RGB) -> RGB {
        let r = srgbDecode(c.x), g = srgbDecode(c.y), b = srgbDecode(c.z)
        let x = (r * 0.4124564 + g * 0.3575761 + b * 0.1804375) / 0.95047
        let y = r * 0.2126729 + g * 0.7151522 + b * 0.0721750
        let z = (r * 0.0193339 + g * 0.1191920 + b * 0.9503041) / 1.08883
        func f(_ t: Double) -> Double { t > 0.008856 ? cbrt(t) : 7.787 * t + 16.0 / 116 }
        let fx = f(x), fy = f(y), fz = f(z)
        return RGB(116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz))
    }

    static func labToRgb(_ lab: RGB) -> RGB {
        let fy = (lab.x + 16) / 116, fx = lab.y / 500 + fy, fz = fy - lab.z / 200
        func inverse(_ t: Double) -> Double { t * t * t > 0.008856 ? t * t * t : (t - 16.0 / 116) / 7.787 }
        let x = 0.95047 * inverse(fx), y = inverse(fy), z = 1.08883 * inverse(fz)
        return RGB(srgbEncode(3.2404542 * x - 1.5371385 * y - 0.4985314 * z),
                   srgbEncode(-0.9692660 * x + 1.8760108 * y + 0.0415560 * z),
                   srgbEncode(0.0556434 * x - 0.2040259 * y + 1.0572252 * z))
    }

    /// Warmth and tint that make a sampled grey neutral.
    static func whiteBalance(from c: RGB) -> (warmth: Double, tint: Double) {
        let r = max(1.0 / 255, c.x), g = max(1.0 / 255, c.y), b = max(1.0 / 255, c.z)
        return (clamp(log2(b / r) * 0.45, -1, 1), clamp(log2(g / max(0.01, (r + b) / 2)) * 0.5, -1, 1))
    }

    /// "#rgb", "#rrggbb" or "rgba(r,g,b,a)" as components, with the alpha.
    static func parse(_ css: String) -> (color: RGB, alpha: Double) {
        let text = css.trimmingCharacters(in: .whitespaces).lowercased()
        if text == "transparent" || text.isEmpty { return (RGB(0, 0, 0), 0) }
        if text.hasPrefix("rgb") {
            let numbers = text.split(whereSeparator: { !"0123456789.".contains($0) }).compactMap { Double($0) }
            guard numbers.count >= 3 else { return (RGB(0, 0, 0), 1) }
            return (RGB(numbers[0], numbers[1], numbers[2]) / 255, numbers.count > 3 ? numbers[3] : 1)
        }
        var hex = text.hasPrefix("#") ? String(text.dropFirst()) : text
        if hex.count == 3 { hex = hex.map { "\($0)\($0)" }.joined() }
        guard hex.count >= 6, let value = Int(hex.prefix(6), radix: 16) else { return (RGB(0, 0, 0), 1) }
        return (RGB(Double(value >> 16 & 255), Double(value >> 8 & 255), Double(value & 255)) / 255, 1)
    }

    static func hex(_ c: RGB) -> String {
        func byte(_ v: Double) -> Int { Int((clamp01(v) * 255).rounded()) }
        return String(format: "#%02x%02x%02x", byte(c.x), byte(c.y), byte(c.z))
    }
}

// MARK: - Parameters

struct CurvePoint: Codable, Hashable { var x: Double; var y: Double }

struct Curves: Codable, Hashable {
    var rgb: [CurvePoint]?
    var r: [CurvePoint]?
    var g: [CurvePoint]?
    var b: [CurvePoint]?

    /// 256 values of a monotone cubic through the points: it never overshoots them.
    static func table(_ points: [CurvePoint]) -> [Double] {
        let sorted = points.map { CurvePoint(x: clamp01($0.x), y: clamp01($0.y)) }.sorted { $0.x < $1.x }
        var pts: [CurvePoint] = []
        for p in sorted {
            if let last = pts.last, p.x - last.x <= 1e-5 { pts[pts.count - 1] = p } else { pts.append(p) }
        }
        guard points.count >= 2 else { return (0..<256).map { Double($0) / 255 } }
        let n = pts.count
        if n == 1 { return Array(repeating: pts[0].y, count: 256) }
        let dx = (0..<n - 1).map { pts[$0 + 1].x - pts[$0].x }
        let slope = (0..<n - 1).map { (pts[$0 + 1].y - pts[$0].y) / dx[$0] }
        var tangent = Array(repeating: 0.0, count: n)
        tangent[0] = slope[0]
        tangent[n - 1] = slope[n - 2]
        for i in 0..<max(0, n - 2) where slope[i] * slope[i + 1] > 0 {
            let common = dx[i] + dx[i + 1]
            tangent[i + 1] = 3 * common / ((common + dx[i + 1]) / slope[i] + (common + dx[i]) / slope[i + 1])
        }
        var segment = 0
        return (0..<256).map { i in
            let x = Double(i) / 255
            if x <= pts[0].x { return pts[0].y }
            if x >= pts[n - 1].x { return pts[n - 1].y }
            while segment < n - 2 && x > pts[segment + 1].x { segment += 1 }
            let common = tangent[segment] + tangent[segment + 1] - 2 * slope[segment], inv = 1 / dx[segment]
            let c2 = (slope[segment] - tangent[segment] - common) * inv, c3 = common * inv * inv, d = x - pts[segment].x
            return clamp01(pts[segment].y + d * (tangent[segment] + d * (c2 + d * c3)))
        }
    }
}

struct Levels: Codable, Hashable {
    var inBlack = 0.0, inGamma = 1.0, inWhite = 1.0, outBlack = 0.0, outWhite = 1.0
    var rInBlack = 0.0, rInWhite = 1.0, gInBlack = 0.0, gInWhite = 1.0, bInBlack = 0.0, bInWhite = 1.0

    static func apply(_ v: Double, _ inB: Double, _ inW: Double, _ gamma: Double = 1, _ outB: Double = 0, _ outW: Double = 1) -> Double {
        let norm = clamp01((v - inB) / max(1e-4, inW - inB))
        return outB + (outW - outB) * (gamma == 1 ? norm : pow(norm, 1 / max(0.05, gamma)))
    }
}

struct Band: Codable, Hashable {
    var h = 0.0, s = 0.0, l = 0.0
    static let names = ["red", "orange", "yellow", "green", "aqua", "blue", "purple", "magenta"]
    static let centers: [Double] = [0, 30, 60, 120, 180, 240, 275, 315]
}

struct ColorBalance: Codable, Hashable {
    var shadows = [0.0, 0, 0], midtones = [0.0, 0, 0], highlights = [0.0, 0, 0]
}

struct ChannelMixer: Codable, Hashable {
    var r = [1.0, 0, 0], g = [0.0, 1, 0], b = [0.0, 0, 1]
}

struct SplitToning: Codable, Hashable {
    var shadowHue = 0.0, shadowSat = 0.0, midHue = 0.0, midSat = 0.0, highlightHue = 0.0, highlightSat = 0.0, balance = 0.0
}

struct BWMixer: Codable, Hashable {
    var enabled = false
    var r = 0.3, y = 0.59, g = 0.4, c = 0.5, b = 0.2, m = 0.3
}

struct Duotone: Codable, Hashable { var dark = "#1a1033", light = "#f6d365", amount = 1.0 }

struct CubeLUT: Codable, Hashable {
    var title: String
    var size: Int
    var domainMin = [0.0, 0, 0], domainMax = [1.0, 1, 1]
    var data: [Float]

    enum CodingKeys: String, CodingKey { case title, size, domainMin, domainMax, data }
    private struct Packed: Codable { var typed: String; var base64: String }

    init(title: String, size: Int, domainMin: [Double] = [0, 0, 0], domainMax: [Double] = [1, 1, 1], data: [Float]) {
        self.title = title; self.size = size; self.domainMin = domainMin; self.domainMax = domainMax; self.data = data
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        title = (try? c.decode(String.self, forKey: .title)) ?? "Custom LUT"
        size = try c.decode(Int.self, forKey: .size)
        domainMin = (try? c.decode([Double].self, forKey: .domainMin)) ?? [0, 0, 0]
        domainMax = (try? c.decode([Double].self, forKey: .domainMax)) ?? [1, 1, 1]
        if let packed = try? c.decode(Packed.self, forKey: .data), packed.typed == "Float32Array", let raw = Data(base64Encoded: packed.base64) {
            data = raw.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in
                (0..<bytes.count / 4).map { Float(bitPattern: UInt32(littleEndian: bytes.loadUnaligned(fromByteOffset: $0 * 4, as: UInt32.self))) }
            }
        } else {
            data = try c.decode([Float].self, forKey: .data)
        }
        guard (2...256).contains(size), data.count >= size * size * size * 3, domainMin.count == 3, domainMax.count == 3 else {
            throw DecodingError.dataCorruptedError(forKey: .data, in: c, debugDescription: "Incomplete colour table")
        }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(title, forKey: .title)
        try c.encode(size, forKey: .size)
        try c.encode(domainMin, forKey: .domainMin)
        try c.encode(domainMax, forKey: .domainMax)
        var raw = Data(capacity: data.count * 4)
        for value in data { withUnsafeBytes(of: value.bitPattern.littleEndian) { raw.append(contentsOf: $0) } }
        try c.encode(Packed(typed: "Float32Array", base64: raw.base64EncodedString()), forKey: .data)
    }

    struct Invalid: LocalizedError { var errorDescription: String? }

    static func parse(_ text: String) throws -> CubeLUT {
        var title = "Custom LUT", size = 0, low = [0.0, 0, 0], high = [1.0, 1, 1]
        var values: [Float] = []
        for raw in text.split(whereSeparator: \.isNewline) {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.isEmpty || line.hasPrefix("#") { continue }
            let parts = line.split(whereSeparator: \.isWhitespace).map(String.init), key = parts[0].uppercased()
            let numbers = parts.dropFirst().compactMap(Double.init)
            switch key {
            case "TITLE": title = line.dropFirst(5).trimmingCharacters(in: CharacterSet(charactersIn: " \t\""))
            case "LUT_3D_SIZE":
                size = Int(numbers.first ?? 0)
                guard (2...256).contains(size) else { throw Invalid(errorDescription: "Invalid LUT_3D_SIZE") }
            case "LUT_1D_SIZE": throw Invalid(errorDescription: "Only 3D .cube LUTs are supported")
            case "DOMAIN_MIN" where numbers.count == 3: low = numbers
            case "DOMAIN_MAX" where numbers.count == 3: high = numbers
            default:
                let triple = parts.prefix(3).compactMap(Float.init)
                if triple.count == 3 { values += triple }
            }
        }
        guard size > 0 else { throw Invalid(errorDescription: "Missing LUT_3D_SIZE in the .cube file") }
        guard values.count >= size * size * size * 3 else { throw Invalid(errorDescription: "Incomplete .cube file") }
        return CubeLUT(title: title.isEmpty ? "Custom LUT" : title, size: size, domainMin: low, domainMax: high,
                       data: Array(values.prefix(size * size * size * 3)))
    }

    func apply(_ c: RGB, intensity: Double) -> RGB {
        let n = Double(size - 1)
        func position(_ v: Double, _ i: Int) -> (Int, Int, Double) {
            let p = clamp01((v - domainMin[i]) / max(1e-6, domainMax[i] - domainMin[i])) * n
            let low = min(size - 1, Int(p))
            return (low, min(size - 1, low + 1), p - Double(low))
        }
        let (r0, r1, fr) = position(c.x, 0), (g0, g1, fg) = position(c.y, 1), (b0, b1, fb) = position(c.z, 2)
        func at(_ r: Int, _ g: Int, _ b: Int) -> RGB {
            let i = ((b * size + g) * size + r) * 3
            return RGB(Double(data[i]), Double(data[i + 1]), Double(data[i + 2]))
        }
        func along(_ g: Int, _ b: Int) -> RGB { let a = at(r0, g, b); return a + (at(r1, g, b) - a) * fr }
        let low = along(g0, b0) + (along(g1, b0) - along(g0, b0)) * fg
        let high = along(g0, b1) + (along(g1, b1) - along(g0, b1)) * fg
        return c + (clamp01(low + (high - low) * fb) - c) * clamp01(intensity)
    }
}

struct FrameSpec: Codable, Hashable { var width = 0.0; var color = "#ffffff" }

/// Everything an adjustment layer holds. The names are the desktop's, so a project moves between the two.
struct AdjustParams: Codable, Hashable {
    var brightness = 1.0, contrast = 1.0, exposure = 0.0, highlights = 0.0, shadows = 0.0, whites = 0.0, blacks = 0.0
    var gamma = 1.0, luminosity = 0.0
    var levels = Levels()
    var curves: Curves?
    var hdrToneMap = "none"
    var hdrLook = 0.0, sdrRolloff = 0.0
    var warmth = 0.0, tint = 0.0, saturate = 1.0, vibrance = 0.0, hue = 0.0
    var hslBands: [String: Band]?
    var colorBalance: ColorBalance?
    var channelMixer: ChannelMixer?
    var splitToning: SplitToning?
    var bwMixer: BWMixer?
    var grayscale = 0.0, sepia = 0.0, invert = 0.0, posterize = 0.0, threshold = 0.0
    var lut: CubeLUT?
    var lutIntensity = 1.0
    var preset = "none"
    var presetIntensity = 1.0
    var sharpen = 0.0, lumaSharpen = 0.0, highPass = 0.0, clarity = 0.0, texture = 0.0, dehaze = 0.0
    var denoiseLuma = 0.0, denoiseColor = 0.0
    var blur = 0.0
    var blurMode = "gaussian"
    var blurAngle = 0.0, blurFocus = 0.5
    var lensDistortion = 0.0, swirl = 0.0, pinch = 0.0
    var vignette = 0.0, grain = 0.0, chromaticAberration = 0.0, halftone = 0.0, pixelate = 0.0, emboss = 0.0
    var edgeDetect = "none"
    var duotone: Duotone?
    var frame: FrameSpec?

    static let neutral = AdjustParams()

    /// Whether a desktop adjustment uses something that has no counterpart here.
    static func hasUnknownEffect(_ json: [String: Any]) -> Bool {
        func set(_ key: String) -> Bool { json[key].map { !($0 is NSNull) } ?? false }
        func number(_ key: String) -> Double { (json[key] as? NSNumber)?.doubleValue ?? 0 }
        return ["waveAmp", "oilPaint", "glitch"].contains { number($0) != 0 }
            || ["perspectiveCorners", "bezierGrid", "liquifyMesh", "depthMap"].contains(where: set)
            || (json["polarCoords"] as? String ?? "none") != "none"
            || !((json["frame"] as? [String: Any])?["watermark"] as? String ?? "").isEmpty
    }

    /// A desktop layer's parameters. A field this app doesn't know is left out; one it can't read keeps its neutral value.
    init(json: [String: Any]) {
        self.init()
        guard let base = try? JSONEncoder().encode(self), var merged = (try? JSONSerialization.jsonObject(with: base)) as? [String: Any] else { return }
        for (key, value) in json where !(value is NSNull) {
            var trial = merged
            if let old = merged[key] as? [String: Any], let new = value as? [String: Any] {
                trial[key] = old.merging(new) { $1 }
            } else {
                trial[key] = value
            }
            if Self.decode(trial) != nil { merged = trial }
        }
        if let read = Self.decode(merged) { self = read }
    }

    init() {}

    /// What one page of sliders works on. Each can be put back on its own.
    enum Part: CaseIterable { case light, color, curves, levels, mix, balance, split, mixer, mono, detail, looks, blur, warp, style, frame }

    mutating func reset(_ parts: [Part]) {
        let n = AdjustParams.neutral
        func back<T>(_ keys: WritableKeyPath<AdjustParams, T>..., in p: inout AdjustParams) { for key in keys { p[keyPath: key] = n[keyPath: key] } }
        for part in parts {
            switch part {
            case .light:
                back(\.exposure, \.brightness, \.contrast, \.highlights, \.shadows, \.whites, \.blacks, \.gamma, \.luminosity, \.hdrLook, \.sdrRolloff, in: &self)
                hdrToneMap = n.hdrToneMap
            case .color: back(\.warmth, \.tint, \.saturate, \.vibrance, \.hue, \.sepia, \.grayscale, \.invert, in: &self)
            case .curves: curves = n.curves
            case .levels: levels = n.levels
            case .mix: hslBands = n.hslBands
            case .balance: colorBalance = n.colorBalance
            case .split: splitToning = n.splitToning; duotone = n.duotone
            case .mixer: channelMixer = n.channelMixer
            case .mono: bwMixer = n.bwMixer
            case .detail: back(\.sharpen, \.lumaSharpen, \.clarity, \.texture, \.dehaze, \.highPass, \.denoiseLuma, \.denoiseColor, in: &self)
            case .looks: preset = n.preset; presetIntensity = n.presetIntensity; lut = n.lut; lutIntensity = n.lutIntensity
            case .blur: back(\.blur, \.blurAngle, \.blurFocus, in: &self); blurMode = n.blurMode
            case .warp: back(\.lensDistortion, \.pinch, \.swirl, in: &self)
            case .style:
                back(\.vignette, \.grain, \.chromaticAberration, \.pixelate, \.halftone, \.emboss, \.posterize, \.threshold, in: &self)
                edgeDetect = n.edgeDetect
            case .frame: frame = n.frame
            }
        }
    }

    private static func decode(_ object: [String: Any]) -> AdjustParams? {
        guard JSONSerialization.isValidJSONObject(object), let data = try? JSONSerialization.data(withJSONObject: object) else { return nil }
        return try? JSONDecoder().decode(AdjustParams.self, from: data)
    }

    var json: [String: Any] {
        guard let data = try? JSONEncoder().encode(self) else { return [:] }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
    }

    /// The colour part alone: what a colour table can hold. Posterize and threshold can't live in one without banding
    /// along their hard steps, so the renderer applies them on their own.
    var colorOnly: AdjustParams {
        var p = self
        let n = AdjustParams.neutral
        p.sharpen = n.sharpen; p.lumaSharpen = n.lumaSharpen; p.highPass = n.highPass; p.clarity = n.clarity; p.texture = n.texture; p.dehaze = n.dehaze
        p.denoiseLuma = n.denoiseLuma; p.denoiseColor = n.denoiseColor
        p.blur = n.blur; p.blurMode = n.blurMode; p.blurAngle = n.blurAngle; p.blurFocus = n.blurFocus
        p.lensDistortion = n.lensDistortion; p.swirl = n.swirl; p.pinch = n.pinch
        p.vignette = n.vignette; p.grain = n.grain; p.chromaticAberration = n.chromaticAberration; p.halftone = n.halftone; p.pixelate = n.pixelate
        p.emboss = n.emboss; p.edgeDetect = n.edgeDetect; p.frame = n.frame
        p.preset = n.preset; p.presetIntensity = n.presetIntensity; p.posterize = n.posterize; p.threshold = n.threshold
        if p.lut == nil { p.lutIntensity = n.lutIntensity }
        return p
    }

    var hasColorWork: Bool { colorOnly != .neutral }

    /// Whether it changes the picture. What only tunes an effect that is off doesn't count.
    var isVisible: Bool {
        var p = self, n = AdjustParams.neutral
        n.preset = p.preset; n.presetIntensity = p.presetIntensity
        if p.blur == 0 { p.blurMode = n.blurMode; p.blurAngle = n.blurAngle; p.blurFocus = n.blurFocus }
        if p.lut == nil { p.lutIntensity = n.lutIntensity }
        if p.bwMixer?.enabled == false { p.bwMixer = nil }
        if p.frame?.width == 0 { p.frame = nil }
        return p != n
    }
}

// MARK: - The colour function

/// `AdjustParams` made ready for many pixels: tables built once, colours parsed once.
struct ColorTransform {
    private let p: AdjustParams
    private let gain: Double
    private let master: [Double]?, red: [Double]?, green: [Double]?, blue: [Double]?
    private let hasLevels: Bool
    private let dark: RGB, light: RGB
    private let splitTones: (RGB, RGB, RGB)
    private let bands: [Band]?
    private static let filmicWhite = 1 / filmic(11.2)

    init(_ params: AdjustParams) {
        p = params
        gain = params.brightness * pow(2, params.exposure)
        master = params.curves?.rgb.map(Curves.table)
        red = params.curves?.r.map(Curves.table)
        green = params.curves?.g.map(Curves.table)
        blue = params.curves?.b.map(Curves.table)
        hasLevels = params.levels != Levels()
        dark = ColorMath.parse(params.duotone?.dark ?? "#1a1033").color
        light = ColorMath.parse(params.duotone?.light ?? "#f6d365").color
        let s = params.splitToning ?? SplitToning()
        splitTones = (ColorMath.hslToRgb(s.shadowHue / 360, 1, 0.5), ColorMath.hslToRgb(s.midHue / 360, 1, 0.5), ColorMath.hslToRgb(s.highlightHue / 360, 1, 0.5))
        bands = params.hslBands.map { map in Band.names.map { map[$0] ?? Band() } }
    }

    private static func aces(_ v: Double) -> Double {
        let x = max(0, v)
        return clamp01((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14))
    }

    private static func filmic(_ x: Double) -> Double {
        ((x * (0.15 * x + 0.05) + 0.004) / (x * (0.15 * x + 0.5) + 0.06)) - 0.02 / 0.3
    }

    private static func hueDistance(_ a: Double, _ b: Double) -> Double {
        abs(((a - b).truncatingRemainder(dividingBy: 360) + 540).truncatingRemainder(dividingBy: 360) - 180)
    }

    private func each(_ c: RGB, _ f: (Double) -> Double) -> RGB { RGB(f(c.x), f(c.y), f(c.z)) }

    /// One colour, 0...1 in and out. `hardSteps` adds posterize and threshold.
    func apply(_ input: RGB, hardSteps: Bool = true) -> RGB {
        var c = input * gain
        switch p.hdrToneMap {
        case "aces": c = each(c, Self.aces)
        case "filmic": c = each(c) { clamp01(Self.filmic(max(0, $0) * 2) * Self.filmicWhite) }
        case "reinhard": c = each(c) { max(0, $0) / (1 + max(0, $0)) }
        default: break
        }
        if p.sdrRolloff > 0 {
            let knee = 0.75
            c = each(c) { v in
                if v <= knee { return v }
                let rolled = knee + (1 - knee) * (1 - exp(-(v - knee) / (1 - knee)))
                return v + (rolled - v) * p.sdrRolloff
            }
        }
        c = clamp01(c)
        if p.contrast != 1 { c = each(c) { clamp01(($0 - 0.5) * p.contrast + 0.5) } }
        if abs(p.gamma - 1) > 1e-3 { let g = 1 / max(0.05, p.gamma); c = each(c) { pow($0, g) } }

        if p.highlights != 0 || p.shadows != 0 || p.whites != 0 || p.blacks != 0 || p.hdrLook != 0 {
            let l = luma(c), d = 1 - l
            let tone = (p.highlights * l * l + p.shadows * d * d) * (80.0 / 255)
            let ends = p.whites * l * l * l * 0.6 + p.blacks * d * d * d * 0.6
            let look = p.hdrLook * (d * d * 0.25 - l * l * 0.18)
            c = clamp01(c + RGB(repeating: tone + ends + look))
        }
        if abs(p.luminosity) > 1e-4 {
            var lab = ColorMath.rgbToLab(c)
            lab.x = clamp(lab.x + p.luminosity * 35, 0, 100)
            c = ColorMath.labToRgb(lab)
        }
        if hasLevels {
            let v = p.levels
            c = RGB(Levels.apply(c.x, v.rInBlack, v.rInWhite), Levels.apply(c.y, v.gInBlack, v.gInWhite), Levels.apply(c.z, v.bInBlack, v.bInWhite))
            c = each(c) { Levels.apply($0, v.inBlack, v.inWhite, v.inGamma, v.outBlack, v.outWhite) }
        }
        if let master { c = each(c) { master[Self.index($0)] } }
        if let red { c.x = red[Self.index(c.x)] }
        if let green { c.y = green[Self.index(c.y)] }
        if let blue { c.z = blue[Self.index(c.z)] }

        if let m = p.channelMixer, m.r.count == 3, m.g.count == 3, m.b.count == 3 {
            c = clamp01(RGB((c * RGB(m.r[0], m.r[1], m.r[2])).sum(), (c * RGB(m.g[0], m.g[1], m.g[2])).sum(), (c * RGB(m.b[0], m.b[1], m.b[2])).sum()))
        }
        if p.warmth != 0 || p.tint != 0 {
            c = clamp01(c + RGB(p.warmth * 30 - p.tint * 14, p.tint * 24, -p.warmth * 30 - p.tint * 14) / 255)
        }
        if let balance = p.colorBalance, balance.shadows.count == 3, balance.midtones.count == 3, balance.highlights.count == 3 {
            let l = luma(c), low = (1 - l) * (1 - l), high = l * l, middle = max(0, 1 - abs(l - 0.5) * 2)
            func amount(_ i: Int) -> Double { balance.shadows[i] * low + balance.midtones[i] * middle + balance.highlights[i] * high }
            c = clamp01(c + RGB(amount(0), amount(1), amount(2)) * 0.25)
        }
        if abs(p.hue) > 0.01 || abs(p.saturate - 1) > 1e-3 || abs(p.vibrance) > 1e-3 || bands != nil { c = hueAndSaturation(c) }
        if let split = p.splitToning { c = splitToned(c, split) }
        if let lut = p.lut { c = lut.apply(c, intensity: p.lutIntensity) }

        if let bw = p.bwMixer, bw.enabled {
            let hue = ColorMath.rgbToHsl(c).x * 360, chroma = c.max() - c.min()
            var shift = 0.0
            for (degrees, weight) in [(0, bw.r), (60, bw.y), (120, bw.g), (180, bw.c), (240, bw.b), (300, bw.m)] {
                let d = Self.hueDistance(hue, Double(degrees))
                if d < 60 { shift += (weight - 0.4) * (1 - d / 60) }
            }
            c = RGB(repeating: clamp01(luma(c) + shift * chroma))
        }
        if p.grayscale > 0 { c += (RGB(repeating: luma(c)) - c) * p.grayscale }
        if p.sepia > 0 {
            let toned = clamp01(RGB((c * RGB(0.393, 0.769, 0.189)).sum(), (c * RGB(0.349, 0.686, 0.168)).sum(), (c * RGB(0.272, 0.534, 0.131)).sum()))
            c += (toned - c) * p.sepia
        }
        if let duotone = p.duotone, duotone.amount > 0 {
            c += (dark + (light - dark) * luma(c) - c) * clamp01(duotone.amount)
        }
        if p.invert > 0 { c += (RGB(repeating: 1) - 2 * c) * p.invert }
        if hardSteps {
            if p.posterize >= 2 {
                let steps = p.posterize.rounded(.down)
                c = each(c) { ($0 * (steps - 1e-3)).rounded(.down) / max(1, steps - 1) }
            }
            if p.threshold >= 1 { c = RGB(repeating: luma(c) >= p.threshold / 255 ? 1 : 0) }
        }
        return clamp01(c)
    }

    @inline(__always) private static func index(_ v: Double) -> Int { Int((clamp01(v) * 255).rounded()) }

    private func hueAndSaturation(_ c: RGB) -> RGB {
        let hsl = ColorMath.rgbToHsl(c)
        var h = hsl.x * 360, s = hsl.y, l = hsl.z
        if let bands, s > 0.01 {
            var shift = Band()
            for (i, band) in bands.enumerated() where band != Band() {
                let width = i <= 2 ? 35.0 : 50.0, distance = Self.hueDistance(h, Band.centers[i])
                guard distance < width else { continue }
                let weight = 0.5 * (1 + cos(.pi * distance / width))
                shift.h += band.h * weight; shift.s += band.s * weight; shift.l += band.l * weight
            }
            h += shift.h
            s = clamp01(s * (1 + shift.s))
            l = clamp01(l + shift.l * 0.35 * s)
        }
        h = (h + p.hue).truncatingRemainder(dividingBy: 360)
        var multiplier = p.saturate
        if abs(p.vibrance) > 1e-3 { multiplier *= 1 + p.vibrance * (1 - (c.max() - c.min())) }
        return ColorMath.hslToRgb(h / 360, clamp01(s * multiplier), l)
    }

    private func splitToned(_ input: RGB, _ split: SplitToning) -> RGB {
        var c = input
        let l = luma(c), pivot = clamp(0.5 - clamp(split.balance, -1, 1) * 0.25, 0.1, 0.9), half = RGB(repeating: 0.5)
        if split.shadowSat > 0 && l < pivot {
            c = clamp01(c + (splitTones.0 - half) * ((pivot - l) / pivot * clamp01(split.shadowSat) * 0.5))
        }
        if split.midSat > 0 { c = clamp01(c + (splitTones.1 - half) * (max(0, 1 - abs(l - 0.5) * 2) * clamp01(split.midSat) * 0.4)) }
        if split.highlightSat > 0 && l > pivot {
            c = clamp01(c + (splitTones.2 - half) * ((l - pivot) / (1 - pivot) * clamp01(split.highlightSat) * 0.5))
        }
        return c
    }

    /// The whole transform as an RGBA float table, red fastest, as Core Image wants it.
    func cube(size: Int) -> Data {
        var table = [Float](repeating: 1, count: size * size * size * 4)
        let step = 1 / Double(size - 1)
        table.withUnsafeMutableBufferPointer { out in
            let base = UncheckedPointer(out.baseAddress!)
            DispatchQueue.concurrentPerform(iterations: size) { b in
                var i = b * size * size * 4
                for g in 0..<size {
                    for r in 0..<size {
                        let c = apply(RGB(Double(r), Double(g), Double(b)) * step, hardSteps: false)
                        base.pointer[i] = Float(c.x); base.pointer[i + 1] = Float(c.y); base.pointer[i + 2] = Float(c.z)
                        i += 4
                    }
                }
            }
        }
        return table.withUnsafeBytes { Data($0) }
    }
}

/// A pointer handed to parallel loops whose iterations never touch the same element.
struct UncheckedPointer<T>: @unchecked Sendable {
    let pointer: UnsafeMutablePointer<T>
    init(_ pointer: UnsafeMutablePointer<T>) { self.pointer = pointer }
}

// MARK: - Looks and auto enhance

struct Look: Identifiable {
    let id: String
    let name: String
    let build: (inout AdjustParams) -> Void

    static let all: [Look] = [
        Look(id: "none", name: "None") { _ in },
        Look(id: "vivid", name: "Vivid") { $0.contrast = 1.14; $0.saturate = 1.24; $0.vibrance = 0.28; $0.clarity = 0.22; $0.highlights = -0.12; $0.shadows = 0.14 },
        Look(id: "matte", name: "Matte") {
            $0.contrast = 0.92; $0.blacks = 0.18; $0.shadows = 0.2; $0.highlights = -0.15; $0.saturate = 0.88
            $0.curves = Curves(rgb: [CurvePoint(x: 0, y: 0.08), CurvePoint(x: 0.25, y: 0.26), CurvePoint(x: 0.75, y: 0.74), CurvePoint(x: 1, y: 0.94)])
        },
        Look(id: "moody", name: "Moody") {
            $0.exposure = -0.18; $0.contrast = 1.18; $0.highlights = -0.28; $0.shadows = -0.12; $0.saturate = 0.82
            $0.vibrance = -0.1; $0.clarity = 0.25; $0.vignette = -0.28; $0.warmth = -0.08
        },
        Look(id: "cinematic", name: "Cinematic") {
            $0.contrast = 1.16; $0.highlights = -0.2; $0.shadows = 0.08; $0.saturate = 0.92; $0.vignette = -0.2
            $0.splitToning = SplitToning(shadowHue: 195, shadowSat: 0.32, midHue: 35, midSat: 0.08, highlightHue: 38, highlightSat: 0.28, balance: 0.05)
        },
        Look(id: "vintage", name: "Vintage") {
            $0.warmth = 0.24; $0.tint = 0.06; $0.contrast = 0.94; $0.saturate = 0.82; $0.sepia = 0.22; $0.blacks = 0.12
            $0.vignette = -0.24; $0.grain = 0.16
        },
        Look(id: "film", name: "Film") {
            $0.contrast = 1.08; $0.highlights = -0.18; $0.shadows = 0.12; $0.warmth = 0.1; $0.vibrance = 0.14; $0.grain = 0.22
            $0.curves = Curves(rgb: [CurvePoint(x: 0, y: 0.04), CurvePoint(x: 0.22, y: 0.2), CurvePoint(x: 0.78, y: 0.82), CurvePoint(x: 1, y: 0.97)])
        },
        Look(id: "portrait", name: "Portrait") {
            $0.exposure = 0.08; $0.highlights = -0.16; $0.shadows = 0.22; $0.warmth = 0.08; $0.vibrance = 0.16
            $0.clarity = -0.12; $0.texture = -0.08; $0.lumaSharpen = 0.35
        },
        Look(id: "bw", name: "B&W") { $0.grayscale = 1; $0.contrast = 1.2; $0.highlights = -0.1; $0.shadows = 0.08; $0.clarity = 0.24; $0.grain = 0.08 },
        Look(id: "warm", name: "Warm") { $0.warmth = 0.34; $0.tint = 0.05; $0.vibrance = 0.16; $0.contrast = 1.05; $0.highlights = -0.06 },
        Look(id: "cool", name: "Cool") { $0.warmth = -0.34; $0.tint = -0.05; $0.vibrance = 0.12; $0.contrast = 1.06; $0.clarity = 0.1 },
        Look(id: "high-key", name: "High-key") { $0.exposure = 0.35; $0.brightness = 1.08; $0.contrast = 0.92; $0.shadows = 0.38; $0.whites = 0.2; $0.saturate = 0.9 },
        Look(id: "low-key", name: "Low-key") { $0.exposure = -0.35; $0.contrast = 1.24; $0.shadows = -0.26; $0.blacks = -0.18; $0.highlights = 0.1; $0.vignette = -0.32 },
    ]

    private static let blended: [WritableKeyPath<AdjustParams, Double>] = [
        \.brightness, \.contrast, \.exposure, \.highlights, \.shadows, \.whites, \.blacks, \.warmth, \.tint, \.saturate, \.vibrance,
        \.grayscale, \.sepia, \.clarity, \.texture, \.lumaSharpen, \.vignette, \.grain,
    ]

    /// A look at part strength, 0...1.
    func params(intensity: Double) -> AdjustParams { applied(to: AdjustParams(), intensity: intensity) }

    /// `settings` with this look over them. As on the desktop, the look's own values replace the person's, and
    /// everything the look doesn't speak of stays.
    func applied(to settings: AdjustParams, intensity: Double) -> AdjustParams {
        let t = clamp01(intensity), neutral = AdjustParams.neutral
        var full = AdjustParams(), out = settings
        build(&full)
        out.preset = id
        out.presetIntensity = t
        guard t > 0 else { return out }
        for key in Self.blended where full[keyPath: key] != neutral[keyPath: key] { out[keyPath: key] = mix(neutral[keyPath: key], full[keyPath: key], t) }
        if let curves = full.curves { out.curves = Curves(rgb: curves.rgb?.map { CurvePoint(x: $0.x, y: mix($0.x, $0.y, t)) }) }
        if var split = full.splitToning {
            split.shadowSat *= t; split.midSat *= t; split.highlightSat *= t
            out.splitToning = split
        }
        return out
    }
}

extension AdjustParams {
    /// What is really drawn: the settings with the chosen look over them.
    var resolved: AdjustParams {
        guard preset != "none", let look = Look.all.first(where: { $0.id == preset }) else { return self }
        return look.applied(to: self, intensity: presetIntensity)
    }

    /// Auto enhance sets only what it measured; curves, a look, a blur and the rest stay as they are.
    func enhanced(by auto: AdjustParams) -> AdjustParams {
        var out = self
        for key in [\.exposure, \.contrast, \.shadows, \.highlights, \.whites, \.blacks, \.vibrance, \.warmth, \.clarity] as [WritableKeyPath<AdjustParams, Double>] { out[keyPath: key] = auto[keyPath: key] }
        return out
    }

    /// Balanced settings for this picture, from its own brightness and colour.
    static func autoEnhance(_ image: Bitmap) -> AdjustParams {
        var bins = [Int](repeating: 0, count: 256), sum = RGB(), saturation = 0.0, light = 0.0, count = 0
        let total = image.width * image.height
        image.data.withUnsafeBytes { (px: UnsafeRawBufferPointer) in
            for i in stride(from: 0, to: total, by: max(1, total / 32768)) where px[i * 4 + 3] >= 16 {
                let c = RGB(Double(px[i * 4]), Double(px[i * 4 + 1]), Double(px[i * 4 + 2])) / 255, l = clamp01(luma(c))
                bins[Int((l * 255).rounded())] += 1
                sum += c; saturation += c.max() - c.min(); light += l; count += 1
            }
        }
        var out = AdjustParams()
        guard count > 0 else { return out }
        let n = Double(count), mean = light / n, meanSat = saturation / n
        var running = 0, p02 = 0, p98 = 255
        for b in 0..<256 {
            running += bins[b]
            if Double(running) / n <= 0.02 { p02 = b }
            if Double(running) / n < 0.98 { p98 = b + 1 }
        }
        let low = Double(p02) / 255, high = min(1, Double(p98) / 255), span = max(0.05, high - low)
        func r2(_ v: Double) -> Double { (v * 100).rounded() / 100 }
        out.exposure = r2(clamp(log2(0.48 / max(0.08, mean)) * 0.55, -1, 1))
        out.contrast = r2(clamp(1 + (0.82 - span) * 0.45, 0.95, 1.32))
        out.shadows = r2(low < 0.08 && mean < 0.42 ? clamp((0.45 - mean) * 0.8, 0, 0.45) : 0.08)
        out.highlights = r2(high > 0.94 ? clamp(-(high - 0.88) * 2.2, -0.45, 0) : -0.06)
        out.whites = r2(high < 0.9 ? clamp((0.94 - high) * 0.5, 0, 0.3) : 0)
        out.blacks = r2(low > 0.08 ? clamp(-(low - 0.04) * 0.5, -0.25, 0) : 0)
        out.vibrance = r2(meanSat < 0.35 ? clamp((0.38 - meanSat) * 0.75, 0.05, 0.32) : 0.06)
        out.warmth = r2(clamp((sum.z / n - sum.x / n) * 0.35, -0.2, 0.2))
        out.clarity = 0.1
        return out
    }
}
