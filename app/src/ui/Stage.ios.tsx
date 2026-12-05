// A surface that stays dark in both schemes, such as the Dream stage. SwiftUI controls inside it
// read the forced scheme from context. Its bar is a plain row: the buttons bring their own glass.
import { createContext } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { stage } from "@/theme";

import type { StageBarProps, StageProps } from "./types";

export const ForcedScheme = createContext<"dark" | undefined>(undefined);

export function Stage({ children }: StageProps) {
  return (
    <ForcedScheme.Provider value="dark">
      <View style={{ backgroundColor: stage.background, flex: 1 }}>{children}</View>
    </ForcedScheme.Provider>
  );
}

export function StageBar({ children }: StageBarProps) {
  const { bottom } = useSafeAreaInsets();
  return (
    <View
      style={{
        alignItems: "center",
        alignSelf: "center",
        flexDirection: "row",
        gap: 4,
        marginBottom: bottom + 12,
        paddingHorizontal: 12,
      }}
    >
      {children}
    </View>
  );
}
