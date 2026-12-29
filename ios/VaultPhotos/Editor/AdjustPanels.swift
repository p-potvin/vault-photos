import SwiftUI
import UniformTypeIdentifiers

/// What the tool in hand can do, under the picture.
struct ToolPanel: View {
    @Bindable var model: EditorModel
    @Binding var panel: EditorView.Panel?

    /// High enough for every row a tool has: a bar that is squeezed would scroll up and down inside itself.
    private var height: CGFloat { switch model.tool { case .adjust, .effects: return 236; case .select: return 222; case .retouch: return 192; default: return 176 } }

    var body: some View {
        Group {
            switch model.tool {
            case .move: MovePanel(model: model)
            case .select: SelectPanel(model: model, panel: $panel)
            case .crop: CropPanel(model: model, panel: $panel)
            case .adjust: AdjustPanel(model: model)
            case .looks: LooksPanel(model: model)
            case .effects: EffectsPanel(model: model)
            case .retouch: RetouchPanel(model: model)
            case .paint: PaintPanel(model: model)
            case .text: TextToolPanel(model: model)
            case .shape: ShapePanel(model: model)
            case .path: PathPanel(model: model)
            case .ai: AIPanel(model: model, panel: $panel)
            }
        }
        .frame(height: height)
        .animation(.snappy, value: model.tool)
    }
}

struct Knob: Identifiable {
    let id: WritableKeyPath<AdjustParams, Double>
    let title: LocalizedStringKey
    let range: ClosedRange<Double>
    var neutral = 0.0
    var whole = false
}

/// Sliders tied to the adjustment in hand. The picture follows the finger; the step in the history is made when it lifts.
struct Knobs: View {
    @Bindable var model: EditorModel
    let knobs: [Knob]

    var body: some View {
        ForEach(knobs) { knob in
            ValueSlider(title: knob.title, value: Binding(get: { model.params[keyPath: knob.id] }, set: { model.params[keyPath: knob.id] = knob.whole ? $0.rounded() : $0 }), range: knob.range, neutral: knob.neutral, whole: knob.whole) { model.settle($0) }
        }
    }
}

extension EditorModel {
    func settle(_ moving: Bool) {
        adjusting = moving
        if !moving { commit(String(localized: "Adjust")) }
    }
}

struct AdjustPanel: View {
    enum Page: String, CaseIterable, Identifiable {
        case light = "Light", color = "Colour", curves = "Curves", levels = "Levels", mix = "Colour mix", balance = "Balance", split = "Split toning", mixer = "Channels", mono = "Black & white", detail = "Detail"
        var id: String { rawValue }
        var part: AdjustParams.Part {
            switch self { case .light: return .light; case .color: return .color; case .curves: return .curves; case .levels: return .levels; case .mix: return .mix; case .balance: return .balance; case .split: return .split; case .mixer: return .mixer; case .mono: return .mono; case .detail: return .detail }
        }
    }

    @Bindable var model: EditorModel
    @State private var page = Page.light

    var body: some View {
        VStack(spacing: 6) {
            HStack(spacing: 0) {
                Button("Auto", systemImage: "wand.and.stars") { model.autoEnhance() }.font(.footnote).buttonStyle(.bordered).buttonBorderShape(.capsule).padding(.leading, 14)
                ResetMenu(model: model, page: page.part, all: Page.allCases.map(\.part)).padding(.leading, 6)
                Chips(items: Page.allCases, chosen: $page) { (LocalizedStringKey($0.rawValue), nil) }
            }
            ScrollView {
                VStack(spacing: 2) {
                    switch page {
                    case .light: Knobs(model: model, knobs: Self.light); tone
                    case .color: Knobs(model: model, knobs: Self.color)
                    case .curves: CurvesEditor(model: model)
                    case .levels: LevelsEditor(model: model)
                    case .mix: BandsEditor(model: model)
                    case .balance: BalanceEditor(model: model)
                    case .split: SplitEditor(model: model)
                    case .mixer: MixerEditor(model: model)
                    case .mono: MonoEditor(model: model)
                    case .detail: Knobs(model: model, knobs: Self.detail)
                    }
                }
                .padding(.horizontal, 16).padding(.bottom, 10)
            }
        }
    }

