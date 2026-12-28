import StudioKit
import SwiftUI

/// Chat's settings: saved presets, what every chat starts with and remembers, and the outside servers
/// chats may call.
struct ChatSettingsView: View {
  @Environment(Session.self) private var session

  var body: some View {
    ChatSettingsForm().environment(session.chat).onAppear { session.chat.start() }
  }
}

private struct ChatSettingsForm: View {
  @Environment(Session.self) private var session
  @Environment(ChatStore.self) private var store
  @State private var sheet: Sheet?
  @State private var removing: McpOutsideServer?

  private enum Sheet: Identifiable {
    case preset(StoreChatPreset?), instructions, memory, server(McpOutsideServer?), tools(McpOutsideServer)

    var id: String {
      switch self {
      case .preset(let preset): "preset \(preset?.name ?? "")"
      case .instructions: "instructions"
      case .memory: "memory"
      case .server(let server): "server \(server?.id ?? "")"
      case .tools(let server): "tools \(server.id)"
      }
    }
  }

  var body: some View {
    let preferences = session.catalogue.preferences
    Form {
      Section("Chat Presets") {
        ForEach(store.presets) { preset($0) }
        Button("New Preset…", systemImage: "plus") { sheet = .preset(nil) }
      }
      Section {
        words("Instructions", preferences?.chatInstructions) { sheet = .instructions }
      } header: {
        Text("New Chats")
      } footer: {
        Text("New chats follow these.")
      }
      Section {
        words("Memory", preferences?.chatMemory) { sheet = .memory }
      } footer: {
        Text("Every chat remembers this.")
      }
      if session.has(plugin: "mcp") {
        Section("Servers") {
          ForEach(store.servers, id: \.id) { server($0) }
          Button("New Server…", systemImage: "plus") { sheet = .server(nil) }
        }
      }
    }
    .formStyle(.grouped)
    .navigationTitle("Chat Settings")
    .sheet(item: $sheet) { sheet in
      sheetView(sheet).environment(session).environment(store)
    }
    .confirmationDialog("Remove Server", isPresented: $removing.presence(), titleVisibility: .visible, presenting: removing) { server in
      Button("Remove", role: .destructive) { Task { await store.remove(server: server.id) } }
    } message: { server in
      Text("Chats can no longer use \(server.name).")
    }
  }

  private func words(_ title: String, _ text: String?, edit: @escaping () -> Void) -> some View {
    Button(action: edit) {
      LabeledContent(title) {
        HStack {
          Text(text?.split(separator: "\n").first.map(String.init) ?? "None").lineLimit(1)
          Image(systemName: "pencil").foregroundStyle(.secondary).accessibilityHidden(true)
        }
      }
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
  }

  @ViewBuilder private func preset(_ preset: ChatPreset) -> some View {
    let label = record(
      preset.name, about: store.model(preset.saved.model)?.name ?? "",
      flags: [preset.everyone ? "Everyone" : "", preset.saved.uncensored == true ? "Uncensored" : ""])
    if preset.everyone {
      label
    } else {
      VStack(alignment: .leading, spacing: 8) {
        label
        RowActions { changes(preset) }
      }
        .contextMenu { changes(preset) }
        .swipeActions { Button(.delete) { store.deletePreset(preset.name) } }
    }
  }

  @ViewBuilder private func changes(_ preset: ChatPreset) -> some View {
    Button(.change) { sheet = .preset(preset.saved) }
    Button(.delete) { store.deletePreset(preset.name) }
  }

  private func server(_ server: McpOutsideServer) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      record(
        server.name, about: URL(string: server.address)?.host() ?? server.address,
        flags: server.mine ? [] : [server.default ? "New Chats" : "", server.shared ? "Everyone" : ""])
      // Another account's shared server is theirs to change.
      if server.mine {
        RowActions {
          if session.administrator, !store.singleUser {
            Toggle("Offer to Everyone", systemImage: "person.2", isOn: Binding { server.shared } set: { on in
              Task { await store.change(API.putMcpServersShared(id: server.id, body: McpServerSharingInput(shared: on))) }
            })
          }
          Toggle("Tick for New Chats", systemImage: "checkmark.square", isOn: Binding { server.default } set: { on in
            Task { await store.change(API.putMcpServersDefault(id: server.id, body: McpServerDefaultInput(default: on))) }
          })
          Button(.change) { sheet = .server(server) }
          Button("Tools…", systemImage: "wrench") { sheet = .tools(server) }
          Button("Remove…", systemImage: "trash", role: .destructive) { removing = server }
        }
        .toggleStyle(.button)
      }
    }
  }

  private func record(_ name: String, about: String, flags: [String]) -> some View {
    HStack {
      VStack(alignment: .leading, spacing: 2) {
        Text(name)
        if !about.isEmpty { Text(about).font(.caption).foregroundStyle(.secondary) }
      }
      Spacer()
      ForEach(flags.filter { !$0.isEmpty }, id: \.self) { Tag(text: $0) }
    }
    .contentShape(.rect)
  }

  @ViewBuilder private func sheetView(_ sheet: Sheet) -> some View {
    let preferences = session.catalogue.preferences
    switch sheet {
    case .preset(let saved):
      PresetForm(
        title: saved == nil ? "New Preset" : "Edit Preset", preset: saved?.input ?? StoreChatPresetInput(model: "", name: ""),
        replacing: saved?.name, offers: saved == nil, edits: true)
    case .instructions:
      TextSheet(
        title: "Chat Instructions", hint: "New chats start with these; each chat's settings beside its model change its own.",
        text: preferences?.chatInstructions ?? "") { session.catalogue.save(StorePreferencesInput(chatInstructions: $0)) }
    case .memory:
      TextSheet(
        title: "Memory", hint: "Chat adds to this when you ask it to remember something; one line each.",
        text: preferences?.chatMemory ?? "") { session.catalogue.save(StorePreferencesInput(chatMemory: $0)) }
    case .server(let server): ServerForm(server: server)
    case .tools(let server): ServerTools(id: server.id)
    }
  }
}

