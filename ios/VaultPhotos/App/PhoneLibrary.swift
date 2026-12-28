import Photos
import UIKit

/// The iPhone's own photos.
@MainActor @Observable
final class PhoneLibrary {
    private(set) var status = PHPhotoLibrary.authorizationStatus(for: .readWrite)
    var allowed: Bool { status == .authorized || status == .limited }

    func ask() async { status = await PHPhotoLibrary.requestAuthorization(for: .readWrite) }

    func photos(from: String? = nil, to: String? = nil) -> [PhotoRef] {
        guard allowed else { return [] }
        let options = PHFetchOptions()
        options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
        let found = PHAsset.fetchAssets(with: .image, options: options)
        var out: [PhotoRef] = []
        out.reserveCapacity(found.count)
        // Shown like the PC's dates: the wall clock, without a zone
        let shift = TimeInterval(TimeZone.current.secondsFromGMT())
        found.enumerateObjects { asset, _, _ in
            let taken = asset.creationDate?.addingTimeInterval(shift)
            if from != nil || to != nil {
                guard let day = taken.map(PhotoDate.day), day >= from ?? "", day <= to ?? "9999" else { return }
            }
            out.append(PhotoRef(source: .phone, key: asset.localIdentifier, taken: taken, width: asset.pixelWidth, height: asset.pixelHeight,
                                isLive: asset.mediaSubtypes.contains(.photoLive)))
        }
        return out
    }

    nonisolated static func asset(_ id: String) -> PHAsset? { PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil).firstObject }

    nonisolated static func image(_ id: String, side: CGFloat) async -> UIImage? {
        guard let asset = asset(id) else { return nil }
        let options = PHImageRequestOptions()
        options.deliveryMode = .highQualityFormat
        options.resizeMode = .fast
        options.isNetworkAccessAllowed = true
        return await withCheckedContinuation { done in
            PHImageManager.default().requestImage(for: asset, targetSize: CGSize(width: side, height: side), contentMode: .aspectFill, options: options) { image, _ in done.resume(returning: image) }
        }
    }

    nonisolated static func data(_ id: String) async throws -> Data {
        guard let asset = asset(id) else { throw FileProblem(errorDescription: String(localized: "This photo is no longer on the iPhone")) }
        let options = PHImageRequestOptions()
        options.isNetworkAccessAllowed = true
        options.deliveryMode = .highQualityFormat
        options.version = .current
        let data: Data? = await withCheckedContinuation { done in
            PHImageManager.default().requestImageDataAndOrientation(for: asset, options: options) { data, _, _, _ in done.resume(returning: data) }
        }
        guard let data else { throw FileProblem(errorDescription: String(localized: "This photo could not be read")) }
        return data
    }

    /// iOS asks the person to confirm.
    func delete(_ ids: [String]) async throws {
        let assets = PHAsset.fetchAssets(withLocalIdentifiers: ids, options: nil)
        try await PHPhotoLibrary.shared().performChanges { PHAssetChangeRequest.deleteAssets(assets) }
    }

    nonisolated static func add(_ data: Data) async throws {
        let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        guard status == .authorized || status == .limited else { throw FileProblem(errorDescription: String(localized: "Allow this app to add photos in Settings")) }
        try await PHPhotoLibrary.shared().performChanges { PHAssetCreationRequest.forAsset().addResource(with: .photo, data: data, options: nil) }
    }
}
