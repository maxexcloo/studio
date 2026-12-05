import { Text } from "react-native";

import { colours, type } from "@/theme";

import type { CaptionProps } from "./types";

export function Caption({ lines, text }: CaptionProps) {
  return (
    <Text
      dynamicTypeRamp="footnote"
      numberOfLines={lines}
      style={{ ...type.footnote, color: colours.muted }}
    >
      {text}
    </Text>
  );
}
