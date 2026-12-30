import SwiftUI
import PhotosUI
import VisionKit

/// One photo at a time, over the whole screen: swipe between them, zoom, and select the text in them.
struct ViewerView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let feed: PhotoFeed

    @State private var current: PhotoRef.ID?
    @State private var bars = true
    @State private var liveText = false
    @State private var playing = false
    @State private var moving: String?
    @State private var info: PhotoRef?
    @State private var faces: PhotoRef?
    @State private var similar: PhotoRef?
    @State private var sharing: SharedFiles?
    @State private var preparing = false

    init(feed: PhotoFeed, start: PhotoRef) {
        self.feed = feed
        _current = State(initialValue: start.id)
    }

    private var photo: PhotoRef? { feed.photos.first { $0.id == current } }

    var body: some View {
        ScrollView(.horizontal) {
            LazyHStack(spacing: 0) {
                ForEach(feed.photos) { photo in
                    ZoomablePhoto(photo: photo, liveText: liveText && photo.id == current) { withAnimation(.easeOut(duration: 0.2)) { bars.toggle() } }
                        .containerRelativeFrame([.horizontal, .vertical])
                        .id(photo.id)
                        .task { await feed.near(photo) }
                }
            }
            .scrollTargetLayout()
        }
        .scrollTargetBehavior(.paging)
        .scrollPosition(id: $current)
        .scrollIndicators(.hidden)
        .ignoresSafeArea()
        .background(bars ? Color(.systemBackground) : .black)
        .overlay { if let moving { LivePhoto(id: moving) { self.moving = nil }.ignoresSafeArea().background(.black) } }
        .overlay(alignment: .top) { if bars { topBar.transition(.opacity) } }
        .overlay(alignment: .bottom) { if bars { bottomBar.transition(.opacity) } }
        .statusBarHidden(!bars)
        .task(id: playing) { await slideshow() }
        // Nobody touches the screen during a slideshow: it must not go dark
        .onChange(of: playing) { UIApplication.shared.isIdleTimerDisabled = playing }
        .onDisappear { UIApplication.shared.isIdleTimerDisabled = false }
        .sheet(item: $info) { InfoSheet(photo: $0) }
        .sheet(item: $faces) { FacesSheet(photo: $0) }
        .sheet(item: $similar, onDismiss: { app.hosts.removeLast() }) { SimilarSheet(photo: $0).editorHost() }
        .sheet(item: $sharing) { ShareSheet(files: $0) }
        .editorHost()
        .onChange(of: nothingLeft) { if nothingLeft { dismiss() } }
        // A swipe that closes this screen would take the editor above it along
        .interactiveDismissDisabled(app.editing != nil)
    }

    /// The last photo was hidden or deleted. A list that is only being read again is empty for a moment too, and closing
    /// this screen then would close an editor above it.
    private var nothingLeft: Bool { feed.photos.isEmpty && feed.state != .loading && app.editing == nil }

    private var topBar: some View {
        GlassEffectContainer {
            HStack {
                Button("Close", systemImage: "chevron.left") { dismiss() }
                Spacer()
                if let taken = photo?.taken {
                    VStack(spacing: 0) {
                        Text(taken, format: PhotoText.day).font(.footnote.weight(.semibold))
                        Text(taken, format: PhotoText.time).font(.caption2).foregroundStyle(.secondary)
                    }
                    .lineLimit(1).padding(.horizontal, 14).frame(height: 44).glassEffect(.regular, in: .capsule)
                }
                Spacer()
                Menu("More", systemImage: "ellipsis") {
                    if let photo {
                        Button("Slideshow", systemImage: "play.rectangle") { bars = false; playing = true }
                        if app.settings.pcLibrary { Button("Who is in this photo?", systemImage: "person.crop.square.badge.magnifyingglass") { faces = photo } }
                        if photo.vwId != nil && app.settings.pcLibrary { Button("More like this", systemImage: "sparkles.rectangle.stack") { similar = photo } }
                        if photo.isLive && photo.source == .phone { Button("Play Live Photo", systemImage: "livephoto.play") { moving = photo.key } }
                        if photo.source == .pc { Button("Save to this iPhone", systemImage: "square.and.arrow.down") { save(photo) } }
                        Divider()
                        PhotoMenu(app: app, photos: [photo], context: .plain, feed: feed)
                    }
                }
            }
            .labelStyle(.iconOnly).buttonStyle(.glass).buttonBorderShape(.circle).controlSize(.large)
        }
        .padding(.horizontal, 16)
    }

    private var bottomBar: some View {
        VStack(spacing: 12) {
            strip
            GlassEffectContainer {
                HStack {
                    Button { if let photo { share(photo) } } label: { if preparing { ProgressView() } else { Image(systemName: "square.and.arrow.up") } }.accessibilityLabel("Share")
                    Spacer()
                    HStack(spacing: 2) {
                        let favorite = photo.map(app.personal.isFavorite) ?? false
                        Button { if let photo { app.personal.setFavorite([photo], !favorite) } } label: { Image(systemName: favorite ? "heart.fill" : "heart").barButton() }.accessibilityLabel(favorite ? "Remove from Favourites" : "Add to Favourites")
                        Button { info = photo } label: { Image(systemName: "info.circle").barButton() }.accessibilityLabel("Info")
                        Button { if let photo { app.editing = AppModel.EditRequest(source: .photo(photo)) } } label: { Image(systemName: "slider.horizontal.3").barButton() }.accessibilityLabel("Edit")
                    }
                    .font(.title3).buttonStyle(.plain).padding(.horizontal, 8).frame(height: 50).glassEffect(.regular, in: .capsule)
                    Spacer()
                    Button { liveText.toggle() } label: { Image(systemName: liveText ? "text.viewfinder" : "text.magnifyingglass") }.tint(liveText ? Color("AccentColor") : nil).accessibilityLabel("Select text")
                }
                .buttonStyle(.glass).buttonBorderShape(.circle).controlSize(.large)
            }
            .padding(.horizontal, 16)
        }
        .padding(.bottom, 4)
        // A tap beside a button must not reach the photo, which would hide the bars
        .contentShape(Rectangle()).onTapGesture {}
    }

    private var strip: some View {
        ScrollViewReader { reader in
            ScrollView(.horizontal) {
                LazyHStack(spacing: 3) {
                    ForEach(feed.photos) { item in
                        Button { withAnimation { current = item.id } } label: {
                            Thumbnail(photo: item, width: 96).frame(width: item.id == current ? 44 : 28, height: 44).clipShape(.rect(cornerRadius: 5))
                        }
                        .buttonStyle(.plain).id(item.id).accessibilityHidden(true)
                    }
                }
            }
            .frame(height: 44).sidewaysOnly()
            .onChange(of: current, initial: true) { withAnimation { reader.scrollTo(current, anchor: .center) } }
        }
    }

    private func slideshow() async {
        while playing && !Task.isCancelled {
            try? await Task.sleep(for: .seconds(app.settings.slideSeconds))
            guard !Task.isCancelled, !bars, let i = feed.photos.firstIndex(where: { $0.id == current }) else { break }
            withAnimation(.easeInOut(duration: 0.6)) { current = feed.photos[(i + 1) % feed.photos.count].id }
        }
        playing = false
    }

    private func share(_ photo: PhotoRef) {
        preparing = true
        Task { defer { preparing = false }; do { sharing = try await SharedFiles(photos: [photo], images: app.images) } catch { app.problem = words(for: error) } }
    }

    private func save(_ photo: PhotoRef) {
        Task { do {
            let data = try await app.images.original(photo)
            try await PhoneLibrary.add(data, origin: ImageStore.origin(photo, data))
        } catch { app.problem = words(for: error) } }
    }
}

