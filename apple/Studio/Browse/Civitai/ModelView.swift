import StudioKit
import SwiftUI

/// A model as it stands here: its samples, what it is and does, and the version to install.
struct ModelView: View {
  @Environment(Session.self) private var session
  @Environment(\.horizontalSizeClass) private var sizeClass
  let id: Int

  @State private var asked: Int?
  @State private var model: CivitaiModel?
  @State private var about: AttributedString?
  @State private var failure: String?

  init(id: Int, version: Int?) {
    self.id = id
    _asked = State(initialValue: version)
  }

  private var browse: BrowseStore { session.browse }
  private var civitai: CivitaiStore { browse.civitai }

  var body: some View {
    Group {
      if let model {
        GeometryReader { space in
          let version = civitai.version(of: model, asked: asked)
          if space.size.width >= 820 {
            HStack(spacing: 0) {
              if let version, !version.images.isEmpty {
                ScrollView { Samples(version: version, width: space.size.width - 400, open: { open($0, version) }) }
                Divider()
              }
              details(model, version, strip: false).frame(width: version?.images.isEmpty == false ? 400 : space.size.width)
            }
          } else {
            details(model, version, strip: true)
          }
        }
      } else if let failure {
        LoadFailure(message: failure, retry: load)
      } else {
        ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }
    .navigationTitle(model?.name ?? "Model")
    .inlineTitle()
    .toolbar {
      if let model {
        ToolbarItemGroup(placement: .primaryAction) {
          let find = Find.model(model)
          let liked = browse.liked(find)
          Button("Like", systemImage: liked ? "hand.thumbsup.fill" : "hand.thumbsup") { browse.toggleLike([find]) }
            .accessibilityAddTraits(liked ? .isSelected : [])
            .tint(liked ? .green : nil)
          Button("Dislike", systemImage: "hand.thumbsdown") { browse.toggleHidden([find]) }
          Button("Recreate…", systemImage: "arrow.clockwise") { Task { await browse.recreate(find) } }
          if sizeClass != .compact { FindKeeping(find: find) }
          Menu("More", systemImage: "ellipsis") { FindMenu(find: find) }
        }
      }
    }
    .menuBar { model.map { FindRows(session: session, finds: [.model($0)]).whole() } ?? [] }
    .task(id: civitai.reads) { await load() }
    .task { browse.start(.civitai) }
  }

  private func load() async {
    do {
      let found = try await civitai.model(id)
      if let text = found.description, !text.isEmpty { about = await PlainHTML.all(markdown: [text]).first }
      model = found
      failure = nil
    } catch is CancellationError {
    } catch {
      if model == nil, !Task.isCancelled { failure = error.localizedDescription }
    }
  }

  private func samples(_ version: CivitaiModelVersion) -> FindQuery? {
    let ids = version.images.map(\.id).filter { $0 > 0 }
    guard !ids.isEmpty else { return nil }
    var query = CivitaiQuery()
    (query.tab, query.source) = (.images, .ids(ids))
    return .civitai(query)
  }

  private func open(_ image: CivitaiVersionImage, _ version: CivitaiModelVersion) {
    guard image.id > 0, let query = samples(version) else { return }
    session.router.open(.find(.viewer(query, .media(image.id), index: 0)))
  }

  // MARK: Details

  private func details(_ model: CivitaiModel, _ version: CivitaiModelVersion?, strip: Bool) -> some View {
    List {
      if strip, let version, !version.images.isEmpty {
        Section { SampleStrip(version: version) { open($0, version) } }
          .listRowInsets(EdgeInsets())
          .listRowBackground(Color.clear)
      }
      Section {
        VStack(alignment: .leading, spacing: 4) {
          Text(model.name).font(.title2.bold()).textSelection(.enabled)
          Text([CivitaiTerms.type(model.type), version?.baseModel ?? "", runs(model, version)].filter { !$0.isEmpty }.joined(separator: " · "))
            .foregroundStyle(.secondary)
          if let stats = model.stats {
            Text("\(stats.downloadCount.formatted(.number.notation(.compactName))) downloads · \(stats.thumbsUpCount.formatted(.number.notation(.compactName))) likes")
              .foregroundStyle(.secondary)
              .monospacedDigit()
          }
        }
        .font(.subheadline)
        if let version { VersionRows(model: model, version: version, asked: $asked) }
        if let creator = model.creator?.username, !creator.isEmpty {
          FactLink(name: "Creator", value: creator) { browse.more(from: creator, like: .model(model)) }
        }
      }
      if let about { Section("About") { LongText(text: about) } }
      if let version, !version.trainedWords.isEmpty {
        Section("Trigger Words") {
          ForEach(version.trainedWords, id: \.self) { word in
            Button { copy(word) } label: {
              HStack {
                Text(word).multilineTextAlignment(.leading)
                Spacer()
                Image(systemName: "doc.on.doc").foregroundStyle(.secondary)
              }
            }
            .foregroundStyle(.primary)
            .accessibilityLabel("Copy \(word)")
          }
          if version.trainedWords.count > 1 {
            Button("Copy Trigger Words") { copy(version.trainedWords.joined(separator: ", ")) }
          }
        }
      }
      if let version {
        Section {
          ForEach([CivitaiQuery.Tab.images, .videos]) { tab in
            Button("More \(tab.title)", systemImage: tab.symbol) {
              browse.open(.civitai(CivitaiQuery().only(tab) { $0.version = .init(id: version.id, name: "\(model.name) \(version.name)") }))
            }
          }
        }
      }
      if !model.tags.isEmpty {
        Section("Tags") {
          TagCloud(names: model.tags.sorted { $0.localizedStandardCompare($1) == .orderedAscending }) { tag in
            browse.open(.civitai(CivitaiQuery().only(.models) { $0.tag = tag }))
          }
        }
      }
      CollectionRows(find: .model(model))
      if let version { facts(model, version) }
      CivitaiComments(kind: "model", id: model.id)
    }
    .contentMargins(.top, 8, for: .scrollContent)
  }

  /// What runs it here, or that nothing does.
  private func runs(_ model: CivitaiModel, _ version: CivitaiModelVersion?) -> String {
    if let own = civitai.serving(model.id) { return "Running here as \(own.name)" }
    guard let version, let works = civitai.works(model.type, [version.baseModel]) else { return "" }
    let names = Set(civitai.takers(version.baseModel).map(\.name)).sorted()
    return works ? "Works with \(names.count > 2 ? "\(names.count) models" : names.joined(separator: " & "))" : "Won't Run Here"
  }

  private func facts(_ model: CivitaiModel, _ version: CivitaiModelVersion) -> some View {
    let file = version.files.first { $0.install == true }
    let facts: [(name: String, value: String?)] = [
      ("Base Model", version.baseModel), ("Licence", model.licence ?? "No restrictions listed"),
      ("Published", version.publishedAt.flatMap(CivitaiTerms.date)?.formatted(date: .abbreviated, time: .omitted)),
      ("Scan", file?.scan), ("Size", file?.summary),
    ]
    return FactRows(title: "Facts", facts: facts) {
      // Names and hashes are an administrator's.
      if session.administrator {
        ForEach(version.files, id: \.id) { file in
          VStack(alignment: .leading, spacing: 2) {
            Text(file.name)
            Text([version.files.count > 1 ? file.summary : nil, file.hashes.sha256].compactMap(\.self).joined(separator: " · ")).foregroundStyle(.secondary)
          }
          .font(.caption)
          .textSelection(.enabled)
        }
      }
      if let page = browse.page(.model(model)) { Link(destination: page) { LabeledContent("From", value: "Civitai") }.foregroundStyle(.primary) }
    }
  }
}

extension CivitaiModelFile {
  var flagged: Bool { [pickleScanResult, virusScanResult].contains("Danger") }
  var scan: String {
    if flagged { return "Flagged by scan" }
    return pickleScanResult == "Success" && virusScanResult == "Success" ? "Scanned" : "Not scanned"
  }
  var summary: String {
    [Int64(sizeKB * 1024).formatted(.byteCount(style: .file)), metadata.format].compactMap(\.self).filter { !$0.isEmpty }.joined(separator: " · ")
  }
}

/// Picks a version and installs it, or says what this Studio has of it.
private struct VersionRows: View {
  @Environment(Session.self) private var session
  let model: CivitaiModel
  let version: CivitaiModelVersion
  @Binding var asked: Int?

