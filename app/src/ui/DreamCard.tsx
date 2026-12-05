// Dream's card on the dark stage: the deck column with the next card peeking underneath, the card
// with its caption and versions, the labelled verdict buttons and the action bar's side groups.
import { Image } from "expo-image";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { mediaSource } from "studio-web";

import { stage, type } from "@/theme";

import { Button } from "./Button";
import { useInsets } from "./insets";
import type { ButtonProps } from "./types";
import { usePhone } from "./useWide";

/** The column the card sits in, with the next card's thumbnail peeking under it. */
export function DreamDeck({ children, under }: { children: ReactNode; under?: string }) {
  const insets = useInsets();
  return (
    <View style={[styles.deck, { paddingTop: insets.top + 12 }]}>
      {under && (
        <View style={[styles.card, styles.under, { top: insets.top + 12 }]}>
          <Image contentFit="cover" source={mediaSource(under)} style={styles.media} />
        </View>
      )}
      {children}
    </View>
  );
}

export type CardProps = {
  children: ReactNode;
  reason: string;
  title: string;
  /** A set's members as thumbnails to switch between; the shown one is ringed. */
  versions?: { onShow: (index: number) => void; shown: number; thumbs: string[] };
};

export function Card({ children, reason, title, versions }: CardProps) {
  return (
    <View style={styles.card}>
      <View style={styles.media}>{children}</View>
      <View style={styles.caption}>
        <View style={styles.captionText}>
          <Text numberOfLines={1} style={styles.title}>
            {title}
          </Text>
          <Text numberOfLines={1} style={styles.reason}>
            {reason}
          </Text>
        </View>
        {versions?.thumbs.map((thumb, index) => (
          <Pressable
            accessibilityLabel={`Show ${index + 1}`}
            key={thumb}
            onPress={() => versions.onShow(index)}
            style={[styles.version, index === versions.shown && styles.versionShown]}
          >
            <Image source={mediaSource(thumb)} style={StyleSheet.absoluteFill} />
          </Pressable>
        ))}
      </View>
    </View>
  );
}

/**
 * A verdict: a large round button with its name below, in a fixed-width column so the bar keeps
 * one width. Phones use the 44 pt size and a 48 pt column, which fit the whole bar in 375 pt.
 */
export function VerdictButton({ label, onPress, ...button }: ButtonProps & { label: string }) {
  const phone = usePhone();
  return (
    <View style={[styles.verdict, { width: phone ? 48 : 72 }]}>
      <Button
        {...button}
        iconOnly
        label={label}
        onPress={onPress}
        shape="circle"
        size={phone ? "lg" : "xl"}
      />
      <Text
        numberOfLines={1}
        style={[
          styles.verdictLabel,
          phone && type.footnote,
          button.variant === "prominent" && { color: stage.text },
        ]}
      >
        {label}
      </Text>
    </View>
  );
}

export const Verdicts = ({ children }: { children: ReactNode }) => (
  <View style={[styles.verdicts, { gap: usePhone() ? 2 : 10 }]}>{children}</View>
);

/** Two 44 pt controls and their gap, so the bar keeps one width whatever the sides hold. */
export const BarSide = ({ children, trail }: { children: ReactNode; trail?: boolean }) => (
  <View style={[styles.side, trail && styles.trail]}>{children}</View>
);

const styles = StyleSheet.create({
  caption: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  captionText: { flex: 1, gap: 2 },
  card: {
    backgroundColor: stage.background,
    borderColor: stage.border,
    borderCurve: "continuous",
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    flex: 1,
    overflow: "hidden",
  },
  deck: {
    alignSelf: "center",
    flex: 1,
    maxWidth: 600,
    paddingBottom: 12,
    paddingHorizontal: 12,
    width: "100%",
  },
  media: { flex: 1 },
  reason: { ...type.subheadline, color: stage.muted },
  side: { flexDirection: "row", gap: 4, width: 92 },
  title: { ...type.headline, color: stage.text },
  trail: { justifyContent: "flex-end" },
  under: {
    bottom: 12,
    left: 12,
    opacity: 0.4,
    position: "absolute",
    right: 12,
    transform: [{ scale: 0.96 }],
  },
  verdict: { alignItems: "center", gap: 4 },
  verdictLabel: { ...type.subheadline, color: stage.muted },
  verdicts: { flexDirection: "row", justifyContent: "center" },
  version: { borderRadius: 8, height: 40, overflow: "hidden", width: 40 },
  versionShown: { borderColor: stage.text, borderWidth: 2 },
});
