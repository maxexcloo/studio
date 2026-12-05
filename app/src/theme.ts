// The only place colours live: system colours on iOS and web.css tokens on the web, both following
// the system scheme (src/ui/palette).
import { Platform } from "react-native";

import { palette } from "@/ui/palette";

const web = Platform.OS === "web";

export const colours = palette;

/** The filled primary: amber with a black label in both schemes. */
export const primary = { fill: "#FFB31A", label: "#000000" };

/** Surfaces that stay dark in both schemes, such as the Dream stage. */
export const stage = {
  background: "#000000",
  bar: "#151517",
  border: "rgba(255,255,255,0.1)",
  muted: "rgba(235,235,245,0.6)",
  text: "#FFFFFF",
};

/** Comfortable reading width for feeds and chats on wide screens. */
export const columnWidth = 760;

// iOS sizes are the Dynamic Type text styles at the default setting, scaled by the user's choice;
// the web uses legacy's scale in Geist.
const family = web ? "var(--font-sans)" : undefined;
export const type = {
  body: { fontFamily: family, fontSize: web ? 16 : 17, lineHeight: web ? 25 : 22 },
  caption: { fontFamily: family, fontSize: 12, lineHeight: 16 },
  footnote: { fontFamily: family, fontSize: web ? 12 : 13, lineHeight: 18 },
  headline: { fontFamily: family, fontSize: web ? 16 : 17, fontWeight: "600", lineHeight: 22 },
  subheadline: { fontFamily: family, fontSize: web ? 14 : 15, lineHeight: web ? 22 : 20 },
  title: {
    fontFamily: family,
    fontSize: web ? 24 : 28,
    fontWeight: web ? "600" : "700",
    letterSpacing: web ? -0.3 : 0.35,
    lineHeight: web ? 32 : 34,
  },
} as const;