    private var tone: some View {
        Picker("HDR tone", selection: Binding(get: { model.params.hdrToneMap }, set: { model.params.hdrToneMap = $0; model.settle(false) })) {
            Text("None").tag("none"); Text(verbatim: "ACES").tag("aces"); Text(verbatim: "Filmic").tag("filmic"); Text(verbatim: "Reinhard").tag("reinhard")
        }
        .pickerStyle(.segmented).padding(.vertical, 6)
    }

    static let light = [
        Knob(id: \.exposure, title: "Exposure", range: -2...2), Knob(id: \.brightness, title: "Brightness", range: 0.5...1.5, neutral: 1), Knob(id: \.contrast, title: "Contrast", range: 0.5...1.5, neutral: 1),
        Knob(id: \.highlights, title: "Highlights", range: -1...1), Knob(id: \.shadows, title: "Shadows", range: -1...1), Knob(id: \.whites, title: "Whites", range: -1...1), Knob(id: \.blacks, title: "Blacks", range: -1...1),
        Knob(id: \.gamma, title: "Gamma", range: 0.3...2.5, neutral: 1), Knob(id: \.luminosity, title: "Luminosity", range: -1...1), Knob(id: \.hdrLook, title: "HDR look", range: 0...1), Knob(id: \.sdrRolloff, title: "Highlight rolloff", range: 0...1),
    ]
    static let color = [
        Knob(id: \.warmth, title: "Warmth", range: -1...1), Knob(id: \.tint, title: "Tint", range: -1...1), Knob(id: \.saturate, title: "Saturation", range: 0...2, neutral: 1), Knob(id: \.vibrance, title: "Vibrance", range: -1...1),
        Knob(id: \.hue, title: "Hue", range: -180...180, whole: true), Knob(id: \.sepia, title: "Sepia", range: 0...1), Knob(id: \.grayscale, title: "Greyscale", range: 0...1), Knob(id: \.invert, title: "Invert", range: 0...1),
    ]
    static let detail = [
        Knob(id: \.sharpen, title: "Sharpen", range: 0...3), Knob(id: \.lumaSharpen, title: "Luma sharpen", range: 0...3), Knob(id: \.clarity, title: "Clarity", range: -1...1), Knob(id: \.texture, title: "Structure", range: -1...1),
        Knob(id: \.dehaze, title: "Dehaze", range: -1...1), Knob(id: \.highPass, title: "High pass", range: 0...10), Knob(id: \.denoiseLuma, title: "Noise", range: 0...1), Knob(id: \.denoiseColor, title: "Colour noise", range: 0...1),
    ]
}

private struct LevelsEditor: View {
    @Bindable var model: EditorModel
    private static let knobs = [
        Knob(id: \.levels.inBlack, title: "Black point", range: 0...1), Knob(id: \.levels.inGamma, title: "Midtones", range: 0.2...3, neutral: 1), Knob(id: \.levels.inWhite, title: "White point", range: 0...1, neutral: 1),
        Knob(id: \.levels.outBlack, title: "Darkest output", range: 0...1), Knob(id: \.levels.outWhite, title: "Lightest output", range: 0...1, neutral: 1),
        Knob(id: \.levels.rInBlack, title: "Red black", range: 0...1), Knob(id: \.levels.rInWhite, title: "Red white", range: 0...1, neutral: 1),
        Knob(id: \.levels.gInBlack, title: "Green black", range: 0...1), Knob(id: \.levels.gInWhite, title: "Green white", range: 0...1, neutral: 1),
        Knob(id: \.levels.bInBlack, title: "Blue black", range: 0...1), Knob(id: \.levels.bInWhite, title: "Blue white", range: 0...1, neutral: 1),
    ]
    var body: some View {
        HistogramView(model: model, channel: 3).frame(height: 70)
        Knobs(model: model, knobs: Self.knobs)
    }
}

struct HistogramView: View {
    let model: EditorModel
    let channel: Int
    @State private var bins: [[Int]] = []

