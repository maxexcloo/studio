// A split comparison on iPhone: the left image clipped at the divider over the right one, the
// divider following a horizontal drag anywhere on the images.
import { Image } from "expo-image";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { mediaSource } from "studio-web";

import { mediaBadge, stage, type } from "@/theme";

import type { SplitCompareProps, SplitSide } from "./types";

const Corner = ({ end, side }: { end?: boolean; side: SplitSide }) => (
  <Text numberOfLines={1} style={[styles.corner, end ? styles.end : styles.start]}>
    {side.label}
  </Text>
);

export function SplitCompare({ left, position = 0.5, right, style }: SplitCompareProps) {
  const [width, setWidth] = useState(0);
  const at = useSharedValue(Math.min(1, Math.max(0, position)));
  const start = useSharedValue(0);
  const pan = usePanGesture({
    activeOffsetX: [-4, 4],
    onActivate: () => {
      "worklet";
      start.value = at.value;
    },
    onUpdate: (event) => {
      "worklet";
      if (width) at.value = Math.min(1, Math.max(0, start.value + event.translationX / width));
    },
  });
  const clip = useAnimatedStyle(() => ({ width: at.value * width }));
  const line = useAnimatedStyle(() => ({ transform: [{ translateX: at.value * width - 1 }] }));

  return (
    <GestureDetector gesture={pan}>
      <View
        accessibilityLabel={`${left.label} and ${right.label}`}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        style={[styles.frame, style]}
      >
        <Image
          contentFit="contain"
          source={mediaSource(right.src)}
          style={StyleSheet.absoluteFill}
        />
        <Animated.View style={[styles.clip, clip]}>
          <Image
            contentFit="contain"
            source={mediaSource(left.src)}
            style={[styles.full, { width }]}
          />
        </Animated.View>
        <Animated.View style={[styles.line, line]} />
        <Corner side={left} />
        <Corner end side={right} />
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  clip: { bottom: 0, left: 0, overflow: "hidden", position: "absolute", top: 0 },
  corner: {
    ...type.caption,
    backgroundColor: mediaBadge.fill,
    borderRadius: 4,
    color: mediaBadge.text,
    overflow: "hidden",
    paddingHorizontal: 6,
    paddingVertical: 2,
    position: "absolute",
    top: 8,
  },
  end: { right: 8 },
  frame: { flex: 1, overflow: "hidden" },
  full: { bottom: 0, left: 0, position: "absolute", top: 0 },
  line: {
    backgroundColor: stage.text,
    bottom: 0,
    left: 0,
    position: "absolute",
    top: 0,
    width: 2,
  },
  start: { left: 8 },
});
