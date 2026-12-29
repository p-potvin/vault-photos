import SwiftUI
import PhotosUI

struct EditorScreen: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let request: AppModel.EditRequest
    @State private var model: EditorModel?
    @State private var problem: String?

    var body: some View {
        ZStack {
            if let model { EditorView(model: model) }
            else if let problem {
                ContentUnavailableView {
                    Label("Can't open this", systemImage: "photo.badge.exclamationmark")
                } description: { Text(verbatim: problem) } actions: { Button("Close") { dismiss() }.buttonStyle(.glassProminent) }
            } else {
                ProgressView("Opening")
                    .overlay(alignment: .bottom) { Button("Cancel") { dismiss() }.buttonStyle(.glass).offset(y: 60) }
            }
        }
        .preferredColorScheme(.dark)
        .problemAlert(when: true)
        .task {
            guard model == nil else { return }
            do { model = try await EditorModel.open(request.source, app: app) } catch is CancellationError {} catch { problem = words(for: error) }
        }
    }
}

struct EditorView: View {
    enum Panel: String, Identifiable { case layers, history, export, resize, objects, words; var id: String { rawValue } }

    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scene
    @Bindable var model: EditorModel
    @State private var panel: Panel?
    @State private var leaving = false
    @State private var backgroundTask = UIBackgroundTaskIdentifier.invalid
    @State private var picking = false
    @State private var picked: PhotosPickerItem?

    var body: some View {
        VStack(spacing: 0) {
            topBar
            CanvasView(model: model, version: model.canvasVersion, viewport: model.viewport, showMask: model.showMask, cropAngle: model.cropAngle, coarse: model.adjusting, cropping: model.tool == .crop)
                .overlay { CanvasOverlay(model: model) }
                .overlay(alignment: .top) {
                    notices.onGeometryChange(for: CGRect.self) { $0.frame(in: .named("picture")) } action: { model.noticeArea = $0 }
                        .padding(.top, 10)
                }
                .coordinateSpace(.named("picture"))
                .clipped()
            ToolPanel(model: model, panel: $panel)
                .disabled(model.work != nil)
            toolBar
        }
        .background(Color(.systemBackground))
        .sheet(item: $panel) { panel in
            Group {
                switch panel {
                case .layers: LayersPanel(model: model)
                case .history: HistoryPanel(model: model)
                case .export: ExportPanel(model: model)
                case .resize: ResizePanel(model: model)
                case .objects: ObjectsPanel(model: model)
                case .words: WordsPanel(model: model)
                }
            }
            .presentationDetents([.medium, .large])
        }
        .sheet(item: Binding(get: { model.editingText.map(Named.init) }, set: { if $0 == nil { model.editingText = nil } })) { TextPanel(model: model, id: $0.id).presentationDetents([.medium, .large]) }
        .photosPicker(isPresented: $picking, selection: $picked, matching: .images)
        .onChange(of: picked) {
            guard let item = picked else { return }
            picked = nil
            Task {
                do { if let data = try await item.loadTransferable(type: Data.self) { model.addImage(data) } } catch { model.message = words(for: error) }
            }
        }
        .alert("Are you sure?", isPresented: $leaving) {
            Button("Save project") { save { close() } }
            Button("Discard Changes", role: .destructive) { close() }
            Button("Cancel", role: .cancel) {}
        } message: { Text("Your last changes are not saved.") }
        // The system may end the app in the background: unsaved work is saved first, or kept apart from the project
        .onChange(of: scene) { if scene == .background && model.dirty { saveInBackground() } }
        // Should anything but the Close button take this screen away, the work is still kept
        .onDisappear { if model.dirty { saveInBackground() } }
        .interactiveDismissDisabled()
        // The tools are at the bottom edge, where a swipe would leave the app: the first one there only shows the bar
        .defersSystemGestures(on: .bottom)
    }

    private struct Named: Identifiable { let id: String }

