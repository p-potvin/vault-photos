import Foundation

/// A photo wherever it lives: in the PC's library or in this phone's.
struct PhotoRef: Codable, Hashable, Identifiable, Sendable {
    enum Source: String, Codable, Sendable { case pc, phone }
    var source: Source
    /// The path on the PC, or the phone's identifier.
    var key: String
    var vwId: String?
    var taken: Date?
    var width: Int?
    var height: Int?
    var isLive = false
    var cropId: Int?
    var id: String { "\(source.rawValue):\(source == .pc ? key.lowercased() : key)" }

    static func == (a: PhotoRef, b: PhotoRef) -> Bool { a.id == b.id }
    func hash(into hasher: inout Hasher) { hasher.combine(id) }

    init(source: Source, key: String, vwId: String? = nil, taken: Date? = nil, width: Int? = nil, height: Int? = nil, isLive: Bool = false) {
        self.source = source; self.key = key; self.vwId = vwId; self.taken = taken; self.width = width; self.height = height; self.isLive = isLive
    }

    init(_ r: RemotePhoto) {
        self.init(source: .pc, key: r.path, vwId: r.vwId, taken: PhotoDate.parse(r.taken), width: r.width, height: r.height, isLive: r.live != nil)
        cropId = r.cropId
    }

    var name: String { source == .pc ? RemotePhoto(path: key).fileName : "" }
}

enum PhotoDate {
    /// The library's dates are local ones without a zone: they are read, and shown, as they stand.
    static let calendar: Calendar = { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(secondsFromGMT: 0)!; return c }()

    static func parse(_ text: String?) -> Date? {
        guard let text else { return nil }
        let n = text.split(whereSeparator: { !$0.isNumber }).prefix(6).compactMap { Int($0) }
        guard n.count >= 3, (1...12).contains(n[1]), (1...31).contains(n[2]) else { return nil }
        return calendar.date(from: DateComponents(year: n[0], month: n[1], day: n[2], hour: n.count > 3 ? n[3] : 0, minute: n.count > 4 ? n[4] : 0, second: n.count > 5 ? n[5] : 0))
    }

    static func day(_ date: Date) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    /// The first and last day of "2024", "2024-07" or "2024-07-14".
    static func range(of period: String) -> (from: String, to: String)? {
        let n = period.split(separator: "-").compactMap { Int($0) }
        guard let year = n.first else { return nil }
        if n.count >= 3 { return (period, period) }
        guard n.count == 2 else { return ("\(period)-01-01", "\(period)-12-31") }
        guard let first = calendar.date(from: DateComponents(year: year, month: n[1], day: 1)), let days = calendar.range(of: .day, in: .month, for: first) else { return nil }
        return ("\(period)-01", String(format: "%@-%02d", period, days.count))
    }
}

struct Album: Codable, Hashable, Identifiable, Sendable {
    var id = UUID().uuidString
    var name: String
    var photos: [PhotoRef] = []
}

/// What the phone keeps: favourites, hidden photos and albums. Nothing here changes a file on the PC.
struct PersonalLibrary: Codable, Hashable, Sendable {
    var favorites: [PhotoRef] = []
    var hidden: [PhotoRef] = []
    var albums: [Album] = []

    func isFavorite(_ p: PhotoRef) -> Bool { favorites.contains(p) }
    func isHidden(_ p: PhotoRef) -> Bool { hidden.contains(p) }

    mutating func setFavorite(_ photos: [PhotoRef], _ on: Bool) { Self.set(&favorites, photos, on) }
    mutating func setHidden(_ photos: [PhotoRef], _ on: Bool) { Self.set(&hidden, photos, on) }

    private static func set(_ list: inout [PhotoRef], _ photos: [PhotoRef], _ on: Bool) {
        let chosen = Set(photos)
        if on { let had = Set(list); list = photos.filter { !had.contains($0) } + list } else { list.removeAll { chosen.contains($0) } }
    }

    /// False when an album of that name exists already.
    @discardableResult mutating func addAlbum(_ name: String, photos: [PhotoRef] = []) -> Bool {
        let clean = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty, !albums.contains(where: { $0.name.lowercased() == clean.lowercased() }) else { return false }
        albums.append(Album(name: clean, photos: photos))
        return true
    }

    mutating func add(_ photos: [PhotoRef], to album: String) {
        guard let i = albums.firstIndex(where: { $0.id == album }) else { return }
        let had = Set(albums[i].photos)
        albums[i].photos += photos.filter { !had.contains($0) }
    }

    mutating func remove(_ photos: [PhotoRef], from album: String) {
        guard let i = albums.firstIndex(where: { $0.id == album }) else { return }
        let gone = Set(photos)
        albums[i].photos.removeAll { gone.contains($0) }
    }

    /// Takes favourites, hidden photos and albums over from the desktop app's settings.json. What the phone has already stays.
    mutating func importDesktop(_ data: Data) throws -> Int {
        guard let settings = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw FileProblem(errorDescription: "This isn't the desktop app's settings file") }
        func photos(_ value: Any?) -> [PhotoRef] {
            (value as? [Any] ?? []).compactMap { ($0 as? String) ?? ($0 as? [String: Any])?["path"] as? String }
                .filter { ["jpg", "jpeg", "png", "gif", "webp", "bmp", "heic", "heif", "avif", "tif", "tiff"].contains(($0 as NSString).pathExtension.lowercased()) }
                .map { PhotoRef(source: .pc, key: $0) }
        }
        let before = favorites.count + hidden.count + albums.reduce(0) { $0 + $1.photos.count }
        setFavorite(photos(settings["favorites"]), true)
        setHidden(photos(settings["hiddenPhotos"]), true)
        if let virtual = settings["virtualFolders"] as? [String: Any], let items = virtual["items"] as? [String: Any] {
            for folder in virtual["folders"] as? [[String: Any]] ?? [] where folder["type"] as? String == "album" {
                guard let id = folder["id"].map({ "\($0)" }), let name = folder["name"] as? String else { continue }
                let list = photos(items[id])
                if !addAlbum(name, photos: list), let existing = albums.first(where: { $0.name.lowercased() == name.lowercased() }) { add(list, to: existing.id) }
            }
        }
        return favorites.count + hidden.count + albums.reduce(0) { $0 + $1.photos.count } - before
    }
}
