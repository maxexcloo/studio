import CoreSpotlight
import StudioKit
import UniformTypeIdentifiers

/// Lets the system's search find the items seen on this device, while its setting is on. It is off until then.
nonisolated enum Spotlight {
  static let setting = "spotlight"

  static func saw(_ item: StoreMedia, label: String, account: StudioAccount) async {
    guard UserDefaults.standard.bool(forKey: setting) else { return }
    let about = CSSearchableItemAttributeSet(contentType: item.kind == "video" ? .movie : item.kind == "audio" ? .audio : .image)
    about.title = label
    about.contentDescription = String(item.prompt.prefix(300))
    if item.kind != "audio" { about.thumbnailData = try? await account.client.send(API.getMediaThumb(id: String(item.id))) }
    let entry = CSSearchableItem(uniqueIdentifier: String(item.id), domainIdentifier: "items", attributeSet: about)
    entry.expirationDate = .now + 90 * 86_400
    try? await CSSearchableIndex.default().indexSearchableItems([entry])
  }

  static func forget(_ ids: [Int]) async {
    try? await CSSearchableIndex.default().deleteSearchableItems(withIdentifiers: ids.map(String.init))
  }

  static func forgetAll() async { try? await CSSearchableIndex.default().deleteAllSearchableItems() }
}
