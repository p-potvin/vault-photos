import SwiftUI

/// Settings, the phone's own favourites and albums, and the two services on the PC.
@MainActor @Observable
final class AppModel {
    enum Section: Hashable { case library, collections, search }

    struct Settings: Codable, Equatable {
        // The PC's private Tailscale address, as the desktop app has it
        var gateway = "http://100.71.101.21:8750"
        var vision = "http://100.71.101.21:7717"
        var safeOnly = true
        var columns = 3
        var squareTiles = true
        var source = PhotoRef.Source.pc
        var slideSeconds = 4.0
    }

    /// What the editor is asked to open.
    struct EditRequest: Identifiable {
        enum Source { case photo(PhotoRef), project(URL) }
        let id = UUID()
        var source: Source
    }

    var tab = Section.library
    var editing: EditRequest?
    /// The full screens open over the library, the last on top.
    var hosts: [UUID] = []
    var problem: String?
    var settings: Settings { didSet { if settings != oldValue { settingsChanged() } } }
    var personal: PersonalLibrary { didSet { if personal != oldValue { save(personal, as: "library.json") } } }
    /// Goes up when lists have to be read again: another address, or the SFW switch.
    private(set) var generation = 0

    let images = ImageStore()
    let phone = PhoneLibrary()

    init() {
        settings = UserDefaults.standard.data(forKey: "settings").flatMap { try? JSONDecoder().decode(Settings.self, from: $0) } ?? Settings()
        personal = Self.load("library.json") ?? PersonalLibrary()
        images.gateway = try? Gateway(address: settings.gateway, safeOnly: settings.safeOnly)
    }

    private func settingsChanged() {
        if let data = try? JSONEncoder().encode(settings) { UserDefaults.standard.set(data, forKey: "settings") }
        let fresh = try? Gateway(address: settings.gateway, safeOnly: settings.safeOnly)
        if fresh?.link.base != images.gateway?.link.base || fresh?.safeOnly != images.gateway?.safeOnly {
            images.gateway = fresh
            images.clear()
            generation += 1
        }
    }

    func gateway() throws -> Gateway {
        guard let gateway = images.gateway else { throw ServiceError(kind: .badAddress, message: String(localized: "The library's address in Settings can't be used")) }
        return gateway
    }

    func vision() throws -> VisionClient { try VisionClient(address: settings.vision) }

    // MARK: Files

    private static var folder: URL {
        let url = URL.applicationSupportDirectory.appending(path: "VaultPhotos")
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    private static func load<T: Decodable>(_ name: String) -> T? {
        (try? Data(contentsOf: folder.appending(path: name))).flatMap { try? JSONDecoder().decode(T.self, from: $0) }
    }

    private func save<T: Encodable>(_ value: T, as name: String) {
        do { try JSONEncoder().encode(value).write(to: Self.folder.appending(path: name), options: [.atomic, .completeFileProtection]) }
        catch { problem = words(for: error) }
    }

    // MARK: Projects kept on the phone

    static var projectFolder: URL {
        let url = URL.documentsDirectory.appending(path: "Projects")
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    func projects() -> [URL] {
        let files = (try? FileManager.default.contentsOfDirectory(at: Self.projectFolder, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        func date(_ url: URL) -> Date { (try? url.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .distantPast }
        return files.filter { ["vpdoc", "psd"].contains($0.pathExtension.lowercased()) }.sorted { date($0) > date($1) }
    }

    /// Copies a file someone picked or sent into the projects, then opens it.
    func open(_ url: URL) {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard ["vpdoc", "psd"].contains(url.pathExtension.lowercased()) else { return problem = String(localized: "This app opens Vault Photos projects and Photoshop files") }
        do {
            let copy = Self.freeURL(url.deletingPathExtension().lastPathComponent, url.pathExtension.lowercased())
            try FileManager.default.copyItem(at: url, to: copy)
            editing = EditRequest(source: .project(copy))
        } catch { problem = words(for: error) }
    }

    static func freeURL(_ name: String, _ type: String) -> URL {
        let clean = name.components(separatedBy: CharacterSet(charactersIn: "/\\:?*\"<>|")).joined(separator: "-")
        let base = clean.isEmpty ? "Project" : String(clean.prefix(80))
        var url = projectFolder.appending(path: "\(base).\(type)"), n = 2
        while FileManager.default.fileExists(atPath: url.path) { url = projectFolder.appending(path: "\(base) \(n).\(type)"); n += 1 }
        return url
    }
}

/// A user-facing sentence for an error. The core's own sentences are English and looked up here.
func words(for error: Error) -> String {
    func known(_ text: String) -> String { Bundle.main.localizedString(forKey: text, value: text, table: nil) }
    if let file = error as? FileProblem { return known(file.errorDescription ?? "") }
    guard let service = error as? ServiceError else { return error.localizedDescription }
    switch service.kind {
    case .unreachable: return String(localized: "The PC doesn't answer. Check that it is on and that Tailscale is connected.")
    default: return known(service.message)
    }
}
