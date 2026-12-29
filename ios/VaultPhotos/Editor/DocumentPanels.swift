import SwiftUI
import UniformTypeIdentifiers

struct LayersPanel: View {
    @Bindable var model: EditorModel
    @State private var renaming: String?
    @State private var name = ""

    var body: some View {
        NavigationStack {
            List {
                if let layer = model.document.active {
                    Section {
                        ValueSlider(title: "Opacity", value: Binding(get: { layer.opacity }, set: { new in model.document.update(layer.id) { $0.opacity = new } }), range: 0...1, neutral: 1) { if !$0 { model.commit(String(localized: "Opacity")) } }
                        Picker("Blend", selection: Binding(get: { layer.blend }, set: { new in model.change(String(localized: "Blend mode")) { $0.update(layer.id) { $0.blend = new } } })) { ForEach(Blend.allCases) { Text(LocalizedStringKey($0.title)).tag($0) } }
                    }
                }
                Section {
                    // The top layer is first, as it is in the picture
                    ForEach(model.document.layers.reversed()) { row($0) }
                        .onMove { from, to in model.change(String(localized: "Reorder")) { doc in var list = Array(doc.layers.reversed()); list.move(fromOffsets: from, toOffset: to); doc.layers = list.reversed() } }
                }
            }
            .navigationTitle("Layers").toolbarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { EditButton() }
                ToolbarItem(placement: .topBarTrailing) {
                    Menu("Add", systemImage: "plus") {
                        Button("Empty layer", systemImage: "square.dashed") { model.addEmptyLayer() }
                        Button("Adjustment", systemImage: "slider.horizontal.3") { model.change(String(localized: "New adjustment")) { d in var layer = Layer(name: String(localized: "Adjustments"), content: .adjustment(AdjustParams())); layer.mask = d.selection; d.insert(layer) } }
                        Button("Merge visible", systemImage: "square.3.layers.3d.down.right") { model.mergeVisible() }
                    }
                }
            }
            .disabled(model.work != nil)
        }
        .alert("Rename layer", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Name", text: $name)
            Button("Cancel", role: .cancel) {}
            Button("Rename") { let id = renaming, clean = name.trimmingCharacters(in: .whitespacesAndNewlines); if !clean.isEmpty { model.change(String(localized: "Rename layer")) { $0.update(id) { $0.name = clean } } } }
        }
    }

    private func row(_ layer: Layer) -> some View {
        HStack(spacing: 12) {
            Button { model.change(String(localized: "Visibility")) { $0.update(layer.id) { $0.visible.toggle() } } } label: { Image(systemName: layer.visible ? "eye" : "eye.slash").frame(width: 28, height: 44) }
                .buttonStyle(.plain).foregroundStyle(layer.visible ? .primary : .secondary).accessibilityLabel(layer.visible ? "Hide layer" : "Show layer")
            if layer.clipped { Image(systemName: "arrow.turn.left.down").font(.caption).foregroundStyle(.secondary) }
            LayerThumbnail(model: model, layer: layer).frame(width: 44, height: 44).clipShape(.rect(cornerRadius: 8))
            VStack(alignment: .leading) {
                Text(verbatim: layer.name).lineLimit(1)
                HStack(spacing: 6) { if layer.mask != nil { Image(systemName: layer.maskEnabled ? "theatermasks.fill" : "theatermasks") }; if layer.locked { Image(systemName: "lock.fill") }; if layer.blend != .normal { Text(LocalizedStringKey(layer.blend.title)) } }.font(.caption2).foregroundStyle(.secondary)
            }
            Spacer()
            Menu("More", systemImage: "ellipsis") { actions(layer) }.labelStyle(.iconOnly)
        }
        .contentShape(Rectangle())
        .onTapGesture { model.document.activeID = layer.id }
        .listRowBackground(layer.id == model.document.activeID ? Color("AccentColor").opacity(0.25) : nil)
        .accessibilityAddTraits(layer.id == model.document.activeID ? .isSelected : [])
    }

    @ViewBuilder private func actions(_ layer: Layer) -> some View {
        Button("Rename", systemImage: "pencil") { name = layer.name; renaming = layer.id }
        Button("Duplicate", systemImage: "plus.square.on.square") { model.change(String(localized: "Duplicate layer")) { $0.duplicate(layer.id) } }
        Button(layer.locked ? "Unlock" : "Lock", systemImage: layer.locked ? "lock.open" : "lock") { model.change(String(localized: "Lock")) { $0.update(layer.id) { $0.locked.toggle() } } }
        Button(layer.clipped ? "Release clipping" : "Clip to the layer below", systemImage: "arrow.turn.left.down") { model.change(String(localized: "Clip")) { $0.update(layer.id) { $0.clipped.toggle() } } }.disabled(layer.id == model.document.layers.first?.id)
        if layer.mask == nil { Button(model.document.selection == nil ? "Add mask" : "Mask from selection", systemImage: "theatermasks") { model.maskFromSelection(layer.id) } } else {
            Button(layer.maskEnabled ? "Turn mask off" : "Turn mask on", systemImage: "theatermasks") { model.change(String(localized: "Mask")) { $0.update(layer.id) { $0.maskEnabled.toggle() } } }
            Button("Invert mask", systemImage: "circle.righthalf.filled") { model.edit(String(localized: "Invert mask")) { doc in var out = doc; out.update(layer.id) { $0.mask = $0.mask?.inverted() }; return out } }
            Button("Select from mask", systemImage: "lasso") { if let mask = layer.mask { model.select(mask, .replace) } }
            Button("Delete mask", systemImage: "theatermasks.circle") { model.change(String(localized: "Delete mask")) { $0.update(layer.id) { $0.mask = nil } } }
        }
        if !layer.isAdjustment {
            Button("Select its pixels", systemImage: "circle.dashed") { let renderer = model.renderer; model.edit(String(localized: "Select")) { doc in var out = doc; let pixels = Mask.opacity(renderer.baked(layer, doc)), mask = layer.maskEnabled ? layer.mask.map(pixels.times) ?? pixels : pixels; out.selection = mask.isEmpty ? nil : mask; return out } }
            if layer.bitmap == nil { Button("Turn into pixels", systemImage: "square.grid.3x3") { model.rasterize(layer.id) } }
        }
        Button("Merge down", systemImage: "square.and.arrow.down.on.square") { model.mergeDown(layer.id) }.disabled(layer.id == model.document.layers.first?.id)
        Button("Delete", systemImage: "trash", role: .destructive) { model.change(String(localized: "Delete layer")) { $0.remove(layer.id) } }.disabled(model.document.layers.count < 2)
    }
}

