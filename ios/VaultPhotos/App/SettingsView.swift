import SwiftUI
import UniformTypeIdentifiers

struct SettingsView: View {
    enum Check: Equatable { case none, checking, ok, failed(String) }

    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var gateway = ""
    @State private var vision = ""
    @State private var gatewayCheck = Check.none
    @State private var visionCheck = Check.none
    @State private var importing = false
    @State private var imported: Int?
    @State private var importProblem: String?

    var body: some View {
        @Bindable var app = app
        NavigationStack {
            Form {
                Section {
                    Toggle("Show the PC's library", isOn: $app.settings.pcLibrary)
                    if app.settings.pcLibrary { field("Photo library", $gateway, gatewayCheck) }
                    field("Vision service", $vision, visionCheck)
                    Button("Save and check") { save() }
                        .disabled(gatewayCheck == .checking || visionCheck == .checking)
                } header: { Text("Your PC") } footer: {
                    Text("The app shows the photos on this iPhone. With the PC's library on, its photos, people, places and search show too; the PC gives them to its owner's devices only. The Vision service does the heavy edits: it only takes pictures and gives no access to the PC's files. Both are reached over Tailscale, on ports 8750 and 7717.")
                }
                if app.settings.pcLibrary { Section {
                    Toggle("SFW only", isOn: $app.settings.safeOnly)
                } footer: { Text("Shows only photos from the PC that its tagger marked safe, and hides the NSFW people galleries. Photos on this iPhone are not tagged and always show.") } }
                Section("Display") {
                    Stepper("Tiles in a row: \(app.settings.columns)", value: $app.settings.columns, in: 1...9)
                    Toggle("Square tiles", isOn: $app.settings.squareTiles)
                    Stepper("Seconds per slide: \(Int(app.settings.slideSeconds))", value: $app.settings.slideSeconds, in: 2...20, step: 1)
                }
                Section {
                    Toggle("Save projects automatically", isOn: $app.settings.autosave)
                } header: { Text("Editor") } footer: { Text("A few seconds after each change, and when you close the editor. Without it, closing asks first.") }
                if app.settings.pcLibrary { Section {
                    Button("Import from the desktop app") { importing = true }
                    if let imported { Text("\(imported) photos added to your favourites, hidden photos and albums") }
                    if let importProblem { Text(verbatim: importProblem).foregroundStyle(.red) }
                } footer: { Text("Pick the desktop app's settings.json. Its favourites, hidden photos and albums are added to this iPhone's.") } }
                Section {
                    LabeledContent("Version", value: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "")
                }
            }
            .navigationTitle("Settings")
            .toolbarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", systemImage: "checkmark") { dismiss() } } }
        }
        .onAppear { gateway = app.settings.gateway; vision = app.settings.vision }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.json]) { result in
            do {
                let url = try result.get(), scoped = url.startAccessingSecurityScopedResource()
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                imported = try app.personal.importDesktop(Data(contentsOf: url))
                importProblem = nil
            } catch { importProblem = words(for: error) }
        }
    }

    private func field(_ title: LocalizedStringKey, _ text: Binding<String>, _ check: Check) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.footnote).foregroundStyle(.secondary)
            HStack {
                TextField(title, text: text).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                switch check {
                case .none: EmptyView()
                case .checking: ProgressView()
                case .ok: Image(systemName: "checkmark.circle.fill").foregroundStyle(.green).accessibilityLabel("Connected")
                case .failed: Image(systemName: "xmark.circle.fill").foregroundStyle(.red).accessibilityLabel("Not connected")
                }
            }
            if case .failed(let message) = check { Text(verbatim: message).font(.footnote).foregroundStyle(.red) }
        }
    }

    private func save() {
        app.settings.gateway = gateway
        app.settings.vision = vision
        visionCheck = .checking
        gatewayCheck = app.settings.pcLibrary ? .checking : .none
        if app.settings.pcLibrary { Task { do { _ = try await app.gateway().facets(); gatewayCheck = .ok } catch { gatewayCheck = .failed(words(for: error)) } } }
        Task { do { try await app.vision().health(); visionCheck = .ok } catch { visionCheck = .failed(words(for: error)) } }
    }
}