    private var topBar: some View {
        GlassEffectContainer {
            HStack(spacing: 8) {
                Button("Close", systemImage: "xmark") { leave() }
                Button { save {} } label: {
                    Label("Save project", systemImage: model.dirty ? "tray.and.arrow.down" : "checkmark")
                        .opacity(model.writing == nil ? 1 : 0).overlay { if model.writing != nil { ProgressView().controlSize(.small) } }
                }
                .disabled(!model.dirty || model.writing != nil)
                .accessibilityValue(model.writing != nil ? Text("Saving") : model.dirty ? Text("Not saved") : Text("Saved"))
                Spacer(minLength: 0)
                Button("Undo", systemImage: "arrow.uturn.backward") { model.undo() }.disabled(!model.canUndo)
                Button("Redo", systemImage: "arrow.uturn.forward") { model.redo() }.disabled(!model.canRedo)
                Button("Layers", systemImage: "square.3.layers.3d") { panel = .layers }
                Menu("More", systemImage: "ellipsis") {
                    Button("History", systemImage: "clock.arrow.circlepath") { panel = .history }
                    Divider()
                    Button("Place an image", systemImage: "photo.badge.plus") { picking = true }
                    Button("Image size", systemImage: "arrow.up.left.and.arrow.down.right.square") { panel = .resize }
                    Button("Fit to screen", systemImage: "arrow.up.left.and.down.right.magnifyingglass") { withAnimation { model.fit() } }
                }
                Button("Export", systemImage: "square.and.arrow.up") { panel = .export }.buttonStyle(.glassProminent).disabled(model.work != nil)
            }
            .labelStyle(.iconOnly).buttonStyle(.glass).buttonBorderShape(.circle)
        }
        .padding(.horizontal, 14).padding(.vertical, 6)
    }

    @ViewBuilder private var notices: some View {
        VStack(spacing: 8) {
            if let saved = model.savedNote {
                Label { Text(verbatim: saved) } icon: { Image(systemName: "checkmark.circle.fill").foregroundStyle(.green) }
                    .font(.subheadline.weight(.medium)).padding(.horizontal, 16).frame(height: 40).glassEffect(.regular, in: .capsule)
            }
            if let work = model.work {
                HStack(spacing: 12) {
                    ProgressView()
                    Text(work.title).font(.subheadline.weight(.medium))
                    Button { model.stop() } label: { Text("Stop").font(.subheadline.weight(.semibold)).padding(.horizontal, 10).frame(height: 44).contentShape(Rectangle()) }
                }
                .padding(.leading, 16).padding(.trailing, 6).frame(height: 44).glassEffect(.regular, in: .capsule)
            }
            if let message = model.message {
                Button { model.message = nil } label: {
                    HStack(alignment: .top, spacing: 12) { Text(verbatim: message).font(.footnote).multilineTextAlignment(.leading); Image(systemName: "xmark").font(.footnote.weight(.semibold)) }
                        .padding(14).glassEffect(.regular, in: .rect(cornerRadius: 16)).contentShape(Rectangle())
                }
                .buttonStyle(.plain).padding(.horizontal, 20).accessibilityHint("Closes this message")
            }
            if model.reduced {
                Button { model.reduced = false } label: { Text("Opened at 24 megapixels: the original is larger than the iPhone can edit").font(.caption).padding(12).glassEffect(.regular, in: .capsule).contentShape(Rectangle()) }.buttonStyle(.plain)
            }
        }
        .animation(.snappy, value: model.message)
        .animation(.snappy, value: model.savedNote)
        .sensoryFeedback(.success, trigger: model.savedNote) { $1 != nil }
    }

    private var toolBar: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 2) {
                ForEach(Tool.allCases) { tool in
                    Button { withAnimation(.snappy) { model.tool = tool } } label: {
                        VStack(spacing: 4) {
                            Image(systemName: tool.icon).font(.system(size: 19)).frame(height: 24)
                            Text(tool.title).font(.caption2)
                        }
                        .frame(width: 66, height: 52)
                        .foregroundStyle(model.tool == tool ? Color("AccentColor") : Color.primary)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(model.tool == tool ? .isSelected : [])
                }
            }
            .padding(.horizontal, 10)
        }
        .sidewaysOnly()
        .glassEffect(.regular, in: .capsule)
        .padding(.horizontal, 10).padding(.vertical, 4)
        .disabled(model.work != nil)
    }

    private func close() { model.close(); dismiss() }

    /// Closes without a question when nothing would be lost: what isn't saved yet is saved first, if it is to be by itself.
    private func leave() {
        guard model.dirty else { return close() }
        guard model.app.settings.autosave else { return leaving = true }
        Task {
            do {
                // Something may still be changed while it is written
                while model.dirty { try await model.saveProject(asked: false) }
                close()
            } catch { model.message = words(for: error); leaving = true }
        }
    }

    private func save(_ then: @escaping () -> Void) {
        Task {
            do { try await model.saveProject(); then() } catch { model.message = words(for: error) }
        }
    }

    private func saveInBackground() {
        endBackgroundTask()
        backgroundTask = UIApplication.shared.beginBackgroundTask { endBackgroundTask() }
        Task {
            await model.keep()
            endBackgroundTask()
        }
    }

    private func endBackgroundTask() {
        guard backgroundTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(backgroundTask)
        backgroundTask = .invalid
    }
}