/// A scroll view zooms and pans the way Photos does; Live Text sits on the picture itself.
struct ZoomablePhoto: View {
    @Environment(AppModel.self) private var app
    let photo: PhotoRef
    let liveText: Bool
    let tapped: () -> Void
    @State private var image: UIImage?
    @State private var problem: String?

    var body: some View {
        ZStack {
            if let shown = image ?? app.images.cached(photo, width: 320) { ZoomView(image: shown, liveText: liveText && image != nil, tapped: tapped) }
            else if let problem { ContentUnavailableView("Can't show this photo", systemImage: "photo.badge.exclamationmark", description: Text(verbatim: problem)) }
            else { ProgressView() }
        }
        .task(id: photo.id) {
            if let quick = await app.images.thumbnail(photo, width: 1280), image == nil { image = quick }
            // The full file once the page has stayed a moment: a fast swipe reads only previews
            try? await Task.sleep(for: .milliseconds(350))
            guard !Task.isCancelled else { return }
            do {
                let data = try await app.images.original(photo)
                if let full = await ImageStore.decoded(data, side: 6000), !Task.isCancelled { image = full }
            } catch is CancellationError {} catch { if image == nil { problem = words(for: error) } }
        }
        .onDisappear { image = nil }
    }
}

private struct ZoomView: UIViewRepresentable {
    let image: UIImage
    let liveText: Bool
    let tapped: () -> Void

    final class Coordinator: NSObject, UIScrollViewDelegate {
        let picture = UIImageView()
        let text = ImageAnalysisInteraction()
        var tapped: () -> Void = {}
        private var analysis: Task<Void, Never>?
        private weak var analyzed: UIImage?

        func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture }
        func scrollViewDidZoom(_ scrollView: UIScrollView) { center(scrollView) }

        func center(_ view: UIScrollView) {
            let x = max(0, (view.bounds.width - view.contentSize.width) / 2), y = max(0, (view.bounds.height - view.contentSize.height) / 2)
            view.contentInset = UIEdgeInsets(top: y, left: x, bottom: y, right: x)
        }