extension Blend {
    var title: String { rawValue.split(separator: "-").enumerated().map { $0 == 0 ? $1.capitalized : String($1) }.joined(separator: " ") }
}

private struct LayerThumbnail: View {
    let model: EditorModel
    let layer: Layer
    @State private var image: UIImage?

    var body: some View {
        ZStack {
            Rectangle().fill(.quaternary)
            switch layer.content {
            case .adjustment: Image(systemName: "slider.horizontal.3")
            case .text: Image(systemName: "textformat")
            case .shape: Image(systemName: "square.on.circle")
            case .raster: if let image { Image(uiImage: image).resizable().aspectRatio(contentMode: .fit) }
            }
        }
        .task(id: layer.content) {
            guard layer.bitmap != nil else { return }
            let renderer = model.renderer, layer = layer, doc = model.document
            image = await Task.detached {
                var one = doc, plain = layer
                plain.visible = true; plain.opacity = 1; plain.blend = .normal; plain.clipped = false; plain.mask = nil
                one.layers = [plain]
                return Pictures.cgImage(renderer.preview(one, side: 132), wideGamut: doc.wideGamut).map { UIImage(cgImage: $0) }
            }.value
        }
    }
}

struct HistoryPanel: View {
    let model: EditorModel
    var body: some View {
        NavigationStack {
            List {
                ForEach(Array(model.history.steps.enumerated().reversed()), id: \.element.id) { i, step in
                    Button { model.go(i) } label: { HStack { Text(LocalizedStringKey(step.name)); Spacer(); if i == model.history.index { Image(systemName: "checkmark") } } }
                        .foregroundStyle(i > model.history.index ? .secondary : .primary)
                }
            }
            .disabled(model.work != nil)
            .navigationTitle("History").toolbarTitleDisplayMode(.inline)
        }
    }
}

// MARK: - Export

enum ExportFormat: String, CaseIterable, Identifiable {
    case jpeg, heic, png, avif, jxl, tiff, bmp, exr, pdf, psd, vpdoc
    var id: String { rawValue }

    var title: String {
        switch self {
        case .jpeg: return "JPEG"
        case .jxl: return "JPEG XL"
        case .exr: return "OpenEXR"
        case .psd: return "Photoshop"
        case .vpdoc: return "Vault Photos"
        default: return rawValue.uppercased()
        }
    }

    var type: String? {
        switch self {
        case .jpeg: return "public.jpeg"
        case .heic: return "public.heic"
        case .png: return "public.png"
        case .avif: return "public.avif"
        case .jxl: return "public.jpeg-xl"
        case .tiff: return "public.tiff"
        case .bmp: return "com.microsoft.bmp"
        case .exr: return "com.ilm.openexr-image"
        case .pdf, .psd, .vpdoc: return nil
        }
    }

