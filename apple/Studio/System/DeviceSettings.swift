import SwiftUI

/// What Studio may do on this device alone.
struct DeviceSettings: View {
  @AppStorage("liveActivities") private var activities = true
  @AppStorage(Spotlight.setting) private var searchable = false
  private let lock = Lock.shared

  var body: some View {
    Form {
      Section {
        Toggle("Lock With \(Lock.method)", isOn: Binding { lock.on } set: { next in Task { await lock.set(next) } })
      } footer: {
        Text("Asks each time you come back, and hides Studio in the app switcher.")
      }
      Section {
        Toggle("Show Items in Spotlight", isOn: $searchable)
          .onChange(of: searchable) { if !searchable { Task { await Spotlight.forgetAll() } } }
      } footer: {
        Text("Items you have opened here can be found in the system's search, with their pictures.")
      }
      #if os(iOS)
        Section {
          Toggle("Live Activities", isOn: $activities)
        } footer: {
          Text("Shows the run being made on the Lock Screen and in the Dynamic Island.")
        }
      #endif
    }
    .formStyle(.grouped)
    .navigationTitle(SettingsPage.device.title)
  }
}
