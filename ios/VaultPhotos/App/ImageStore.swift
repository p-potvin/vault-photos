import SwiftUI
import CoreLocation
import ImageIO
import Photos
import UniformTypeIdentifiers

/// Thumbnails and full pictures, from the PC or the phone. Nothing is written to disk.
@MainActor
final class ImageStore {
    var gateway: Gateway?
    private let cache = NSCache<NSString, UIImage>()
    private var running: [String: Task<UIImage?, Never>] = [:]

    init() { cache.totalCostLimit = 160_000_000 }

    func clear() {
        cache.removeAllObjects()
        running.values.forEach { $0.cancel() }
        running = [:]
    }

    func cached(_ photo: PhotoRef, width: Int) -> UIImage? { cache.object(forKey: "\(width) \(photo.id)" as NSString) }

    func thumbnail(_ photo: PhotoRef, width: Int) async -> UIImage? {
        let key = "\(width) \(photo.id)"
        if let ready = cache.object(forKey: key as NSString) { return ready }
        if let task = running[key] { return await task.value }
        let task = Task { () -> UIImage? in
            switch photo.source {
            case .phone: return await PhoneLibrary.image(photo.key, side: CGFloat(width))
            case .pc:
                guard let gateway, let data = try? await gateway.image(photo.key, width: width) else { return nil }
                return await Self.decoded(data, side: width)
            }
        }
        running[key] = task
        let image = await task.value
        running[key] = nil
        if let image, !task.isCancelled { cache.setObject(image, forKey: key as NSString, cost: Int(image.size.width * image.size.height * image.scale * image.scale * 4)) }
        return image
    }

    /// The original file's bytes.
    func original(_ photo: PhotoRef) async throws -> Data {
        switch photo.source {
        case .phone: return try await PhoneLibrary.data(photo.key)
        case .pc:
            guard let gateway else { throw ServiceError(kind: .badAddress, message: "") }
            return try await gateway.image(photo.key)
        }
    }

    /// The file's own data and, for a photo on the phone, what the Photos app knows about it.
    nonisolated static func origin(_ photo: PhotoRef, _ data: Data) -> PhotoOrigin {
        if photo.source == .phone {
            let asset = PhoneLibrary.asset(photo.key)
            return PhotoOrigin(data, date: asset?.creationDate, place: asset?.location)
        }
        var origin = PhotoOrigin(data, date: nil, place: nil)
        // The PC's dates are a wall clock without a zone: only needed when the file has none itself
        if !origin.hasOwnDate, let taken = photo.taken { origin.date = taken.addingTimeInterval(-TimeInterval(TimeZone.current.secondsFromGMT(for: taken))) }
        return origin
    }

    /// Decoded off the main thread, no larger than `side`.
    nonisolated static func decoded(_ data: Data, side: Int) async -> UIImage? {
        await Task.detached(priority: .userInitiated) { Pictures.cgImage(data, side: side).map { UIImage(cgImage: $0) } }.value
    }
}

enum Pictures {
    /// An upright picture from file bytes, at most `side` pixels long.
    static func cgImage(_ data: Data, side: Int) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: side,
        ] as CFDictionary)
    }

    static func size(_ data: Data) -> (width: Int, height: Int)? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil), let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let w = info[kCGImagePropertyPixelWidth] as? Int, let h = info[kCGImagePropertyPixelHeight] as? Int, w > 0, h > 0 else { return nil }
        return (w, h)
    }

    /// The side that keeps a picture under `pixels` in all.
    static func side(for size: (width: Int, height: Int), pixels: Int) -> Int {
        let k = min(1, (Double(pixels) / Double(size.width * size.height)).squareRoot())
        return max(1, Int(Double(max(size.width, size.height)) * k))
    }

    static func space(_ wide: Bool) -> CGColorSpace { CGColorSpace(name: wide ? CGColorSpace.displayP3 : CGColorSpace.sRGB)! }

    static func bitmap(_ image: CGImage, wideGamut: Bool) throws -> Bitmap {
        let w = image.width, h = image.height
        var data = Data(count: w * h * 4)
        let drawn = data.withUnsafeMutableBytes { (raw: UnsafeMutableRawBufferPointer) -> Bool in
            guard let context = CGContext(data: raw.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: space(wideGamut),
                                          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
            return true
        }
        guard drawn else { throw FileProblem(errorDescription: "This picture can't be drawn") }
        return Bitmap(width: w, height: h, data: data)
    }

    static func bitmap(_ data: Data, maxPixels: Int, wideGamut: Bool? = nil) throws -> (Bitmap, wideGamut: Bool) {
        guard let size = size(data), let image = cgImage(data, side: side(for: size, pixels: maxPixels)) else { throw FileProblem(errorDescription: String(localized: "This picture can't be read")) }
        let wide = wideGamut ?? (image.colorSpace?.isWideGamutRGB ?? false)
        return (try bitmap(image, wideGamut: wide), wide)
    }

    static func cgImage(_ image: Bitmap, wideGamut: Bool) -> CGImage? { cgImage(image, in: space(wideGamut)) }

    private static func cgImage(_ image: Bitmap, in space: CGColorSpace) -> CGImage? {
        guard let provider = CGDataProvider(data: image.data as CFData) else { return nil }
        return CGImage(width: image.width, height: image.height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: image.width * 4, space: space,
                       bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue), provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent)
    }

    static func cgImage(_ mask: Mask) -> CGImage? {
        guard let provider = CGDataProvider(data: Data(mask.values) as CFData) else { return nil }
        return CGImage(width: mask.width, height: mask.height, bitsPerComponent: 8, bitsPerPixel: 8, bytesPerRow: mask.width, space: CGColorSpaceCreateDeviceGray(),
                       bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.none.rawValue), provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
    }

    /// A file's own colour profile, read into the nearest of the two spaces the editor works in.
    static func profile(_ icc: Data) -> ColorProfile? {
        guard let own = CGColorSpace(iccData: icc as CFData), own.model == .rgb else { return nil }
        let wide = own.isWideGamutRGB
        if (space(wide).copyICCData() as Data?) == icc { return ColorProfile(wideGamut: wide) { $0 } }
        return ColorProfile(wideGamut: wide) { image in
            guard let cg = cgImage(image, in: own) else { throw FileProblem(errorDescription: "This picture can't be drawn") }
            return try bitmap(cg, wideGamut: wide)
        }
    }

    /// The ending that belongs to a file's bytes, such as "png".
    static func ending(_ data: Data) -> String {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil), let type = CGImageSourceGetType(source) as String? else { return "jpg" }
        return type == UTType.jpeg.identifier ? "jpg" : UTType(type)?.preferredFilenameExtension ?? "jpg"
    }

    /// The types this iPhone can write.
    static let writable = Set((CGImageDestinationCopyTypeIdentifiers() as? [String]) ?? [])

    static func encode(_ image: CGImage, type: String, quality: Double = 1, origin: PhotoOrigin? = nil) throws -> Data {
        let out = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(out as CFMutableData, type as CFString, 1, nil) else { throw FileProblem(errorDescription: String(localized: "This iPhone can't write that format")) }
        var properties = origin?.properties(width: image.width, height: image.height) ?? [:]
        properties[kCGImageDestinationLossyCompressionQuality as String] = quality
        CGImageDestinationAddImage(destination, image, properties as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { throw FileProblem(errorDescription: String(localized: "The picture could not be written")) }
        return out as Data
    }

    static func png(_ image: Bitmap, wideGamut: Bool) throws -> Data {
        guard let cg = cgImage(image, wideGamut: wideGamut) else { throw FileProblem(errorDescription: String(localized: "The picture could not be written")) }
        return try encode(cg, type: "public.png")
    }
}

