import SwiftUI

/// A slider's number, which can be typed over too. It takes the nearest value allowed as it is typed, and shows it once typing ends.
struct NumberField: View {
  let title: String
  @Binding var value: Double
  let range: ClosedRange<Double>
  let digits: Int

  @State private var text = ""
  @FocusState private var typing: Bool

  var body: some View {
    TextField(title, text: Binding { typing ? text : shown } set: {
      text = $0
      take()
    })
    .labelsHidden()
    .textFieldStyle(.plain)
    .multilineTextAlignment(.trailing)
    .monospacedDigit()
    .foregroundStyle(typing ? .primary : .secondary)
    .focused($typing)
    .onSubmit { typing = false }
    .onChange(of: typing) { if typing { text = shown } }
    .frame(minWidth: 44)
    .fixedSize()
    #if os(iOS)
      .keyboardType(range.lowerBound < 0 ? .numbersAndPunctuation : digits == 0 ? .numberPad : .decimalPad)
    #endif
    .accessibilityLabel("\(title) Value")
  }

  private var shown: String { value.formatted(.number.precision(.fractionLength(digits)).grouping(.never)) }

  private func take() {
    guard let typed = try? Double(text, format: .number), typed.isFinite else { return }
    let places = pow(10, Double(digits))
    value = min(max((typed * places).rounded() / places, range.lowerBound), range.upperBound)
  }
}
