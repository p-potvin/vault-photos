import SwiftUI

private struct BrushSliders: View {
    @Bindable var model: EditorModel
    var opacity = true
    var body: some View {
        VStack(spacing: 0) {
            ValueSlider(title: "Size", value: $model.brushSize, range: 2...200, neutral: 40, whole: true)
            ValueSlider(title: "Hardness", value: $model.brushHardness, range: 0...1, neutral: 0.6)
            if opacity { ValueSlider(title: "Opacity", value: $model.brushOpacity, range: 0.02...1, neutral: 1) }
        }
        .padding(.horizontal, 16)
    }
}

struct MovePanel: View {
    @Bindable var model: EditorModel
    var body: some View {
        VStack(spacing: 10) {
            Text(hint).font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center).padding(.horizontal, 24)
            ActionRow {
                Button("Flip horizontally", systemImage: "arrow.left.and.right") { turn(.scale(-1, 1), String(localized: "Flip")) }
                Button("Flip vertically", systemImage: "arrow.up.and.down") { turn(.scale(1, -1), String(localized: "Flip")) }
                Button("Rotate 90°", systemImage: "rotate.right") { turn(.rotation(.pi / 2), String(localized: "Rotate")) }
                Button("Centre", systemImage: "scope") { center() }
                Button("Original size", systemImage: "1.magnifyingglass") { model.change(String(localized: "Transform")) { $0.update($0.activeID) { $0.transform = .identity } } }
            }
            .disabled(!model.fingerDraws)
        }
        .frame(maxHeight: .infinity)
    }

    private var hint: LocalizedStringKey {
        guard let layer = model.document.active else { return "Tap a layer in the picture to choose it" }
        if layer.locked { return "This layer is locked" }
        if layer.isAdjustment { return "An adjustment covers the whole picture. Tap something in it to choose another layer." }
        return "Drag to move, pinch to scale and turn, tap to choose another layer"
    }

    private func turn(_ t: Affine, _ name: String) {
        guard let layer = model.document.active, let image = model.renderer.content(layer) else { return }
        let middle = layer.transform.apply(Point(Double(image.width) / 2, Double(image.height) / 2))
        model.change(name) { $0.update(layer.id) { $0.transform = $0.transform.then(t.around(middle)) } }
    }

    private func center() {
        guard let layer = model.document.active, let image = model.renderer.content(layer) else { return }
        let d = model.document.center - layer.transform.apply(Point(Double(image.width) / 2, Double(image.height) / 2))
        model.change(String(localized: "Move")) { $0.update(layer.id) { $0.transform = $0.transform.then(.translation(d.x.rounded(), d.y.rounded())) } }
    }
}

struct SelectPanel: View {
    @Bindable var model: EditorModel
    @Binding var panel: EditorView.Panel?
    @State private var refining = false
    @State private var ranging = false

