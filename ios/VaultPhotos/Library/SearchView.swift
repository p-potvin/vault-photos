import SwiftUI

struct SearchView: View {
    @Environment(AppModel.self) private var app
    @State private var text = ""
    @State private var asked = ""
    @State private var feed = PhotoFeed { _ in PhotoFeed.Page(photos: []) }
    @State private var people: [Person] = []

    var body: some View {
        NavigationStack {
            Group {
                if asked.isEmpty {
                    ContentUnavailableView("Search your photos", systemImage: "sparkle.magnifyingglass", description: Text("Describe what a photo shows, such as “dog on a beach” or “birthday cake”."))
                } else {
                    PhotoGrid(feed: feed, emptyTitle: "Nothing matches") { found }
                }
            }
            .navigationTitle("Search")
            .toolbarTitleDisplayMode(.inlineLarge)
        }
        .searchable(text: $text, prompt: "What does the photo show?")
        .onSubmit(of: .search) { asked = text.trimmingCharacters(in: .whitespacesAndNewlines) }
        .onChange(of: text) { if text.isEmpty { asked = "" } }
        .task(id: "\(asked) \(app.generation)") {
            people = []
            guard !asked.isEmpty else { return }
            async let names = try? app.gateway().people(.celebrities, search: asked, limit: 12)
            await feed.restart(app.searchFeed(asked))
            people = await names ?? []
        }
    }

    @ViewBuilder private var found: some View {
        if !people.isEmpty {
            ScrollView(.horizontal) {
                HStack(spacing: 14) {
                    ForEach(people) { person in
                        NavigationLink { PersonScreen(gallery: .celebrities, person: person) } label: {
                            VStack {
                                Group { if let cover = person.cover { Thumbnail(photo: PhotoRef(source: .pc, key: cover), width: 160) } else { Image(systemName: "person.fill") } }
                                    .frame(width: 64, height: 64).clipShape(Circle())
                                Text(verbatim: person.title).font(.caption).lineLimit(1).frame(width: 76)
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 14)
            }
            .scrollIndicators(.hidden)
        }
    }
}
