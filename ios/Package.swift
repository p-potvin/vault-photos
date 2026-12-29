// swift-tools-version: 5.9
// Only for testing VaultPhotos/Core without a Mac: cd ios && swift test. The app itself is built from project.yml.
import PackageDescription

let package = Package(
    name: "VaultPhotos",
    targets: [
        .target(name: "VaultPhotos", path: "VaultPhotos/Core"),
        .testTarget(name: "VaultPhotosTests", dependencies: ["VaultPhotos"], path: "Tests", exclude: ["desktop-colors.json"]),
    ]
)
