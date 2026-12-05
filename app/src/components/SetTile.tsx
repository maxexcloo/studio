// A set in Gallery's Sets view: its cover item, badged with how many it holds and when.
import type { StyleProp, ViewStyle } from "react-native";
import type { StoreGallerySet } from "studio-web/types";

import { dayLabel, thumbPath } from "@/data/media";
import { MediaTile } from "@/ui/MediaTile";

export function SetTile({
  onOpen,
  set,
  style,
}: {
  onOpen: () => void;
  set: StoreGallerySet;
  style: StyleProp<ViewStyle>;
}) {
  const title = `Set of ${set.members}`;
  // A cover's thumbnail is a still for videos too, so the tile shows it as an image.
  const media = set.cover
    ? { id: String(set.cover), kind: "image" as const, thumb: thumbPath({ id: set.cover }), title }
    : undefined;
  return (
    <MediaTile
      actions={[]}
      badge={`${set.members} · ${dayLabel(set.latest)}`}
      media={media}
      onPress={onOpen}
      style={style}
    />
  );
}
