import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// MARK: - What the library answers

struct RemotePhoto: Codable, Hashable, Identifiable, Sendable {
    var vwId: String?
    var path: String
    var taken: String?
    var width: Int?
    var height: Int?
    var live: String?
    var gps: Bool?
    var cropId: Int?
    var id: String { path }

    enum CodingKeys: String, CodingKey { case vwId = "vw_id", path, taken, width, height, live, gps, cropId = "crop_id" }

    init(path: String, vwId: String? = nil, taken: String? = nil) { self.path = path; self.vwId = vwId; self.taken = taken }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        path = try c.decode(String.self, forKey: .path)
        vwId = try? c.decode(String.self, forKey: .vwId)
        taken = try? c.decode(String.self, forKey: .taken)
        width = try? c.decode(Int.self, forKey: .width)
        height = try? c.decode(Int.self, forKey: .height)
        live = try? c.decode(String.self, forKey: .live)
        gps = (try? c.decode(Bool.self, forKey: .gps)) ?? (try? c.decode(Int.self, forKey: .gps)).map { $0 != 0 }
        cropId = try? c.decode(Int.self, forKey: .cropId)
    }

    var fileName: String { path.split(whereSeparator: { $0 == "\\" || $0 == "/" }).last.map(String.init) ?? path }
}

struct PhotoPage: Decodable, Sendable { var items: [RemotePhoto]; var next: String?; var total: Int? }

struct Timeline: Decodable, Sendable {
    struct Period: Decodable, Hashable, Identifiable, Sendable { var period: String?; var count: Int; var cover: [String]; var id: String { period ?? "" } }
    var periods: [Period]
}

struct Facets: Decodable, Sendable {
    struct Camera: Decodable, Hashable, Sendable { var make: String?; var model: String?; var count: Int }
    struct Lens: Decodable, Hashable, Sendable { var lens: String?; var count: Int }
    var total: Int
    var cameras: [Camera]
    var lenses: [Lens]
}

struct Places: Decodable, Sendable {
    struct Place: Decodable, Hashable, Identifiable, Sendable {
        var placeId: Int, place: String, region: String?, country: String?, cc: String?, count: Int, lat: Double, lon: Double, cover: String?
        var id: Int { placeId }
        enum CodingKeys: String, CodingKey { case placeId = "place_id", place, region, country, cc, count, lat, lon, cover }
    }
    struct Country: Decodable, Hashable, Identifiable, Sendable { var cc: String; var country: String?; var count: Int; var id: String { cc } }
    var places: [Place]
    var countries: [Country]
}

struct Person: Decodable, Hashable, Identifiable, Sendable {
    var id: Int
    var name: String
    var displayName: String?
    var sampleCount: Int?
    var cover: String?
    enum CodingKeys: String, CodingKey { case id, name, displayName = "display_name", sampleCount = "sample_count", cover }
    var title: String { displayName ?? name.replacingOccurrences(of: "_", with: " ") }
}

struct PhotoDetail: Decodable, Sendable {
    struct Face: Decodable, Hashable, Sendable {
        var gallery: String?
        var cropId, identityId: Int?
        var bbox: [Double]?
        var name: String?
        enum CodingKeys: String, CodingKey { case gallery, cropId = "crop_id", identityId = "identity_id", bbox, name }
    }
    var path: String
    var taken: String?
    var takenFrom: String?
    var width, height: Int?
    var iso, fnumber, exposure, focal: Double?
    var make, model, lens: String?
    var lat, lon: Double?
    var place, region, country: String?
    var nsfw: Int?
    var fileSize: Int?
    var people: [Face]
    enum CodingKeys: String, CodingKey {
        case path, taken, takenFrom = "taken_from", width, height, iso, fnumber, exposure, focal, make, model, lens, lat, lon, place, region, country, nsfw, fileSize = "file_size", people
    }