    var body: some View {
        VStack(spacing: 8) {
            Chips(items: SelectMode.allCases, chosen: $model.selectMode) { (LocalizedStringKey($0.rawValue), $0.icon) }
            Picker("Combine", selection: $model.combine) {
                Image(systemName: "square").tag(Mask.Combine.replace).accessibilityLabel("New selection")
                Image(systemName: "plus.square").tag(Mask.Combine.add).accessibilityLabel("Add")
                Image(systemName: "minus.square").tag(Mask.Combine.subtract).accessibilityLabel("Subtract")
                Image(systemName: "square.on.square.intersection.dashed").tag(Mask.Combine.intersect).accessibilityLabel("Intersect")
            }
            .pickerStyle(.segmented).padding(.horizontal, 16)
            if model.selectMode == .wand {
                HStack { ValueSlider(title: "Tolerance", value: $model.tolerance, range: 0...255, neutral: 32, whole: true); Toggle("Connected", isOn: $model.contiguous).labelsHidden().accessibilityLabel("Connected pixels only") }.padding(.horizontal, 16)
            } else if model.selectMode == .brush {
                ValueSlider(title: "Size", value: $model.brushSize, range: 2...200, neutral: 40, whole: true).padding(.horizontal, 16)
            }
            ActionRow {
                Button("Subject", systemImage: "person.and.background.dotted") { model.selectSubject(refine: false) }
                Button("Objects…", systemImage: "square.dashed.inset.filled") { panel = .objects }
                Button("Words…", systemImage: "text.magnifyingglass") { panel = .words }
                Button("Colours and tones…", systemImage: "eyedropper.halffull") { ranging = true }
            }
            if model.document.selection != nil {
                ActionRow {
                    Button("Select and Mask…", systemImage: "circle.dashed.rectangle") { refining = true }
                    Button("Invert", systemImage: "circle.righthalf.filled.inverse") { model.changeSelection(String(localized: "Invert")) { $0.inverted() } }
                    Button("Remove", systemImage: "sparkles") { model.removeSelected() }
                    Button("Fill", systemImage: "paintbrush") { model.fillSelected() }
                    Button("Copy to layer", systemImage: "square.on.square") { model.copyToLayer(cut: false) }
                    Button("Cut to layer", systemImage: "scissors") { model.copyToLayer(cut: true) }
                    Button("Mask layer", systemImage: "theatermasks") { if let id = model.document.activeID { model.maskFromSelection(id) } }
                    Button("Delete", systemImage: "trash") { model.deleteSelected() }
                    Button("Save selection", systemImage: "bookmark") { model.change(String(localized: "Save selection")) { d in if let mask = d.selection { d.savedSelections.append(SavedSelection(name: String(localized: "Selection \(d.savedSelections.count + 1)"), mask: mask)) } } }
                    Toggle("Show in red", systemImage: "circle.fill", isOn: $model.showMask).toggleStyle(.button)
                    Button("Deselect", systemImage: "xmark") { model.deselect() }
                }
            } else {
                ActionRow {
                    Button("All", systemImage: "square.dashed.inset.filled") { let d = model.document; model.select(Mask(width: d.width, height: d.height, fill: 255), .replace) }
                    ForEach(model.document.savedSelections) { saved in
                        Menu { Button("Load") { model.select(saved.mask, .replace) }; Button("Delete", role: .destructive) { model.change(String(localized: "Delete selection")) { $0.savedSelections.removeAll { $0.id == saved.id } } } } label: { Label { Text(verbatim: saved.name) } icon: { Image(systemName: "bookmark.fill") } }
                    }
                }
            }
        }
        .frame(maxHeight: .infinity)
        .sheet(isPresented: $refining) { RefinePanel(model: model).presentationDetents([.height(330)]).presentationBackgroundInteraction(.enabled) }
        .sheet(isPresented: $ranging) { RangePanel(model: model).presentationDetents([.height(300)]) }
    }
}

/// Select and Mask: the picture shows each change, and only Done keeps it.
private struct RefinePanel: View {
    @Environment(\.dismiss) private var dismiss
    let model: EditorModel
    @State private var start: Mask?
    @State private var refine = Mask.Refine()
    @State private var shown = false
    @State private var kept = false

    var body: some View {
        NavigationStack {
            VStack(spacing: 2) {
                ValueSlider(title: "Smooth", value: $refine.smooth, range: 0...40)
                ValueSlider(title: "Feather", value: $refine.feather, range: 0...100)
                ValueSlider(title: "Contrast", value: $refine.contrast, range: 0...1)
                ValueSlider(title: "Move edge", value: $refine.shift, range: -1...1)
                HStack {
                    Button("Border") { if let start { self.start = start.border(12); refine = Mask.Refine() } }
                    Button("Hair and fur", systemImage: "sparkles") { keep(); model.refineHair() }
                }
                .buttonStyle(.bordered).buttonBorderShape(.capsule).font(.footnote).padding(.top, 6)
            }
            .padding(.horizontal, 18)
            .navigationTitle("Select and Mask").toolbarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", systemImage: "xmark") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Done", systemImage: "checkmark") { keep() } }
            }
        }
        .onAppear { start = model.document.selection; shown = model.showMask; model.showMask = true }
        .onDisappear { if !kept { model.document.selection = model.history.current.selection }; model.showMask = shown }
        .task(id: Key(mask: start, refine: refine)) {
            guard let start else { return }
            try? await Task.sleep(for: .milliseconds(60))
            guard !Task.isCancelled else { return }
            let refine = refine, out = await Task.detached(priority: .userInitiated) { start.refined(refine) }.value
            if !Task.isCancelled && !kept { model.document.selection = out }
        }
    }
    private struct Key: Equatable { var mask: Mask?; var refine: Mask.Refine }

    /// Worked out from the sliders as they stand: the picture may still show the step before.
    private func keep() {
        kept = true
        if let start {
            let refine = refine
            model.edit(String(localized: "Select and Mask")) { doc in
                var out = doc
                let mask = start.refined(refine)
                out.selection = mask.isEmpty ? nil : mask
                return out
            }
        }
        dismiss()
    }
}

