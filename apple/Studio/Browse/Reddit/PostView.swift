import StudioKit
import SwiftUI

/// One post, by itself: its pictures in the viewer, or its words and comments.
struct PostView: View {
  @Environment(Session.self) private var session
  let id: String
  let subreddit: String?

  @State private var post: RedditPost?
  @State private var failure: String?

  var body: some View {
    Group {
      if let post, !post.media.isEmpty {
        FindViewer(query: .reddit(query), id: .post(post.id), index: 0)
          .onAppear { session.router.immersed = true }
          .onDisappear { session.router.immersed = false }
      } else if let post {
        let browse = session.browse
        let find = Find.post(post)
        let liked = browse.liked(find)
        FindDetails(find: find)
          .navigationTitle("Post")
          .menuBar { FindRows(session: session, finds: [find]).whole() }
          .inlineTitle()
          .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
              Button("Like", systemImage: liked ? "hand.thumbsup.fill" : "hand.thumbsup") { browse.toggleLike([find]) }
            .accessibilityAddTraits(liked ? .isSelected : [])
                .tint(liked ? .green : nil)
              Button("Dislike", systemImage: "hand.thumbsdown") { browse.toggleHidden([find]) }
              FindKeeping(find: find)
              Menu("More", systemImage: "ellipsis") { FindMenu(find: find) }
            }
          }
      } else if let failure {
        LoadFailure(message: failure, retry: load)
      } else {
        ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }
    .task { await load() }
    .task { session.browse.start(.reddit) }
  }

  private var query: RedditQuery {
    var query = RedditQuery()
    query.source = .post(id: id, subreddit: subreddit)
    return query
  }

  private func load() async {
    do {
      guard let found = try await session.browse.reddit.page(id, in: subreddit).post else {
        throw StudioError.refused(status: 404, message: "Couldn't open that post.")
      }
      post = found
      failure = nil
    } catch is CancellationError {
    } catch {
      failure = error.localizedDescription
    }
  }
}

/// A post in the gallery's order: its title, flair and words, the prompt it shares, where it is from,
/// its file, then its comments.
struct PostDetails: View {
  @Environment(Session.self) private var session
  let post: RedditPost
  let index: Int

  private enum Order: String, CaseIterable, Identifiable {
    case best, top, new, controversial, old, qa
    var id: Self { self }
    var title: String { self == .qa ? "Q&A" : rawValue.capitalized }
  }

  @State private var page: RedditPostPage?
  @State private var made: MediaAIMetadata?
  @State private var order = Order.best
  @State private var failed = false
  /// The post's words and its comments', read into text away from the screen.
  @State private var words: AttributedString?
  @State private var texts: [AttributedString] = []

  private var browse: BrowseStore { session.browse }
  private var full: RedditPost? { page?.post }
  private var picture: RedditPostMedia? { post.media.indices.contains(index) ? post.media[index] : nil }

  var body: some View {
    let made = made ?? post.metadata
    Section {
      Text(post.title).font(.headline).textSelection(.enabled)
      if !flags(made).isEmpty {
        FlowLayout(spacing: 6) {
          ForEach(flags(made), id: \.self) { flag in
            Text(flag).font(.caption.weight(.semibold)).padding(.horizontal, 8).padding(.vertical, 3)
              .foregroundStyle(flag == "NSFW" ? AnyShapeStyle(.red) : AnyShapeStyle(.primary))
              .background(.quaternary, in: .capsule)
          }
        }
      }
      if let words { LongText(text: words, lines: 16) }
      if let link = post.link, let url = PlainHTML.page(URL(string: link)) { Link(link, destination: url).lineLimit(3) }
    }
    .environment(\.openURL, OpenURLAction(handler: follow))
    .task(id: index) { self.made = await browse.reddit.metadata(post, index) }
    .task(id: order) { await read() }
    if let prompt = made?.prompt, !prompt.isEmpty {
      PromptRows(prompt: prompt, negative: made?.negative)
      Section { Button("Use Prompt", systemImage: "text.quote") { if let made { browse.usePrompt(made) } } }
    }
    FactRows(
      "Generation",
      [
        ("Guidance", made?.guidance), ("Made With", made?.tool), ("Model", made?.model), ("Sampler", made?.sampler),
        ("Scheduler", made?.scheduler), ("Seed", made?.seed), ("Steps", made?.steps),
      ])
    if let used = made?.resources, !used.isEmpty { loras(used) }
    FactRows(
      title: "Origin",
      facts: [
        ("Posted", Date(timeIntervalSince1970: Double(post.created)).formatted(date: .abbreviated, time: .shortened)),
        ("Score", (full?.score ?? post.score)?.formatted()),
      ]
    ) {
      if let subreddit = Find.post(post).subreddit {
        FactLink(name: "Subreddit", value: "r/\(subreddit)") { open(.subreddit(subreddit)) }
      }
      if let author = Find.post(post).creator { FactLink(name: "Author", value: "u/\(author)") { open(.user(author)) } }
      if let page = browse.page(.post(post)) { Link(destination: page) { LabeledContent("From", value: "Reddit") }.foregroundStyle(.primary) }
    }
    CollectionRows(find: .post(post))
    if let picture, let width = picture.width, let height = picture.height, width > 0 { FactRows("File", [("Dimensions", "\(width) × \(height)")]) }
    comments.environment(\.openURL, OpenURLAction(handler: follow))
  }