// MARK: - Parts panels share

/// A slider with its name and value; a double tap on the name puts it back.
struct ValueSlider: View {
    let title: LocalizedStringKey
    @Binding var value: Double
    let range: ClosedRange<Double>
    var neutral = 0.0
    var whole = false
    var moving: (Bool) -> Void = { _ in }

    var body: some View {
        HStack(spacing: 10) {
            Text(title).font(.footnote).frame(width: 104, alignment: .leading).lineLimit(2)
                .contentShape(Rectangle()).onTapGesture(count: 2) { value = neutral; moving(false) }
            Slider(value: $value, in: range) { moving($0) }
                .accessibilityLabel(Text(title))
            Text(value, format: .number.precision(.fractionLength(whole ? 0 : 2))).font(.caption.monospacedDigit()).foregroundStyle(.secondary).frame(width: 44, alignment: .trailing)
        }
        .frame(minHeight: 34)
    }
}

/// A row of choices that scrolls sideways.
struct Chips<Item: Identifiable & Equatable>: View {
    let items: [Item]
    @Binding var chosen: Item
    let label: (Item) -> (LocalizedStringKey, String?)

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 6) {
                ForEach(items) { item in
                    let (title, icon) = label(item)
                    Button { chosen = item } label: { HStack(spacing: 5) { if let icon { Image(systemName: icon) }; Text(title) }.font(.footnote.weight(.medium)).padding(.horizontal, 12).frame(height: 34)
                        .background(chosen == item ? AnyShapeStyle(Color("AccentColor")) : AnyShapeStyle(.quaternary), in: .capsule).foregroundStyle(chosen == item ? Color.white : Color.primary) }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(chosen == item ? .isSelected : [])
                }
            }
            .padding(.horizontal, 14)
        }
        .sidewaysOnly()
    }
}

/// Puts sliders back: this page's, or every page's. Undo takes it back.
struct ResetMenu: View {
    @Bindable var model: EditorModel
    let page: AdjustParams.Part
    let all: [AdjustParams.Part]

    var body: some View {
        Menu("Reset", systemImage: "arrow.counterclockwise") {
            if all.count > 1 {
                Button("Reset this page") { reset([page]) }
                Button("Reset every page", role: .destructive) { reset(all) }
            } else { Button("Reset", role: .destructive) { reset(all) } }
        }
        .labelStyle(.iconOnly).font(.footnote).buttonStyle(.bordered).buttonBorderShape(.circle)
        .disabled(model.params == clean(all))
    }

    private func clean(_ parts: [AdjustParams.Part]) -> AdjustParams { var p = model.params; p.reset(parts); return p }

    private func reset(_ parts: [AdjustParams.Part]) {
        guard model.params != clean(parts) else { return }
        model.params = clean(parts)
        model.adjusting = false
        model.commit(String(localized: "Reset"))
    }
}

/// Puts the values of a tool back.
struct ResetButton: View {
    let action: () -> Void
    var body: some View { Button("Reset", systemImage: "arrow.counterclockwise", action: action).labelStyle(.iconOnly).font(.footnote).buttonStyle(.bordered).buttonBorderShape(.circle) }
}

/// Buttons that act at once, side by side.
struct ActionRow<Content: View>: View {
    @ViewBuilder let content: () -> Content
    var body: some View {
        ScrollView(.horizontal) { HStack(spacing: 8) { content() }.buttonStyle(.bordered).buttonBorderShape(.capsule).font(.footnote).controlSize(.regular).padding(.horizontal, 14) }.sidewaysOnly()
    }
}