    var body: some View {
        Canvas { context, size in
            guard bins.count == 4 else { return }
            func shape(_ values: [Int]) -> Path {
                let top = Double(values.dropFirst().dropLast().max() ?? 1), step = size.width / 255
                return Path { p in
                    p.move(to: CGPoint(x: 0, y: size.height))
                    for (x, v) in values.enumerated() { p.addLine(to: CGPoint(x: Double(x) * step, y: size.height * (1 - min(1, Double(v) / max(1, top))))) }
                    p.addLine(to: CGPoint(x: size.width, y: size.height)); p.closeSubpath()
                }
            }
            if channel == 3 { for (i, c) in [Color.red, .green, .blue].enumerated() { context.fill(shape(bins[i]), with: .color(c.opacity(0.35))) } }
            context.fill(shape(bins[channel]), with: .color((channel == 3 ? Color.white : [Color.red, .green, .blue][channel]).opacity(0.35)))
        }
        .background(.quaternary.opacity(0.5), in: .rect(cornerRadius: 10))
        .task(id: model.canvasVersion) {
            try? await Task.sleep(for: .milliseconds(120))
            guard !Task.isCancelled else { return }
            let doc = model.document, renderer = model.renderer
            bins = await Task.detached { renderer.preview(doc, side: 512).histogram() }.value
        }
        .accessibilityLabel("Histogram")
    }
}

/// Points on the curve can be dragged; a tap adds one and a double tap takes it away.
struct CurvesEditor: View {
    enum Channel: String, CaseIterable, Identifiable { case rgb = "All", r = "Red", g = "Green", b = "Blue"; var id: String { rawValue } }

    @Bindable var model: EditorModel
    @State private var channel = Channel.rgb
    @State private var held: Int?
    private static let straight = [CurvePoint(x: 0, y: 0), CurvePoint(x: 1, y: 1)]

    private var key: WritableKeyPath<Curves, [CurvePoint]?> { switch channel { case .rgb: return \.rgb; case .r: return \.r; case .g: return \.g; case .b: return \.b } }
    private var points: [CurvePoint] { model.params.curves?[keyPath: key] ?? Self.straight }
    private var color: Color { switch channel { case .rgb: return .white; case .r: return .red; case .g: return .green; case .b: return .blue } }

    private func set(_ points: [CurvePoint]) {
        var curves = model.params.curves ?? Curves()
        curves[keyPath: key] = points == Self.straight ? nil : points
        model.params.curves = curves == Curves() ? nil : curves
    }

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            GeometryReader { g in
                let size = g.size
                ZStack {
                    HistogramView(model: model, channel: channel == .rgb ? 3 : channel == .r ? 0 : channel == .g ? 1 : 2)
                    Path { p in
                        for i in 1...3 { let x = size.width * Double(i) / 4, y = size.height * Double(i) / 4; p.move(to: CGPoint(x: x, y: 0)); p.addLine(to: CGPoint(x: x, y: size.height)); p.move(to: CGPoint(x: 0, y: y)); p.addLine(to: CGPoint(x: size.width, y: y)) }
                    }
                    .stroke(.white.opacity(0.15), lineWidth: 0.5)
                    Path { p in
                        for (i, v) in Curves.table(points).enumerated() { let at = CGPoint(x: size.width * Double(i) / 255, y: size.height * (1 - v)); if i == 0 { p.move(to: at) } else { p.addLine(to: at) } }
                    }
                    .stroke(color, lineWidth: 2)
                    ForEach(Array(points.enumerated()), id: \.offset) { _, point in Circle().fill(color).stroke(.black, lineWidth: 1).frame(width: 12, height: 12).position(x: size.width * point.x, y: size.height * (1 - point.y)) }
                }
                .contentShape(Rectangle())
                .gesture(DragGesture(minimumDistance: 0).onChanged { drag($0, size) }.onEnded { _ in held = nil; model.settle(false) })
                .simultaneousGesture(SpatialTapGesture(count: 2).onEnded { tap in remove(near: tap.location, size) })
            }
            .frame(height: 170)
            VStack(spacing: 6) {
                ForEach(Channel.allCases) { c in
                    Button { channel = c } label: { Text(LocalizedStringKey(c.rawValue)).font(.caption).frame(width: 64, height: 28).background(channel == c ? AnyShapeStyle(Color("AccentColor")) : AnyShapeStyle(.quaternary), in: .capsule) }.buttonStyle(.plain)
                }
                Button("Reset") { set(Self.straight); model.settle(false) }.font(.caption)
            }
        }
        .padding(.top, 4)
    }

    private func nearest(_ at: CGPoint, _ size: CGSize) -> Int? {
        points.indices.map { ($0, hypot(points[$0].x * size.width - at.x, (1 - points[$0].y) * size.height - at.y)) }.filter { $0.1 < 26 }.min { $0.1 < $1.1 }?.0
    }

    private func drag(_ move: DragGesture.Value, _ size: CGSize) {
        var list = points
        let at = CurvePoint(x: clamp01(move.location.x / size.width), y: clamp01(1 - move.location.y / size.height))
        if held == nil {
            if let near = nearest(move.startLocation, size) { held = near } else if list.count < 16 {
                let i = list.firstIndex { $0.x > at.x } ?? list.count
                list.insert(at, at: i); held = i
            }
        }
        guard let held, list.indices.contains(held) else { return }
        // A point never passes its neighbours
        let low = held > 0 ? list[held - 1].x + 0.01 : 0, high = held < list.count - 1 ? list[held + 1].x - 0.01 : 1
        list[held] = CurvePoint(x: min(max(at.x, low), max(low, high)), y: at.y)
        model.adjusting = true
        set(list)
    }

    private func remove(near at: CGPoint, _ size: CGSize) {
        guard points.count > 2, let i = nearest(at, size), i > 0, i < points.count - 1 else { return }
        var list = points
        list.remove(at: i)
        set(list); model.settle(false)
    }
}

