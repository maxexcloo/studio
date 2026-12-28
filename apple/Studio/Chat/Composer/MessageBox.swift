import PhotosUI
import StudioKit
import SwiftUI

/// The message box: what to say, what to send with it, and how the chat is set up.
struct MessageBox: View {
  @Environment(ChatStore.self) private var store
  @Environment(Session.self) private var session
  @Environment(ThreadSheets.self) private var sheets
  @Environment(\.horizontalSizeClass) private var sizeClass
  let thread: ChatThread
  @Bindable var box: ChatBox
  let sent: () -> Void

  @FocusState private var focused: Bool
  @State private var sheet: Sheet?
  @State private var picksPhotos = false
  @State private var picksFiles = false
  @State private var shoots = false
  @State private var photos: [PhotosPickerItem] = []

  enum Sheet: Identifiable {
    case models, gallery, characters, instructions, preset
    var id: Self { self }
  }

  var body: some View {
    VStack(spacing: 8) {
      Suggestions(thread: thread, box: box) { focused = true }
      VStack(alignment: .leading, spacing: 6) {
        let attached = box.readable
        if !attached.isEmpty {
          ScrollView(.horizontal) {
            HStack(spacing: 8) { ForEach(attached) { AttachmentChip(attachment: $0, remove: box.remove) } }
          }
          .scrollIndicators(.hidden)
        }
        TextField(thread.kept ? "Offline" : thread.isNew && !box.hint.isEmpty ? box.hint : "Message Studio", text: $box.text, axis: .vertical)
          .textFieldStyle(.plain).lineLimit(1...8).focused($focused)
          .padding(.horizontal, 6).padding(.top, 4)
          .accessibilityLabel("Message").accessibilityIdentifier("message")
          .onKeyPress(phases: .down, action: press)
        controls
      }
      .boxed()
    }
    .disabled(thread.kept || thread.state == .missing)
    .pasteDestination(for: ChatPaste.self) { box.attach(files: $0.map(\.file)) }
    #if os(iOS)
      .fullScreenCover(isPresented: $shoots) {
        Camera(type: .image) { shot in Task { await session.perform { await box.attach(try shot.get().url) } } }.ignoresSafeArea()
      }
    #endif
    .photosPicker(isPresented: $picksPhotos, selection: $photos, maxSelectionCount: 10, matching: .images)
    .onChange(of: photos) {
      box.attach(photos: photos)
      photos = []
    }
    .fileImporter(isPresented: $picksFiles, allowedContentTypes: types, allowsMultipleSelection: true) { result in
      if case .success(let files) = result { box.attach(files: files) }
    }
    .sheet(item: $sheet) { sheet in
      sheetView(sheet).environment(session).environment(store)
    }
    .onChange(of: box.focusAsked) { focused = true }
    .onAppear {
      #if os(macOS)
        focused = true
      #endif
    }
  }

  private var types: [UTType] {
    (thread.model?.images == true ? [.image] : []) + (thread.model?.documents == true ? [.pdf] : [])
      + [.text, .json, .xml, .yaml, .sourceCode, .commaSeparatedText, .tabSeparatedText, .log]
  }

  private var controls: some View {
    HStack(spacing: 4) {
      Menu("Attach Files", systemImage: "plus") {
        if thread.model?.images == true {
          Button("Photos", systemImage: "photo.on.rectangle") { picksPhotos = true }
          #if os(iOS)
            if Camera.here { Button("Camera", systemImage: "camera") { shoots = true } }
          #endif
          Button("Studio Gallery", systemImage: "square.grid.2x2") { sheet = .gallery }
        }
        Button("Files", systemImage: "folder") { picksFiles = true }
        Button("Paste", systemImage: "doc.on.clipboard") { box.paste() }
      }
      .controlIcon()
      Menu("Chat Settings", systemImage: "slider.horizontal.3") { settings }
        .controlIcon(on: !box.setup.instructions.isEmpty || !box.setup.variety.isEmpty)
        .accessibilityIdentifier("setup")
      let kept = box.kept.compactMap { id in store.characters.first { $0.id == id } }
      Button { sheet = .characters } label: {
        if kept.isEmpty {
          Image(systemName: "person.crop.circle")
        } else {
          HStack(spacing: -8) { ForEach(kept, id: \.id) { CharacterFace(character: $0, side: 24) } }
        }
      }
      .controlIcon()
      .accessibilityLabel("Characters").accessibilityValue(kept.map(\.name).joined(separator: ", "))
      Spacer(minLength: 4)
      modelChip
      StopButton(thread: thread)
      Button("Send", systemImage: "arrow.up") { send() }
        .labelStyle(.iconOnly).fontWeight(.semibold).prominent(glass: false).buttonBorderShape(.circle)
        .disabled(!box.ready).accessibilityIdentifier("send")
    }
  }

