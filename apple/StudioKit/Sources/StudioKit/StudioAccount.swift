import Foundation

/// A signed-in account and everything the app reads and keeps for it. Make one per session and share it.
public final class StudioAccount: Sendable {
  public let session: StudioSession
  public let client: StudioClient
  public let events: EventStream
  public let images: ImagePipeline
  public let cache: DeviceCache

  public init(_ session: StudioSession) {
    self.session = session
    client = StudioClient(server: session.server, token: session.token)
    events = EventStream(client: client)
    images = ImagePipeline(client: client, directory: session.directory)
    cache = DeviceCache(directory: session.directory)
  }

  /// Forgets the account on this device, then ends its session and the device's notifications on Studio if it can be reached.
  public func signOut(from store: SessionStore, device: String) async throws {
    await images.close()
    await cache.close()
    try? FileManager.default.removeItem(at: session.directory)
    try await store.remove(session)
    _ = try? await client.send(API.deletePushSubscriptions(id: device))
    _ = try? await client.send(API.postAuthLogout())
  }
}
