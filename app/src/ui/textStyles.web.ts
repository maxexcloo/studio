// Legacy's type scale in Geist.
const family = "var(--font-sans)";

export const type = {
  body: { fontFamily: family, fontSize: 16, lineHeight: 25 },
  caption: { fontFamily: family, fontSize: 12, lineHeight: 16 },
  footnote: { fontFamily: family, fontSize: 12, lineHeight: 18 },
  headline: { fontFamily: family, fontSize: 16, fontWeight: "600", lineHeight: 22 },
  subheadline: { fontFamily: family, fontSize: 14, lineHeight: 22 },
  title: {
    fontFamily: family,
    fontSize: 24,
    fontWeight: "600",
    letterSpacing: -0.3,
    lineHeight: 32,
  },
} as const;