/// When, where and with what the original was taken: an edited copy says the same.
struct PhotoOrigin {
    /// The file's own dictionaries (Exif, GPS and so on), without what described its pixels.
    private var tags: [String: Any]
    var date: Date?
    var place: CLLocation?

    private static let kept = [kCGImagePropertyExifDictionary, kCGImagePropertyTIFFDictionary, kCGImagePropertyGPSDictionary, kCGImagePropertyIPTCDictionary, kCGImagePropertyExifAuxDictionary].map { $0 as String }

    init(_ file: Data, date: Date?, place: CLLocation?) {
        let source = CGImageSourceCreateWithData(file as CFData, nil)
        let all = source.flatMap { CGImageSourceCopyPropertiesAtIndex($0, 0, nil) as? [String: Any] } ?? [:]
        tags = all.filter { Self.kept.contains($0.key) }
        self.date = date; self.place = place
    }

    init?(packed: Data?) {
        guard let packed, let all = (try? PropertyListSerialization.propertyList(from: packed, format: nil)) as? [String: Any] else { return nil }
        tags = all["tags"] as? [String: Any] ?? [:]
        date = all["date"] as? Date
        if let at = all["place"] as? [Double], at.count == 2 { place = CLLocation(latitude: at[0], longitude: at[1]) }
    }

    /// As one piece of data, which a document and a saved project can hold.
    var packed: Data? {
        var all: [String: Any] = ["tags": tags.filter { PropertyListSerialization.propertyList($0.value, isValidFor: .binary) }]
        if let date { all["date"] = date }
        if let place { all["place"] = [place.coordinate.latitude, place.coordinate.longitude] }
        return try? PropertyListSerialization.data(fromPropertyList: all, format: .binary, options: 0)
    }

    /// For a file of a new size, which is upright whatever the original was.
    func properties(width: Int, height: Int) -> [String: Any] {
        var out = tags
        out[kCGImagePropertyOrientation as String] = 1
        if var tiff = out[kCGImagePropertyTIFFDictionary as String] as? [String: Any] {
            tiff[kCGImagePropertyTIFFOrientation as String] = 1
            out[kCGImagePropertyTIFFDictionary as String] = tiff
        }
        if var exif = out[kCGImagePropertyExifDictionary as String] as? [String: Any] {
            exif[kCGImagePropertyExifPixelXDimension as String] = width
            exif[kCGImagePropertyExifPixelYDimension as String] = height
            out[kCGImagePropertyExifDictionary as String] = exif
        }
        return out
    }

    /// Whether the file itself says when it was taken; the Photos app then reads it from there.
    var hasOwnDate: Bool { (tags[kCGImagePropertyExifDictionary as String] as? [String: Any])?[kCGImagePropertyExifDateTimeOriginal as String] != nil }
}

/// A photo in a grid or a strip.
struct Thumbnail: View {
    @Environment(AppModel.self) private var app
    let photo: PhotoRef
    var width = 320
    var fit = false
    @State private var image: UIImage?
    @State private var failed = false

    var body: some View {
        ZStack {
            Rectangle().fill(.quaternary)
            if let shown = image ?? app.images.cached(photo, width: width) {
                Image(uiImage: shown).resizable().aspectRatio(contentMode: fit ? .fit : .fill)
            } else if failed {
                Image(systemName: "photo.badge.exclamationmark").foregroundStyle(.secondary)
            }
        }
        .task(id: "\(photo.id) \(width)") {
            let loaded = await app.images.thumbnail(photo, width: width)
            guard !Task.isCancelled else { return }
            image = loaded
            failed = loaded == nil
        }
    }
}