  var body: some View {
    let civitai = session.browse.civitai
    let own = civitai.lora(version.libraryId)
    let old = civitai.older(than: version, of: model)
    NavigationLink {
      List(model.modelVersions, id: \.id) { other in
        VersionChoice(model: model, version: other, chosen: other.id == version.id) { asked = other.id }
      }
      .navigationTitle("Version")
    } label: {
      LabeledContent("Version") {
        VStack(alignment: .trailing) {
          Text(version.name)
          Text(version.baseModel).font(.caption)
        }
      }
    }
    if version.files.contains(where: { $0.install == true && $0.flagged }) {
      Label("Flagged by scan", systemImage: "exclamationmark.triangle").foregroundStyle(.red)
    }
    if let download = civitai.download(version.id), download.state != "cancelled", own == nil { progress(download) }
    if let own {
      if session.administrator {
        Button("Show in Library", systemImage: "books.vertical") { session.router.open(.libraryItem(kind: "loras", id: own.id)) }
      } else {
        Label("Installed", systemImage: "checkmark")
      }
    } else if civitai.canInstall(version, of: model), civitai.installing(version.id) == nil, civitai.download(version.id)?.state != "done" {
      AsyncButton { await civitai.install(version.id, replacing: old?.libraryId) } label: {
        Label(old == nil ? "Install" : "Update", systemImage: "arrow.down.circle.fill").frame(maxWidth: .infinity)
      }
      .prominent(glass: false)
      if let old { Text("Updating replaces \(old.name).").font(.footnote).foregroundStyle(.secondary) }
    } else if version.earlyAccess == true {
      Text("Early Access").foregroundStyle(.secondary)
    } else if version.imported {
      Label("In Library", systemImage: "checkmark")
    }
  }

