import Foundation
import StudioKit

/// A site Browse lists.
nonisolated enum Site: String, CaseIterable, Identifiable, Hashable {
  case civitai, reddit

  var id: Self { self }
  var title: String { self == .civitai ? "Civitai" : "Reddit" }
}

/// Something found on a site: a model, an image or video, or a post.
nonisolated enum Find: Identifiable, Equatable {
  case model(CivitaiModel)
  case media(CivitaiItem)
  case post(RedditPost)

  enum ID: Hashable {
    case model(Int), media(Int), post(String)

    /// Names the picture a viewer opens from, one of several on a post.
    func picture(_ index: Int) -> String { "\(self) \(index)" }
  }

  var id: ID {
    switch self {
    case .model(let model): .model(model.id)
    case .media(let item): .media(item.id)
    case .post(let post): .post(post.id)
    }
  }

  var site: Site { if case .post = self { .reddit } else { .civitai } }

  /// What it shows, first to last; none for a post of words or a model without samples.
  var pictures: [FindPicture] {
    switch self {
    case .model(let model): model.modelVersions.first?.images.first.map { [FindPicture($0)] } ?? []
    case .media(let item): [FindPicture(item)]
    case .post(let post): post.media.map(FindPicture.init)
    }
  }

  var title: String {
    switch self {
    case .model(let model): model.name
    case .media(let item): item.title
    case .post(let post): post.title
    }
  }

  /// Who or where it is from.
  var byline: String {
    switch self {
    case .model(let model): [CivitaiTerms.type(model.type), model.modelVersions.first?.baseModel ?? ""].joined(separator: " · ")
    case .media(let item): item.username
    case .post(let post): post.subreddit.hasPrefix("u_") ? "u/\(post.author)" : "r/\(post.subreddit)"
    }
  }

  /// How well it did, by the measure its site leads with.
  var likes: Int? {
    switch self {
    case .model(let model): model.stats?.thumbsUpCount
    case .media(let item): item.stats.map { $0.likeCount + $0.heartCount }
    case .post(let post): post.score
    }
  }

  var comments: Int? {
    switch self {
    case .model: nil
    case .media(let item): item.stats?.commentCount
    case .post(let post): post.comments
    }
  }

  var prompt: String? {
    let prompt: String? =
      switch self {
      case .model: nil
      case .media(let item): item.generation?.prompt
      case .post(let post): post.metadata?.prompt
      }
    return prompt.flatMap { $0.isEmpty ? nil : $0 }
  }

  var creator: String? {
    let name: String? =
      switch self {
      case .model(let model): model.creator?.username
      case .media(let item): item.username
      case .post(let post): post.author == "[deleted]" ? nil : post.author
      }
    return name.flatMap { $0.isEmpty ? nil : $0 }
  }

  /// A post's own subreddit; none for one on its author's profile.
  var subreddit: String? {
    guard case .post(let post) = self, !post.subreddit.isEmpty, !post.subreddit.hasPrefix("u_") else { return nil }
    return post.subreddit
  }

  var label: String { [title, byline].filter { !$0.isEmpty }.joined(separator: ", ") }
}

/// A picture or clip as a site serves it, by addresses on Studio or elsewhere.
nonisolated struct FindPicture: Equatable, Hashable {
  let thumbnail: String
  private let file: String
  private var sound: String?
  private let civitai: Bool
  let video: Bool
  let width: Int
  let height: Int
  var caption: String?
  var seconds: Double?
  /// The gallery's own copy, once imported.
  var imported: Int?

  /// Width over height, unknown until the picture loads where the site doesn't say.
  var ratio: Double? { width > 0 && height > 0 ? Double(width) / Double(height) : nil }

  /// The copy sized for a screen.
  var full: String { video ? thumbnail : civitai ? rendition("width=\(min(width > 0 ? width : 1600, 1600)),optimized=true") : file }
  /// A small silent copy of a clip, for a tile.
  var clip: String? { !video ? nil : civitai ? rendition("transcode=true,width=450") : file }
  /// A clip with its sound, for the viewer.
  var stream: String? { !video ? nil : civitai ? rendition("transcode=true,width=1080") : sound ?? file }

  /// Civitai takes a rendition's options as one part of the path, where its original's stand.
  private func rendition(_ options: String) -> String { file.replacing("/original=true/", with: "/\(options)/") }

  init(_ item: CivitaiItem) {
    self.init(url: item.url, thumbnail: item.thumbnail, video: item.kind == "video", width: item.width, height: item.height)
    seconds = item.duration
    imported = item.mediaId
  }

  init(_ image: CivitaiVersionImage) {
    self.init(url: image.url, thumbnail: image.thumbnail, video: image.type == "video", width: image.width, height: image.height)
  }

  private init(url: String, thumbnail: String, video: Bool, width: Int, height: Int) {
    (self.thumbnail, self.video, self.width, self.height) = (thumbnail, video, width, height)
    (file, civitai) = (url, true)
  }

  init(_ media: RedditPostMedia) {
    thumbnail = media.thumbnail
    video = media.kind == "video"
    (file, sound, civitai) = (media.file, media.stream, false)
    width = media.width ?? 0
    height = media.height ?? 0
    caption = media.caption
    imported = media.mediaId
  }
}

nonisolated extension CivitaiItem {
  var title: String { username.isEmpty ? (kind == "video" ? "Video" : "Image") : "\(kind == "video" ? "Video" : "Image") by \(username)" }
  var video: Bool { kind == "video" }
}
