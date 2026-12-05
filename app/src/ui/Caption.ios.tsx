import { Text } from "react-native";

import { colours, type } from "@/theme";

import type { CaptionProps } from "./types";

export function Caption({ lines, text, tone }: CaptionProps) {
  return (
    <Text
      dynamicTypeRamp="footnote"
      numberOfLines={lines}
      style={{ ...type.footnote, color: tone === "danger" ? colours.danger : colours.muted }}
    >
      {text}
    </Text>
  );
}
