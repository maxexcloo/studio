import PhotosUI
import StudioKit
import SwiftUI
import UniformTypeIdentifiers

/// A way of giving a character a picture of the person's own, and for which place; without a role it is
/// the picture the character starts from.
struct PictureAsk: Equatable {
  enum Way { case choose, photos, files }
  let role: CharacterRole?
  let way: Way
}

/// One of a character's pictures. What can be done to it is in the bar under them all, or beside it.
struct PictureTile: View {
  @Environment(Session.self) private var session
  let role: CharacterRole?
  var chosen = false
  @Binding var preview: Int?
  @Binding var ask: PictureAsk?
  let tapped: () -> Void

  @State private var targeted = false

  private var maker: CharacterMaker { session.maker }
  private var picture: Int? { maker.picture(role) }
  private var running: Bool { role.map(maker.running) ?? false }

  var body: some View {
    let state = maker.state(role)
    VStack(spacing: 6) {
      Button(action: tapped) { tile }
        .buttonStyle(.plain)
        .contextMenu { PictureActions(role: role, preview: $preview, ask: $ask) }
        .accessibilityLabel(role.title)
        .accessibilityValue(state)
        .accessibilityAddTraits(chosen ? .isSelected : [])
      if role != nil {
        Text(state.isEmpty ? role.title : "\(role.title) · \(state)")
          .font(.caption)
          .foregroundStyle(chosen ? .primary : .secondary)
          .multilineTextAlignment(.center)
          .accessibilityHidden(true)
      }
    }
    .dropDestination(for: PickedPicture.self) { files, _ in
      guard let file = files.first else { return false }
      Task { await maker.upload(file.url, for: role) }
      return true
    } isTargeted: {
      targeted = $0
    }
  }

  private var tile: some View {
    Cover(id: picture, ratio: 3 / 4, whole: role?.sheet == true, symbol: running ? "sparkles" : "photo.badge.plus")
      .overlay {
        if running, let role { MakingOverlay(job: maker.job(role), preview: maker.job(role).flatMap { maker.previews[$0.id] }) }
      }
      .clipShape(.rect(cornerRadius: 12))
      .overlay {
        if targeted || chosen { RoundedRectangle(cornerRadius: 12).strokeBorder(.tint, lineWidth: 3) }
      }
      .contentShape(.rect(cornerRadius: 12))
      .hoverEffectIfPossible()
  }
}

/// What can be done to a picture: made, chosen, uploaded, taken back, taken away or opened.
struct PictureActions: View {
  @Environment(Session.self) private var session
  let role: CharacterRole?
  @Binding var preview: Int?
  @Binding var ask: PictureAsk?

  private var maker: CharacterMaker { session.maker }

  var body: some View {
    let picture = maker.picture(role)
    if let role, maker.running(role) {
      Button("Stop", systemImage: "stop.fill", role: .destructive) { Task { await maker.stop(role) } }
        .disabled(maker.job(role) == nil)
        .accessibilityLabel("Stop \(role.title)")
    } else {
      if let role, maker.can(role) {
        Button(picture == nil ? "Make" : "Make Again", systemImage: picture == nil ? "sparkles" : "arrow.clockwise") { maker.make(role) }
          .accessibilityLabel(picture == nil ? "Make \(role.title)" : "Make \(role.title) Again")
      }
      Button("Choose…", systemImage: "photo.on.rectangle") { ask = PictureAsk(role: role, way: .choose) }
        .accessibilityLabel("Choose \(role.title)")
      Menu("Upload", systemImage: "square.and.arrow.up") {
        Button("From Photos…", systemImage: "photo.on.rectangle.angled") { ask = PictureAsk(role: role, way: .photos) }
        Button("From Files…", systemImage: "folder") { ask = PictureAsk(role: role, way: .files) }
      }
      .menuIndicator(.hidden)
      .accessibilityLabel("Upload \(role.title)")
      if let role, let before = maker.making?.before[role] {
        Button("Undo", systemImage: "arrow.uturn.backward") { withAnimation { maker.making?.place(role, before) } }
          .accessibilityLabel("Undo \(role.title)")
      }
      if let picture {
        Button("Open", systemImage: "arrow.up.left.and.arrow.down.right") { preview = picture }
          .accessibilityLabel("Open \(role.title)")
        Button("Remove", systemImage: "trash", role: .destructive) {
          withAnimation { if let role { maker.making?.place(role, nil) } else { maker.making?.start(from: nil) } }
        }
        .accessibilityLabel("Remove \(role.title)")
      }
    }
  }
}

extension View {
  /// Shows the ways of giving a picture as they are asked for.
  func givesPictures(_ ask: Binding<PictureAsk?>) -> some View { modifier(PictureGiving(ask: ask)) }
}

private struct PictureGiving: ViewModifier {
  @Environment(Session.self) private var session
  @Binding var ask: PictureAsk?
  @State private var photo: PhotosPickerItem?
  /// The place last asked for, as a picker closes before it says what was picked.
  @State private var role: CharacterRole?

  func body(content: Content) -> some View {
    content
      .onChange(of: ask) { if let ask { role = ask.role } }
      .photosPicker(isPresented: shown(.photos), selection: $photo, matching: .images, preferredItemEncoding: .compatible)
      .onChange(of: photo) {
        guard let chosen = photo else { return }
        photo = nil
        Task { [role] in
          await session.perform {
            if let file = try await chosen.loadTransferable(type: PickedPicture.self) { await session.maker.upload(file.url, for: role) }
          }
        }
      }
      .fileImporter(isPresented: shown(.files), allowedContentTypes: [.image]) { result in
        if case .success(let file) = result { Task { [role] in await session.maker.upload(file, for: role) } }
      }
      .sheet(isPresented: shown(.choose)) {
        PictureChooser(title: "Choose \(role.title)") { [role] item in Task { await session.maker.use(item, for: role) } }
      }
  }

  private func shown(_ way: PictureAsk.Way) -> Binding<Bool> {
    Binding { ask?.way == way } set: { if !$0, ask?.way == way { ask = nil } }
  }
}

extension Optional<CharacterRole> {
  /// What a place is called; the one a character starts from has no role.
  var title: String { self?.title ?? "Picture" }
}

extension CharacterMaker {
  func picture(_ role: CharacterRole?) -> Int? { role.map { making?.pictures[$0] } ?? making?.source }

  func state(_ role: CharacterRole?) -> String {
    guard let role else { return "" }
    if making?.queue.contains(role) == true { return "Waiting" }
    if running(role) { return "Making" }
    return job(role)?.status == "failed" ? "Failed" : ""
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
