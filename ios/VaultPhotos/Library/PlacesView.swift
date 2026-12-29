import SwiftUI

/// The offline map: outlines from the app itself, so no place is ever sent to a map service.
struct PlacesView: View {
    @Environment(AppModel.self) private var app
    @State private var places: Places?
    @State private var problem: String?
    /// The generation `places` was read for.
    @State private var read: Int?
    @State private var search = ""
    @State private var opened: Places.Place?

    private static let world: Path = {
        guard let url = Bundle.main.url(forResource: "world-110m", withExtension: "js"), let text = try? String(contentsOf: url, encoding: .utf8), let map = try? WorldMap(script: text) else { return Path() }
        return Path { path in
            for line in map.outlines { path.addLines(line.map { CGPoint(x: $0.x, y: $0.y) }); path.closeSubpath() }
        }
    }()

    private var shown: [Places.Place] {
        let all = places?.places ?? []
        guard !search.isEmpty else { return all }
        return all.filter { [$0.place, $0.region, $0.country].compactMap { $0 }.contains { $0.localizedCaseInsensitiveContains(search) } }
    }

    var body: some View {
        List {
            Section {
                WorldCanvas(world: Self.world, places: shown) { opened = $0 }
                    .frame(height: 260).listRowInsets(EdgeInsets())
            }
            if let problem { Text(verbatim: problem).foregroundStyle(.secondary) }
            if places == nil && problem == nil { ProgressView().frame(maxWidth: .infinity) }
            ForEach(shown) { place in
                NavigationLink { screen(place) } label: {
                    HStack {
                        if let cover = place.cover { Thumbnail(photo: PhotoRef(source: .pc, key: cover), width: 160).frame(width: 52, height: 52).clipShape(.rect(cornerRadius: 10)) }
                        VStack(alignment: .leading) {
                            Text(verbatim: place.place)
                            Text(verbatim: [place.region, place.country].compactMap { $0 }.joined(separator: ", ")).font(.footnote).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Text(place.count, format: .number).foregroundStyle(.secondary)
                    }
                }
            }
        }
        .navigationTitle("Places")
        .toolbarTitleDisplayMode(.inline)
        .searchable(text: $search, prompt: "Place or country")
        .navigationDestination(item: $opened) { screen($0) }
        .task(id: app.generation) {
            let mine = app.generation
            guard read != mine else { return }
            do { places = try await app.gateway().places(); problem = nil; read = mine } catch is CancellationError {} catch { places = nil; problem = words(for: error) }
        }
    }

    private func screen(_ place: Places.Place) -> some View {
        PeriodScreen(period: place.place, source: .pc, filter: LibraryFilter(place: place.placeId, placeName: place.place))
    }
}

private struct WorldCanvas: View {
    let world: Path
    let places: [Places.Place]
    let open: (Places.Place) -> Void
    @State private var zoom = 1.0
    @State private var center = CGPoint(x: 0.5, y: 0.42)
    @State private var zoomStart: Double?
    @State private var centerStart: CGPoint?

    private struct Pin { var at: CGPoint; var places: [Places.Place]; var count: Int }

    private func scale(_ size: CGSize) -> Double { max(size.width / WorldMap.width, size.height / WorldMap.height) * zoom }

    private func spot(_ p: Point, _ size: CGSize) -> CGPoint {
        let k = scale(size)
        return CGPoint(x: (p.x - center.x * WorldMap.width) * k + size.width / 2, y: (p.y - center.y * WorldMap.height) * k + size.height / 2)
    }

    /// Places closer than a fingertip share a pin.
    private func pins(_ size: CGSize) -> [Pin] {
        var out: [Pin] = []
        for place in places.sorted(by: { $0.count > $1.count }) {
            let at = spot(WorldMap.position(lat: place.lat, lon: place.lon), size)
            guard at.x > -20, at.y > -20, at.x < size.width + 20, at.y < size.height + 20 else { continue }
            if let i = out.firstIndex(where: { hypot($0.at.x - at.x, $0.at.y - at.y) < 34 }) { out[i].places.append(place); out[i].count += place.count } else { out.append(Pin(at: at, places: [place], count: place.count)) }
        }
        return out
    }

    var body: some View {
        GeometryReader { geometry in
            let size = geometry.size, k = scale(size)
            Canvas { context, _ in
                var map = context
                let origin = spot(Point(0, 0), size)
                map.translateBy(x: origin.x, y: origin.y)
                map.scaleBy(x: k, y: k)
                map.fill(world, with: .color(.secondary.opacity(0.28)))
                map.stroke(world, with: .color(.secondary.opacity(0.5)), lineWidth: 0.6 / k)
                for pin in pins(size) {
                    let r = pin.count < 10 ? 11.0 : pin.count < 1000 ? 14 : 18, box = CGRect(x: pin.at.x - r, y: pin.at.y - r, width: 2 * r, height: 2 * r)
                    context.fill(Path(ellipseIn: box), with: .color(Color("AccentColor")))
                    context.stroke(Path(ellipseIn: box), with: .color(.white), lineWidth: 1.5)
                    context.draw(Text(pin.count, format: .number.notation(.compactName)).font(.system(size: 9, weight: .bold)).foregroundStyle(.white), at: pin.at)
                }
            }
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 8).onChanged { move in
                let start = centerStart ?? center
                centerStart = start
                center = CGPoint(x: min(1, max(0, start.x - move.translation.width / k / WorldMap.width)), y: min(1, max(0, start.y - move.translation.height / k / WorldMap.height)))
            }.onEnded { _ in centerStart = nil })
            .simultaneousGesture(MagnifyGesture().onChanged { pinch in
                let start = zoomStart ?? zoom
                zoomStart = start
                zoom = min(80, max(1, start * pinch.magnification))
            }.onEnded { _ in zoomStart = nil })
            .simultaneousGesture(SpatialTapGesture().onEnded { tap in
                guard let pin = pins(size).min(by: { hypot($0.at.x - tap.location.x, $0.at.y - tap.location.y) < hypot($1.at.x - tap.location.x, $1.at.y - tap.location.y) }),
                      hypot(pin.at.x - tap.location.x, pin.at.y - tap.location.y) < 30 else { return }
                if pin.places.count == 1 || zoom >= 79 { return open(pin.places[0]) }
                let p = WorldMap.position(lat: pin.places[0].lat, lon: pin.places[0].lon)
                withAnimation { zoom = min(80, zoom * 3); center = CGPoint(x: p.x / WorldMap.width, y: p.y / WorldMap.height) }
            })
            .accessibilityLabel("Map of the world with your photos. The list below has the same places.")
        }
    }
}