    // One odd column must not hide the rest of the panel
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        func number(_ key: CodingKeys) -> Double? { (try? c.decode(Double.self, forKey: key)) ?? (try? c.decode(String.self, forKey: key)).flatMap(Double.init) }
        func text(_ key: CodingKeys) -> String? { try? c.decode(String.self, forKey: key) }
        path = text(.path) ?? ""
        taken = text(.taken); takenFrom = text(.takenFrom); make = text(.make); model = text(.model); lens = text(.lens)
        place = text(.place); region = text(.region); country = text(.country)
        width = number(.width).map { Int($0) }; height = number(.height).map { Int($0) }; fileSize = number(.fileSize).map { Int($0) }
        iso = number(.iso); fnumber = number(.fnumber); exposure = number(.exposure); focal = number(.focal); lat = number(.lat); lon = number(.lon)
        nsfw = number(.nsfw).map { Int($0) } ?? (try? c.decode(Bool.self, forKey: .nsfw)).map { $0 ? 1 : 0 }
        people = (try? c.decode([Face].self, forKey: .people)) ?? []
    }
}

struct FaceMatches: Decodable, Sendable {
    struct Hit: Decodable, Hashable, Sendable {
        var identity: String?
        var name: String?
        var score: Double
        var match: Bool?
        var likely: Bool?
    }
    struct Face: Decodable, Hashable, Identifiable, Sendable {
        var bbox: [Double]
        var gallery: [Hit]
        var best: Hit?
        var id: String { bbox.map { "\($0)" }.joined(separator: ",") }
    }
    var width: Double
    var height: Double
    var faces: [Face]
}

// MARK: - Filters

struct LibraryFilter: Codable, Hashable, Sendable {
    var make: String?, model: String?, lens: String?
    var from: String?, to: String?
    var gps: Bool?
    var place: Int?
    var country: String?
    /// What the chip says for a place or a country.
    var placeName: String?

    var isEmpty: Bool { query.isEmpty }
    var query: [String: String] {
        var q: [String: String] = [:]
        q["make"] = make; q["model"] = model; q["lens"] = lens; q["from"] = from; q["to"] = to; q["country"] = country
        q["gps"] = gps.map { $0 ? "1" : "0" }; q["place"] = place.map(String.init)
        return q
    }
}

/// People galleries the desktop offers. The first two are adult ones and only show when the SFW switch is off.
enum Gallery: String, CaseIterable, Identifiable, Sendable {
    case amd, gallery, celebrities
    var id: String { rawValue }
    var title: String { switch self { case .amd: return "People"; case .gallery: return "Performers"; case .celebrities: return "Celebrities" } }
    var adult: Bool { self != .celebrities }
}

// MARK: - The client

struct ServiceError: LocalizedError, Hashable {
    enum Kind { case unreachable, refused, notFound, server, badAnswer, badAddress, tooLarge }
    var kind: Kind
    var message: String
    var errorDescription: String? { message }
}

/// A redirect could carry a photo to another machine: none is followed.
final class NoRedirects: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

/// Plain HTTP to one address on the private network.
struct ServiceLink: Sendable {
    let base: URL
    private let session: URLSession

    init(_ address: String, defaultPort: Int, wait: TimeInterval = 20, connections: Int = 8) throws {
        guard let url = Self.normalize(address, defaultPort: defaultPort) else { throw ServiceError(kind: .badAddress, message: "That address can't be used") }
        base = url
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = wait
        config.timeoutIntervalForResource = max(wait, 900)
        config.httpMaximumConnectionsPerHost = connections
        config.urlCache = nil
        config.httpCookieStorage = nil
        session = URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
    }