/// Names a preset, says who may use it, and changes what it sets up.
struct PresetForm: View {
  @Environment(Session.self) private var session
  @Environment(ChatStore.self) private var store
  @Environment(\.dismiss) private var dismiss
  let title: String
  var hint = ""
  @State var preset: StoreChatPresetInput
  var replacing: String?
  /// Lets an administrator offer it to everyone rather than keep it.
  var offers = false
  /// Shows the setup to change, rather than saving a chat's as it is.
  var edits = false
  @State private var everyone = false
  /// The preset as it was opened.
  @State private var began: StoreChatPresetInput?
  @FocusState private var instructing: Bool

  private var name: String { preset.name.trimmingCharacters(in: .whitespacesAndNewlines) }

  private var problem: String? { taken ? "A preset already has this name." : name.count > 60 ? "A name can be up to 60 characters." : nil }

  /// Editing never quietly replaces another preset; saving a chat's setup does, as its hint says.
  private var taken: Bool {
    guard edits, name.lowercased() != replacing?.lowercased() else { return false }
    let names = everyone ? store.everyones.map(\.name) : (session.catalogue.preferences?.chatPresets ?? []).map(\.name)
    return names.contains { $0.lowercased() == name.lowercased() }
  }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          NamedField(name: "Name") { TextField("Name", text: $preset.name, prompt: Text("Storyboard Helper")).submitLabel(edits ? .next : .done).onSubmit { instructing = edits } }
        } footer: {
          if let problem {
            Text(problem).foregroundStyle(.red)
          } else if name.isEmpty || preset.model.isEmpty {
            Text([hint, "It needs a name\(edits ? " and a model" : "") to be saved."].filter { !$0.isEmpty }.joined(separator: " "))
          } else if !hint.isEmpty {
            Text(hint)
          }
        }
        if edits { setup }
        let shares = offers && session.administrator && !store.singleUser
        let uncensors = session.me?.access.features["uncensoredModels"] == true
        if shares || uncensors {
          Section {
            if shares { Toggle("Offer to Everyone", isOn: $everyone) }
            if uncensors {
              Toggle(isOn: $preset.uncensored.or(false)) {
                Text("Uncensored")
                Text("Shown only to accounts allowed uncensored models.")
              }
            }
          }
        }
      }
      .formStyle(.grouped)
      .navigationTitle(title)
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          AsyncButton("Save") {
            var saved = preset
            saved.name = name
            if await store.save(saved, replacing: replacing, everyone: everyone) { dismiss() }
          }
          .disabled(problem != nil || name.isEmpty || preset.model.isEmpty)
        }
      }
      .cancels(unsaved: began.map { $0 != preset || everyone } ?? false)
      .onAppear { began = began ?? preset }
    }
    #if os(macOS)
      .frame(width: 460, height: edits ? 520 : 300)
    #else
      .presentationSizing(.form)
    #endif
  }

  @ViewBuilder private var setup: some View {
    Section("Instructions") {
      TextField("Instructions", text: $preset.instructions.or(""), axis: .vertical).labelsHidden().lineLimit(4...12).focused($instructing)
    }
    Section {
      Picker("Model", selection: $preset.model) {
        if preset.model.isEmpty { Text("Choose…").tag("") }
        ForEach(store.offered(keeping: preset.model)) { Text($0.name).tag($0.id) }
      }
      if store.model(preset.model)?.reasoning == true {
        Picker("Thinking", selection: $preset.thinking.or("")) {
          Text("Default").tag("")
          ForEach(["off", "low", "medium", "high"], id: \.self) { Text($0.capitalized).tag($0) }
        }
      }
      Picker("Variety", selection: $preset.variety.or("")) { ForEach(ChatVariety.allCases) { Text($0.title).tag($0.rawValue) } }
    }
  }
}

