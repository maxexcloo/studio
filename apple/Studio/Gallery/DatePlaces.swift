import StudioKit
import SwiftUI

/// The days a gallery has, to go straight to one.
struct DatePlaces: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  @Binding var query: GalleryQuery

  private struct Month: Identifiable {
    let id: String
    let title: String
    var days: [(date: Date, name: String, items: Int)] = []
  }

  @State private var months: [Month]?
  @State private var problem: String?

  var body: some View {
    NavigationStack {
      List(months ?? []) { month in
        Section(month.title) {
          ForEach(month.days, id: \.date) { day in
            Button {
              query.day = day.date
              dismiss()
            } label: {
              LabeledContent {
                Text(day.items, format: .number).monospacedDigit()
              } label: {
                HStack {
                  Text(day.name)
                  if query.day == day.date { Image(systemName: "checkmark").foregroundStyle(.tint) }
                }
              }
              .contentShape(.rect)
            }
            .buttonStyle(.plain)
          }
        }
      }
      .overlay {
        if let problem {
          LoadFailure(message: problem) { await load() }
        } else if months == nil {
          ProgressView()
        } else if months?.isEmpty == true {
          ContentUnavailableView("Nothing Here Yet", systemImage: "calendar")
        }
      }
      .drawerGround()
      .navigationTitle("Go to Date")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark", role: .close) { dismiss() } } }
      .task { await load() }
    }
    .drawer()
    #if os(macOS)
      .frame(width: 360, height: 480)
    #endif
  }

  private func load() async {
    problem = nil
    do {
      let periods = try await session.send(query.timeline)
      let calendar = Calendar.current
      var found: [Month] = []
      for period in periods {
        let parts = period.period.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3, let date = calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])) else { continue }
        let id = String(period.period.prefix(7))
        if found.last?.id != id { found.append(Month(id: id, title: date.formatted(.dateTime.month(.wide).year()))) }
        found[found.count - 1].days.append((date, date.formatted(.dateTime.weekday(.wide).day()), period.items))
      }
      months = found
    } catch { problem = error.localizedDescription }
  }
}
