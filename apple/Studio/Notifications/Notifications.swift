import Foundation
import Observation
import StudioKit
import UserNotifications

#if os(iOS)
  import UIKit
#else
  import AppKit
#endif

/// This device's notifications from Studio, offered only where the server can send through Apple.
@Observable
final class Notifications {
  enum Status { case unknown, off, on, denied }

  /// Whether this Studio can notify the app at all. Nothing about notifications shows while it can't.
  private(set) var offered = false
  private(set) var status = Status.unknown
  private(set) var busy = false
  /// The account's other devices and browsers.
  private(set) var devices: [PushDevice] = []
  private(set) var events: PushPreferencesReply?

  @ObservationIgnored private unowned let session: Session
  @ObservationIgnored private var asked = false
  /// The last choice sent, which the next waits for, as each sends them all.
  @ObservationIgnored private var choosing: Task<Void, Never>?
  /// The person just turned this device on, rather than the app registering it again.
  @ObservationIgnored private var turning = false

  init(session: Session) { self.session = session }

  /// Tells this device from the account's others.
  static let device: String = {
    if let kept = UserDefaults.standard.string(forKey: "push-device") { return kept }
    let new = UUID().uuidString.lowercased()
    UserDefaults.standard.set(new, forKey: "push-device")
    return new
  }()

  private static var name: String {
    #if os(iOS)
      UIDevice.current.name
    #else
      Host.current().localizedName ?? "Mac"
    #endif
  }

  /// Which of Apple's servers this build's token belongs to: `PUSH_ENVIRONMENT` in App.xcconfig, or production from TestFlight.
  private static let environment = Bundle.main.object(forInfoDictionaryKey: "PushEnvironment") as? String ?? "production"

  func refresh() async {
    guard session.has(plugin: "push") else { return offered = false }
    guard let list = try? await session.send(API.getPushDevices()) else { return }
    offered = list.app == true
    guard offered else { return }
    devices = list.devices.filter { $0.id != Self.device }.sorted { $0.label < $1.label }
    let allowed = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    let registered = list.devices.contains { $0.id == Self.device }
    status = allowed == .denied ? .denied : registered && allowed == .authorized ? .on : .off
    if let events = try? await session.send(API.getPushPreferences()) { self.events = events }
    // Apple may give the device a new token at any launch, which Studio then needs.
    if status == .on, !asked { register() }
  }

  func turnOn() async {
    busy = true
    defer { busy = false }
    let allowed = (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge, .sound])) ?? false
    guard allowed else { return status = .denied }
    turning = true
    register()
  }

  func turnOff() async {
    await session.perform {
      _ = try await session.send(API.deletePushSubscriptions(id: Self.device))
      status = .off
    }
  }

  func remove(_ device: PushDevice) async {
    await session.perform {
      _ = try await session.send(API.deletePushSubscriptions(id: device.id))
      devices.removeAll { $0.id == device.id }
    }
  }

  func choose(_ change: (inout PushPreferencesInput) -> Void) async {
    guard var now = events else { return }
    var next = PushPreferencesInput(
      chatReply: now.chatReply, dreamPaused: now.dreamPaused, dreamQuota: now.dreamQuota, jobDone: now.jobDone, jobFailed: now.jobFailed)
    change(&next)
    (now.chatReply, now.dreamPaused, now.dreamQuota) = (next.chatReply, next.dreamPaused, next.dreamQuota)
    (now.jobDone, now.jobFailed) = (next.jobDone, next.jobFailed)
    events = now
    let (session, earlier) = (session, choosing)
    let sending = Task {
      await earlier?.value
      if await !session.perform({ _ = try await session.send(API.putPushPreferences(body: next)) }),
        let kept = try? await session.send(API.getPushPreferences())
      { events = kept }
    }
    choosing = sending
    await sending.value
  }

  /// Stops Apple bringing this device what the account signed out of still sends.
  static func leave() {
    #if os(iOS)
      UIApplication.shared.unregisterForRemoteNotifications()
    #else
      NSApplication.shared.unregisterForRemoteNotifications()
    #endif
    UNUserNotificationCenter.current().setBadgeCount(0)
    UNUserNotificationCenter.current().removeAllDeliveredNotifications()
  }

  private func register() {
    asked = true
    #if os(iOS)
      UIApplication.shared.registerForRemoteNotifications()
    #else
      NSApplication.shared.registerForRemoteNotifications()
    #endif
  }

  /// Gives Studio the token Apple gave this device.
  func registered(_ token: Data) {
    Task {
      let body = AppPushInput(
        deviceId: Self.device, environment: Self.environment, label: Self.name, token: token.map { String(format: "%02x", $0) }.joined())
      let turned = turning
      turning = false
      // Only the person turning it on hears of a failure; the app registering again tries at its next launch.
      let send = { _ = try await self.session.send(API.postPushApp(body: body)) }
      guard turned else { return _ = try? await send() }
      if await session.perform(send) {
        status = .on
        // An account starts hearing of nothing, which would leave a device turned on silent.
        if let events, ![events.chatReply, events.dreamPaused, events.dreamQuota, events.jobDone, events.jobFailed].contains(true) {
          await choose { ($0.jobDone, $0.jobFailed) = (true, true) }
        }
      }
    }
  }

  func refused(_ error: Error) {
    guard turning else { return }
    (turning, status) = (false, .off)
    session.problem = "Apple didn't register this device for notifications. \(error.localizedDescription)"
  }

  /// Clears the app's badge once the person is looking.
  func seen() {
    guard offered else { return }
    UNUserNotificationCenter.current().setBadgeCount(0)
    Task { _ = try? await session.send(API.postPushSeen()) }
  }
}
