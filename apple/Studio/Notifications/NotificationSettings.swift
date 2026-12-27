import StudioKit
import SwiftUI

/// Which devices Studio notifies, and of what. Settings links here only while `session.notifications.offered`.
struct NotificationSettings: View {
  @Environment(Session.self) private var session
  @Environment(\.openURL) private var openURL
  @State private var removing: PushDevice?

  var body: some View {
    let notifications = session.notifications
    Form {
      if notifications.offered {
        Section {
          NotifyToggle(title: "This Device")
          ForEach(notifications.devices, id: \.id) { device in
            LabeledContent {
              Button("Remove", role: .destructive) { removing = device }.buttonStyle(.borderless)
            } label: {
              Text(device.label)
              Text("Since \(Date(milliseconds: device.subscribedAt).formatted(date: .abbreviated, time: .omitted))")
            }
          }
        } header: {
          Text("Devices")
        } footer: {
          if notifications.status == .denied { Text("Notifications are turned off for Studio in this device's settings.") }
        }
        if notifications.status == .denied { Button("Open Settings", action: openSettings) }
        if let events = notifications.events {
          Section("Events") {
            if session.has(plugin: "chat") {
              event("Chat Reply Ready", "While Studio is in the background.", events.chatReply, usual: events.defaults.chatReply) { $0.chatReply = $1 }
            }
            if session.has(plugin: "dream") {
              event("Dream Limit Reached", "When Dream reaches today's limit.", events.dreamQuota, usual: events.defaults.dreamQuota) { $0.dreamQuota = $1 }
              event("Dream Paused", "When Dream waits for your review.", events.dreamPaused, usual: events.defaults.dreamPaused) { $0.dreamPaused = $1 }
            }
            event("Failed", "After retries, or a model pauses.", events.jobFailed, usual: events.defaults.jobFailed) { $0.jobFailed = $1 }
            event("Finished", "While Studio is in the background.", events.jobDone, usual: events.defaults.jobDone) { $0.jobDone = $1 }
          }
        }
      } else {
        ContentUnavailableView("Notifications Aren't Set Up", systemImage: "bell.slash")
      }
    }
    .formStyle(.grouped)
    .navigationTitle("Notifications")
    .task { await notifications.refresh() }
    .confirmationDialog("Remove Device", isPresented: $removing.presence(), titleVisibility: .visible, presenting: removing) { device in
      Button("Remove", role: .destructive) { Task { await notifications.remove(device) } }
    } message: { device in
      Text("\(device.label) stops getting notifications.")
    }
  }

  private func event(
    _ title: String, _ hint: String, _ on: Bool, usual: Bool, set: @escaping (inout PushPreferencesInput, Bool) -> Void
  ) -> some View {
    Toggle(isOn: Binding { on } set: { on in Task { await session.notifications.choose { set(&$0, on) } } }) {
      Text(title)
      Text(hint)
    }
    .usesDefault(changed: on != usual) { Task { await session.notifications.choose { set(&$0, usual) } } }
  }

  private func openSettings() {
    #if os(iOS)
      URL(string: UIApplication.openNotificationSettingsURLString).map { openURL($0) }
    #else
      URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension").map { openURL($0) }
    #endif
  }
}

/// Turns this device's notifications on or off.
struct NotifyToggle: View {
  @Environment(Session.self) private var session
  let title: String

  var body: some View {
    let notifications = session.notifications
    Toggle(title, isOn: Binding { notifications.status == .on } set: { on in
      Task { if on { await notifications.turnOn() } else { await notifications.turnOff() } }
    })
    .disabled(notifications.busy || notifications.status == .denied)
  }
}
