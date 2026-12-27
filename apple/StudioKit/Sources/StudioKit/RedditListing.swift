import Foundation

/// What a Reddit listing shows: a place in a sort, or a search within it or all of Reddit.
public struct RedditListing: Hashable, Codable, Sendable {
  public enum Sort: String, Codable, CaseIterable, Identifiable, Sendable {
    case controversial, hot, new, rising, top

    public var id: Self { self }
    /// Whether it ranks a stretch of time.
    public var timed: Bool { self == .top || self == .controversial }
  }

  public enum SearchSort: String, Codable, CaseIterable, Identifiable, Sendable {
    case comments, hot, new, relevance, top

    public var id: Self { self }
  }

  public enum Period: String, Codable, CaseIterable, Identifiable, Sendable {
    case hour, day, week, month, year, all

    public var id: Self { self }
    public var title: String {
      switch self {
      case .hour: "Past Hour"
      case .day: "Today"
      case .week: "This Week"
      case .month: "This Month"
      case .year: "This Year"
      case .all: "All Time"
      }
    }
  }

  /// One subreddit or user as a place.
  public enum Member: Hashable, Codable, Sendable {
    case subreddit(String), user(String)

    public var path: String {
      switch self {
      case .subreddit(let name): "/r/\(name)"
      case .user(let name): "/user/\(name)/submitted"
      }
    }

    public var label: String {
      switch self {
      case .subreddit(let name): "r/\(name)"
      case .user(let name): "u/\(name)"
      }
    }
  }

  /// Reddit's own places, by path; the front page's is empty.
  public static let front = ["": "Home", "/r/popular": "Popular", "/r/all": "All"]

  /// Its path on Reddit, several subreddits joined by pluses.
  public var place = ""
  public var sort = Sort.hot
  public var period = Period.week
  public var search = ""
  public var everywhere = false
  public var searchSort = SearchSort.relevance
  public var searchPeriod = Period.all

  public init(place: String = "") { self.place = place }

  public static func member(of place: String) -> Member? {
    guard front[place] == nil else { return nil }
    if let match = place.wholeMatch(of: /(?i)\/r\/([\w-]{2,40})/) { return .subreddit(match.1.lowercased()) }
    if let match = place.wholeMatch(of: /(?i)\/user\/([\w-]{1,20})\/submitted/) { return .user(match.1.lowercased()) }
    return nil
  }

  public var member: Member? { Self.member(of: place) }

  /// Whether a search can stay within the place; Reddit's own search all of it.
  public var searchable: Bool { Self.front[place] == nil }

  /// Its path as Studio's server lists it.
  public var path: String {
    func joined(_ path: String, _ items: [URLQueryItem]) -> String {
      var url = URLComponents()
      url.path = path
      if !items.isEmpty { url.queryItems = items }
      return (url.string ?? path).replacing("+", with: "%2B")
    }
    let user: String? = if case .user(let name) = member { name } else { nil }
    if !search.isEmpty {
      let within = !everywhere && searchable
      let theirs = within ? user : nil
      var items = [URLQueryItem(name: "q", value: theirs.map { "author:\($0) \(search)" } ?? search)]
      if within, theirs == nil { items.append(URLQueryItem(name: "restrict_sr", value: "on")) }
      items += [URLQueryItem(name: "sort", value: searchSort.rawValue), URLQueryItem(name: "t", value: searchPeriod.rawValue)]
      return joined("\(within && theirs == nil ? place : "")/search", items)
    }
    let times = sort.timed ? [URLQueryItem(name: "t", value: period.rawValue)] : []
    if user != nil {
      // Reddit has no rising posts of a user.
      return joined(place, [URLQueryItem(name: "sort", value: sort == .rising ? "hot" : sort.rawValue)] + times)
    }
    return "\(place)/\(sort.rawValue)\(sort.timed ? "?t=\(period.rawValue)" : "")"
  }
}

/// What a pasted Reddit link names, or a typed r/name, r/a+b or u/name.
public enum RedditLink: Equatable, Sendable {
  case post(id: String, subreddit: String?)
  /// A share link, which Studio follows to its post.
  case share(subreddit: String, code: String)
  case place(String, sort: RedditListing.Sort?, period: RedditListing.Period?, search: String)

