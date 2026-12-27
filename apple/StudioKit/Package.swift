// swift-tools-version: 6.4
import PackageDescription

let package = Package(
  name: "StudioKit",
  platforms: [.iOS(.v27), .macOS(.v27)],
  products: [.library(name: "StudioKit", targets: ["StudioKit"])],
  targets: [
    .target(name: "StudioKit"),
    .testTarget(name: "StudioKitTests", dependencies: ["StudioKit"]),
  ],
  swiftLanguageModes: [.v6]
)