private struct RangePanel: View {
    enum Kind: String, CaseIterable, Identifiable { case color = "Colour", highlights = "Highlights", midtones = "Midtones", shadows = "Shadows", luminosity = "Luminosity"; var id: String { rawValue } }
    @Environment(\.dismiss) private var dismiss
    @Bindable var model: EditorModel
    @State private var kind = Kind.color
    @State private var fuzziness = 40.0

    var body: some View {
        NavigationStack {
            VStack(spacing: 12) {
                Chips(items: Kind.allCases, chosen: $kind) { (LocalizedStringKey($0.rawValue), nil) }
                if kind == .color { ColorPicker("Colour to find", selection: $model.color, supportsOpacity: false) }
                if kind != .luminosity { ValueSlider(title: "Fuzziness", value: $fuzziness, range: 1...200, neutral: 40, whole: true) }
                Button("Select") {
                    let sample = RGB(model.color), renderer = model.renderer, kind = kind, fuzziness = fuzziness, mode = model.combine
                    model.edit(String(localized: "Select range"), "Selecting") { doc in
                        let image = renderer.merged(doc), found: Mask
                        switch kind {
                        case .color: found = .colorRange(image, samples: [sample], fuzziness: fuzziness)
                        case .highlights: found = .tones(image, .highlights, fuzziness: fuzziness)
                        case .midtones: found = .tones(image, .midtones, fuzziness: fuzziness)
                        case .shadows: found = .tones(image, .shadows, fuzziness: fuzziness)
                        case .luminosity: found = .luminosity(image)
                        }
                        var out = doc
                        let all = doc.selection.map { $0.combined(with: found, mode) } ?? found
                        out.selection = all.isEmpty ? nil : all
                        return out
                    }
                    dismiss()
                }
                .buttonStyle(.glassProminent)
            }
            .padding(.horizontal, 18)
            .navigationTitle("Colours and tones").toolbarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel", systemImage: "xmark") { dismiss() } } }
        }
    }
}

struct ObjectsPanel: View {
    @Environment(\.dismiss) private var dismiss
    let model: EditorModel
    @State private var found: [(VisionClient.Detection, scale: Double)]?
    @State private var problem: String?

    var body: some View {
        NavigationStack {
            List {
                if let problem { Text(verbatim: problem).foregroundStyle(.secondary) }
                else if let found {
                    if found.isEmpty { Text("Nothing was recognised. Tap things in the picture instead.") }
                    ForEach(Array(found.enumerated()), id: \.offset) { _, item in
                        Button { choose(item.0, item.scale) } label: { LabeledContent { Text(item.0.confidence, format: .percent.precision(.fractionLength(0))) } label: { Text(verbatim: item.0.label) } }.foregroundStyle(.primary)
                    }
                } else { HStack { ProgressView(); Text("Looking at the picture…") } }
            }
            .navigationTitle("Objects").toolbarTitleDisplayMode(.inline)
        }
        .task { do { found = try await model.objects() } catch is CancellationError {} catch { problem = words(for: error) } }
    }

    private func choose(_ item: VisionClient.Detection, _ scale: Double) {
        guard item.bbox.count == 4 else { return }
        dismiss()
        model.selectObject(in: Point(item.bbox[0], item.bbox[1]) * (1 / scale), Point(item.bbox[2], item.bbox[3]) * (1 / scale))
    }
}

/// Words as something to look for, and the words written in the picture.
struct WordsPanel: View {
    @Environment(\.dismiss) private var dismiss
    let model: EditorModel
    @State private var asked = ""
    @State private var lines: [EditorModel.FoundText]?
    @State private var chosen = Set<UUID>()
    @State private var problem: String?

    private var picked: [EditorModel.FoundText] { (lines ?? []).filter { chosen.contains($0.id) } }

