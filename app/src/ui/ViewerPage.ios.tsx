// One page of the iOS viewer: a zooming UIScrollView for an image (pinch, and double tap stepping
// Fit → Fill → Actual Size → Fit) or the system player for a video, which reports its position
// and remembers the mute choice.
import { useEventListener } from "expo";
import { Image } from "expo-image";
import { useVideoPlayer, VideoView } from "expo-video";
import { useEffect, useRef } from "react";
import { PixelRatio, ScrollView, type ScrollViewInstance, useWindowDimensions } from "react-native";
import { GestureDetector, useExclusiveGestures, useTapGesture } from "react-native-gesture-handler";
import { mediaSource } from "studio-web";

import { ZoomTarget } from "./LinkMenu";
import type { ViewerItem, ViewerProps } from "./types";

type Playback = Pick<ViewerProps, "muted" | "onMutedChange" | "playbackRef">;

/** A video plays only while it is the current page, with the system's own controls. */
function Video({
  active,
  item,
  muted,
  onMutedChange,
  playbackRef,
}: Playback & {
  active: boolean;
  item: ViewerItem;
}) {
  const { height, width } = useWindowDimensions();
  const player = useVideoPlayer(mediaSource(item.src), (each) => {
    each.loop = true;
    each.muted = muted ?? false;
    each.timeUpdateEventInterval = 0.25;
  });
  useEventListener(player, "timeUpdate", ({ currentTime }) => {
    if (active && playbackRef) playbackRef.current = currentTime;
  });
  useEventListener(player, "mutedChange", ({ muted: now }) => {
    if (active) onMutedChange?.(now);
  });
  useEffect(() => {
    if (active) player.play();
    else player.pause();
  }, [active, player]);
  return (
    <VideoView contentFit="contain" nativeControls player={player} style={{ height, width }} />
  );
}

/** The zoom scales Fill and Actual Size need, relative to the image fitted on screen. */
function scales(item: ViewerItem, width: number, height: number) {
  const fitted = Math.min(width / item.width, height / item.height);
  const shown = { height: item.height * fitted, width: item.width * fitted };
  const fill = Math.max(width / shown.width, height / shown.height);
  const actual = item.width / (shown.width * PixelRatio.get());
  return { actual, fill };
}

export function ViewerPage({
  active,
  item,
  onTap,
  zoomTarget,
  ...video
}: Playback & { active: boolean; item: ViewerItem; onTap: () => void; zoomTarget: boolean }) {
  const { height, width } = useWindowDimensions();
  const scroll = useRef<ScrollViewInstance>(null);
  const scale = useRef(1);
  const { actual, fill } = scales(item, width, height);
  const steps = [1, fill, actual].filter((step, at, all) => at === 0 || step > all[at - 1]! * 1.05);
  const doubleTap = useTapGesture({
    numberOfTaps: 2,
    onActivate: (event) => {
      const next = steps.find((step) => step > scale.current * 1.05) ?? 1;
      const size = { height: height / next, width: width / next };
      scroll.current?.scrollResponderZoomTo({
        ...size,
        animated: true,
        x: next === 1 ? 0 : event.x - size.width / 2,
        y: next === 1 ? 0 : event.y - size.height / 2,
      });
    },
    runOnJS: true,
  });
  const singleTap = useTapGesture({ onActivate: onTap, runOnJS: true });
  if (item.kind === "video") return <Video active={active} item={item} {...video} />;
  const image = (
    <Image
      contentFit="contain"
      placeholder={mediaSource(item.thumb)}
      source={mediaSource(item.src)}
      style={{ height, width }}
    />
  );
  return (
    <GestureDetector gesture={useExclusiveGestures(doubleTap, singleTap)}>
      <ScrollView
        ref={scroll}
        bouncesZoom
        centerContent
        contentInsetAdjustmentBehavior="never"
        maximumZoomScale={Math.max(3, ...steps)}
        minimumZoomScale={1}
        onScroll={(event) => (scale.current = event.nativeEvent.zoomScale ?? 1)}
        scrollEventThrottle={64}
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
        style={{ height, width }}
      >
        {zoomTarget ? <ZoomTarget>{image}</ZoomTarget> : image}
      </ScrollView>
    </GestureDetector>
  );
}