    /// "100.71.1.2", "pc.tail.ts.net:8750" or a whole address, as an address with a scheme and a port.
    static func normalize(_ text: String, defaultPort: Int) -> URL? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, var parts = URLComponents(string: trimmed.contains("://") ? trimmed : "http://\(trimmed)"),
              ["http", "https"].contains(parts.scheme?.lowercased() ?? ""), let host = parts.host, !host.isEmpty, parts.user == nil else { return nil }
        if parts.port == nil && parts.scheme?.lowercased() == "http" { parts.port = defaultPort }
        parts.path = ""; parts.query = nil; parts.fragment = nil
        return parts.url
    }

    func url(_ route: String, _ query: [String: String] = [:]) -> URL {
        var parts = URLComponents(url: base, resolvingAgainstBaseURL: false)!
        parts.path = route
        if !query.isEmpty {
            // `+` is a space to the service, and URLComponents leaves it alone
            var allowed = CharacterSet.alphanumerics
            allowed.insert(charactersIn: "-._~")
            parts.percentEncodedQuery = query.sorted { $0.key < $1.key }
                .map { "\($0.key)=\($0.value.addingPercentEncoding(withAllowedCharacters: allowed) ?? "")" }.joined(separator: "&")
        }
        return parts.url!
    }

    func data(_ route: String, query: [String: String] = [:], method: String = "GET", body: Data? = nil, type: String = "application/json", wait: TimeInterval? = nil) async throws -> Data {
        var request = URLRequest(url: url(route, query))
        request.httpMethod = method
        request.setValue("vault-photos", forHTTPHeaderField: "x-vw-project")
        if let wait { request.timeoutInterval = wait }
        if let body { request.httpBody = body; request.setValue(type, forHTTPHeaderField: "content-type") }
        let answer: (Data, URLResponse)
        do { answer = try await session.data(for: request) }
        catch let error as URLError where error.code == .cancelled { throw CancellationError() }
        catch is CancellationError { throw CancellationError() }
        catch { throw ServiceError(kind: .unreachable, message: error.localizedDescription) }
        guard let http = answer.1 as? HTTPURLResponse else { throw ServiceError(kind: .badAnswer, message: "No answer") }
        guard (200..<300).contains(http.statusCode) else {
            let detail = ((try? JSONSerialization.jsonObject(with: answer.0)) as? [String: Any])?["detail"]
            let message = (detail as? String) ?? "HTTP \(http.statusCode)"
            throw ServiceError(kind: http.statusCode == 404 ? .notFound : http.statusCode < 500 ? .refused : .server, message: message)
        }
        return answer.0
    }

    func json<T: Decodable>(_ type: T.Type, _ route: String, query: [String: String] = [:], wait: TimeInterval? = nil) async throws -> T {
        try decode(type, await data(route, query: query, wait: wait))
    }

    func decode<T: Decodable>(_ type: T.Type, _ data: Data) throws -> T {
        do { return try JSONDecoder().decode(type, from: data) }
        catch { throw ServiceError(kind: .badAnswer, message: "The service gave an answer this app can't read") }
    }
}

/// vault-raggae's read routes. SFW is part of every read, so no screen can forget it.
struct Gateway: Sendable {
    static let imageWidths = [96, 160, 240, 320, 480, 640, 960, 1280]
    let link: ServiceLink
    var safeOnly: Bool

    init(address: String, safeOnly: Bool) throws {
        link = try ServiceLink(address, defaultPort: 8750)
        self.safeOnly = safeOnly
    }

    private func scoped(_ query: [String: String]) -> [String: String] { safeOnly ? query.merging(["sfw": "1"]) { $1 } : query }

    func library(_ filter: LibraryFilter = LibraryFilter(), before: String? = nil, limit: Int = 300) async throws -> PhotoPage {
        var query = filter.query
        query["limit"] = String(limit); query["before"] = before
        return try await link.json(PhotoPage.self, "/v1/photos/library", query: scoped(query))
    }

    func timeline(by: String, _ filter: LibraryFilter = LibraryFilter()) async throws -> [Timeline.Period] {
        try await link.json(Timeline.self, "/v1/photos/timeline", query: scoped(filter.query.merging(["by": by]) { $1 })).periods
    }

    func facets() async throws -> Facets { try await link.json(Facets.self, "/v1/photos/facets", query: scoped([:])) }
    func places() async throws -> Places { try await link.json(Places.self, "/v1/photos/places", query: scoped([:])) }

