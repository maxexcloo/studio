import SwiftUI

/// Ways to begin, for a chat with nothing in it: each puts its words in the box to finish.
struct Starters: View {
  let box: ChatBox

  private static let all = [
    ("Make an Image", "photo", "Make an image of "),
    ("Change the Last One", "paintbrush", "Take the last image I made and "),
    ("Find Something", "magnifyingglass", "Find the images I made of "),
    ("Write a Prompt", "text.quote", "Write a prompt for "),
  ]

  var body: some View {
    // A chat opened with a question or something attached already has its beginning.
    if box.hint.isEmpty, box.attachments.isEmpty {
      ViewThatFits(in: .vertical) {
        list
        ScrollView { list }
      }
    }
  }

  private var list: some View {
    VStack(spacing: 16) {
      Text("What would you like to make?").font(.title3.weight(.semibold)).multilineTextAlignment(.center)
      FlowLayout(spacing: 8, centred: true) {
        ForEach(Self.all, id: \.0) { title, symbol, words in Button(title, systemImage: symbol) { box.pick(words) } }
      }
      .buttonStyle(.bordered)
      .buttonBorderShape(.capsule)
    }
    .frame(maxWidth: 480)
    .padding(16)
  }
}
