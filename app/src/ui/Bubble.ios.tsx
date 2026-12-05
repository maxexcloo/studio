import { StyleSheet, Text } from "react-native";

import { colours, type } from "@/theme";

import type { BubbleProps } from "./types";

export function Bubble({ from, text }: BubbleProps) {
  return (
    <Text dynamicTypeRamp="body" selectable style={[styles.text, from === "user" && styles.user]}>
      {text}
    </Text>
  );
}

const styles = StyleSheet.create({
  text: { ...type.body, color: colours.text },
  user: {
    alignSelf: "flex-end",
    backgroundColor: colours.raised,
    borderCurve: "continuous",
    borderRadius: 18,
    maxWidth: "80%",
    overflow: "hidden",
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
});