  private func flags(_ made: MediaAIMetadata?) -> [String] {
    [post.nsfw == true ? "NSFW" : nil, post.spoiler == true ? "Spoiler" : nil, post.flair, made?.tool == "ComfyUI" ? "Comfy" : nil]
      .compactMap(\.self).filter { !$0.isEmpty }
  }

  private func open(_ member: RedditListing.Member) { browse.open(.reddit(browse.reddit.choices.query(member.path))) }

  /// Opens a Reddit link here where it names a place or post.
  private func follow(_ url: URL) -> OpenURLAction.Result {
    session.browse.follow(url) ? .handled : .systemAction
  }

  private func loras(_ used: [MediaAIResource]) -> some View {
    Section("LoRAs") {
      ForEach(Array(used.enumerated()), id: \.offset) { _, resource in
        let own = BrowsePrompt.lora(resource.name, among: browse.civitai.loras)
        LabeledContent {
          if let weight = resource.weight, weight != 0 { Text(weight, format: .number.precision(.fractionLength(0...2))) }
        } label: {
          Text(own?.name ?? resource.name)
          if own != nil { Text("Installed") }
        }
      }
    }
  }

  private var comments: some View {
    Section {
      if let page {
        if page.comments.isEmpty { Text("No Comments").foregroundStyle(.secondary) }
        ForEach(Array(zip(page.comments, texts).enumerated()), id: \.offset) { _, item in
          let comment = item.0
          CommentRow(
            author: "u/\(comment.author)", created: comment.created, depth: comment.depth,
            score: comment.score.map { ($0, "arrow.up", "Score") }, original: comment.op == true, text: item.1
          ) {
            if let made = comment.metadata, made.prompt?.isEmpty == false {
              Button("Use Prompt", systemImage: "text.quote") { browse.usePrompt(made) }.buttonStyle(.bordered).controlSize(.small)
            }
          }
        }
      } else if failed {
        LabeledContent("Couldn't load comments.") { AsyncButton("Try Again") { await read() } }
      } else {
        ProgressView().frame(maxWidth: .infinity)
      }
    } header: {
      HStack {
        Text("Comments")
        Spacer()
        Picker("Sort Comments", selection: $order) { ForEach(Order.allCases) { Text($0.title) } }
          .pickerStyle(.menu)
          .labelsHidden()
          .font(.footnote)
      }
    }
  }

  private func read() async {
    failed = false
    do {
      if words == nil, let text = post.text { words = await PlainHTML.all([text]).first }
      let read = try await browse.reddit.page(post.id, in: post.subreddit, sort: order == .best ? nil : order.rawValue)
      if words == nil, let text = read.post?.text, !text.isEmpty { words = await PlainHTML.all([text]).first }
      texts = await PlainHTML.all(read.comments.map(\.body))
      page = read
    } catch is CancellationError {
    } catch {
      failed = page == nil
    }
  }
}

extension BrowseStore {
  /// Opens a link here where it names one of Reddit's places or posts.
  func follow(_ url: URL) -> Bool {
    switch RedditLink(url.absoluteString, redlib: reddit.redlib) {
    case .post(let id, let subreddit): session.router.open(.find(.post(id: id, subreddit: subreddit)))
    case .place(let place, _, _, _) where !place.isEmpty: open(.reddit(reddit.choices.query(place)))
    case .share(let subreddit, let code):
      Task {
        await session.perform {
          let post = try await session.send(API.getRedditShare(code: code, subreddit: subreddit))
          session.router.open(.find(.post(id: post.id, subreddit: post.subreddit)))
        }
      }
    default: return false
    }
    return true
  }
}

/// A user's comments, newest first, each under the post it answers.
struct UserComments: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  let name: String

  @State private var comments: [(comment: RedditComment, text: AttributedString)] = []
  @State private var next: String?
  @State private var read = false
  @State private var failure: String?

  var body: some View {
    NavigationStack {
      List {
        ForEach(Array(comments.enumerated()), id: \.offset) { index, item in
          let comment = item.comment
          VStack(alignment: .leading, spacing: 4) {
            if let post = comment.post {
              Button(post.title) {
                dismiss()
                session.router.open(.find(.post(id: post.id, subreddit: post.subreddit)))
              }
              .font(.subheadline.weight(.semibold))
              .multilineTextAlignment(.leading)
            }
            CommentRow(
              author: comment.post.map { "r/\($0.subreddit)" } ?? "", created: comment.created, depth: 0,
              score: comment.score.map { ($0, "arrow.up", "Score") }, text: item.text
            ) {}
          }
          .onAppear { if index == comments.count - 1, next != nil { Task { await load() } } }
        }
      }
      .environment(
        \.openURL,
        OpenURLAction { url in
          guard session.browse.follow(url) else { return .systemAction }
          dismiss()
          return .handled
        }
      )
      .overlay {
        if comments.isEmpty {
          if let failure { LoadFailure(message: failure, retry: load) } else if read { ContentUnavailableView("No Comments", systemImage: "bubble") } else { ProgressView() }
        }
      }
      .navigationTitle("u/\(name) · Comments")
      .inlineTitle()
      .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
      .task { await load() }
    }
    .sheetSize()
  }

  private func load() async {
    do {
      let page = try await session.send(API.getRedditUsersComments(name: name, after: next))
      let texts = await PlainHTML.all(page.items.map(\.body))
      comments += zip(page.items, texts).map { ($0, $1) }
      next = page.next.flatMap { $0.isEmpty ? nil : $0 }
      (read, failure) = (true, nil)
    } catch is CancellationError {
    } catch {
      failure = error.localizedDescription
    }
  }
}