    var body: some View {
        NavigationStack {
            List {
                Section("Select by describing") {
                    HStack {
                        TextField("the red car, the sky, her hat", text: $asked).onSubmit(find)
                        Button("Select", action: find).disabled(asked.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }
                Section("Text in the picture") {
                    if let problem { Text(verbatim: problem).foregroundStyle(.secondary) }
                    else if let lines {
                        if lines.isEmpty { Text("No text found") }
                        ForEach(lines) { line in
                            Button { if !chosen.insert(line.id).inserted { chosen.remove(line.id) } } label: { HStack { Text(verbatim: line.text); Spacer(); if chosen.contains(line.id) { Image(systemName: "checkmark") } } }
                                .foregroundStyle(.primary).accessibilityAddTraits(chosen.contains(line.id) ? .isSelected : [])
                        }
                    } else { HStack { ProgressView(); Text("Reading…") } }
                }
                if let lines, !lines.isEmpty {
                    Section {
                        Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = picked.map(\.text).joined(separator: "\n") }
                        Button("Select", systemImage: "lasso") { model.select(model.textMask(picked), .replace); model.tool = .select; dismiss() }
                        Button("Remove from the picture", systemImage: "sparkles") { model.select(model.textMask(picked), .replace); model.removeSelected(); dismiss() }
                    }
                    .disabled(chosen.isEmpty)
                }
            }
            .navigationTitle("Words").toolbarTitleDisplayMode(.inline)
        }
        .task { do { lines = try await model.findText() } catch { problem = words(for: error) } }
    }

    private func find() {
        let text = asked.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        model.tool = .select
        model.selectWords(text); dismiss()
    }
}

struct CropPanel: View {
    private struct Ratio: Identifiable, Equatable { let id: String; let value: Double? }
    @Bindable var model: EditorModel
    @Binding var panel: EditorView.Panel?

    private var ratios: [Ratio] {
        [Ratio(id: "Free", value: nil), Ratio(id: "Original", value: Double(model.document.width) / Double(model.document.height)), Ratio(id: "1:1", value: 1), Ratio(id: "4:3", value: 4 / 3), Ratio(id: "3:4", value: 3 / 4), Ratio(id: "3:2", value: 1.5), Ratio(id: "2:3", value: 2 / 3), Ratio(id: "16:9", value: 16 / 9), Ratio(id: "9:16", value: 9 / 16), Ratio(id: "5:4", value: 1.25), Ratio(id: "4:5", value: 0.8)]
    }

    var body: some View {
        VStack(spacing: 10) {
            Chips(items: ratios, chosen: Binding(get: { ratios.first { $0.value == model.cropRatio } ?? ratios[0] }, set: { model.setCropRatio($0.value) })) { (LocalizedStringKey($0.id), nil) }
            ValueSlider(title: "Straighten", value: Binding(get: { model.cropAngle }, set: { model.setCropAngle($0) }), range: -45...45).padding(.horizontal, 16)
            ActionRow {
                Button("Crop", systemImage: "checkmark") { model.applyCrop() }.buttonStyle(.borderedProminent)
                Button("Rotate left", systemImage: "rotate.left") { model.canvasChange("Rotating", String(localized: "Rotate")) { $0.rotateLeft() } }
                Button("Rotate right", systemImage: "rotate.right") { model.canvasChange("Rotating", String(localized: "Rotate")) { $0.rotateRight() } }
                Button("Flip horizontally", systemImage: "arrow.left.and.right") { model.canvasChange("Flipping", String(localized: "Flip")) { $0.flip(horizontal: true) } }
                Button("Flip vertically", systemImage: "arrow.up.and.down") { model.canvasChange("Flipping", String(localized: "Flip")) { $0.flip(horizontal: false) } }
                Button("Image size…", systemImage: "arrow.up.left.and.arrow.down.right.square") { panel = .resize }
                Button("Reset", systemImage: "arrow.counterclockwise") { model.cropRatio = nil; model.resetCrop() }
            }
        }
        .frame(maxHeight: .infinity)
    }
}

struct ResizePanel: View {
    @Environment(\.dismiss) private var dismiss
    let model: EditorModel
    @State private var width = 0
    @State private var height = 0
    private var ratio: Double { Double(model.document.width) / Double(model.document.height) }
    private var fits: Bool { width > 0 && height > 0 && width <= 16_000 && height <= 16_000 && width * height <= EditorModel.largestPixels }

