// A brief glass bar above the bottom edge with what changed and Undo, as Mail offers Undo Send. It
// leaves after a few seconds or once used; iPhone has no toasts, so this is its only Undo.
import { GlassView } from "expo-glass-effect";
import { useEffect } from "react";
import { Pressable, StyleSheet, Text } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { colours, type } from "@/theme";

import { undoOffer } from "./undo";

const SHOWN_MS = 5000;

export function UndoBar() {
  const offer = undoOffer.useValue();
  const insets = useSafeAreaInsets();
  useEffect(() => {
    if (!offer) return;
    const timer = setTimeout(() => undoOffer.set(null), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [offer]);
  if (!offer) return null;
  return (
    <GlassView
      accessibilityLiveRegion="polite"
      isInteractive
      style={[styles.bar, { bottom: insets.bottom + 64 }]}
    >
      <Text numberOfLines={1} style={styles.message}>
        {offer.message}
      </Text>
      <Pressable
        accessibilityRole="button"
        hitSlop={8}
        onPress={() => {
          undoOffer.set(null);
          offer.undo();
        }}
      >
        <Text style={styles.undo}>Undo</Text>
      </Pressable>
    </GlassView>
  );
}

const styles = StyleSheet.create({
  bar: {
    alignItems: "center",
    alignSelf: "center",
    borderCurve: "continuous",
    borderRadius: 22,
    flexDirection: "row",
    gap: 16,
    maxWidth: 420,
    minHeight: 44,
    paddingHorizontal: 18,
    position: "absolute",
  },
  message: { ...type.subheadline, color: colours.text, flexShrink: 1 },
  undo: { ...type.headline, color: colours.accent },
});
