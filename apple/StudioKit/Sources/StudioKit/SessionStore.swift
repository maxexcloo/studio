import Foundation
import Security

/// The signed-in accounts, in this device's Keychain. Extensions share them through an access group.
public struct SessionStore: Sendable {
  private let accessGroup: String?

  public init(accessGroup: String? = nil) {
    self.accessGroup = accessGroup
  }

  @concurrent public func all() async throws -> [StudioSession] {
    var query = query()
    query[kSecMatchLimit] = kSecMatchLimitAll
    query[kSecReturnData] = true
    var found: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &found)
    if status == errSecItemNotFound { return [] }
    try check(status)
    return (found as? [Data] ?? []).compactMap { try? JSONDecoder().decode(StudioSession.self, from: $0) }
  }

  @concurrent public func save(_ session: StudioSession) async throws {
    let data = try JSONEncoder().encode(session)
    let item = query(session)
    var status = SecItemUpdate(item as CFDictionary, [kSecValueData: data] as CFDictionary)
    if status == errSecItemNotFound {
      let new: [CFString: Any] = [kSecValueData: data, kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
      status = SecItemAdd(item.merging(new) { $1 } as CFDictionary, nil)
    }
    try check(status)
  }

  @concurrent public func remove(_ session: StudioSession) async throws {
    let status = SecItemDelete(query(session) as CFDictionary)
    if status != errSecItemNotFound { try check(status) }
  }

  private func query(_ session: StudioSession? = nil) -> [CFString: Any] {
    var query: [CFString: Any] = [
      kSecClass: kSecClassGenericPassword,
      kSecAttrService: "com.excloo.studio.session",
      kSecUseDataProtectionKeychain: true,
    ]
    query[kSecAttrAccount] = session?.description
    query[kSecAttrAccessGroup] = accessGroup
    return query
  }

  private func check(_ status: OSStatus) throws {
    guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
  }
}