  private var modelChip: some View {
    let setup = box.setup
    let preset = store.presets.first { $0.setup.matches(setup) }
    return Button { sheet = .models } label: {
      HStack(spacing: 3) {
        Text(preset?.name ?? thread.model?.name ?? "Model").lineLimit(1)
        Image(systemName: "chevron.up.chevron.down").font(.caption2)
      }
      .font(.subheadline).foregroundStyle(.secondary).frame(minHeight: 36).contentShape(.rect)
    }
    .buttonStyle(.plain).modifier(HeldByReply(thread: thread))
    .accessibilityLabel("Model").accessibilityValue(preset?.name ?? thread.model?.name ?? "")
  }

  @ViewBuilder private var settings: some View {
    let presets = store.presets.filter { preset in store.offered(keeping: thread.model?.id ?? "").contains { $0.id == preset.saved.model } }
    if !presets.isEmpty {
      Menu("Presets", systemImage: "bookmark") {
        ForEach(presets) { preset in
          Toggle(isOn: Binding { preset.setup.matches(box.setup) } set: { _ in box.setup = preset.setup }) {
            Text(preset.name)
            if preset.everyone { Text("Everyone") }
          }
        }
      }
    }
    Button { sheet = .instructions } label: {
      Text("Instructions…")
      Text(box.setup.instructions.isEmpty ? "None" : CallWords.clip(box.setup.instructions.replacing("\n", with: " · "), 60))
      Image(systemName: "text.quote")
    }
    // A picker makes a choice of each line; a toggle keeps the second under the first.
    Menu("Variety", systemImage: "dice") {
      ForEach(ChatVariety.allCases) { variety in
        Toggle(isOn: Binding { box.setup.variety == variety.rawValue } set: { _ in box.setup.variety = variety.rawValue }) {
          Text(variety.title)
          Text(variety.about)
        }
      }
    }
    if !store.servers.isEmpty {
      Menu("Tools", systemImage: "powerplug") {
        ForEach(store.servers, id: \.id) { server in
          Toggle(server.name, isOn: Binding { box.setup.servers.contains(server.id) } set: { on in
            let listed = box.setup.servers.filter { id in id != server.id && store.servers.contains { $0.id == id } }
            box.setup.servers = on ? listed + [server.id] : listed
          })
        }
      }
    }
    Section { Button("Save as Preset…", systemImage: "bookmark.fill") { sheet = .preset } }
  }

  @ViewBuilder private func sheetView(_ sheet: Sheet) -> some View {
    switch sheet {
    case .models:
      ChatModelPicker(title: "Model", chosen: thread.model?.id ?? "", setup: $box.setup) { box.setup.model = $0 }
    case .gallery: GalleryAttachments(box: box)
    case .characters: CharacterPicker(kept: $box.kept)
    case .instructions:
      TextSheet(title: "Standing Instructions", hint: "Every reply in this chat follows them.", text: box.setup.instructions) { box.setup.instructions = $0 }
    case .preset:
      let setup = box.setup
      PresetForm(
        title: "Save as Preset", hint: "Adds this chat's model and settings to the model picker; a preset with the same name is replaced.",
        preset: StoreChatPresetInput(
          instructions: setup.instructions, model: setup.model, name: "", servers: setup.servers, thinking: setup.thinking, variety: setup.variety),
        offers: true)
    }
  }

  private func send(steering: Bool = false) {
    guard box.ready else { return }
    sent()
    Task { await box.send(steering: steering) }
  }

  /// Return sends from a keyboard, Shift starts a line and Option steers; from an empty box Escape
  /// stops the reply and ↑ edits the last message. Tab moves to the newest result, which F and D rate.
  private func press(_ key: KeyPress) -> KeyPress.Result {
    switch key.key {
    case .return where !key.modifiers.contains(.shift):
      send(steering: key.modifiers.contains(.option) && thread.running)
      return .handled
    case .tab where key.modifiers.isEmpty:
      focused = false
      guard let newest = thread.results.last else { return .handled }
      Task {
        sheets.focusing = newest
        try? await Task.sleep(for: .milliseconds(200))
        sheets.focusing = nil
      }
      return .handled
    case .escape where box.text.isEmpty && thread.running:
      thread.stop()
      return .handled
    case .upArrow where box.text.isEmpty && !thread.running:
      guard let last = thread.lastSaid else { return .ignored }
      thread.editing = last.id
      return .handled
    default: return .ignored
    }
  }
}