extension Binding {
  /// The value, or another while there is none.
  fileprivate func or<Wrapped>(_ other: Wrapped) -> Binding<Wrapped> where Value == Wrapped? {
    Binding<Wrapped> { wrappedValue ?? other } set: { wrappedValue = $0 }
  }
}

/// A field with its name in view beside it, as an iPhone's form shows only the example text.
private struct NamedField<Field: View>: View {
  let name: String
  @ViewBuilder let field: Field

  var body: some View {
    LabeledContent(name) { field.labelsHidden().multilineTextAlignment(.trailing) }
  }
}

private struct ServerForm: View {
  @Environment(ChatStore.self) private var store
  @Environment(\.dismiss) private var dismiss
  let server: McpOutsideServer?
  @State private var name: String
  @State private var address: String
  @State private var token = ""
  @FocusState private var field: Field?

  private enum Field { case name, address, token }

  private var ready: Bool { !name.trimmed.isEmpty && !address.trimmed.isEmpty }

  init(server: McpOutsideServer?) {
    self.server = server
    _name = State(initialValue: server?.name ?? "")
    _address = State(initialValue: server?.address ?? "")
  }

  var body: some View {
    NavigationStack {
      Form {
        NamedField(name: "Name") { TextField("Name", text: $name, prompt: Text("Home Assistant")).focused($field, equals: .name).submitLabel(.next).onSubmit { field = .address } }
        NamedField(name: "Address") {
          TextField("Address", text: $address, prompt: Text(verbatim: "https://example.com/mcp"))
            .autocorrectionDisabled()
            #if os(iOS)
              .textInputAutocapitalization(.never).keyboardType(.URL)
            #endif
            .focused($field, equals: .address).submitLabel(.next).onSubmit { field = .token }
        }
        NamedField(name: "Token") {
          SecureField("Token", text: $token, prompt: Text(server?.kept == true ? "Unchanged" : "Optional"))
            .focused($field, equals: .token).submitLabel(.done)
        }
        if !ready { Section {} footer: { Text("Add a name and an address.") } }
      }
      .formStyle(.grouped)
      .navigationTitle(server == nil ? "New Server" : "Edit Server")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          AsyncButton("Save") {
            let form = McpServerFormInput(address: address, name: name, token: token.isEmpty ? nil : token)
            if await store.change(server.map { API.putMcpServers(id: $0.id, body: form) } ?? API.postMcpServers(body: form)) { dismiss() }
          }
          .disabled(!ready)
        }
      }
      .cancels(unsaved: name != server?.name ?? "" || address != server?.address ?? "" || !token.isEmpty)
    }
    #if os(macOS)
      .frame(width: 440, height: 300)
    #else
      .presentationSizing(.form)
    #endif
  }
}

/// A server's tools, read from it as this opens, each one Chat may call unless turned off.
private struct ServerTools: View {
  @Environment(Session.self) private var session
  @Environment(ChatStore.self) private var store
  @Environment(\.dismiss) private var dismiss
  let id: String
  @State private var tools: [McpServerTool]?
  @State private var problem: String?

  var body: some View {
    let server = store.servers.first { $0.id == id }
    NavigationStack {
      Form {
        ForEach(tools ?? [], id: \.name) { tool in
          Toggle(isOn: Binding { server?.tools[tool.name] != "off" } set: { turn(tool.name, $0) }) {
            Text(tool.title?.isEmpty == false ? tool.title! : tool.name)
            if let about = tool.description, !about.isEmpty { Text(about) }
          }
        }
      }
      .formStyle(.grouped)
      .overlay {
        if let problem {
          LoadFailure(message: problem, retry: load)
        } else if tools == nil {
          ProgressView("Connecting")
        } else if tools?.isEmpty == true {
          ContentUnavailableView("No Tools", systemImage: "wrench")
        }
      }
      .navigationTitle("\(server?.name ?? "") Tools")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar { CloseButton() }
      .task { await load() }
    }
    #if os(macOS)
      .frame(width: 460, height: 480)
    #endif
  }

  private func load() async {
    do {
      problem = nil
      tools = try await session.send(API.getMcpServersTools(id: id))
    } catch is CancellationError {
    } catch {
      problem = error.localizedDescription
    }
  }

  private func turn(_ tool: String, _ on: Bool) {
    var choices = store.servers.first { $0.id == id }?.tools ?? [:]
    choices[tool] = on ? nil : "off"
    Task { await store.change(API.putMcpServersTools(id: id, body: McpToolChoicesInput(tools: choices))) }
  }
}
