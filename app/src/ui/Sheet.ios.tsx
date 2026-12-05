// A SwiftUI sheet (UISheetPresentationController) with medium and large detents; Liquid Glass on iOS 26.
import { BottomSheet, Group, Host, RNHostView } from "@expo/ui/swift-ui";
import { presentationDetents, presentationDragIndicator } from "@expo/ui/swift-ui/modifiers";
import { View } from "react-native";

import type { SheetProps } from "./types";

export function Sheet({ children, onClose, open }: SheetProps) {
  return (
    <Host style={{ position: "absolute" }}>
      <BottomSheet isPresented={open} onIsPresentedChange={(presented) => !presented && onClose()}>
        <Group
          modifiers={[
            presentationDetents(["medium", "large"]),
            presentationDragIndicator("visible"),
          ]}
        >
          <RNHostView>
            <View style={{ flex: 1 }}>{children}</View>
          </RNHostView>
        </Group>
      </BottomSheet>
    </Host>
  );
}
