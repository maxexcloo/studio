// The Dynamic Type text styles at the default size; Text scales them with the user's choice.
export const type = {
  body: { fontSize: 17, lineHeight: 22 },
  caption: { fontSize: 12, lineHeight: 16 },
  footnote: { fontSize: 13, lineHeight: 18 },
  headline: { fontSize: 17, fontWeight: "600", lineHeight: 22 },
  subheadline: { fontSize: 15, lineHeight: 20 },
  title: { fontSize: 28, fontWeight: "700", letterSpacing: 0.35, lineHeight: 34 },
} as const;
