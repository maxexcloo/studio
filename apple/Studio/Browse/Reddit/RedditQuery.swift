import Foundation
import StudioKit

/// What a Reddit listing shows: a place or search, the account's liked posts or one post, and the kind of post.
nonisolated struct RedditQuery: Hashable, Codable {
  enum Kind: String, Codable, CaseIterable, Identifiable {
    case all, media, posts, images, videos

    var id: Self { self }
    var title: String { rawValue.capitalized }
    var symbol: String {
      switch self {
      case .all: "list.bullet"
      case .media: "photo.on.rectangle.angled"
      case .posts: "text.alignleft"
      case .images: "photo"
      case .videos: "film"
      }
    }

    /// Media lists posts with any picture or clip, Images and Videos by their first, and Posts those without.
    func lists(_ post: RedditPost) -> Bool {
      switch (self, post.media.first?.kind) {
      case (.all, _): true
      case (.posts, let first): first == nil
      case (.media, let first): first != nil
      case (.videos, let first): first == "video"
      case (.images, let first): first != nil && first != "video"
      }
    }
  }

  enum LikedSort: String, Codable, CaseIterable, Identifiable {
    case newest, oldest, posted, postedOldest, score, scoreLowest, title, titleReverse

    var id: Self { self }
    var name: String {
      switch self {
      case .newest: "Newest Liked"
      case .oldest: "Oldest Liked"
      case .posted: "Newest Posted"
      case .postedOldest: "Oldest Posted"
      case .score: "Highest Score"
      case .scoreLowest: "Lowest Score"
      case .title: "Title A–Z"
      case .titleReverse: "Title Z–A"
      }
    }
  }

  enum Source: Hashable, Codable {
    case listing
    case liked(collection: String?)
    case post(id: String, subreddit: String?)
  }

  var source = Source.listing
  var listing = RedditListing()
  var kind = Kind.media
  /// Narrows liked posts, which Studio holds; a listing's search is Reddit's.
  var search = ""
  var likedSort = LikedSort.newest

  var liked: Bool { if case .liked = source { true } else { false } }
}

/// How the account likes Reddit shown, kept on this device.
nonisolated struct RedditChoices: Hashable, Codable {
  enum Veil: String, Codable, CaseIterable, Identifiable {
    case show, blur, hide

    var id: Self { self }
    var title: String { rawValue.capitalized }
  }

  struct Order: Hashable, Codable {
    var sort: RedditListing.Sort
    var period: RedditListing.Period
  }

  var kind = RedditQuery.Kind.media
  var nsfw = Veil.show
  var spoilers = Veil.blur
  var hidesImported = false
  /// Where Reddit opens.
  var home = ""
  /// The sort each kind of place was last given.
  var front = Order(sort: .hot, period: .week)
  var subreddit = Order(sort: .hot, period: .week)
  var user = Order(sort: .new, period: .all)
  var searchSort = RedditListing.SearchSort.relevance
  var searchPeriod = RedditListing.Period.all
  /// Places opened lately, newest first.
  var recent: [String] = []

  /// The order of the kind of place a path is.
  subscript(place: String) -> Order {
    get {
      if RedditListing.front[place] != nil { return front }
      if case .user = RedditListing.member(of: place) { return user }
      return subreddit
    }
    set {
      if RedditListing.front[place] != nil {
        front = newValue
      } else if case .user = RedditListing.member(of: place) {
        user = newValue
      } else {
        subreddit = newValue
      }
    }
  }

  /// A place in the order its kind was last given.
  func query(_ place: String) -> RedditQuery {
    var query = RedditQuery()
    query.kind = kind
    query.listing = RedditListing(place: place)
    (query.listing.sort, query.listing.period) = (self[place].sort, self[place].period)
    (query.listing.searchSort, query.listing.searchPeriod) = (searchSort, searchPeriod)
    return query
  }

  /// The listing a link to one of Reddit's places names.
  func query(_ place: String, sort: RedditListing.Sort?, period: RedditListing.Period?, search: String) -> RedditQuery {
    var query = query(place)
    if let sort { query.listing.sort = sort }
    if let period { query.listing.period = period }
    query.listing.search = search
    return query
  }

  func hides(_ post: RedditPost) -> Bool {
    nsfw == .hide && post.nsfw == true || spoilers == .hide && post.spoiler == true
      || hidesImported && !post.media.isEmpty && post.media.allSatisfy { $0.mediaId != nil }
  }

  /// Why a post's picture is blurred, if it is.
  func veil(_ post: RedditPost) -> String? {
    if nsfw == .blur, post.nsfw == true { return "NSFW" }
    return spoilers == .blur && post.spoiler == true ? "Spoiler" : nil
  }
}