private struct BandsEditor: View {
    @Bindable var model: EditorModel
    @State private var band = "red"

    private func value(_ key: WritableKeyPath<Band, Double>) -> Binding<Double> {
        Binding(get: { (model.params.hslBands?[band] ?? Band())[keyPath: key] }, set: { new in
            var bands = model.params.hslBands ?? [:], one = bands[band] ?? Band()
            one[keyPath: key] = new
            bands[band] = one == Band() ? nil : one
            model.params.hslBands = bands.isEmpty ? nil : bands
        })
    }

    var body: some View {
        HStack {
            ForEach(Array(zip(Band.names, Band.centers)), id: \.0) { name, hue in
                Button { band = name } label: { Circle().fill(Color(hue: hue / 360, saturation: 0.85, brightness: 0.95)).frame(width: 28, height: 28).overlay { if band == name { Circle().stroke(.white, lineWidth: 3) } }.frame(maxWidth: .infinity, minHeight: 40) }
                    .buttonStyle(.plain).accessibilityLabel(Text(LocalizedStringKey(name.capitalized))).accessibilityAddTraits(band == name ? .isSelected : [])
            }
        }
        ValueSlider(title: "Hue", value: value(\.h), range: -60...60, whole: true) { model.settle($0) }
        ValueSlider(title: "Saturation", value: value(\.s), range: -1...1) { model.settle($0) }
        ValueSlider(title: "Lightness", value: value(\.l), range: -1...1) { model.settle($0) }
    }
}

private struct BalanceEditor: View {
    @Bindable var model: EditorModel
    @State private var tone = 1
    private var key: WritableKeyPath<ColorBalance, [Double]> { tone == 0 ? \.shadows : tone == 1 ? \.midtones : \.highlights }

    private func value(_ i: Int) -> Binding<Double> {
        Binding(get: { (model.params.colorBalance ?? ColorBalance())[keyPath: key][i] }, set: { new in
            var all = model.params.colorBalance ?? ColorBalance()
            all[keyPath: key][i] = new
            model.params.colorBalance = all == ColorBalance() ? nil : all
        })
    }

    var body: some View {
        Picker("Tones", selection: $tone) { Text("Shadows").tag(0); Text("Midtones").tag(1); Text("Highlights").tag(2) }.pickerStyle(.segmented)
        ValueSlider(title: "Cyan – red", value: value(0), range: -1...1) { model.settle($0) }
        ValueSlider(title: "Magenta – green", value: value(1), range: -1...1) { model.settle($0) }
        ValueSlider(title: "Yellow – blue", value: value(2), range: -1...1) { model.settle($0) }
    }
}

