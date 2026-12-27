import StudioKit
import SwiftUI

/// Which devices get notifications, and for which events.
struct NotificationSettings: View {
  @Environment(Session.self) private var session

  @State private var choices: PushPreferencesReply?
  @State private var devices: [PushDevice] = []
  @State private var removing: PushDevice?

  private struct Event: Identifiable {
    let path: WritableKeyPath<PushPreferencesReply, Bool>
    let title: String
    let hint: String
    var plugin: String?
    var id: String { title }
  }

  private static let events = [
    Event(path: \.chatReply, title: "Chat Reply Ready", hint: "While Studio is in the background.", plugin: "chat"),
    Event(path: \.dreamQuota, title: "Dream Limit Reached", hint: "When Dream reaches today's limit.", plugin: "dream"),
    Event(path: \.dreamPaused, title: "Dream Paused", hint: "When Dream waits for your review.", plugin: "dream"),
    Event(path: \.jobFailed, title: "Failed", hint: "After retries, or a model pauses."),
    Event(path: \.jobDone, title: "Finished", hint: "While Studio is in the background."),
  ]

  var body: some View {
    SettingsForm(page: .notifications, value: $choices) {
      devices = (try? await session.send(API.getPushSubscriptions()).devices) ?? []
      return try await session.send(API.getPushPreferences())
    } content: { choices in
      Section("Events") {
        ForEach(Self.events.filter { $0.plugin.map(session.has) ?? true }) { event in
          SettingToggle(event.title, event.hint, isOn: choices[keyPath: event.path]) { save(event.path, $0) }
        }
      }
      if !devices.isEmpty {
        Section("Devices") {
          ForEach(devices.sorted { $0.label.localizedStandardCompare($1.label) == .orderedAscending }, id: \.id) { device in
            LabeledContent {
              Button("Remove") { removing = device }.buttonStyle(.borderless)
            } label: {
              Text(device.label)
              Text("Since \(Date(studio: device.subscribedAt).formatted(date: .abbreviated, time: .omitted))")
            }
          }
        }
      }
    }
    .confirmationDialog("Remove Device", isPresented: $removing.presence(), titleVisibility: .visible, presenting: removing) { device in
      Button("Remove", role: .destructive) { remove(device) }
    } message: { device in
      Text("\(device.label) stops getting notifications.")
    }
  }

  private func save(_ path: WritableKeyPath<PushPreferencesReply, Bool>, _ on: Bool) {
    guard let before = choices else { return }
    var next = before
    next[keyPath: path] = on
    choices = next
    let body = PushPreferencesInput(
      chatReply: next.chatReply, dreamPaused: next.dreamPaused, dreamQuota: next.dreamQuota, jobDone: next.jobDone,
      jobFailed: next.jobFailed)
    Task {
      if await !session.perform({ _ = try await session.send(API.putPushPreferences(body: body)) }) { choices = before }
    }
  }

  private func remove(_ device: PushDevice) {
    let before = devices
    withAnimation { devices.removeAll { $0.id == device.id } }
    Task {
      if await !session.perform({ _ = try await session.send(API.deletePushSubscriptions(id: device.id)) }) { devices = before }
    }
  }
}
