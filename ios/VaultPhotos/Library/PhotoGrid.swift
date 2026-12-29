import SwiftUI

enum GridContext: Equatable { case plain, album(String), person(Gallery, Int), hidden }

/// The grid every list of photos uses: tiles by day or all together, choosing several, and opening one.
struct PhotoGrid<Header: View>: View {
    @Environment(AppModel.self) private var app
    let feed: PhotoFeed
    var byDay = false
    var context = GridContext.plain
    var emptyTitle: LocalizedStringKey = "No photos"
    @ViewBuilder var header: () -> Header

    @State private var choosing = false
    @State private var chosen = Set<PhotoRef>()
    @State private var opened: PhotoRef?
    @State private var columnsAtPinch: Int?
    @Namespace private var zoom

    private struct Day: Identifiable { let id: String; let date: Date?; var photos: [PhotoRef] }

    private var days: [Day] {
        guard byDay else { return [Day(id: "all", date: nil, photos: feed.photos)] }
        var out: [Day] = []
        for photo in feed.photos {
            let day = photo.taken.map(PhotoDate.day) ?? ""
            if out.last?.id == day { out[out.count - 1].photos.append(photo) } else { out.append(Day(id: day, date: photo.taken, photos: [photo])) }
        }
        return out
    }

    var body: some View {
        ScrollView {
            header()
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 2), count: app.settings.columns), spacing: 2, pinnedViews: []) {
                ForEach(days) { day in
                    Section {
                        ForEach(day.photos) { photo in tile(photo) }
                    } header: {
                        if byDay {
                            Group {
                                if let date = day.date { Text(date, format: PhotoText.day) } else { Text("No date") }
                            }
                            .font(.headline).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 12).padding(.top, 18).padding(.bottom, 6)
                        }
                    }
                }
            }
            footer
        }
        .scrollEdgeEffectStyle(.soft, for: .all)
        .simultaneousGesture(MagnifyGesture().onChanged { value in
            let start = columnsAtPinch ?? app.settings.columns
            columnsAtPinch = start
            let wanted = min(9, max(1, Int((Double(start) / value.magnification).rounded())))
            if wanted != app.settings.columns { withAnimation(.snappy) { app.settings.columns = wanted } }
        }.onEnded { _ in columnsAtPinch = nil })
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if !feed.photos.isEmpty {
                    Button(choosing ? "Done" : "Select") { withAnimation { choosing.toggle(); chosen = [] } }
                }
            }
        }
        .toolbar(choosing ? .hidden : .automatic, for: .tabBar)
        .safeAreaInset(edge: .bottom) {
            if choosing { SelectionBar(chosen: $chosen, feed: feed, context: context) { withAnimation { choosing = false; chosen = [] } } }
        }
        .fullScreenCover(item: $opened, onDismiss: { app.hosts.removeLast() }) { photo in
            ViewerView(feed: feed, start: photo)
                .navigationTransition(.zoom(sourceID: photo.id, in: zoom))
        }
        .refreshable { await feed.restart() }
    }

    private func tile(_ photo: PhotoRef) -> some View {
        Button {
            if choosing { if !chosen.insert(photo).inserted { chosen.remove(photo) } } else { opened = photo }
        } label: {
            Color.clear
                .aspectRatio(1, contentMode: .fit)
                .overlay { Thumbnail(photo: photo, width: app.settings.columns <= 2 ? 640 : app.settings.columns <= 5 ? 320 : 160, fit: !app.settings.squareTiles) }
                .clipped()
                .overlay(alignment: .bottomLeading) {
                    if app.personal.isFavorite(photo) { badge("heart.fill") }
                }
                .overlay(alignment: .topTrailing) { if photo.isLive { badge("livephoto") } }
                .overlay(alignment: .bottomTrailing) {
                    if choosing {
                        Image(systemName: chosen.contains(photo) ? "checkmark.circle.fill" : "circle")
                            .symbolRenderingMode(.palette).foregroundStyle(.white, chosen.contains(photo) ? Color("AccentColor") : .clear)
                            .font(.title3).shadow(radius: 2).padding(6)
                    }
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .matchedTransitionSource(id: photo.id, in: zoom)
        .accessibilityLabel(PhotoText.label(photo))
        .accessibilityAddTraits(chosen.contains(photo) ? .isSelected : [])
        .contextMenu { PhotoMenu(photos: [photo], context: context, feed: feed) } preview: { Thumbnail(photo: photo, width: 960, fit: true).frame(minWidth: 280, minHeight: 280) }
        .task { await feed.near(photo) }
    }

    private func badge(_ name: String) -> some View {
        Image(systemName: name).font(.caption).foregroundStyle(.white).shadow(color: .black.opacity(0.5), radius: 2).padding(6)
    }

    @ViewBuilder private var footer: some View {
        VStack(spacing: 10) {
            switch feed.state {
            case .loading: ProgressView()
            case .failed(let message):
                ContentUnavailableView {
                    Label("Can't load photos", systemImage: "wifi.exclamationmark")
                } description: { Text(verbatim: message) } actions: {
                    Button("Try again") { Task { await feed.more() } }.buttonStyle(.glassProminent)
                }
            case .done where feed.photos.isEmpty: ContentUnavailableView(emptyTitle, systemImage: "photo")
            case .done: Text("\(feed.photos.count) photos").font(.footnote).foregroundStyle(.secondary)
            case .idle: EmptyView()
            }
            if feed.hiddenCount > 0 {
                Label("\(feed.hiddenCount) hidden by SFW: marked unsafe or not checked yet", systemImage: "eye.slash").font(.footnote).foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(24)
    }
}

extension PhotoGrid where Header == EmptyView {
    init(feed: PhotoFeed, byDay: Bool = false, context: GridContext = .plain, emptyTitle: LocalizedStringKey = "No photos") {
        self.init(feed: feed, byDay: byDay, context: context, emptyTitle: emptyTitle) { EmptyView() }
    }
}

enum PhotoText {
    private static var utc: Date.FormatStyle {
        var style = Date.FormatStyle.dateTime
        style.timeZone = TimeZone(secondsFromGMT: 0)!
        style.calendar = PhotoDate.calendar
        return style
    }
    static var day: Date.FormatStyle { utc.weekday(.wide).day().month(.wide).year() }
    static var month: Date.FormatStyle { utc.month(.wide).year() }
    static var time: Date.FormatStyle { utc.hour().minute() }

    static func label(_ photo: PhotoRef) -> Text {
        if let taken = photo.taken { return Text("Photo, \(taken.formatted(day))") }
        return Text("Photo")
    }

    static func period(_ text: String) -> String {
        guard text.count >= 7, let date = PhotoDate.parse(text.count == 7 ? "\(text)-01" : text) else { return text }
        return date.formatted(text.count == 7 ? month : day)
    }
}

// MARK: - Actions on photos

/// The same actions for one photo or many: in the long press menu, in the viewer, and under a choice.
struct PhotoMenu: View {
    @Environment(AppModel.self) private var app
    let photos: [PhotoRef]
    var context: GridContext
    var feed: PhotoFeed?
    var done: () -> Void = {}

    var body: some View {
        let favorite = photos.allSatisfy(app.personal.isFavorite)
        Button(favorite ? "Remove from Favourites" : "Add to Favourites", systemImage: favorite ? "heart.slash" : "heart") { app.personal.setFavorite(photos, !favorite); done() }
        if photos.count == 1 {
            Button("Edit", systemImage: "slider.horizontal.3") { app.editing = AppModel.EditRequest(source: .photo(photos[0])) }
        }
        Menu("Add to Album", systemImage: "rectangle.stack.badge.plus") {
            ForEach(app.personal.albums) { album in Button { app.personal.add(photos, to: album.id); done() } label: { Text(verbatim: album.name) } }
        }
        .disabled(app.personal.albums.isEmpty)
        switch context {
        case .album(let id): Button("Remove from Album", systemImage: "rectangle.stack.badge.minus") { app.personal.remove(photos, from: id); feed?.remove(photos); done() }
        case .person(let gallery, let person):
            Button("Not this person", systemImage: "person.crop.circle.badge.xmark", role: .destructive) { notThisPerson(gallery, person) }
                .disabled(photos.contains { $0.cropId == nil })
        case .hidden, .plain: EmptyView()
        }
        Button(context == .hidden ? "Unhide" : "Hide", systemImage: context == .hidden ? "eye" : "eye.slash") {
            app.personal.setHidden(photos, context != .hidden)
            feed?.remove(photos); done()
        }
        if photos.allSatisfy({ $0.source == .phone }) {
            Button("Delete from iPhone", systemImage: "trash", role: .destructive) {
                Task {
                    do { try await app.phone.delete(photos.map(\.key)); feed?.remove(photos); done() }
                    catch { if (error as NSError).code != 3072 { app.problem = words(for: error) } }   // 3072: the person said no
                }
            }
        }
    }

    private func notThisPerson(_ gallery: Gallery, _ person: Int) {
        Task {
            do {
                for photo in photos { if let crop = photo.cropId { try await app.gateway().request(gallery, person, ["op": "remove_crop", "crop_id": crop]) } }
                feed?.remove(photos); done()
            } catch { app.problem = words(for: error) }
        }
    }
}

struct SelectionBar: View {
    @Environment(AppModel.self) private var app
    @Binding var chosen: Set<PhotoRef>
    let feed: PhotoFeed
    let context: GridContext
    let finish: () -> Void
    @State private var sharing: SharedFiles?
    @State private var preparing = false

    var body: some View {
        GlassEffectContainer {
            HStack {
                Button { share() } label: { if preparing { ProgressView() } else { Image(systemName: "square.and.arrow.up") } }
                    .accessibilityLabel("Share").disabled(chosen.isEmpty || preparing)
                Spacer()
                Text(chosen.isEmpty ? "Select photos" : "\(chosen.count) selected").font(.subheadline.weight(.semibold))
                Spacer()
                Menu { PhotoMenu(photos: feed.photos.filter(chosen.contains), context: context, feed: feed, done: finish) } label: { Image(systemName: "ellipsis") }
                    .accessibilityLabel("More").disabled(chosen.isEmpty)
            }
            .font(.title3)
            .padding(.horizontal, 20).frame(height: 54)
            .glassEffect(.regular.interactive(), in: .capsule)
        }
        .padding(.horizontal, 20).padding(.bottom, 4)
        .sheet(item: $sharing) { ShareSheet(files: $0) }
    }

    private func share() {
        preparing = true
        Task {
            defer { preparing = false }
            do { sharing = try await SharedFiles(photos: feed.photos.filter(chosen.contains), images: app.images) } catch { app.problem = words(for: error) }
        }
    }
}

/// Originals copied to temporary files for the share sheet, and removed after it.
struct SharedFiles: Identifiable {
    let id = UUID()
    let urls: [URL]

    static func folder() throws -> URL {
        let url = URL.temporaryDirectory.appending(path: "Share-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    init(urls: [URL]) { self.urls = urls }

    @MainActor init(photos: [PhotoRef], images: ImageStore) async throws {
        let folder = try Self.folder()
        var out: [URL] = []
        for (n, photo) in photos.enumerated() {
            let data = try await images.original(photo), name = photo.name.isEmpty ? "Photo \(n + 1).\(data.starts(with: [0xff, 0xd8]) ? "jpg" : "heic")" : photo.name
            var url = folder.appending(path: name)
            if out.contains(url) { url = folder.appending(path: "\(n + 1) \(name)") }
            try data.write(to: url)
            out.append(url)
        }
        urls = out
    }

    func remove() { if let folder = urls.first?.deletingLastPathComponent() { try? FileManager.default.removeItem(at: folder) } }
}

struct ShareSheet: UIViewControllerRepresentable {
    let files: SharedFiles
    func makeUIViewController(context: Context) -> UIActivityViewController {
        let sheet = UIActivityViewController(activityItems: files.urls, applicationActivities: nil)
        sheet.completionWithItemsHandler = { _, _, _, _ in files.remove() }
        return sheet
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