extension View {
  /// The glass a message is written on, in Chat and Iterate alike.
  func boxed() -> some View { padding(10).glassEffect(.regular, in: .rect(cornerRadius: 26)) }

  /// An icon in the message box, with a full-sized place to press.
  fileprivate func controlIcon(on: Bool = false) -> some View {
    labelStyle(.iconOnly).menuIndicator(.hidden).font(.body.weight(.medium))
      .foregroundStyle(on ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
      .buttonStyle(.plain).frame(minWidth: 36, minHeight: 36).contentShape(.rect).fixedSize()
  }
}

/// How far the pictures in one request differ from one another.
enum ChatVariety: String, CaseIterable, Identifiable {
  case low
  case medium = ""
  case high

  var id: String { rawValue }

  var title: String {
    switch self {
    case .low: "Low"
    case .medium: "Medium"
    case .high: "High"
    }
  }

  var about: String {
    switch self {
    case .low: "Close variations of one idea."
    case .medium: "A distinct prompt for each."
    case .high: "Different subjects & looks."
    }
  }
}

private struct AttachmentChip: View {
  @Environment(\.displayScale) private var scale
  let attachment: ChatAttachment
  let remove: (ChatAttachment) -> Void

  var body: some View {
    HStack(spacing: 8) {
      ZStack {
        if let id = attachment.picture {
          MediaImage(id: id, size: CGSize(width: 40, height: 40))
        } else if let preview = attachment.preview {
          Image(decorative: preview, scale: scale).resizable().scaledToFill().frame(width: 40, height: 40)
        } else {
          Rectangle().fill(.quaternary).overlay { Image(systemName: attachment.content == .picture(nil) ? "photo" : "doc.text") }
        }
        if attachment.arriving { ProgressView().controlSize(.small) }
      }
      .frame(width: 40, height: 40).clipShape(.thumbnail)
      VStack(alignment: .leading) {
        Text(attachment.name).lineLimit(1)
        if let refusal = attachment.refusal { Text(refusal).foregroundStyle(.red).lineLimit(2) }
      }
      .font(.caption).frame(maxWidth: 140, alignment: .leading)
      Button("Remove \(attachment.name)", systemImage: "xmark") { remove(attachment) }
        .labelStyle(.iconOnly).buttonStyle(MessageButton())
    }
    .padding(.leading, 4).background(.quaternary.opacity(0.6), in: .rect(cornerRadius: 12))
  }
}

/// A character's picture, or a mark for one without any.
struct CharacterFace: View {
  let character: StoreCharacter
  let side: Double

  var body: some View {
    ZStack {
      if let id = character.face ?? character.body ?? character.scene ?? character.angle ?? character.expressions ?? character.turnaround {
        MediaImage(id: id, size: CGSize(width: side, height: side))
      } else {
        Rectangle().fill(.quaternary).overlay { Image(systemName: "person.fill").foregroundStyle(.secondary) }
      }
    }
    .frame(width: side, height: side).clipShape(.circle).overlay { Circle().strokeBorder(.background, lineWidth: 1) }
  }
}

/// What the assistant offers to be asked next.
private struct Suggestions: View {
  let thread: ChatThread
  let box: ChatBox
  let picked: () -> Void

  var body: some View {
    if !thread.locked, let next = thread.conversation?.next, !next.isEmpty, box.text.isEmpty {
      ScrollView(.horizontal) {
        HStack(spacing: 8) {
          ForEach(next, id: \.self) { line in
            Button(line) {
              box.pick(line)
              picked()
            }
            .buttonStyle(.glass).lineLimit(1)
          }
        }
      }
      .scrollIndicators(.hidden).scrollClipDisabled()
    }
  }
}

private struct StopButton: View {
  let thread: ChatThread

  var body: some View {
    if thread.running { Button("Stop", systemImage: "stop.fill") { thread.stop() }.controlIcon() }
  }
}

private struct HeldByReply: ViewModifier {
  let thread: ChatThread

  func body(content: Content) -> some View { content.disabled(thread.running) }
}
