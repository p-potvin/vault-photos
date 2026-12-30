import SwiftUI

struct LibraryView: View {
    enum Zoom: String, CaseIterable, Identifiable { case years = "Years", months = "Months", days = "Days", all = "All"; var id: String { rawValue } }

    @Environment(AppModel.self) private var app
    @State private var zoom = Zoom.all
    @State private var filter = LibraryFilter()
    @State private var feed = PhotoFeed { _ in PhotoFeed.Page(photos: []) }
    @State private var periods: [Timeline.Period] = []
    @State private var periodProblem: String?
    @State private var showFilter = false
    @State private var showSettings = false
    @State private var choosing = false

    private struct Key: Hashable { var generation: Int; var source: PhotoRef.Source; var filter: LibraryFilter; var allowed: Bool }
    private var key: Key { Key(generation: app.generation, source: app.source, filter: filter, allowed: app.phone.allowed) }

    var body: some View {
        @Bindable var app = app
        NavigationStack {
            Group {
                if app.source == .phone && !app.phone.allowed { permission }
                else if zoom == .years || zoom == .months { periodList }
                else { PhotoGrid(feed: feed, byDay: zoom == .days, onChoosing: { choosing = $0 }) { chips } }
            }
            .navigationTitle("Library")
            .toolbarTitleDisplayMode(.inlineLarge)
            .toolbar {
                if app.settings.pcLibrary { ToolbarItem(placement: .topBarLeading) {
                    Button { app.settings.safeOnly.toggle() } label: { Label(app.settings.safeOnly ? "SFW" : "NSFW", systemImage: app.settings.safeOnly ? "checkmark.shield" : "exclamationmark.shield").labelStyle(.titleAndIcon) }
                        .tint(app.settings.safeOnly ? nil : .red)
                        .accessibilityHint("Shows or hides photos marked unsafe")
                } }
                ToolbarItem(placement: .topBarTrailing) {
                    Menu("Options", systemImage: "line.3.horizontal.decrease") {
                        if app.settings.pcLibrary {
                            Picker("Photos from", selection: $app.settings.source) {
                                Label("PC library", systemImage: "desktopcomputer").tag(PhotoRef.Source.pc)
                                Label("This iPhone", systemImage: "iphone").tag(PhotoRef.Source.phone)
                            }
                            Button("Filters", systemImage: "camera.filters") { showFilter = true }.disabled(app.source == .phone)
                        }
                        Toggle("Square tiles", systemImage: "square.grid.3x3", isOn: $app.settings.squareTiles)
                        Button("Settings", systemImage: "gear") { showSettings = true }
                    }
                }
            }
            // While photos are being chosen, that bar has the bottom to itself
            .safeAreaInset(edge: .bottom) { if !choosing { zoomPicker } }
        }
        .sheet(isPresented: $showFilter) { FilterSheet(filter: $filter) }
        .sheet(isPresented: $showSettings) { SettingsView() }
        .task(id: key) { await feed.open([AnyHashable(key), app.libraryStamp(app.source)], app.libraryFeed(app.source, filter)) }
        .task(id: "\(key.hashValue) \(zoom.rawValue)") { await loadPeriods() }
    }

    private var zoomPicker: some View {
        // The system's own control: every part of it takes a tap, and any of the four can be reached from any other
        Picker("View", selection: $zoom) { ForEach(Zoom.allCases) { Text(LocalizedStringKey($0.rawValue)).tag($0) } }
            .pickerStyle(.segmented)
            .controlSize(.large)
            .padding(4)
            .glassEffect(.regular, in: .capsule)
            .padding(.horizontal, 24).padding(.bottom, 6)
    }

    @ViewBuilder private var chips: some View {
        if !filter.isEmpty {
            ScrollView(.horizontal) {
                HStack {
                    if let v = filter.model ?? filter.make { chip(v, "camera") { filter.make = nil; filter.model = nil } }
                    if let v = filter.lens { chip(v, "camera.aperture") { filter.lens = nil } }
                    if filter.from != nil || filter.to != nil { chip([filter.from, filter.to].compactMap { $0 }.joined(separator: " – "), "calendar") { filter.from = nil; filter.to = nil } }
                    if let v = filter.placeName { chip(v, "mappin") { filter.place = nil; filter.country = nil; filter.placeName = nil } }
                    if let gps = filter.gps { chip(gps ? String(localized: "With location") : String(localized: "Without location"), "location") { filter.gps = nil } }
                }
                .padding(.horizontal, 12)
            }
            .sidewaysOnly()
        }
    }

    private func chip(_ text: String, _ icon: String, _ clear: @escaping () -> Void) -> some View {
        Button(action: clear) { HStack { Image(systemName: icon); Text(verbatim: text).lineLimit(1); Image(systemName: "xmark") }.font(.footnote) }
            .buttonStyle(.glass)
            .accessibilityHint("Removes this filter")
    }

    private var permission: some View {
        ContentUnavailableView {
            Label("Photos on this iPhone", systemImage: "iphone")
        } description: { Text("Allow access to see and edit the photos on this iPhone here.") } actions: {
            if app.phone.status == .notDetermined { Button("Allow access") { Task { await app.phone.ask() } }.buttonStyle(.glassProminent) }
            else { Link("Open Settings", destination: URL(string: UIApplication.openSettingsURLString)!).buttonStyle(.glassProminent) }
        }
    }

    // MARK: Years and months

