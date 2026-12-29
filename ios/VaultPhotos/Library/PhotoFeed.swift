import SwiftUI

/// A list of photos that reads its next page when the end comes near.
@MainActor @Observable
final class PhotoFeed {
    struct Page { var photos: [PhotoRef]; var next: String?; var hidden = 0 }
    enum State: Equatable { case idle, loading, done, failed(String) }

    private(set) var photos: [PhotoRef] = []
    private(set) var state = State.idle
    /// Photos the SFW switch kept out.
    private(set) var hiddenCount = 0
    private var next: String?
    private var seen = Set<PhotoRef>()
    private var load: (String?) async throws -> Page
    private var run = 0
    /// Belongs to the list, not to the tile that asked for it: scrolling that tile away must not stop the page.
    private var paging: Task<Void, Never>?
    private var opened: AnyHashable?

    init(_ load: @escaping (String?) async throws -> Page) { self.load = load }

    /// Shows the list called `key`. The one that is there already stays as it is, with its place, when a screen comes back.
    func open(_ key: some Hashable, _ load: @escaping (String?) async throws -> Page) async {
        let key = AnyHashable(key)
        guard opened != key else {
            if photos.isEmpty { await more() }
            return
        }
        opened = key
        await restart(load)
    }

    func restart(_ load: ((String?) async throws -> Page)? = nil) async {
        if let load { self.load = load }
        run += 1
        paging?.cancel(); paging = nil
        photos = []; seen = []; next = nil; hiddenCount = 0; state = .idle
        await more()
    }

    func more() async {
        if paging == nil {
            guard state != .done else { return }
            state = .loading
            let mine = run
            paging = Task {
                await read(mine)
                if mine == run { paging = nil }
            }
        }
        await paging?.value
    }

    private func read(_ mine: Int) async {
        do {
            // A page whose photos were all hidden isn't the end
            repeat {
                let page = try await load(next)
                guard mine == run else { return }
                let fresh = page.photos.filter { seen.insert($0).inserted }
                photos += fresh
                hiddenCount += page.hidden
                next = page.next
                if !fresh.isEmpty { break }
            } while next != nil
            state = next == nil ? .done : .idle
        } catch is CancellationError {
            if mine == run { state = .idle }
        } catch {
            if mine == run { state = .failed(words(for: error)) }
        }
    }

    func remove(_ gone: [PhotoRef]) { let gone = Set(gone); photos.removeAll { gone.contains($0) } }

    func near(_ photo: PhotoRef) async {
        if let i = photos.lastIndex(of: photo), i >= photos.count - 60 { await more() }
    }
}

extension AppModel {
    /// The library in the order it was taken, from whichever side is chosen.
    func libraryFeed(_ source: PhotoRef.Source, _ filter: LibraryFilter) -> (String?) async throws -> PhotoFeed.Page {
        { [self] cursor in
            if source == .phone { return PhotoFeed.Page(photos: phone.photos(from: filter.from, to: filter.to).filter { !personal.isHidden($0) }) }
            let page = try await gateway().library(filter, before: cursor)
            return PhotoFeed.Page(photos: page.items.map(PhotoRef.init).filter { !personal.isHidden($0) }, next: page.next)
        }
    }

    /// Another value when the photos on the phone changed. The PC's list is read again by pulling it down.
    func libraryStamp(_ source: PhotoRef.Source) -> AnyHashable { source == .phone ? phone.stamp : "" }

    func searchFeed(_ text: String) -> (String?) async throws -> PhotoFeed.Page {
        { [self] _ in PhotoFeed.Page(photos: try await gateway().search(text).map(PhotoRef.init).filter { !personal.isHidden($0) }) }
    }

    func similarFeed(_ photo: PhotoRef) -> (String?) async throws -> PhotoFeed.Page {
        { [self] _ in PhotoFeed.Page(photos: try await gateway().similar(to: photo.vwId ?? "").map(PhotoRef.init).filter { !personal.isHidden($0) }) }
    }

    func personFeed(_ gallery: Gallery, _ person: Person) -> (String?) async throws -> PhotoFeed.Page {
        { [self] cursor in
            let gateway = try gateway(), page = try await gateway.personPhotos(gallery, person.id, before: cursor), safe = await gateway.onlySafe(page.items)
            return PhotoFeed.Page(photos: safe.map(PhotoRef.init), next: page.next, hidden: page.items.count - safe.count)
        }
    }

    /// Photos kept by path. In SFW the PC's are looked up again: one may have been kept while the switch was off.
    func keptFeed(_ photos: [PhotoRef]) -> (String?) async throws -> PhotoFeed.Page {
        { [self] cursor in
            let start = cursor.flatMap(Int.init) ?? 0, end = min(photos.count, start + 200), part = Array(photos[min(start, end)..<end])
            let next = end < photos.count ? String(end) : nil
            guard settings.safeOnly, part.contains(where: { $0.source == .pc }) else { return PhotoFeed.Page(photos: part, next: next) }
            let remote = part.filter { $0.source == .pc }.map { RemotePhoto(path: $0.key, vwId: $0.vwId) }
            let safe = Set(try await gateway().onlySafe(remote).map { PhotoRef(source: .pc, key: $0.path) })
            let shown = part.filter { $0.source == .phone || safe.contains($0) }
            return PhotoFeed.Page(photos: shown, next: next, hidden: part.count - shown.count)
        }
    }
}