private struct SplitEditor: View {
    @Bindable var model: EditorModel
    private func value(_ key: WritableKeyPath<SplitToning, Double>) -> Binding<Double> {
        Binding(get: { (model.params.splitToning ?? SplitToning())[keyPath: key] }, set: { new in
            var all = model.params.splitToning ?? SplitToning()
            all[keyPath: key] = new
            model.params.splitToning = all == SplitToning() ? nil : all
        })
    }
    var body: some View {
        ValueSlider(title: "Shadow hue", value: value(\.shadowHue), range: 0...360, whole: true) { model.settle($0) }
        ValueSlider(title: "Shadow colour", value: value(\.shadowSat), range: 0...1) { model.settle($0) }
        ValueSlider(title: "Midtone hue", value: value(\.midHue), range: 0...360, whole: true) { model.settle($0) }
        ValueSlider(title: "Midtone colour", value: value(\.midSat), range: 0...1) { model.settle($0) }
        ValueSlider(title: "Highlight hue", value: value(\.highlightHue), range: 0...360, whole: true) { model.settle($0) }
        ValueSlider(title: "Highlight colour", value: value(\.highlightSat), range: 0...1) { model.settle($0) }
        ValueSlider(title: "Balance", value: value(\.balance), range: -1...1) { model.settle($0) }
        Toggle("Duotone", isOn: Binding(get: { model.params.duotone != nil }, set: { model.params.duotone = $0 ? Duotone() : nil; model.settle(false) })).font(.footnote).padding(.top, 6)
        if let duotone = model.params.duotone {
            ColorPicker("Dark tone", selection: color(duotone.dark) { model.params.duotone?.dark = $0 }, supportsOpacity: false).font(.footnote)
            ColorPicker("Light tone", selection: color(duotone.light) { model.params.duotone?.light = $0 }, supportsOpacity: false).font(.footnote)
            ValueSlider(title: "Amount", value: Binding(get: { model.params.duotone?.amount ?? 1 }, set: { model.params.duotone?.amount = $0 }), range: 0...1, neutral: 1) { model.settle($0) }
        }
    }
    private func color(_ css: String, _ set: @escaping (String) -> Void) -> Binding<Color> { Binding(get: { Color(UIColor(css: css)) }, set: { set(UIColor($0).css); model.settleSoon() }) }
}

private struct MixerEditor: View {
    @Bindable var model: EditorModel
    @State private var out = 0
    private var key: WritableKeyPath<ChannelMixer, [Double]> { out == 0 ? \.r : out == 1 ? \.g : \.b }
    private func value(_ i: Int) -> Binding<Double> {
        Binding(get: { (model.params.channelMixer ?? ChannelMixer())[keyPath: key][i] }, set: { new in
            var all = model.params.channelMixer ?? ChannelMixer()
            all[keyPath: key][i] = new
            model.params.channelMixer = all == ChannelMixer() ? nil : all
        })
    }
    var body: some View {
        Picker("Output", selection: $out) { Text("Red").tag(0); Text("Green").tag(1); Text("Blue").tag(2) }.pickerStyle(.segmented)
        ValueSlider(title: "From red", value: value(0), range: -2...2, neutral: out == 0 ? 1 : 0) { model.settle($0) }
        ValueSlider(title: "From green", value: value(1), range: -2...2, neutral: out == 1 ? 1 : 0) { model.settle($0) }
        ValueSlider(title: "From blue", value: value(2), range: -2...2, neutral: out == 2 ? 1 : 0) { model.settle($0) }
    }
}

private struct MonoEditor: View {
    @Bindable var model: EditorModel
    private func value(_ key: WritableKeyPath<BWMixer, Double>) -> Binding<Double> {
        Binding(get: { (model.params.bwMixer ?? BWMixer())[keyPath: key] }, set: { var all = model.params.bwMixer ?? BWMixer(); all[keyPath: key] = $0; all.enabled = true; model.params.bwMixer = all })
    }
    var body: some View {
        Toggle("Black & white", isOn: Binding(get: { model.params.bwMixer?.enabled ?? false }, set: { model.params.bwMixer = $0 ? BWMixer(enabled: true) : nil; model.settle(false) })).font(.footnote)
        ValueSlider(title: "Red", value: value(\.r), range: -1...2, neutral: 0.3) { model.settle($0) }
        ValueSlider(title: "Yellow", value: value(\.y), range: -1...2, neutral: 0.59) { model.settle($0) }
        ValueSlider(title: "Green", value: value(\.g), range: -1...2, neutral: 0.4) { model.settle($0) }
        ValueSlider(title: "Cyan", value: value(\.c), range: -1...2, neutral: 0.5) { model.settle($0) }
        ValueSlider(title: "Blue", value: value(\.b), range: -1...2, neutral: 0.2) { model.settle($0) }
        ValueSlider(title: "Magenta", value: value(\.m), range: -1...2, neutral: 0.3) { model.settle($0) }
    }
}

