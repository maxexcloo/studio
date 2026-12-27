import Foundation

// Apple's notifications as #5160 adds them to the server. Its generated contract replaces this file.
extension API {
  public static func getPushDevices() -> StudioRequest<AppPushDevices> { StudioRequest("GET", "/api/plugins/push/subscriptions") }

  public static func postPushApp(body: AppPushInput) -> StudioRequest<PushDevice> {
    StudioRequest("POST", "/api/plugins/push/subscriptions/app", body: .json(body))
  }
}

public struct AppPushDevices: Codable, Equatable, Sendable {
  public var devices: [PushDevice]
  /// Whether the server holds Apple's key, without which the app offers no notifications.
  public var app: Bool?
}

public struct AppPushInput: Codable, Equatable, Sendable {
  public var deviceId: String
  public var environment: String
  public var label: String
  public var token: String

  public init(deviceId: String, environment: String, label: String, token: String) {
    self.deviceId = deviceId
    self.environment = environment
    self.label = label
    self.token = token
  }
}
