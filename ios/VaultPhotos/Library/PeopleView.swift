import SwiftUI

struct PeopleView: View {
    @Environment(AppModel.self) private var app
    @State private var gallery = Gallery.celebrities
    @State private var people: [Person] = []
    @State private var search = ""
    @State private var state = PhotoFeed.State.idle

    private struct Key: Hashable { var gallery: Gallery; var search: String; var generation: Int }

    var body: some View {
        ScrollView {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 100), spacing: 14)], spacing: 18) {
                ForEach(people) { person in
                    NavigationLink { PersonScreen(gallery: gallery, person: person) } label: { face(person) }
                        .buttonStyle(.plain)
                        .task { if person == people.last { await more() } }
                }
            }
            .padding(16)
            if case .failed(let message) = state { ContentUnavailableView("Can't load people", systemImage: "wifi.exclamationmark", description: Text(verbatim: message)) }
            if state == .loading { ProgressView().padding() }
            if state == .done && people.isEmpty { ContentUnavailableView.search(text: search) }
        }
        .navigationTitle("People")
        .toolbarTitleDisplayMode(.inline)
        .searchable(text: $search, prompt: "Name")
        .toolbar {
            if !app.settings.safeOnly {
                ToolbarItem(placement: .topBarTrailing) {
                    Picker("Gallery", selection: $gallery) { ForEach(Gallery.allCases) { Text(LocalizedStringKey($0.title)).tag($0) } }
                }
            }
        }
        .task(id: Key(gallery: gallery, search: search, generation: app.generation)) {
            if app.settings.safeOnly && gallery.adult { return gallery = .celebrities }
            try? await Task.sleep(for: .milliseconds(search.isEmpty ? 0 : 300))
            guard !Task.isCancelled else { return }
            people = []; state = .idle
            await more()
        }
    }

    private func face(_ person: Person) -> some View {
        VStack(spacing: 6) {
            Color.clear.aspectRatio(1, contentMode: .fit)
                .overlay { if let cover = person.cover { Thumbnail(photo: PhotoRef(source: .pc, key: cover), width: 240) } else { Image(systemName: "person.fill").font(.largeTitle).foregroundStyle(.secondary) } }
                .clipShape(Circle())
            Text(verbatim: person.title).font(.footnote.weight(.medium)).lineLimit(1)
            if let count = person.sampleCount { Text(count, format: .number).font(.caption2).foregroundStyle(.secondary) }
        }
    }

    private func more() async {
        guard state == .idle else { return }
        state = .loading
        do {
            let had = Set(people.map(\.id)), page = try await app.gateway().people(gallery, search: search, offset: people.count)
            people += page.filter { !had.contains($0.id) }
            state = page.count < 120 ? .done : .idle
        } catch is CancellationError { state = .idle } catch { state = .failed(words(for: error)) }
    }
}

struct PersonScreen: View {
    @Environment(AppModel.self) private var app
    let gallery: Gallery
    let person: Person
    @State private var feed = PhotoFeed { _ in PhotoFeed.Page(photos: []) }
    @State private var renaming = false
    @State private var name = ""
    @State private var sent = false

    var body: some View {
        PhotoGrid(feed: feed, context: .person(gallery, person.id))
            .navigationTitle(Text(verbatim: person.title))
            .toolbarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Rename", systemImage: "pencil") { name = person.title; renaming = true } } }
            .task(id: app.generation) { await feed.restart(app.personFeed(gallery, person)) }
            .alert("Rename person", isPresented: $renaming) {
                TextField("Name", text: $name)
                Button("Cancel", role: .cancel) {}
                Button("Send") { rename() }
            } message: { Text("The PC reviews the request before the name changes.") }
            .alert("Request sent", isPresented: $sent) { Button("OK") {} }
    }

    private func rename() {
        let clean = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty, clean != person.title else { return }
        Task { do { try await app.gateway().request(gallery, person.id, ["op": "rename", "name": clean]); sent = true } catch { app.problem = words(for: error) } }
    }
}