    var body: some View {
        NavigationStack {
            Form {
                LabeledContent("Width") { TextField("Width", value: Binding(get: { width }, set: { width = $0; height = Int((Double($0) / ratio).rounded()) }), format: .number.grouping(.never)).keyboardType(.numberPad).multilineTextAlignment(.trailing) }
                LabeledContent("Height") { TextField("Height", value: Binding(get: { height }, set: { height = $0; width = Int((Double($0) * ratio).rounded()) }), format: .number.grouping(.never)).keyboardType(.numberPad).multilineTextAlignment(.trailing) }
                Section { HStack { ForEach([25, 50, 200], id: \.self) { k in Button("\(k) %") { width = model.document.width * k / 100; height = model.document.height * k / 100 }.frame(maxWidth: .infinity) } }.buttonStyle(.borderless) } footer: {
                    if !fits { Text("The iPhone can hold up to 50 megapixels") } else { Text("To enlarge with added detail, use Upscale under AI.") }
                }
            }
            .navigationTitle("Image size").toolbarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", systemImage: "xmark") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Resize", systemImage: "checkmark") { let w = width, h = height; model.canvasChange("Resizing", String(localized: "Image size")) { $0.resize(width: w, height: h) }; dismiss() }.disabled(!fits) }
            }
        }
        .onAppear { width = model.document.width; height = model.document.height }
    }
}

struct RetouchPanel: View {
    @Bindable var model: EditorModel
    var body: some View {
        VStack(spacing: 6) {
            HStack(spacing: 0) {
                ResetButton { model.resetBrush() }.padding(.leading, 14)
                Chips(items: RetouchMode.allCases, chosen: $model.retouchMode) { (LocalizedStringKey($0.rawValue), $0.icon) }
            }
            if [.dodge, .burn].contains(model.retouchMode) {
                Picker("Tones", selection: $model.toneRange) { Text("Shadows").tag(Retouch.Range.shadows); Text("Midtones").tag(Retouch.Range.midtones); Text("Highlights").tag(Retouch.Range.highlights) }.pickerStyle(.segmented).padding(.horizontal, 16)
            } else if model.retouchMode == .clone {
                HStack { Text(model.cloneSource == nil ? "Tap where to copy from" : "Paint where it should go"); if model.cloneSource != nil { Button("New source") { model.cloneSource = nil } } }.font(.footnote)
            } else if model.retouchMode == .remove { Text("Paint over what should go. The PC fills it in.").font(.footnote).foregroundStyle(.secondary) }
            else if model.retouchMode == .redEye { Text("Tap a red eye, or drag around it").font(.footnote).foregroundStyle(.secondary) }
            BrushSliders(model: model, opacity: ![.remove, .redEye].contains(model.retouchMode))
        }
    }
}

struct PaintPanel: View {
    @Bindable var model: EditorModel
    var body: some View {
        VStack(spacing: 6) {
            HStack(spacing: 0) {
                ResetButton { model.resetBrush() }.padding(.leading, 14)
                ColorPicker("Colour", selection: $model.color, supportsOpacity: false).labelsHidden().padding(.leading, 8)
                if [.gradient, .radial].contains(model.paintMode) { ColorPicker("Second colour", selection: $model.secondColor, supportsOpacity: false).labelsHidden().padding(.leading, 8) }
                Chips(items: PaintMode.allCases, chosen: $model.paintMode) { (LocalizedStringKey($0.rawValue), $0.icon) }
            }
            switch model.paintMode {
            case .bucket: HStack { ValueSlider(title: "Tolerance", value: $model.tolerance, range: 0...255, neutral: 32, whole: true); Toggle("Connected", isOn: $model.contiguous).labelsHidden().accessibilityLabel("Connected pixels only") }.padding(.horizontal, 16); opacity
            case .gradient, .radial: Text("Drag from the first colour to the second").font(.footnote).foregroundStyle(.secondary); opacity
            case .eyedropper: Text("Tap a colour in the picture").font(.footnote).foregroundStyle(.secondary)
            default: BrushSliders(model: model)
            }
            Spacer(minLength: 0)
        }
    }
    private var opacity: some View { ValueSlider(title: "Opacity", value: $model.brushOpacity, range: 0.02...1, neutral: 1).padding(.horizontal, 16) }
}