        @objc func tap() { tapped() }

        @objc func doubleTap(_ gesture: UITapGestureRecognizer) {
            guard let view = gesture.view as? UIScrollView else { return }
            if view.zoomScale > view.minimumZoomScale * 1.05 { return view.setZoomScale(view.minimumZoomScale, animated: true) }
            let p = gesture.location(in: picture), k = view.minimumZoomScale * 3
            view.zoom(to: CGRect(x: p.x - view.bounds.width / k / 2, y: p.y - view.bounds.height / k / 2, width: view.bounds.width / k, height: view.bounds.height / k), animated: true)
        }

        @MainActor func showText(_ on: Bool, _ image: UIImage) {
            text.preferredInteractionTypes = on ? .textSelection : []
            text.selectableItemsHighlighted = on
            guard on, analyzed !== image, ImageAnalyzer.isSupported else { return }
            analyzed = image
            analysis?.cancel()
            analysis = Task { [text] in
                let found = try? await ImageAnalyzer().analyze(image, configuration: ImageAnalyzer.Configuration([.text]))
                if !Task.isCancelled { text.analysis = found; text.preferredInteractionTypes = .textSelection; text.selectableItemsHighlighted = true }
            }
        }
    }

    /// Fits the picture whenever the size of either changes.
    final class FittingScrollView: UIScrollView {
        var fitted = CGSize.zero
        var fit: (() -> Void)?
        override func layoutSubviews() {
            super.layoutSubviews()
            if bounds.size != fitted, bounds.width > 0 { fitted = bounds.size; fit?() }
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> FittingScrollView {
        let view = FittingScrollView(), c = context.coordinator
        view.delegate = c
        view.showsVerticalScrollIndicator = false
        view.showsHorizontalScrollIndicator = false
        view.contentInsetAdjustmentBehavior = .never
        c.picture.isUserInteractionEnabled = true
        c.picture.addInteraction(c.text)
        c.text.preferredInteractionTypes = []
        view.addSubview(c.picture)
        let twice = UITapGestureRecognizer(target: c, action: #selector(Coordinator.doubleTap(_:))), once = UITapGestureRecognizer(target: c, action: #selector(Coordinator.tap))
        twice.numberOfTapsRequired = 2
        once.require(toFail: twice)
        view.addGestureRecognizer(twice)
        view.addGestureRecognizer(once)
        view.fit = { [weak view, weak c] in if let view, let c { Self.fit(view, c) } }
        return view
    }

    func updateUIView(_ view: FittingScrollView, context: Context) {
        let c = context.coordinator
        c.tapped = tapped
        if c.picture.image !== image {
            let relative = view.minimumZoomScale > 0 ? view.zoomScale / view.minimumZoomScale : 1, had = c.picture.image != nil
            c.picture.image = image
            Self.fit(view, c)
            // The sharper file replaces the preview without losing the zoom
            if had && relative > 1.01 { view.zoomScale = min(view.maximumZoomScale, view.minimumZoomScale * relative) }
        }
        c.showText(liveText, image)
    }

    private static func fit(_ view: UIScrollView, _ c: Coordinator) {
        guard let size = c.picture.image?.size, size.width > 0, view.bounds.width > 0 else { return }
        view.minimumZoomScale = 0.001; view.maximumZoomScale = 1000; view.zoomScale = 1
        c.picture.frame = CGRect(origin: .zero, size: size)
        view.contentSize = size
        let k = min(view.bounds.width / size.width, view.bounds.height / size.height)
        view.minimumZoomScale = k
        view.maximumZoomScale = max(k * 3, 30 / view.traitCollection.displayScale)   // 3000 % of the file's own pixels
        view.zoomScale = k
        c.center(view)
    }
}

private struct LivePhoto: UIViewRepresentable {
    let id: String
    let ended: () -> Void

    final class Coordinator: NSObject, PHLivePhotoViewDelegate {
        var ended: () -> Void = {}
        func livePhotoView(_ livePhotoView: PHLivePhotoView, didEndPlaybackWith playbackStyle: PHLivePhotoViewPlaybackStyle) { ended() }
    }
    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeUIView(context: Context) -> PHLivePhotoView {
        let view = PHLivePhotoView()
        view.contentMode = .scaleAspectFit
        view.delegate = context.coordinator
        context.coordinator.ended = ended
        guard let asset = PhoneLibrary.asset(id) else { Task { ended() }; return view }
        let options = PHLivePhotoRequestOptions()
        options.isNetworkAccessAllowed = true
        options.deliveryMode = .highQualityFormat
        PHImageManager.default().requestLivePhoto(for: asset, targetSize: CGSize(width: 1600, height: 1600), contentMode: .aspectFit, options: options) { photo, _ in
            guard let photo else { return ended() }
            view.livePhoto = photo
            view.startPlayback(with: .full)
        }
        return view
    }
    func updateUIView(_ view: PHLivePhotoView, context: Context) {}
}
