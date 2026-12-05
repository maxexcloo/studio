// The space switcher in the navigation bar. UISegmentedControl can't show a badge, so this draws
// one to its measurements: a 32 pt capsule track, equal segments, a selection pill that slides on
// the UI thread without overshoot, and system colours that follow light and dark (DESIGN.md).
import { useEffect } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { colours } from "@/theme";

import { Icon } from "./Icon";
import type { Badge, Space } from "./types";

const HEIGHT = 32;
const INSET = 2;
const SEGMENT = 52;
const SLIDE = { duration: 250, easing: Easing.out(Easing.cubic) };

/** "Dream, 3 new" for VoiceOver. */
export const badgeLabel = (label: string, badge: Badge | undefined) =>
  badge === undefined || badge === 0
    ? label
    : badge === "dot"
      ? `${label}, new`
      : `${label}, ${badge} new`;

function SegmentBadge({ badge }: { badge: Badge | undefined }) {
  if (badge === undefined || badge === 0) return null;
  if (badge === "dot") return <View style={[styles.badge, styles.dot]} />;
  return (
    <View style={[styles.badge, styles.count]}>
      <Text allowFontScaling={false} style={styles.countText}>
        {badge > 99 ? "99+" : badge}
      </Text>
    </View>
  );
}

type Props = { onChange: (name: string) => void; spaces: Space[]; value?: string };

export function SpaceSwitcher({ onChange, spaces, value }: Props) {
  const index = Math.max(
    0,
    spaces.findIndex((space) => space.name === value),
  );
  const offset = useSharedValue(index * SEGMENT);
  useEffect(() => {
    offset.value = withTiming(index * SEGMENT, SLIDE);
  }, [index, offset]);
  const pill = useAnimatedStyle(() => ({ transform: [{ translateX: offset.value }] }));

  return (
    <View
      accessibilityRole="tablist"
      style={[styles.track, { width: spaces.length * SEGMENT + INSET * 2 }]}
    >
      <Animated.View style={[styles.pill, pill]} />
      {spaces.map((space) => {
        const selected = space.name === value;
        const colour = selected
          ? colours.accentText
          : space.tone
            ? colours[space.tone]
            : colours.text;
        return (
          <Pressable
            key={space.name}
            accessibilityLabel={badgeLabel(space.title, space.badge)}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            hitSlop={{ bottom: 6, top: 6 }}
            onPress={() => !selected && onChange(space.name)}
            style={({ pressed }) => [styles.segment, pressed && !selected && styles.pressed]}
          >
            <View>
              <Icon color={colour} name={space.icon} size={17} />
              <SegmentBadge badge={space.badge} />
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  badge: { backgroundColor: colours.bad, position: "absolute" },
  count: {
    alignItems: "center",
    borderRadius: 8,
    height: 16,
    justifyContent: "center",
    minWidth: 16,
    paddingHorizontal: 4,
    right: -11,
    top: -7,
  },
  countText: { color: "white", fontSize: 11, fontVariant: ["tabular-nums"], fontWeight: "600" },
  dot: { borderRadius: 4, height: 8, right: -4, top: -2, width: 8 },
  pill: {
    backgroundColor: colours.accentFill,
    borderCurve: "continuous",
    borderRadius: (HEIGHT - INSET * 2) / 2,
    height: HEIGHT - INSET * 2,
    left: INSET,
    position: "absolute",
    top: INSET,
    width: SEGMENT,
  },
  pressed: { opacity: 0.55 },
  segment: {
    alignItems: "center",
    height: HEIGHT - INSET * 2,
    justifyContent: "center",
    width: SEGMENT,
  },
  track: {
    backgroundColor: colours.raised,
    borderCurve: "continuous",
    borderRadius: HEIGHT / 2,
    flexDirection: "row",
    height: HEIGHT,
    padding: INSET,
  },
});
