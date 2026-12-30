import SwiftUI

/// Settings, the phone's own favourites and albums, and the two services on the PC.
@MainActor @Observable
final class AppModel {
    enum Section: Hashable { case library, collections, search }

    struct Settings: Codable, Equatable {
        // The PC's private Tailscale address, as the desktop app has it
        var gateway = "http://100.71.101.21:8750"
        var vision = "http://100.71.101.21:7717"
        /// Off: only this device's own photos show, and nothing asks the PC for its library.
        var pcLibrary = false
        var safeOnly = true
        var columns = 3
        var squareTiles = true
        var source = PhotoRef.Source.pc
        var slideSeconds = 4.0
        var autosave = true

        init() {}

        /// Settings kept by an older version lack the newer ones: those start at their default, and the rest stays.
        init(from decoder: Decoder) throws {
            let kept = try decoder.container(keyedBy: CodingKeys.self), n = Settings()
            gateway = try kept.decodeIfPresent(String.self, forKey: .gateway) ?? n.gateway
            vision = try kept.decodeIfPresent(String.self, forKey: .vision) ?? n.vision
            pcLibrary = try kept.decodeIfPresent(Bool.self, forKey: .pcLibrary) ?? n.pcLibrary
            safeOnly = try kept.decodeIfPresent(Bool.self, forKey: .safeOnly) ?? n.safeOnly
            columns = try kept.decodeIfPresent(Int.self, forKey: .columns) ?? n.columns
            squareTiles = try kept.decodeIfPresent(Bool.self, forKey: .squareTiles) ?? n.squareTiles
            source = try kept.decodeIfPresent(PhotoRef.Source.self, forKey: .source) ?? n.source
            slideSeconds = try kept.decodeIfPresent(Double.self, forKey: .slideSeconds) ?? n.slideSeconds
            autosave = try kept.decodeIfPresent(Bool.self, forKey: .autosave) ?? n.autosave
        }
    }

    /// What the editor is asked to open.
    struct EditRequest: Identifiable {
        enum Source { case photo(PhotoRef), project(URL), recovered(URL, project: URL?) }
        let id = UUID()
        var source: Source
    }

    var tab = Section.library
    var editing: EditRequest?
    /// The full screens open over the library, the last on top.
    var hosts: [UUID] = []
    var problem: String?
    var settings: Settings {
        didSet {
            guard settings != oldValue else { return }
            settingsChanged()
            if settings.pcLibrary != oldValue.pcLibrary {
                generation += 1
                // Search is the PC's: its tab goes with the library
                if !settings.pcLibrary && tab == .search { tab = .library }
            }
        }
    }
    /// Where the library's photos come from.
    var source: PhotoRef.Source { settings.pcLibrary ? settings.source : .phone }
    /// Favourites, hidden photos and albums may hold photos of the PC: they are kept, and shown only with its library.
    func shown(_ photos: [PhotoRef]) -> [PhotoRef] { settings.pcLibrary ? photos : photos.filter { $0.source == .phone } }
    var personal: PersonalLibrary { didSet { if personal != oldValue { personalChanged(from: oldValue) } } }
    /// The file of favourites, hidden photos and albums is there but couldn't be read: until it can, nothing is written over it.
    private(set) var libraryLocked = false
    @ObservationIgnored private var loading = false
    /// Edits that were open when the system ended the app.
    var recoverable: EditRequest?
    /// Goes up when lists have to be read again: another address, or the SFW switch.
    private(set) var generation = 0

    let images = ImageStore()
    let phone = PhoneLibrary()

    init() {
        settings = UserDefaults.standard.data(forKey: "settings").flatMap { try? JSONDecoder().decode(Settings.self, from: $0) } ?? Settings()
        personal = PersonalLibrary()
        images.gateway = try? Gateway(address: settings.gateway, safeOnly: settings.safeOnly)
        loadLibrary()
        recoverable = Self.lastRecovery()
    }