struct LooksPanel: View {
    @Bindable var model: EditorModel
    @State private var samples: [String: UIImage] = [:]
    @State private var importing = false

    var body: some View {
        VStack(spacing: 6) {
            ScrollView(.horizontal) {
                LazyHStack(spacing: 10) {
                    ForEach(Look.all) { look in
                        Button { model.params.preset = look.id; model.settle(false) } label: {
                            VStack(spacing: 4) {
                                Group { if let image = samples[look.id] { Image(uiImage: image).resizable().aspectRatio(contentMode: .fill) } else { Rectangle().fill(.quaternary) } }
                                    .frame(width: 72, height: 72).clipShape(.rect(cornerRadius: 14))
                                    .overlay { if model.params.preset == look.id { RoundedRectangle(cornerRadius: 14).stroke(Color("AccentColor"), lineWidth: 3) } }
                                Text(LocalizedStringKey(look.name)).font(.caption2).lineLimit(1).frame(width: 76)
                            }
                        }
                        .buttonStyle(.plain).accessibilityAddTraits(model.params.preset == look.id ? .isSelected : [])
                    }
                }
                .padding(.horizontal, 14)
            }
            .frame(height: 98).sidewaysOnly()
            VStack(spacing: 0) {
                if model.params.lut != nil {
                    HStack {
                        ValueSlider(title: "LUT strength", value: $model.params.lutIntensity, range: 0...1, neutral: 1) { model.settle($0) }
                        Button("Remove LUT", systemImage: "xmark") { model.params.lut = nil; model.params.lutIntensity = 1; model.settle(false) }.labelStyle(.iconOnly)
                    }
                } else { ValueSlider(title: "Strength", value: $model.params.presetIntensity, range: 0...1, neutral: 1) { model.settle($0) }.disabled(model.params.preset == "none") }
                HStack {
                    Button("Import a .cube LUT", systemImage: "square.and.arrow.down") { importing = true }.font(.footnote)
                    Spacer()
                    ResetMenu(model: model, page: .looks, all: [.looks])
                }
            }
            .padding(.horizontal, 16)
        }
        .task { await makeSamples() }
        .fileImporter(isPresented: $importing, allowedContentTypes: [UTType(filenameExtension: "cube") ?? .data, .data]) { result in
            do {
                let url = try result.get(), scoped = url.startAccessingSecurityScopedResource()
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                model.params.lut = try CubeLUT.parse(String(contentsOf: url, encoding: .utf8))
                model.settle(false)
            } catch { model.message = words(for: error) }
        }
    }

    private func makeSamples() async {
        let doc = model.document, renderer = model.renderer, id = model.adjustmentID
        samples = await Task.detached(priority: .userInitiated) {
            var plain = doc
            if let id { plain.update(id) { $0.visible = false } }
            var small = EditorDocument(name: "", image: renderer.preview(plain, side: 160), wideGamut: doc.wideGamut), out: [String: UIImage] = [:]
            for look in Look.all {
                var params = AdjustParams()
                params.preset = look.id
                small.layers = [small.layers[0], Layer(name: "", content: .adjustment(params))]
                if let cg = Pictures.cgImage(renderer.bitmap(renderer.compose(small, coarse: true), small.rect, documentHeight: small.height), wideGamut: doc.wideGamut) { out[look.id] = UIImage(cgImage: cg) }
            }
            return out
        }.value
    }
}

struct EffectsPanel: View {
    enum Page: String, CaseIterable, Identifiable { case blur = "Blur", warp = "Warp", style = "Style", frame = "Frame"
        var id: String { rawValue }
        var part: AdjustParams.Part { switch self { case .blur: return .blur; case .warp: return .warp; case .style: return .style; case .frame: return .frame } }
    }
    @Bindable var model: EditorModel
    @State private var page = Page.blur
    @State private var amount = 0.5
    private static let blurs = ["gaussian", "box", "motion", "radial", "surface", "tilt-shift", "bokeh"]