struct TextToolPanel: View {
    @Bindable var model: EditorModel
    var body: some View {
        VStack(spacing: 12) {
            Text("Tap words to edit them, drag to move, pinch to scale and turn").font(.footnote).foregroundStyle(.secondary)
            HStack {
                Button("Add text", systemImage: "plus") { model.addText() }.buttonStyle(.borderedProminent)
                if case .text? = model.document.active?.content { Button("Edit", systemImage: "pencil") { model.editingText = model.document.activeID }.buttonStyle(.bordered) }
            }
            .buttonBorderShape(.capsule)
        }
        .frame(maxHeight: .infinity)
    }
}

/// The words of a text layer, or a callout's label.
struct TextPanel: View {
    @Environment(\.dismiss) private var dismiss
    @Bindable var model: EditorModel
    let id: String
    @FocusState private var typing: Bool

    private var spec: Binding<TextSpec> {
        Binding(get: { if case .text(let s)? = model.document.layers.first(where: { $0.id == id })?.content { return s } else { return TextSpec() } },
                set: { new in model.document.update(id) { $0.content = .text(new); $0.name = String((new.text.split(separator: "\n").first ?? "Text").prefix(40)) } })
    }
    private var label: Binding<String> {
        Binding(get: { if case .shape(let s)? = model.document.layers.first(where: { $0.id == id })?.content { return s.label } else { return "" } },
                set: { new in model.document.update(id) { if case .shape(var s) = $0.content { s.label = new; $0.content = .shape(s) } } })
    }
    private var isText: Bool { if case .text? = model.document.layers.first(where: { $0.id == id })?.content { return true } else { return false } }

    var body: some View {
        NavigationStack {
            Form {
                if isText {
                    TextField("Text", text: spec.text, axis: .vertical).lineLimit(1...6).focused($typing)
                    Picker("Font", selection: spec.font) { Text("System").tag("System"); ForEach(UIFont.familyNames.sorted(), id: \.self) { Text(verbatim: $0).tag($0) } }
                    HStack {
                        Toggle("Bold", systemImage: "bold", isOn: spec.bold); Toggle("Italic", systemImage: "italic", isOn: spec.italic)
                        Spacer()
                        Picker("Alignment", selection: spec.align) { Image(systemName: "text.alignleft").tag("left"); Image(systemName: "text.aligncenter").tag("center"); Image(systemName: "text.alignright").tag("right") }.pickerStyle(.segmented).frame(width: 140)
                    }
                    .toggleStyle(.button).labelStyle(.iconOnly).buttonStyle(.borderless)
                    ValueSlider(title: "Size", value: spec.size, range: 8...Double(max(400, model.document.height / 2)), neutral: 96, whole: true)
                    color("Colour", spec.color)
                    ValueSlider(title: "Outline", value: spec.strokeWidth, range: 0...max(20, spec.size.wrappedValue / 4))
                    color("Outline colour", spec.strokeColor)
                } else { TextField("Label", text: label).focused($typing) }
            }
            .navigationTitle("Text").toolbarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", systemImage: "checkmark") { dismiss() } } }
        }
        .onAppear { typing = true }
        .onDisappear { model.commit(String(localized: "Text")) }
    }

    private func color(_ title: LocalizedStringKey, _ css: Binding<String>) -> some View {
        ColorPicker(title, selection: Binding(get: { Color(UIColor(css: css.wrappedValue)) }, set: { css.wrappedValue = UIColor($0).css }), supportsOpacity: false)
    }
}

extension ShapeSpec.Kind {
    var title: String { switch self { case .rect: return "Rectangle"; case .ellipse: return "Ellipse"; case .line: return "Line"; case .arrow: return "Arrow"; case .callout: return "Callout" } }
    var icon: String { switch self { case .rect: return "rectangle"; case .ellipse: return "circle"; case .line: return "line.diagonal"; case .arrow: return "arrow.up.right"; case .callout: return "text.bubble" } }
}