    func search(_ text: String, limit: Int = 200) async throws -> [RemotePhoto] {
        try await link.json(PhotoPage.self, "/v1/photos/search", query: ["q": text, "limit": String(limit), "sfw": safeOnly ? "1" : "0"]).items
    }

    func similar(to vwId: String, limit: Int = 100) async throws -> [RemotePhoto] {
        guard Self.isPhotoID(vwId) else { return [] }
        return try await link.json(PhotoPage.self, "/v1/photos/similar", query: ["vw_id": vwId, "limit": String(limit), "sfw": safeOnly ? "1" : "0"]).items
    }

    static func isPhotoID(_ id: String) -> Bool {
        id.count == 26 && id.allSatisfy { "0123456789ABCDEFGHJKMNPQRSTVWXYZ".contains($0) }
    }

    func detail(_ vwId: String) async throws -> PhotoDetail {
        guard Self.isPhotoID(vwId) else { throw ServiceError(kind: .notFound, message: "This photo has no details") }
        let photo = try await link.json(PhotoDetail.self, "/v1/photos/\(vwId)")
        if safeOnly && photo.nsfw != 0 { throw ServiceError(kind: .refused, message: "Hidden while SFW is on") }
        return photo
    }

    func people(_ gallery: Gallery, search: String = "", offset: Int = 0, limit: Int = 120) async throws -> [Person] {
        try allowed(gallery)
        struct Answer: Decodable { var items: [Person] }
        var query = ["gallery": gallery.rawValue, "limit": String(limit), "offset": String(offset)]
        if !search.isEmpty { query["q"] = search }
        return try await link.json(Answer.self, "/v1/identities", query: query).items
    }

    func personPhotos(_ gallery: Gallery, _ id: Int, before: String? = nil, limit: Int = 200) async throws -> PhotoPage {
        try allowed(gallery)
        var query = ["limit": String(limit)]
        query["before"] = before
        return try await link.json(PhotoPage.self, "/v1/photos/person/\(gallery.rawValue)/\(id)", query: query)
    }

    /// The person route has no SFW filter, so each photo is looked up. One that can't be checked stays hidden, as on the desktop.
    func onlySafe(_ photos: [RemotePhoto]) async -> [RemotePhoto] {
        guard safeOnly else { return photos }
        var safe = Set<String>()
        for start in stride(from: 0, to: photos.count, by: 8) {
            await withTaskGroup(of: String?.self) { group in
                for photo in photos[start..<min(photos.count, start + 8)] {
                    guard let id = photo.vwId else { continue }
                    group.addTask { (try? await detail(id)) == nil ? nil : photo.path }
                }
                for await path in group { if let path { safe.insert(path) } }
            }
        }
        return photos.filter { safe.contains($0.path) }
    }

    /// Asks for a change to a person. The PC files it for review; no gallery is written from here.
    func request(_ gallery: Gallery, _ id: Int, _ body: [String: Any]) async throws {
        try allowed(gallery)
        _ = try await link.data("/v1/identities/\(gallery.rawValue)/\(id)/requests", method: "POST", body: JSONSerialization.data(withJSONObject: body))
    }

    func who(_ jpeg: Data, gallery: Gallery) async throws -> FaceMatches {
        try allowed(gallery)
        guard jpeg.count <= 15_000_000 else { throw ServiceError(kind: .tooLarge, message: "The photo is too large") }
        let data = try await link.data("/v1/faces/who", query: ["gallery": gallery.rawValue], method: "POST", body: jpeg, type: "application/octet-stream", wait: 120)
        return try link.decode(FaceMatches.self, data)
    }

    func image(_ path: String, width: Int? = nil) async throws -> Data {
        var query = ["path": path]
        if let width { query["w"] = String(Self.imageWidths.first { $0 >= width } ?? 1280) }
        return try await link.data("/v1/img", query: query, wait: width == nil ? 90 : 30)
    }

    private func allowed(_ gallery: Gallery) throws {
        if safeOnly && gallery.adult { throw ServiceError(kind: .refused, message: "Hidden while SFW is on") }
    }
}
