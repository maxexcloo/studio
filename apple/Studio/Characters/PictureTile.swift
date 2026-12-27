import PhotosUI
import StudioKit
import SwiftUI
import UniformTypeIdentifiers

/// One picture of a character with what can be done to it underneath: made, chosen, uploaded or taken
/// away. Its tap opens it, or chooses one. Without a role it is the picture the character starts from.
struct PictureTile: View {
  @Environment(Session.self) private var session
  let role: CharacterRole?
  @Binding var preview: Int?

  @State private var choosing = false
  @State private var picking = false
  @State private var importing = false
  @State private var photo: PhotosPickerItem?
  @State private var targeted = false

  private var maker: CharacterMaker { session.maker }
  private var picture: Int? { role.map { maker.making?.pictures[$0] } ?? maker.making?.source }
  private var running: Bool { role.map(maker.running) ?? false }
  private var title: String { role?.title ?? "Picture" }

  var body: some View {
    VStack(spacing: 6) {
      Button {
        if let picture { preview = picture } else { choosing = true }
      } label: {
        tile
      }
      .buttonStyle(.plain)
      .disabled(running)
      .contextMenu { items }
      .accessibilityLabel(title)
      .accessibilityValue(state)
      .accessibilityHint(picture == nil ? "Chooses a picture." : "Opens the picture.")
      if role != nil {
        Text(state.isEmpty ? title : "\(title) · \(state)")
          .font(.caption)
          .foregroundStyle(.secondary)
          .multilineTextAlignment(.center)
          .accessibilityHidden(true)
      }
      HStack(spacing: 0) { buttons.frame(maxWidth: .infinity, minHeight: 36) }
        .labelStyle(.iconOnly)
        .buttonStyle(.borderless)
    }
    .dropDestination(for: PickedPicture.self) { files, _ in
      guard let file = files.first else { return false }
      Task { await maker.upload(file.url, for: role) }
      return true
    } isTargeted: {
      targeted = $0
    }
    .photosPicker(isPresented: $picking, selection: $photo, matching: .images, preferredItemEncoding: .compatible)
    .onChange(of: photo) {
      guard let chosen = photo else { return }
      photo = nil
      Task {
        await session.perform {
          if let file = try await chosen.loadTransferable(type: PickedPicture.self) { await maker.upload(file.url, for: role) }
        }
      }
    }
    .fileImporter(isPresented: $importing, allowedContentTypes: [.image]) { result in
      if case .success(let file) = result { Task { await maker.upload(file, for: role) } }
    }
    .sheet(isPresented: $choosing) {
      PictureChooser(title: "Choose \(title)") { item in Task { await maker.use(item, for: role) } }
    }
  }

  private var state: String {
    guard let role else { return "" }
    if maker.making?.queue.contains(role) == true { return "Waiting" }
    if running { return "Making" }
    if maker.job(role)?.status == "failed" { return "Failed" }
    return ""
  }

  /// What is done most, always in view.
  @ViewBuilder private var buttons: some View {
    if running, let role {
      Button("Stop \(title)", systemImage: "stop.fill", role: .destructive) { Task { await maker.stop(role) } }
        .disabled(maker.job(role) == nil)
    } else {
      if let role, maker.can(role) {
        Button(
          picture == nil ? "Make \(title)" : "Make \(title) Again", systemImage: picture == nil ? "sparkles" : "arrow.clockwise"
        ) {
          maker.make(role)
        }
      }
      Button("Choose \(title)", systemImage: "photo.on.rectangle") { choosing = true }
      Menu("Upload \(title)", systemImage: "photo.badge.plus") {
        Button("From Photos…", systemImage: "photo.on.rectangle.angled") { picking = true }
        Button("From Files…", systemImage: "folder") { importing = true }
      }
      .menuIndicator(.hidden)
      if let role, let before = maker.making?.before[role] {
        Button("Undo \(title)", systemImage: "arrow.uturn.backward") { withAnimation { maker.making?.place(role, before) } }
      } else if picture != nil {
        Button("Remove \(title)", systemImage: "trash") {
          withAnimation { if let role { maker.making?.place(role, nil) } else { maker.making?.start(from: nil) } }
        }
      }
    }
  }