struct ShapePanel: View {
    @Bindable var model: EditorModel
    var body: some View {
        VStack(spacing: 8) {
            Chips(items: ShapeSpec.Kind.allCases, chosen: $model.shape) { (LocalizedStringKey($0.title), $0.icon) }
            HStack {
                ColorPicker("Line", selection: $model.color, supportsOpacity: false).fixedSize()
                Spacer()
                Toggle("Filled", isOn: $model.shapeFilled).fixedSize()
                if model.shapeFilled { ColorPicker("Fill colour", selection: $model.secondColor, supportsOpacity: false).labelsHidden() }
            }
            .font(.footnote).padding(.horizontal, 16)
            ValueSlider(title: "Line width", value: $model.shapeWidth, range: 1...40, neutral: 8, whole: true).padding(.horizontal, 16)
        }
        .frame(maxHeight: .infinity)
    }
}

struct PathPanel: View {
    @Bindable var model: EditorModel
    var body: some View {
        VStack(spacing: 8) {
            Text("Tap for corners, drag for curves, tap the first point to close").font(.footnote).foregroundStyle(.secondary)
            ActionRow {
                Button("Finish path", systemImage: "checkmark") { model.finishPath() }.disabled(model.pen.count < 2)
                Button("Take back a point", systemImage: "delete.left") { model.penClosed = false; _ = model.pen.popLast() }.disabled(model.pen.isEmpty)
                Button("Make a selection", systemImage: "lasso") { if let path = model.finishPath() { model.selectPath(path) } }.disabled(model.pen.count < 3)
            }
            ActionRow {
                ForEach(model.document.paths, id: \.id) { path in
                    Menu {
                        Button("Make a selection", systemImage: "lasso") { model.selectPath(path) }
                        Button("Stroke with the brush", systemImage: "paintbrush.pointed") { model.strokePath(path) }
                        Button("Delete", systemImage: "trash", role: .destructive) { model.change(String(localized: "Delete path")) { $0.paths.removeAll { $0.id == path.id } } }
                    } label: { Text(verbatim: path.name) }
                }
            }
            if !model.document.paths.isEmpty { HStack { ValueSlider(title: "Brush size", value: $model.brushSize, range: 2...200, neutral: 40, whole: true); ColorPicker("Colour", selection: $model.color, supportsOpacity: false).labelsHidden() }.padding(.horizontal, 16) }
        }
        .frame(maxHeight: .infinity)
    }
}

struct AIPanel: View {
    enum Page: String, CaseIterable, Identifiable {
        case prompt = "Describe", background = "Background", hair = "Hair", skin = "Skin", faces = "Faces", upscale = "Upscale", detail = "Detail", noise = "Noise", blur = "Lens blur", select = "Find"
        var id: String { rawValue }
        var icon: String { switch self { case .prompt: return "text.bubble"; case .background: return "person.and.background.dotted"; case .hair: return "comb"; case .skin: return "face.smiling"; case .faces: return "person.crop.square"; case .upscale: return "arrow.up.left.and.arrow.down.right"; case .detail: return "sparkle"; case .noise: return "circle.grid.3x3"; case .blur: return "camera.aperture"; case .select: return "text.magnifyingglass" } }
    }

    @Bindable var model: EditorModel
    @Binding var panel: EditorView.Panel?
    @State private var page = Page.background
    @State private var models: VisionClient.Models?
    @State private var fineEdges = true
    @State private var hair = 0.5
    @State private var portrait = VisionClient.Portrait()
    @State private var faceModel = ""
    @State private var faceStrength = 0.8
    @State private var fidelity = 0.7
    @State private var upscaler = ""
    @State private var strength = 0.6
    @State private var blur = 18.0
    @State private var words = ""

    private func reset() { hair = 0.5; portrait = VisionClient.Portrait(); faceStrength = 0.8; fidelity = 0.7; strength = 0.6; blur = 18; faceModel = ""; upscaler = "" }

    /// The PC says what it has: without a model for this, the page says so instead of failing at the end.
    private var canEdit: Bool { models.map { !($0.categories["edit"] ?? []).isEmpty } ?? true }

    private func ids(_ words: [String]) -> [String] { (models?.categories ?? [:]).filter { key, _ in words.contains { key.lowercased().contains($0) } }.flatMap { $0.value.map(\.id) }.sorted() }