    var body: some View {
        VStack(spacing: 6) {
            HStack(spacing: 0) {
                ResetMenu(model: model, page: page.part, all: Page.allCases.map(\.part)).padding(.leading, 14)
                Chips(items: Page.allCases, chosen: $page) { (LocalizedStringKey($0.rawValue), nil) }
            }
            ScrollView {
                VStack(spacing: 2) {
                    switch page {
                    case .blur:
                        Picker("Kind of blur", selection: Binding(get: { model.params.blurMode }, set: { model.params.blurMode = $0; if model.params.blur == 0 { model.params.blur = 8 }; model.settle(false) })) { ForEach(Self.blurs, id: \.self) { Text(LocalizedStringKey($0.capitalized)).tag($0) } }
                        Knobs(model: model, knobs: [Knob(id: \.blur, title: "Amount", range: 0...50)])
                        if ["motion", "tilt-shift"].contains(model.params.blurMode) { Knobs(model: model, knobs: [Knob(id: \.blurAngle, title: "Angle", range: 0...360, whole: true)]) }
                        if ["radial", "tilt-shift"].contains(model.params.blurMode) { Knobs(model: model, knobs: [Knob(id: \.blurFocus, title: "Focus height", range: 0...1, neutral: 0.5)]) }
                    case .warp:
                        Knobs(model: model, knobs: [Knob(id: \.lensDistortion, title: "Lens distortion", range: -1...1), Knob(id: \.pinch, title: "Pinch / bulge", range: -1...1), Knob(id: \.swirl, title: "Swirl", range: -3.14...3.14)])
                        pixels([.wave, .polar])
                    case .style:
                        Knobs(model: model, knobs: [Knob(id: \.vignette, title: "Vignette", range: -1...1), Knob(id: \.grain, title: "Film grain", range: 0...1), Knob(id: \.chromaticAberration, title: "Colour fringe", range: -10...10), Knob(id: \.pixelate, title: "Pixelate", range: 0...64, whole: true),
                                                    Knob(id: \.halftone, title: "Halftone", range: 0...24, whole: true), Knob(id: \.emboss, title: "Emboss", range: 0...1), Knob(id: \.posterize, title: "Posterize", range: 0...32, whole: true), Knob(id: \.threshold, title: "Threshold", range: 0...254, whole: true)])
                        Picker("Edges", selection: Binding(get: { model.params.edgeDetect }, set: { model.params.edgeDetect = $0; model.settle(false) })) { Text("No edges").tag("none"); Text(verbatim: "Sobel").tag("sobel"); Text(verbatim: "Canny").tag("canny") }.pickerStyle(.segmented)
                        pixels([.oilPaint, .glitch])
                    case .frame:
                        ValueSlider(title: "Width", value: Binding(get: { model.params.frame?.width ?? 0 }, set: { new in var f = model.params.frame ?? FrameSpec(); f.width = new.rounded(); model.params.frame = f.width > 0 ? f : nil }), range: 0...Double(max(20, min(model.document.width, model.document.height) / 5)), whole: true) { model.settle($0) }
                        ColorPicker("Frame colour", selection: Binding(get: { Color(UIColor(css: model.params.frame?.color ?? "#ffffff")) }, set: { var f = model.params.frame ?? FrameSpec(width: 40); f.color = UIColor($0).css; model.params.frame = f; model.settleSoon() }), supportsOpacity: false).font(.footnote)
                    }
                }
                .padding(.horizontal, 16).padding(.bottom, 10)
            }
        }
    }

    /// These change the active layer's pixels instead of living in the adjustment.
    private func pixels(_ kinds: [Retouch.Stylize]) -> some View {
        VStack(alignment: .leading) {
            Text("Changes the layer's pixels").font(.caption).foregroundStyle(.secondary).padding(.top, 8)
            ValueSlider(title: "Amount", value: $amount, range: 0.05...1, neutral: 0.5)
            HStack { ForEach(kinds) { kind in Button(LocalizedStringKey(kind.title)) { model.stylize(kind, amount) } } }.buttonStyle(.bordered).buttonBorderShape(.capsule).font(.footnote)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

extension Retouch.Stylize {
    var title: String { switch self { case .oilPaint: return "Oil paint"; case .wave: return "Wave"; case .glitch: return "Glitch"; case .polar: return "Polar" } }
}
