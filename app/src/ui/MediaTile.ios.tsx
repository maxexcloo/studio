// Photos-style tile: the image only, a duration badge on videos and a small thumb when liked.
// Every action lives in the long-press context menu, which previews the media; tap zooms into the
// viewer. Grids use square crops with no corners; streams round them.
import { Image } from "expo-image";
import { createContext, useContext } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { mediaSource } from "studio-web";

import { colours, type } from "@/theme";

import { Button } from "./Button";
import { Icon } from "./Icon";
import { LinkMenu } from "./LinkMenu";
import type { MediaTileProps } from "./types";

/** Set by grids, whose tiles are square crops without corners. */
export const InGrid = createContext(false);

export function MediaTile({
  actions,
  caption,
  href,
  media,
  onPress,
  rating,
  selection,
  status,
  style,
  zoom,
}: MediaTileProps) {
  const grid = useContext(InGrid);
  const shape = [styles.tile, !grid && styles.rounded, style];
  const content = (
    <>
      {media && (
        <Image
          blurRadius={status && !status.failed ? 16 : 0}
          recyclingKey={media.id}
          source={mediaSource(media.thumb)}
          style={StyleSheet.absoluteFill}
          transition={120}
        />
      )}
      {status && (
        <View style={[styles.wash, status.failed && styles.failed]}>
          <Text style={[styles.status, status.failed && { color: colours.danger }]}>
            {status.label}
          </Text>
          {status.onRetry && (
            <Button icon="retry" label="Retry" onPress={status.onRetry} size="sm" />
          )}
          {status.progress !== undefined && !status.failed && (
            <View style={styles.track}>
              <View style={[styles.progress, { width: `${Math.round(status.progress * 100)}%` }]} />
            </View>
          )}
        </View>
      )}
      {!status && caption && (
        <Text numberOfLines={1} style={styles.caption}>
          {caption}
        </Text>
      )}
      {!status && media?.kind === "video" && <Text style={styles.duration}>{media.duration}</Text>}
      {!status && rating === "like" && !selection && (
        <View style={[styles.liked, caption && styles.aboveCaption]}>
          <Icon color="#fff" name="liked" size={13} />
        </View>
      )}
      {selection && (
        <>
          {selection.selected && <View style={styles.dim} />}
          <View style={styles.check}>
            <Icon
              color={selection.selected ? colours.accent : "#fff"}
              name={selection.selected ? "check" : "select"}
              size={22}
            />
          </View>
        </>
      )}
    </>
  );
  if (selection)
    return (
      <Pressable
        accessibilityLabel={media?.title}
        accessibilityState={{ selected: selection.selected }}
        onPress={selection.onToggle}
        style={shape}
      >
        {content}
      </Pressable>
    );
  if (onPress)
    return (
      <Pressable accessibilityLabel={media?.title} onPress={onPress} style={shape}>
        {content}
      </Pressable>
    );
  if (!href || status || !media) return <View style={shape}>{content}</View>;
  return (
    <LinkMenu actions={actions} href={href} label={media.title} style={shape} zoom={zoom}>
      {content}
    </LinkMenu>
  );
}

const shadow = { textShadowColor: "rgba(0,0,0,0.6)", textShadowRadius: 4 };
const styles = StyleSheet.create({
  aboveCaption: { bottom: 22 },
  caption: {
    ...type.caption,
    ...shadow,
    bottom: 4,
    color: "#fff",
    left: 6,
    position: "absolute",
    right: 40,
  },
  check: { bottom: 5, position: "absolute", right: 5 },
  dim: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(255,255,255,0.25)" },
  duration: {
    ...type.caption,
    ...shadow,
    bottom: 4,
    color: "#fff",
    fontWeight: "600",
    position: "absolute",
    right: 6,
  },
  failed: { backgroundColor: "rgba(255,59,48,0.18)" },
  liked: { bottom: 5, left: 5, position: "absolute", ...shadow },
  progress: { backgroundColor: colours.accent, height: "100%" },
  rounded: { borderCurve: "continuous", borderRadius: 12 },
  status: { ...type.footnote, color: colours.muted, fontWeight: "500", textAlign: "center" },
  tile: { backgroundColor: colours.card, overflow: "hidden" },
  track: { bottom: 0, height: 3, left: 0, position: "absolute", right: 0 },
  wash: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    backgroundColor: "rgba(120,120,128,0.24)",
    gap: 6,
    justifyContent: "center",
    padding: 8,
  },
});
