import SwiftUI
import UniformTypeIdentifiers

struct CollectionsView: View {
    @Environment(AppModel.self) private var app
    @State private var projects: [URL] = []
    @State private var naming = false
    @State private var name = ""
    @State private var importing = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 26) {
                    LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 12) {
                        link("Favourites", "heart.fill", .pink, app.shown(app.personal.favorites).count) { KeptScreen(title: "Favourites", photos: app.shown(app.personal.favorites)) }
                        if app.settings.pcLibrary {
                            link("People", "person.2.fill", .orange, nil) { PeopleView() }
                            link("Places", "map.fill", .green, nil) { PlacesView() }
                        }
                        link("Hidden", "eye.slash.fill", .gray, app.shown(app.personal.hidden).count) { KeptScreen(title: "Hidden", photos: app.shown(app.personal.hidden), context: .hidden) }
                    }
                    header("Albums") { Button("New album", systemImage: "plus") { name = ""; naming = true }.labelStyle(.iconOnly).buttonStyle(.glass) }
                    if app.personal.albums.isEmpty { Text("Albums you make on this iPhone appear here.").font(.subheadline).foregroundStyle(.secondary) }
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 14)], spacing: 18) {
                        ForEach(app.personal.albums) { album in
                            NavigationLink { AlbumScreen(id: album.id) } label: { cover(album) }.buttonStyle(.plain)
                        }
                    }
                    header("Projects") { Button("Open a file", systemImage: "folder") { importing = true }.labelStyle(.iconOnly).buttonStyle(.glass) }
                    if projects.isEmpty { Text("Edits saved with their layers appear here. Vault Photos projects and Photoshop files can be opened too.").font(.subheadline).foregroundStyle(.secondary) }
                    ForEach(projects, id: \.self) { url in projectRow(url) }
                }
                .padding(16)
            }
            .navigationTitle("Collections")
            .toolbarTitleDisplayMode(.inlineLarge)
        }
        .onAppear { projects = app.projects() }
        .onChange(of: app.editing == nil) { projects = app.projects() }
        .alert("New album", isPresented: $naming) {
            TextField("Name", text: $name)
            Button("Cancel", role: .cancel) {}
            Button("Create") { if !app.personal.addAlbum(name) { app.problem = String(localized: "Give the album a name that isn't used yet") } }
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [UTType(importedAs: "ca.vaultwares.vpdoc"), UTType("com.adobe.photoshop-image") ?? .image]) { result in
            switch result {
            case .success(let url): app.open(url)
            case .failure(let error): app.problem = words(for: error)
            }
        }
    }

    private func header(_ title: LocalizedStringKey, @ViewBuilder _ button: () -> some View) -> some View {
        HStack { Text(title).font(.title2.bold()); Spacer(); button() }
    }

    private func link(_ title: LocalizedStringKey, _ icon: String, _ color: Color, _ count: Int?, @ViewBuilder _ screen: @escaping () -> some View) -> some View {
        NavigationLink { screen() } label: {
            VStack(alignment: .leading, spacing: 10) {
                HStack { Image(systemName: icon).font(.title2).foregroundStyle(color); Spacer(); if let count { Text(count, format: .number).foregroundStyle(.secondary) } }
                Text(title).font(.headline)
            }
            .padding(16)
            .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 22))
        }
        .buttonStyle(.plain)
    }

    private func cover(_ album: Album) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Color.clear.aspectRatio(1, contentMode: .fit)
                .overlay {
                    // In SFW a kept photo from the PC is checked first, on the album's own page: the cover doesn't show it unchecked
                    if let first = app.shown(album.photos).first(where: { $0.source == .phone || !app.settings.safeOnly }) { Thumbnail(photo: first) }
                    else { Rectangle().fill(.quaternary); Image(systemName: "photo.stack").font(.largeTitle).foregroundStyle(.secondary) }
                }
                .clipShape(.rect(cornerRadius: 18))
            Text(verbatim: album.name).font(.subheadline.weight(.semibold)).lineLimit(1)
            Text(app.shown(album.photos).count, format: .number).font(.footnote).foregroundStyle(.secondary)
        }
    }

    private func projectRow(_ url: URL) -> some View {
        Button { app.editing = AppModel.EditRequest(source: .project(url)) } label: {
            HStack(spacing: 14) {
                Image(systemName: "square.3.layers.3d").font(.title2).frame(width: 44, height: 44).background(.quaternary, in: .rect(cornerRadius: 12))
                VStack(alignment: .leading) {
                    Text(verbatim: url.deletingPathExtension().lastPathComponent).lineLimit(1)
                    Text(verbatim: url.pathExtension.uppercased()).font(.footnote).foregroundStyle(.secondary)
                }
                Spacer()
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .contextMenu {
            ShareLink(item: url)
            Button("Delete project", systemImage: "trash", role: .destructive) {
                do { try FileManager.default.removeItem(at: url) } catch { app.problem = words(for: error) }
                projects = app.projects()
            }
        }
    }
}

struct KeptScreen: View {
    @Environment(AppModel.self) private var app
    let title: LocalizedStringKey
    let photos: [PhotoRef]
    var context = GridContext.plain
    @State private var feed = PhotoFeed { _ in PhotoFeed.Page(photos: []) }

    var body: some View {
        PhotoGrid(feed: feed, context: context)
            .navigationTitle(title)
            .toolbarTitleDisplayMode(.inline)
            .task(id: app.generation) { await feed.open([AnyHashable(app.generation), AnyHashable(photos)], app.keptFeed(photos)) }
    }
}

struct AlbumScreen: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let id: String
    @State private var feed = PhotoFeed { _ in PhotoFeed.Page(photos: []) }
    @State private var renaming = false
    @State private var deleting = false
    @State private var name = ""

    private var album: Album? { app.personal.albums.first { $0.id == id } }

    var body: some View {
        PhotoGrid(feed: feed, context: .album(id), emptyTitle: "This album is empty")
            .navigationTitle(Text(verbatim: album?.name ?? ""))
            .toolbarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu("Album", systemImage: "ellipsis") {
                        Button("Rename", systemImage: "pencil") { name = album?.name ?? ""; renaming = true }
                        Button("Delete album", systemImage: "trash", role: .destructive) { deleting = true }
                    }
                }
            }
            .task(id: app.generation) {
                let photos = app.shown(album?.photos ?? [])
                await feed.open([AnyHashable(app.generation), AnyHashable(photos)], app.keptFeed(photos))
            }
            .alert("Rename album", isPresented: $renaming) {
                TextField("Name", text: $name)
                Button("Cancel", role: .cancel) {}
                Button("Rename") {
                    let clean = name.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !clean.isEmpty, let i = app.personal.albums.firstIndex(where: { $0.id == id }) { app.personal.albums[i].name = clean }
                }
            }
            .confirmationDialog("Delete this album? Its photos stay where they are.", isPresented: $deleting, titleVisibility: .visible) {
                Button("Delete album", role: .destructive) { app.personal.albums.removeAll { $0.id == id }; dismiss() }
            }
    }
}
