import SwiftUI

@main
struct VaultPhotosApp: App {
    @State private var app = AppModel()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(app)
                .tint(Color("AccentColor"))
        }
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var scene

    var body: some View {
        @Bindable var app = app
        TabView(selection: $app.tab) {
            Tab("Library", systemImage: "photo.on.rectangle.angled", value: AppModel.Section.library) { LibraryView() }
            Tab("Collections", systemImage: "square.stack", value: AppModel.Section.collections) { CollectionsView() }
            if app.settings.pcLibrary { Tab(value: AppModel.Section.search, role: .search) { SearchView() } }
        }
        .tabBarMinimizeBehavior(.onScrollDown)
        .onOpenURL { url in app.open(url) }
        .editorHost(root: true)
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.protectedDataDidBecomeAvailableNotification)) { _ in if app.libraryLocked { app.loadLibrary() } }
        .onChange(of: scene) { if scene == .active && app.libraryLocked { app.loadLibrary() } }
        .alert("Continue your last edit?", isPresented: Binding(get: { app.recoverable != nil && app.editing == nil && app.problem == nil }, set: { _ in })) {
            Button("Continue") { app.editing = app.recoverable; app.recoverable = nil }
            Button("Delete it", role: .destructive) {
                if case .recovered(let file, _)? = app.recoverable?.source { app.dropRecovery(file) }
                app.recoverable = nil
            }
            Button("Later", role: .cancel) { app.recoverable = nil }
        } message: { Text("The app was closed before these changes were saved.") }
    }
}

/// Only the screen on top may present another. Each full screen registers here, and the last one shows the editor and the alerts.
private struct EditorHost: ViewModifier {
    @Environment(AppModel.self) private var app
    @State private var id = UUID()
    let root: Bool

    private var onTop: Bool { root ? app.hosts.isEmpty : app.hosts.last == id }

    func body(content: Content) -> some View {
        content
            .onAppear { if !root && !app.hosts.contains(id) { app.hosts.append(id) } }
            .fullScreenCover(item: Binding(get: { onTop ? app.editing : nil }, set: { if $0 == nil { app.editing = nil } })) { request in EditorScreen(request: request) }
            .problemAlert(when: onTop && app.editing == nil)
    }
}

private struct ProblemAlert: ViewModifier {
    @Environment(AppModel.self) private var app
    let when: Bool

    func body(content: Content) -> some View {
        content.alert("Something went wrong", isPresented: Binding(get: { when && app.problem != nil }, set: { if !$0 { app.problem = nil } })) {
            Button("OK") {}
        } message: { Text(verbatim: app.problem ?? "") }
    }
}

extension View {
    func editorHost(root: Bool = false) -> some View { modifier(EditorHost(root: root)) }
    func problemAlert(when: Bool) -> some View { modifier(ProblemAlert(when: when)) }
}