    // MARK: Favourites, hidden photos and albums

    /// Reads them again when they couldn't be read before, as after a start while the iPhone was locked.
    func loadLibrary() {
        let was = libraryLocked
        // Lists read meanwhile may show what is hidden
        defer { if was && !libraryLocked { generation += 1 } }
        loading = true
        defer { loading = false }
        let file = Self.folder.appending(path: "library.json")
        guard FileManager.default.fileExists(atPath: file.path) else { return libraryLocked = false }
        guard let data = try? Data(contentsOf: file) else { return libraryLocked = true }
        if let read = try? JSONDecoder().decode(PersonalLibrary.self, from: data) { personal = read } else {
            // Damaged: set aside, never written over
            let aside = Self.folder.appending(path: "library damaged \(UUID().uuidString).json")
            do { try FileManager.default.moveItem(at: file, to: aside) } catch { return libraryLocked = true }
            problem = String(localized: "Your favourites and albums could not be read. The damaged file was set aside and a new list started.")
        }
        libraryLocked = false
    }

    private func personalChanged(from old: PersonalLibrary) {
        guard !loading else { return }
        if libraryLocked {
            // Perhaps it can be read by now; the change is asked for again on top of what is really there
            loading = true; personal = old; loading = false
            loadLibrary()
            return problem = libraryLocked ? String(localized: "Your favourites and albums can't be read yet, so this change was not kept. Unlock the iPhone and try again.") : String(localized: "Your favourites and albums could be read again. Please repeat the last change.")
        }
        save(personal, as: "library.json")
        // A photo that is shown again belongs in lists that were read without it
        if !Set(old.hidden).isSubset(of: personal.hidden) { generation += 1 }
    }

    // MARK: Unfinished edits

    private static var recoveryFolder: URL {
        let url = folder.appending(path: "Recovery")
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    /// A place for one editor's unsaved work: putting an older one off until later must not lose it to the next.
    static func newRecoveryFile() -> URL { recoveryFolder.appending(path: "\(UUID().uuidString).vpdoc") }

    private static func lastRecovery() -> EditRequest? {
        let files = (try? FileManager.default.contentsOfDirectory(at: recoveryFolder, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        func date(_ url: URL) -> Date { (try? url.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .distantPast }
        guard let file = files.max(by: { date($0) < date($1) }) else { return nil }
        let projects = UserDefaults.standard.dictionary(forKey: "recoveryOf") as? [String: String] ?? [:]
        return EditRequest(source: .recovered(file, project: projects[file.lastPathComponent].map { projectFolder.appending(path: $0) }))
    }

    /// Notes which project a recovery file belongs to.
    func keepRecovery(_ file: URL, of project: URL?) {
        var projects = UserDefaults.standard.dictionary(forKey: "recoveryOf") ?? [:]
        projects[file.lastPathComponent] = project?.lastPathComponent
        UserDefaults.standard.set(projects, forKey: "recoveryOf")
    }

    func dropRecovery(_ file: URL) {
        try? FileManager.default.removeItem(at: file)
        keepRecovery(file, of: nil)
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

    /// Readable once the iPhone was unlocked after a restart: full protection would make a file unreadable, and unwritable,
    /// whenever the app runs behind the lock screen.
    nonisolated static let fileOptions: Data.WritingOptions = [.atomic, .completeFileProtectionUntilFirstUserAuthentication]

    private static var folder: URL {
        let url = URL.applicationSupportDirectory.appending(path: "VaultPhotos")
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    private func save<T: Encodable>(_ value: T, as name: String) {
        do { try JSONEncoder().encode(value).write(to: Self.folder.appending(path: name), options: Self.fileOptions) }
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

/// What a file lost on the way in, in the reader's language.
func words(for note: FileNote) -> String {
    Bundle.main.localizedString(forKey: note.text, value: note.text, table: nil).replacingOccurrences(of: "%@", with: note.name ?? "")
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
