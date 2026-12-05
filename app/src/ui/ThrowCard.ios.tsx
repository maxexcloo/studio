// A card that follows the finger (gesture handler on the UI thread, Reanimated) and flies off when
// thrown far or fast enough; otherwise it springs back without overshoot. A stamp on the stage
// behind the card names the verdict while it moves. iPhone has no arrow keys, so `keyboard` is unused.
import { StyleSheet, Text, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { colours } from "@/theme";

import type { ThrowCardProps } from "./types";

const DISTANCE = 120;
const SPEED = 900;

export function ThrowCard({ children, onThrow, stamps }: ThrowCardProps) {
  const y = useSharedValue(0);
  const pan = usePanGesture({
    activeOffsetY: [-12, 12],
    failOffsetX: [-24, 24],
    onDeactivate: (event) => {
      "worklet";
      const up = event.translationY < -DISTANCE || event.velocityY < -SPEED;
      const down = event.translationY > DISTANCE || event.velocityY > SPEED;
      if (!up && !down) {
        y.value = withSpring(0, { dampingRatio: 1, duration: 350 });
        return;
      }
      y.value = withTiming(up ? -1200 : 1200, { duration: 220 }, () => {
        scheduleOnRN(onThrow, up ? "up" : "down");
        y.value = 0;
      });
    },
    onUpdate: (event) => {
      "worklet";
      y.value = event.translationY;
    },
  });
  const card = useAnimatedStyle(() => ({
    transform: [{ translateY: y.value }, { rotate: `${y.value / 80}deg` }],
  }));
  const up = useAnimatedStyle(() => ({
    opacity: interpolate(y.value, [-DISTANCE, -20], [1, 0], "clamp"),
  }));
  const down = useAnimatedStyle(() => ({
    opacity: interpolate(y.value, [20, DISTANCE], [0, 1], "clamp"),
  }));
  return (
    <View style={{ flex: 1 }}>
      <GestureDetector gesture={pan}>
        <Animated.View style={[{ flex: 1 }, card]}>{children}</Animated.View>
      </GestureDetector>
      <Animated.View pointerEvents="none" style={[styles.stamp, styles.up, up]}>
        <Text style={[styles.label, { color: colours.ok }]}>{stamps.up}</Text>
      </Animated.View>
      <Animated.View pointerEvents="none" style={[styles.stamp, styles.down, down]}>
        <Text style={[styles.label, { color: colours.danger }]}>{stamps.down}</Text>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  down: { borderColor: colours.danger, bottom: 120 },
  label: { fontSize: 24, fontWeight: "800", letterSpacing: 1, textTransform: "uppercase" },
  stamp: {
    alignSelf: "center",
    borderRadius: 6,
    borderWidth: 4,
    paddingHorizontal: 12,
    paddingVertical: 2,
    position: "absolute",
  },
  up: { borderColor: colours.ok, top: 32 },
});
