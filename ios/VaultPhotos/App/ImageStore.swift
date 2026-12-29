import SwiftUI
import ImageIO
import Photos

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

    static func cgImage(_ image: Bitmap, wideGamut: Bool) -> CGImage? {
        guard let provider = CGDataProvider(data: image.data as CFData) else { return nil }
        return CGImage(width: image.width, height: image.height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: image.width * 4, space: space(wideGamut),
                       bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue), provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent)
    }

    static func cgImage(_ mask: Mask) -> CGImage? {
        guard let provider = CGDataProvider(data: Data(mask.values) as CFData) else { return nil }
        return CGImage(width: mask.width, height: mask.height, bitsPerComponent: 8, bitsPerPixel: 8, bytesPerRow: mask.width, space: CGColorSpaceCreateDeviceGray(),
                       bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.none.rawValue), provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
    }

    /// The types this iPhone can write.
    static let writable = Set((CGImageDestinationCopyTypeIdentifiers() as? [String]) ?? [])

    static func encode(_ image: CGImage, type: String, quality: Double = 1) throws -> Data {
        let out = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(out as CFMutableData, type as CFString, 1, nil) else { throw FileProblem(errorDescription: String(localized: "This iPhone can't write that format")) }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { throw FileProblem(errorDescription: String(localized: "The picture could not be written")) }
        return out as Data
    }

    static func png(_ image: Bitmap, wideGamut: Bool) throws -> Data {
        guard let cg = cgImage(image, wideGamut: wideGamut) else { throw FileProblem(errorDescription: String(localized: "The picture could not be written")) }
        return try encode(cg, type: "public.png")
    }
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
