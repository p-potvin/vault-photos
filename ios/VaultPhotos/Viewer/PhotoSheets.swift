import SwiftUI
import ImageIO

/// Camera, place and people of a photo.
struct InfoSheet: View {
    @Environment(AppModel.self) private var app
    let photo: PhotoRef
    @State private var detail: PhotoDetail?
    @State private var file: [(LocalizedStringKey, String)] = []
    @State private var problem: String?

    var body: some View {
        NavigationStack {
            List {
                if let taken = photo.taken { row("Taken", "\(taken.formatted(PhotoText.day)), \(taken.formatted(PhotoText.time))") }
                if !photo.name.isEmpty { row("File", photo.name) }
                if let w = photo.width ?? detail?.width, let h = photo.height ?? detail?.height { row("Size", "\(w) × \(h)") }
                if let detail { rows(detail) }
                ForEach(Array(file.enumerated()), id: \.offset) { row($0.element.0, $0.element.1) }
                if let people = detail?.people.filter({ allowed($0) }), !people.isEmpty {
                    Section("People") { ForEach(people, id: \.self) { Text(verbatim: ($0.name ?? "?").replacingOccurrences(of: "_", with: " ")) } }
                }
                if photo.source == .pc { Section("On the PC") { Text(verbatim: photo.key).font(.footnote).textSelection(.enabled) } }
                if let problem { Text(verbatim: problem).foregroundStyle(.secondary) }
            }
            .navigationTitle("Info").toolbarTitleDisplayMode(.inline)
        }
        .presentationDetents([.medium, .large])
        .task { await load() }
    }

    /// The folder of a gallery isn't its name. In SFW a face of an adult gallery isn't listed, and one that can't be told apart isn't either.
    private func allowed(_ face: PhotoDetail.Face) -> Bool { !app.settings.safeOnly || (face.gallery ?? "").lowercased().contains("celebr") }

    private func row(_ title: LocalizedStringKey, _ value: String) -> some View { LabeledContent(title) { Text(verbatim: value).textSelection(.enabled) } }

    @ViewBuilder private func rows(_ d: PhotoDetail) -> some View {
        if let model = d.model { row("Camera", [d.make, model].compactMap { $0 }.joined(separator: " ")) }
        if let lens = d.lens { row("Lens", lens) }
        let exposure = [d.focal.map { "\($0.formatted(.number.precision(.fractionLength(0...1)))) mm" }, d.fnumber.map { "ƒ/\($0.formatted(.number.precision(.fractionLength(0...1))))" },
                        d.exposure.map { $0 > 0 && $0 < 1 ? "1/\(Int((1 / $0).rounded())) s" : "\($0.formatted()) s" }, d.iso.map { "ISO \(Int($0))" }].compactMap { $0 }
        if !exposure.isEmpty { row("Exposure", exposure.joined(separator: "  ")) }
        if let place = d.place { row("Place", [place, d.region, d.country].compactMap { $0 }.joined(separator: ", ")) }
        if let size = d.fileSize { row("File size", ByteCountFormatter.string(fromByteCount: Int64(size), countStyle: .file)) }
    }

    private func load() async {
        do {
            if let id = photo.vwId { detail = try await app.gateway().detail(id); return }
            guard photo.source == .phone else { return }
            let data = try await app.images.original(photo)
            guard let source = CGImageSourceCreateWithData(data as CFData, nil), let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any] else { return }
            let exif = info[kCGImagePropertyExifDictionary] as? [CFString: Any] ?? [:], tiff = info[kCGImagePropertyTIFFDictionary] as? [CFString: Any] ?? [:]
            var out: [(LocalizedStringKey, String)] = []
            if let model = tiff[kCGImagePropertyTIFFModel] as? String { out.append(("Camera", model)) }
            if let lens = exif[kCGImagePropertyExifLensModel] as? String { out.append(("Lens", lens)) }
            var line: [String] = []
            if let f = exif[kCGImagePropertyExifFNumber] as? Double { line.append("ƒ/\(f.formatted())") }
            if let t = exif[kCGImagePropertyExifExposureTime] as? Double, t > 0 { line.append(t < 1 ? "1/\(Int((1 / t).rounded())) s" : "\(t.formatted()) s") }
            if let iso = (exif[kCGImagePropertyExifISOSpeedRatings] as? [Int])?.first { line.append("ISO \(iso)") }
            if !line.isEmpty { out.append(("Exposure", line.joined(separator: "  "))) }
            out.append(("File size", ByteCountFormatter.string(fromByteCount: Int64(data.count), countStyle: .file)))
            file = out
        } catch is CancellationError {} catch { problem = words(for: error) }
    }
}

