// System colours, so light and dark follow the system. Only the accent is Studio's own: amber is
// too pale on white for tinted text, so light mode uses a darker step.
import { DynamicColorIOS, PlatformColor } from "react-native";

import type { Palette } from "./types";

export const palette: Palette = {
  accent: DynamicColorIOS({ dark: "#FFB31A", light: "#BD7D05" }),
  accentFill: DynamicColorIOS({ dark: "#382401", light: "#FFEBC2" }),
  accentText: DynamicColorIOS({ dark: "#FFF7E6", light: "#704802" }),
  background: PlatformColor("systemBackground"),
  bad: PlatformColor("systemRed"),
  border: PlatformColor("separator"),
  card: PlatformColor("secondarySystemBackground"),
  grouped: PlatformColor("systemGroupedBackground"),
  danger: PlatformColor("systemRed"),
  muted: PlatformColor("secondaryLabel"),
  ok: PlatformColor("systemGreen"),
  raised: PlatformColor("secondarySystemFill"),
  text: PlatformColor("label"),
  warn: PlatformColor("systemOrange"),
};
