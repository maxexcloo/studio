// A screen's surface: the background every space and page sits on, optionally the grouped one
// (Settings, Library and editors), below the bars drawn over it or centring a lone state.
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { colours } from "@/theme";

import { useInsets } from "./insets";

export function Screen({
  below,
  centred,
  children,
  grouped,
}: {
  /** Starts below the bars drawn over it, for content that does not scroll under them. */
  below?: boolean;
  centred?: boolean;
  children: ReactNode;
  grouped?: boolean;
}) {
  const insets = useInsets();
  return (
    <View
      style={[
        styles.screen,
        grouped && styles.grouped,
        centred && styles.centred,
        below && { paddingTop: insets.top },
      ]}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  centred: { justifyContent: "center" },
  grouped: { backgroundColor: colours.grouped },
  screen: { backgroundColor: colours.background, flex: 1 },
});
