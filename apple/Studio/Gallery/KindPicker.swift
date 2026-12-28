import SwiftUI

/// Images, Videos and Audio as symbols in a screen's bar, or by name on the Mac.
struct KindPicker: View {
  var kinds = GalleryQuery.Kind.allCases
  @Binding var kind: GalleryQuery.Kind

  var body: some View {
    Picker("Kind", selection: $kind) {
      ForEach(kinds) { kind in
        // Names leave no room for the rest beside iPad's tabs.
        #if os(iOS)
          Image(systemName: kind.symbol).accessibilityLabel(kind.title)
        #else
          Text(kind.title)
        #endif
      }
    }
    .pickerStyle(.segmented)
    .fixedSize()
  }
}