    private var periodList: some View {
        ScrollView {
            if let periodProblem {
                ContentUnavailableView("Can't load photos", systemImage: "wifi.exclamationmark", description: Text(verbatim: periodProblem))
            }
            LazyVStack(spacing: 14) {
                ForEach(periods) { period in
                    NavigationLink { PeriodScreen(period: period.id, source: app.source, filter: filter) } label: { PeriodCard(period: period, source: app.source, tall: zoom == .years) }
                        .buttonStyle(.plain)
                }
            }
            .padding(14)
        }
        .refreshable { await loadPeriods() }
    }

    private func loadPeriods() async {
        guard zoom == .years || zoom == .months else { return }
        let length = zoom == .years ? 4 : 7
        do {
            if app.source == .phone {
                var grouped: [String: [PhotoRef]] = [:]
                for photo in app.phone.photos() where !app.personal.isHidden(photo) { grouped[String((photo.taken.map(PhotoDate.day) ?? "").prefix(length)), default: []].append(photo) }
                periods = grouped.map { Timeline.Period(period: $0.key, count: $0.value.count, cover: [$0.value[0].key]) }.sorted { $0.id > $1.id }
            } else {
                periods = try await app.gateway().timeline(by: zoom == .years ? "year" : "month", filter).filter { $0.period != nil }
            }
            periodProblem = nil
        } catch is CancellationError {} catch { periods = []; periodProblem = words(for: error) }
    }
}

private struct PeriodCard: View {
    let period: Timeline.Period
    let source: PhotoRef.Source
    let tall: Bool

    var body: some View {
        Color.clear
            .frame(height: tall ? 220 : 180)
            .overlay { if let cover = period.cover.first { Thumbnail(photo: PhotoRef(source: source, key: cover), width: 960) } }
            .overlay { LinearGradient(colors: [.black.opacity(0.45), .clear], startPoint: .top, endPoint: .center) }
            .overlay(alignment: .topLeading) {
                VStack(alignment: .leading) {
                    Text(verbatim: PhotoText.period(period.id)).font(.title.bold())
                    Text("\(period.count) photos").font(.subheadline)
                }
                .foregroundStyle(.white).padding(16)
            }
            .clipShape(.rect(cornerRadius: 22))
            .contentShape(.rect(cornerRadius: 22))
    }
}

/// One year, month or place, day by day.
struct PeriodScreen: View {
    @Environment(AppModel.self) private var app
    let period: String
    let source: PhotoRef.Source
    let filter: LibraryFilter
    @State private var feed = PhotoFeed { _ in PhotoFeed.Page(photos: []) }

    var body: some View {
        PhotoGrid(feed: feed, byDay: true)
            .navigationTitle(Text(verbatim: PhotoText.period(period)))
            .toolbarTitleDisplayMode(.inline)
            .task(id: app.generation) {
                var part = filter
                if let range = PhotoDate.range(of: period) { part.from = max(range.from, filter.from ?? ""); part.to = min(range.to, filter.to ?? "9999") }
                await feed.open([AnyHashable(app.generation), AnyHashable(part), app.libraryStamp(source)], app.libraryFeed(source, part))
            }
    }
}

struct FilterSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @Binding var filter: LibraryFilter
    @State private var facets: Facets?
    @State private var problem: String?
    @State private var from = Date.now
    @State private var to = Date.now
    @State private var dated = false

    var body: some View {
        NavigationStack {
            Form {
                Section("Date") {
                    Toggle("Only between two dates", isOn: $dated.animation())
                    if dated {
                        DatePicker("From", selection: $from, displayedComponents: .date)
                        DatePicker("To", selection: $to, in: from..., displayedComponents: .date)
                    }
                }
                Section("Location") {
                    Picker("Location", selection: $filter.gps) {
                        Text("Any").tag(Bool?.none); Text("With location").tag(Bool?.some(true)); Text("Without location").tag(Bool?.some(false))
                    }
                }
                if let problem { Text(verbatim: problem).foregroundStyle(.secondary) }
                if let facets {
                    Section("Camera") {
                        ForEach(facets.cameras.filter { $0.model != nil }, id: \.self) { item in
                            row(item.model ?? "", item.count, filter.model == item.model) { filter.make = filter.model == item.model ? nil : item.make; filter.model = filter.model == item.model ? nil : item.model }
                        }
                    }
                    Section("Lens") {
                        ForEach(facets.lenses.filter { $0.lens != nil }, id: \.self) { item in
                            row(item.lens ?? "", item.count, filter.lens == item.lens) { filter.lens = filter.lens == item.lens ? nil : item.lens }
                        }
                    }
                }
            }
            .navigationTitle("Filters")
            .toolbarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Clear") { filter = LibraryFilter(); dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Done", systemImage: "checkmark") { apply() } }
            }
        }
        .task {
            if let start = PhotoDate.parse(filter.from), let end = PhotoDate.parse(filter.to) { dated = true; from = local(start); to = local(end) }
            do { facets = try await app.gateway().facets() } catch { problem = words(for: error) }
        }
        .presentationDetents([.medium, .large])
    }

    // The pickers work in the phone's zone, the library's dates have none
    private func local(_ date: Date) -> Date { date.addingTimeInterval(-TimeInterval(TimeZone.current.secondsFromGMT(for: date))) }
    private func plain(_ date: Date) -> String { PhotoDate.day(date.addingTimeInterval(TimeInterval(TimeZone.current.secondsFromGMT(for: date)))) }

    private func apply() {
        filter.from = dated ? plain(from) : nil
        filter.to = dated ? plain(to) : nil
        dismiss()
    }

    private func row(_ name: String, _ count: Int, _ on: Bool, _ tap: @escaping () -> Void) -> some View {
        Button(action: tap) {
            HStack { Text(verbatim: name).foregroundStyle(.primary); Spacer(); Text(count, format: .number).foregroundStyle(.secondary); if on { Image(systemName: "checkmark") } }
        }
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}