    var ending: String { self == .jpeg ? "jpg" : rawValue }
    var hasQuality: Bool { [.jpeg, .heic, .avif, .jxl].contains(self) }
    var keepsLayers: Bool { self == .psd || self == .vpdoc }
    var hasOpacity: Bool { ![.jpeg, .bmp, .pdf].contains(self) }
    /// What the Photos app takes.
    var fitsPhotos: Bool { [.jpeg, .heic, .png, .tiff, .avif, .jxl].contains(self) }

    /// Only what this iPhone can really write.
    static var available: [ExportFormat] { allCases.filter { $0.type.map(Pictures.writable.contains) ?? true } }

    func data(_ doc: EditorDocument, _ renderer: Renderer, quality: Double, origin: PhotoOrigin? = nil) throws -> Data {
        switch self {
        case .vpdoc: return try Vpdoc.write(doc, codec: renderer.codec)
        case .psd: return try Psd.write(doc, codec: renderer.codec)
        case .pdf:
            let image = renderer.merged(doc).onWhite, out = NSMutableData()
            var box = CGRect(x: 0, y: 0, width: doc.width, height: doc.height)
            guard let cg = Pictures.cgImage(image, wideGamut: doc.wideGamut), let consumer = CGDataConsumer(data: out as CFMutableData), let pdf = CGContext(consumer: consumer, mediaBox: &box, nil) else { throw FileProblem(errorDescription: String(localized: "The picture could not be written")) }
            pdf.beginPDFPage(nil); pdf.draw(cg, in: box); pdf.endPDFPage(); pdf.closePDF()
            return out as Data
        default:
            let image = renderer.merged(doc)
            guard let type, let cg = Pictures.cgImage(hasOpacity ? image : image.onWhite, wideGamut: doc.wideGamut) else { throw FileProblem(errorDescription: String(localized: "The picture could not be written")) }
            return try Pictures.encode(cg, type: type, quality: quality, origin: origin)
        }
    }
}

struct ExportPanel: View {
    @Environment(\.dismiss) private var dismiss
    let model: EditorModel
    @State private var format = ExportFormat.jpeg
    @State private var quality = 0.92
    @State private var name = ""
    @State private var busy = false
    @State private var saved = false
    @State private var problem: String?
    @State private var sharing: SharedFiles?

    var body: some View {
        NavigationStack {
            Form {
                TextField("Name", text: $name)
                Picker("Format", selection: $format) { ForEach(ExportFormat.available) { Text(verbatim: $0.title).tag($0) } }
                if format.hasQuality { ValueSlider(title: "Quality", value: $quality, range: 0.3...1, neutral: 0.92) }
                Section {
                    Button("Save to Photos", systemImage: "photo.badge.arrow.down") { make { data, origin in try await PhoneLibrary.add(data, origin: origin); saved = true } }.disabled(!format.fitsPhotos)
                    Button("Share or save to Files", systemImage: "square.and.arrow.up") {
                        make { data, _ in
                            let clean = name.replacingOccurrences(of: "/", with: "-"), url = try SharedFiles.folder().appending(path: "\(clean.isEmpty ? "Photo" : clean).\(format.ending)")
                            try data.write(to: url)
                            sharing = SharedFiles(urls: [url])
                        }
                    }
                } footer: {
                    if format == .psd { Text("Layers, masks and names are kept. Words, shapes and adjustments become pixels or are merged into the picture's preview.") }
                    else if format == .vpdoc { Text("Opens here and in the desktop app, with everything still editable.") }
                    else { Text("\(model.document.width) × \(model.document.height), layers merged. The original stays as it is.") }
                }
                if busy { HStack { ProgressView(); Text("Writing…") } }
                if saved { Label("Saved to Photos", systemImage: "checkmark.circle.fill").foregroundStyle(.green) }
                if let problem { Text(verbatim: problem).foregroundStyle(.red) }
            }
            .disabled(busy)
            .navigationTitle("Export").toolbarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", systemImage: "checkmark") { dismiss() } } }
        }
        .onAppear { name = model.document.name }
        .sheet(item: $sharing) { ShareSheet(files: $0) }
    }

    private func make(_ then: @escaping (Data, PhotoOrigin?) async throws -> Void) {
        busy = true; saved = false; problem = nil
        let renderer = model.renderer, format = format, quality = quality
        Task {
            defer { busy = false }
            // A brush stroke may still be on its way
            await model.settled()
            let doc = model.document, origin = PhotoOrigin(packed: doc.origin)
            do {
                let data = try await Task.detached(priority: .userInitiated) { try format.data(doc, renderer, quality: quality, origin: origin) }.value
                try await then(data, origin)
            } catch { problem = words(for: error) }
        }
    }
}