  /// Reads a link to Reddit, or to the Redlib Studio links to; anything else is a search.
  public init?(_ text: String, redlib: String = "") {
    var text = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if text.wholeMatch(of: /(?i)\/?(?:r|u|user)\/[\w+-]+\/?/) != nil {
      text = "https://www.reddit.com/" + text.drop { $0 == "/" }
    }
    guard let url = URLComponents(string: text), let host = url.host?.lowercased(), !host.isEmpty else { return nil }
    let own = URLComponents(string: redlib)?.host?.lowercased() == host
    guard own || host.wholeMatch(of: /(?:[\w-]+\.)?(?:reddit\.com|redd\.it)/) != nil else { return nil }
    var path = url.path
    if host == "redd.it", let match = path.wholeMatch(of: /\/(\w+)\/?/) { path = "/comments/\(match.1)" }
    func item(_ name: String) -> String? { url.queryItems?.first { $0.name == name }?.value }
    if let match = path.prefixMatch(of: /(?i)\/(?:(r|u|user)\/([\w-]+)\/)?(?:comments|gallery)\/([a-z0-9]{1,16})(?:\/|$)/) {
      // A user's profile is the subreddit u_name.
      let subreddit = match.2.map { match.1?.lowercased() == "r" ? String($0) : "u_\($0)" }
      self = .post(id: match.3.lowercased(), subreddit: subreddit)
      return
    }
    if let match = path.wholeMatch(of: /(?i)\/(r|u|user)\/([\w-]+)\/s\/(\w+)\/?/) {
      self = .share(subreddit: match.1.lowercased() == "r" ? String(match.2) : "u_\(match.2)", code: String(match.3))
      return
    }
    let period = item("t").flatMap(RedditListing.Period.init)
    if let match = path.prefixMatch(of: /(?i)\/r\/([\w+-]+)(?:\/(\w+))?/) {
      let page = match.2?.lowercased() ?? ""
      self = .place("/r/\(match.1)", sort: .init(rawValue: page), period: period, search: page == "search" ? item("q") ?? "" : "")
    } else if let match = path.prefixMatch(of: /(?i)\/u(?:ser)?\/([\w-]{1,20})/) {
      self = .place("/user/\(match.1)/submitted", sort: item("sort").flatMap(RedditListing.Sort.init), period: period, search: "")
    } else {
      self = .place("", sort: .init(rawValue: String(path.drop { $0 == "/" })), period: period, search: "")
    }
  }
}

/// Reading and writing feeds as text to share, `Name: a+b+c`.
public enum RedditFeeds {
  /// Subreddit names from names, r/ links or a feed's a+b, lowercased, each once, and the first that names none.
  public static func names(in text: String) -> (names: [String], invalid: String?) {
    var names: [String] = []
    var invalid: String?
    for entry in text.split(whereSeparator: { $0.isWhitespace || $0 == "," || $0 == "+" }) {
      let name = entry.replacing(/^(?i)https?:\/\/[^\/]+/, with: "").replacing(/^(?i)\/?r\//, with: "").replacing(/\/.*$/, with: "").lowercased()
      if name.wholeMatch(of: /[a-z0-9_]{2,21}/) == nil {
        invalid = invalid ?? String(entry)
      } else if !names.contains(name) {
        names.append(name)
      }
    }
    return (names, invalid)
  }

  public static func text(_ feeds: [RedditFeedInput]) -> String {
    feeds.map { "\($0.name): \($0.user.map { "u/\($0)" } ?? ($0.subreddits ?? []).joined(separator: "+"))" }.joined(separator: "\n")
  }

  /// An ID for a feed's name that no other feed has.
  public static func id(for name: String, among taken: [String]) -> String {
    let plain = name.lowercased().replacing(/[^a-z0-9_-]+/, with: "-").trimmingCharacters(in: CharacterSet(charactersIn: "-")).prefix(56)
    let id = plain.isEmpty ? "feed" : String(plain)
    return taken.contains(id) ? (2...).lazy.map { "\(id)-\($0)" }.first { !taken.contains($0) }! : id
  }

  /// The feeds with those lines of text add; a line naming a feed there already adds to it.
  public static func adding(_ text: String, to feeds: [RedditFeedInput]) -> (feeds: [RedditFeedInput], read: Int) {
    var next = feeds
    var read = 0
    for line in text.split(whereSeparator: \.isNewline) {
      let named = line.wholeMatch(of: /\s*([^:]{1,80}?)\s*:\s*(?!\/\/)(.+)/)
      let list = named.map { String($0.2) } ?? String(line)
      let user = named == nil ? nil : list.trimmingCharacters(in: .whitespaces).wholeMatch(of: /u\/([\w-]{1,20})/).map { String($0.1) }
      let subreddits = user == nil ? names(in: list).names : []
      if user == nil, subreddits.isEmpty { continue }
      read += 1
      let name = named.map { String($0.1) } ?? subreddits.prefix(2).joined(separator: " & ")
      if user == nil, let same = next.firstIndex(where: { $0.user == nil && $0.name.lowercased() == name.lowercased() }) {
        let had = next[same].subreddits ?? []
        next[same].subreddits = had + subreddits.filter { !had.contains($0) }
      } else {
        next.append(RedditFeedInput(id: id(for: name, among: next.map(\.id)), name: name, subreddits: subreddits, user: user))
      }
    }
    return (next, read)
  }
}