  private func progress(_ download: AgentDownload) -> some View {
    func bytes(_ count: Int) -> String { Int64(count).formatted(.byteCount(style: .file)) }
    let words =
      download.error
      ?? (download.state == "done"
        ? "Downloaded. Adding to Library…"
        : download.state == "queued"
          ? "Waiting to download…"
          : download.reconnecting == true ? "Reconnecting…" : download.total.map { "\(bytes(download.received)) of \(bytes($0))" } ?? bytes(download.received))
    return VStack(alignment: .leading, spacing: 6) {
      if download.state == "downloading", let total = download.total, total > 0 {
        ProgressView(value: min(Double(download.received), Double(total)), total: Double(total))
      }
      Text(words).font(.footnote).monospacedDigit().foregroundStyle(download.error == nil ? AnyShapeStyle(.secondary) : AnyShapeStyle(.red))
    }
  }
}

private struct VersionChoice: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  let model: CivitaiModel
  let version: CivitaiModelVersion
  let chosen: Bool
  let choose: () -> Void

  var body: some View {
    let civitai = session.browse.civitai
    let works = civitai.works(model.type, [version.baseModel])
    let status = civitai.lora(version.libraryId) != nil ? "Installed" : version.imported ? "In Library" : works.map { $0 ? "Works Here" : "Won't Run Here" }
    Button {
      choose()
      dismiss()
    } label: {
      HStack {
        VStack(alignment: .leading) {
          Text(version.name)
          Text([version.baseModel, status].compactMap(\.self).joined(separator: " · ")).font(.caption).foregroundStyle(.secondary)
        }
        Spacer()
        if chosen { Image(systemName: "checkmark").foregroundStyle(.tint) }
      }
    }
    .foregroundStyle(.primary)
    .accessibilityAddTraits(chosen ? .isSelected : [])
  }
}

/// A version's samples side by side, on iPhone.
private struct SampleStrip: View {
  @Environment(\.zoomSpace) private var space
  let version: CivitaiModelVersion
  let open: (CivitaiVersionImage) -> Void

  private let height = 260.0

  var body: some View {
    ScrollView(.horizontal) {
      LazyHStack(spacing: 8) {
        ForEach(Array(version.images.enumerated()), id: \.offset) { _, image in
          let picture = FindPicture(image)
          SampleButton(image: image, size: CGSize(width: (height * min(max(picture.ratio ?? 0.7, 0.5), 1.6)).rounded(), height: height), open: open)
        }
      }
      .scrollTargetLayout()
    }
    .scrollTargetBehavior(.viewAligned)
    .scrollIndicators(.hidden)
    .frame(height: height)
  }
}

/// A version's samples in columns, beside its details.
private struct Samples: View {
  let version: CivitaiModelVersion
  let width: Double
  let open: (CivitaiVersionImage) -> Void

  var body: some View {
    let count = max(2, Int(width / 260))
    let side = ((width - 2 * Double(count - 1)) / Double(count)).rounded(.down)
    HStack(alignment: .top, spacing: 2) {
      ForEach(0..<count, id: \.self) { column in
        LazyVStack(spacing: 2) {
          ForEach(Array(version.images.enumerated()).filter { $0.offset % count == column }, id: \.offset) { _, image in
            SampleButton(image: image, size: CGSize(width: side, height: (side / min(max(FindPicture(image).ratio ?? 0.7, 0.4), 3)).rounded()), open: open)
          }
        }
        .frame(width: side)
      }
    }
  }
}

private struct SampleButton: View {
  @Environment(\.zoomSpace) private var space
  let image: CivitaiVersionImage
  let size: CGSize
  let open: (CivitaiVersionImage) -> Void

  var body: some View {
    let picture = FindPicture(image)
    Button { open(image) } label: {
      RemoteImage(address: picture.thumbnail, size: size)
        .overlay(alignment: .topTrailing) {
          if picture.video { Image(systemName: "play.fill").font(.caption).foregroundStyle(.white).shadow(radius: 2).padding(8) }
        }
    }
    .buttonStyle(.plain)
    .opensFind(.media(image.id), in: space)
    .accessibilityLabel(picture.video ? "Sample Video" : "Sample Image")
  }
}
