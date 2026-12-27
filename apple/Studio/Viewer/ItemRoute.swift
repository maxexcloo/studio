/// An item opened full screen, among the list it was opened from.
struct ItemRoute: Hashable {
  let id: Int
  let among: GalleryQuery

  init(id: Int, among: GalleryQuery) {
    self.id = id
    self.among = among
  }

  /// Among chosen items, such as a chat's results; alone without any.
  init(id: Int, ids: [Int] = []) {
    self.id = id
    var query = GalleryQuery()
    query.ids = ids.isEmpty ? [id] : ids
    among = query
  }
}