  @ViewBuilder private var items: some View {
    if running, let role {
      Button("Stop", systemImage: "stop.fill", role: .destructive) { Task { await maker.stop(role) } }
        .disabled(maker.job(role) == nil)
    } else {
      if let picture {
        Section { Button("Open", systemImage: "arrow.up.left.and.arrow.down.right") { preview = picture } }
      }
      Section {
        if let role, maker.can(role) {
          Button(picture == nil ? "Make" : "Make Again", systemImage: picture == nil ? "sparkles" : "arrow.clockwise") {
            maker.make(role)
          }
        }
        Button("Choose…", systemImage: "photo.on.rectangle") { choosing = true }
        Button("Upload From Photos…", systemImage: "photo.badge.plus") { picking = true }
        Button("Upload File…", systemImage: "square.and.arrow.up") { importing = true }
      }
      Section {
        if let role, let before = maker.making?.before[role] {
          Button("Undo", systemImage: "arrow.uturn.backward") { withAnimation { maker.making?.place(role, before) } }
        }
        if picture != nil {
          Button("Remove", systemImage: "trash", role: .destructive) {
            withAnimation { if let role { maker.making?.place(role, nil) } else { maker.making?.start(from: nil) } }
          }
        }
      }
    }
  }

  private var tile: some View {
    Cover(id: picture, ratio: 3 / 4, whole: role?.sheet == true, symbol: running ? "sparkles" : "photo.badge.plus")
      .overlay {
        if running, let role { MakingOverlay(job: maker.job(role), preview: maker.job(role).flatMap { maker.previews[$0.id] }) }
      }
      .clipShape(.rect(cornerRadius: 12))
      .overlay {
        if targeted { RoundedRectangle(cornerRadius: 12).strokeBorder(.tint, lineWidth: 3) }
      }
      .contentShape(.rect(cornerRadius: 12))
      .hoverEffectIfPossible()
  }
}

/// How a picture looks so far, with how far along it is.
private struct MakingOverlay: View {
  let job: StoreJob?
  let preview: CGImage?

  var body: some View {
    ZStack {
      if let preview {
        Color.clear.overlay {
          Image(decorative: preview, scale: 1).resizable().aspectRatio(contentMode: .fill)
        }
        .clipped()
      } else {
        Rectangle().fill(.regularMaterial)
      }
      if let progress = job?.progress, progress > 0 {
        ProgressView(value: Double(progress), total: 100)
          .padding(10)
          .frame(maxHeight: .infinity, alignment: .bottom)
      } else {
        ProgressView()
      }
    }
  }
}

/// A picture from Photos, Files or another app, copied to a temporary file.
nonisolated struct PickedPicture: Transferable, Sendable {
  let url: URL

  static var transferRepresentation: some TransferRepresentation {
    FileRepresentation(importedContentType: .image) { received in
      let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      let copy = folder.appending(path: received.file.lastPathComponent)
      try FileManager.default.copyItem(at: received.file, to: copy)
      return PickedPicture(url: copy)
    }
  }
}

extension View {
  fileprivate func hoverEffectIfPossible() -> some View {
    #if os(iOS)
      hoverEffect(.highlight)
    #else
      self
    #endif
  }
}

/// A picture seen whole, without leaving what it belongs to.
struct PicturePreview: View {
  @Environment(\.dismiss) private var dismiss
  let id: Int

  var body: some View {
    NavigationStack {
      GeometryReader { space in
        MediaImage(id: id, variant: .display, size: space.size, fill: false)
      }
      .ignoresSafeArea(edges: .bottom)
      .accessibilityElement()
      .accessibilityLabel("Picture")
      .accessibilityAddTraits(.isImage)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
      }
    }
    #if os(macOS)
      .frame(width: 640, height: 640)
    #endif
  }
}
