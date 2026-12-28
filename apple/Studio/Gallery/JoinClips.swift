import StudioKit
import SwiftUI

/// The chosen clips in playing order, to rearrange before they become one new video.
struct JoinClips: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  let ids: [Int]

  @State private var clips: [StoreMedia] = []
  @State private var joining = false

  /// The most Studio joins at once.
  static let most = 50

  var body: some View {
    NavigationStack {
      List {
        ForEach(clips, id: \.id) { clip in
          HStack(spacing: 12) {
            MediaImage(id: clip.shown.id, hash: clip.thumbhash, size: CGSize(width: 64, height: 44)).clipShape(.thumbnail)
            VStack(alignment: .leading, spacing: 2) {
              Text(clip.label).lineLimit(1)
              Text(Duration.seconds(clip.duration).formatted(.time(pattern: .minuteSecond))).font(.footnote).foregroundStyle(.secondary)
            }
            Spacer()
            #if os(macOS)
              Image(systemName: "line.3.horizontal").foregroundStyle(.tertiary)
            #endif
          }
          .accessibilityElement(children: .combine)
        }
        .onMove { clips.move(fromOffsets: $0, toOffset: $1) }
      }
      #if os(iOS)
        .environment(\.editMode, .constant(.active))
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .drawerGround()
      .navigationTitle("Join Clips")
      .overlay { if clips.isEmpty { ProgressView() } }
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } }
        ToolbarItem(placement: .confirmationAction) { Button("Join") { join() }.disabled(clips.count < 2 || joining) }
      }
    }
    .task {
      guard clips.isEmpty else { return }
      var read: [StoreMedia] = []
      let done = await session.perform { for id in ids { read.append(try await session.send(API.getMedia(id: id))) } }
      if done { clips = read } else { dismiss() }
    }
    .drawer()
    #if os(macOS)
      .frame(width: 420, height: 420)
    #endif
  }

  private func join() {
    joining = true
    Task {
      let done = await session.perform {
        let made = try await session.send(API.postMediaJoin(body: HttpapiJoinFormInput(ids: clips.map(\.id))))
        session.say("Clips Joined", .finished, action: "View") { [session] in session.router.leave(for: .item(ItemRoute(id: made.id))) }
        session.finished(with: ids)
      }
      joining = false
      if done { dismiss() }
    }
  }
}