    var body: some View {
        VStack(spacing: 8) {
            HStack(spacing: 0) {
                ResetButton { reset() }.padding(.leading, 14)
                Chips(items: Page.allCases, chosen: $page) { (LocalizedStringKey($0.rawValue), $0.icon) }
            }
            VStack(spacing: 6) {
                switch page {
                case .prompt:
                    TextField("What should change?", text: $words, axis: .vertical).lineLimit(1...2).textFieldStyle(.roundedBorder).font(.subheadline).submitLabel(.done)
                    Text(!canEdit ? "The PC has no model for this yet" : model.document.selection == nil ? "Changes the whole picture. Select a part first to change only that." : "Changes only what is selected").font(.caption).foregroundStyle(.secondary)
                    go("Change it") { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil); model.editWithWords(words) }
                        .disabled(!canEdit || words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                case .background:
                    Toggle("Fine edges for hair and fur", isOn: $fineEdges).font(.footnote)
                    go("Remove background") { model.removeBackground(refine: fineEdges) }
                case .hair:
                    ValueSlider(title: "Reach", value: $hair, range: 0...1, neutral: 0.5)
                    go("Fix flyaway hair") { model.fixHair(strength: hair) }
                case .skin:
                    ScrollView { VStack(spacing: 0) {
                        ValueSlider(title: "Smooth skin", value: $portrait.skin, range: 0...1, neutral: 0.45); ValueSlider(title: "Blemishes", value: $portrait.blemishes, range: 0...1, neutral: 0.25)
                        ValueSlider(title: "Eyes", value: $portrait.eyes, range: 0...1, neutral: 0.25); ValueSlider(title: "Teeth", value: $portrait.teeth, range: 0...1, neutral: 0.25); ValueSlider(title: "Lips", value: $portrait.lips, range: 0...1)
                    } }
                    go("Retouch") { model.retouchPortrait(portrait) }
                case .faces:
                    choice("Model", $faceModel, ids(["face"]))
                    ValueSlider(title: "Strength", value: $faceStrength, range: 0...1, neutral: 0.8)
                    HStack { ValueSlider(title: "True to original", value: $fidelity, range: 0...1, neutral: 0.7); go("Restore") { model.restoreFaces(model: faceModel.isEmpty ? "codeformer" : faceModel, strength: faceStrength, fidelity: fidelity) } }
                case .upscale:
                    choice("Model", $upscaler, ids(["upscal", "super"]))
                    HStack { ForEach([2.0, 4.0], id: \.self) { k in go("\(Int(k))×") { model.upscale(k, model: upscaler.isEmpty ? nil : upscaler) } } }
                    Text(model.upscaleLimit < 4 ? "Up to \(model.upscaleLimit.formatted(.number.precision(.fractionLength(1))))× fits on the iPhone. The layers are merged." : "The layers are merged.").font(.caption).foregroundStyle(.secondary)
                case .detail:
                    ValueSlider(title: "Strength", value: $strength, range: 0...1, neutral: 0.6)
                    go("Enhance detail") { model.enhanceDetail(strength) }
                case .noise:
                    ValueSlider(title: "Strength", value: $strength, range: 0...1, neutral: 0.6)
                    go("Remove noise") { model.denoise(strength) }
                case .blur:
                    ValueSlider(title: "Blur", value: $blur, range: 2...60, neutral: 18, whole: true)
                    go("Blur the background") { model.blurBackground(blur, focus: nil) }
                case .select:
                    HStack { go("Objects…") { panel = .objects }; go("Words…") { panel = .words } }
                    if model.document.selection != nil { go("Remove what is selected") { model.removeSelected() } }
                }
            }
            .padding(.horizontal, 16)
            Spacer(minLength: 0)
        }
        .task { models = try? await model.app.vision().models() }
    }

    private func go(_ title: LocalizedStringKey, _ action: @escaping () -> Void) -> some View { Button(title, action: action).buttonStyle(.glassProminent).font(.subheadline.weight(.semibold)) }

    @ViewBuilder private func choice(_ title: LocalizedStringKey, _ chosen: Binding<String>, _ ids: [String]) -> some View {
        if !ids.isEmpty { Picker(title, selection: chosen) { Text("Recommended").tag(""); ForEach(ids, id: \.self) { Text(verbatim: $0).tag($0) } }.font(.footnote) }
    }
}