/// Asks the PC who is in a photo. The answer is shown, not kept.
struct FacesSheet: View {
    @Environment(AppModel.self) private var app
    let photo: PhotoRef
    @State private var gallery = Gallery.celebrities
    @State private var image: UIImage?
    @State private var matches: FaceMatches?
    @State private var problem: String?

    var body: some View {
        NavigationStack {
            List {
                if let image {
                    Image(uiImage: image).resizable().aspectRatio(contentMode: .fit)
                        .overlay { GeometryReader { g in boxes(g.size) } }
                        .listRowInsets(EdgeInsets())
                }
                if !app.settings.safeOnly { Picker("Look among", selection: $gallery) { ForEach(Gallery.allCases) { Text(LocalizedStringKey($0.title)).tag($0) } } }
                if let problem { Text(verbatim: problem).foregroundStyle(.secondary) }
                else if let matches {
                    if matches.faces.isEmpty { Text("No face found") }
                    ForEach(Array(matches.faces.enumerated()), id: \.element.id) { n, face in
                        Section("Face \(n + 1)") {
                            if face.best == nil { Text("Nobody known with enough certainty") }
                            ForEach(Array(([face.best].compactMap { $0 } + face.gallery.filter { $0 != face.best }).prefix(4).enumerated()), id: \.offset) { i, hit in
                                LabeledContent { Text(hit.score, format: .percent.precision(.fractionLength(0))) } label: {
                                    Text(verbatim: hit.name ?? hit.identity ?? "?").fontWeight(i == 0 && face.best != nil ? .semibold : .regular)
                                }
                            }
                        }
                    }
                } else { HStack { ProgressView(); Text("Asking the PC…").foregroundStyle(.secondary) } }
            }
            .navigationTitle("Who is in this photo?").toolbarTitleDisplayMode(.inline)
        }
        .task(id: gallery) { await ask() }
    }

    private func boxes(_ size: CGSize) -> some View {
        ForEach(Array((matches?.faces ?? []).enumerated()), id: \.element.id) { n, face in
            if let matches, face.bbox.count == 4 {
                let kx = size.width / matches.width, ky = size.height / matches.height
                RoundedRectangle(cornerRadius: 6).stroke(.white, lineWidth: 2).shadow(radius: 2)
                    .overlay(alignment: .topLeading) { Text(n + 1, format: .number).font(.caption2.bold()).foregroundStyle(.white).padding(3) }
                    .frame(width: (face.bbox[2] - face.bbox[0]) * kx, height: (face.bbox[3] - face.bbox[1]) * ky)
                    .offset(x: face.bbox[0] * kx, y: face.bbox[1] * ky)
            }
        }
    }

    private func ask() async {
        matches = nil; problem = nil
        do {
            // Upright and small enough to send; the boxes come back in this picture's pixels
            guard let upright = await ImageStore.decoded(try await app.images.original(photo), side: 2400), let jpeg = upright.jpegData(compressionQuality: 0.92) else { throw FileProblem(errorDescription: String(localized: "This picture can't be read")) }
            image = upright
            matches = try await app.gateway().who(jpeg, gallery: gallery)
        } catch is CancellationError {} catch { problem = words(for: error) }
    }
}

struct SimilarSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let photo: PhotoRef
    @State private var feed = PhotoFeed { _ in PhotoFeed.Page(photos: []) }

    var body: some View {
        NavigationStack {
            PhotoGrid(feed: feed, emptyTitle: "Nothing similar")
                .navigationTitle("More like this").toolbarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } } }
        }
        .task { await feed.open(photo, app.similarFeed(photo)) }
    }
}
