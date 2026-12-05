// A set in Gallery's Sets view: its newest item as the cover, badged with how many it holds.
import type { StyleProp, ViewStyle } from "react-native";
import type { StoreGallerySet } from "studio-web/types";

import { useSetCover } from "@/data/gallery";
import { dayLabel, tileOf } from "@/data/media";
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
  const cover = useSetCover(set.id);
  const media = cover.data ? tileOf(cover.data) : undefined;
  return (
    <MediaTile
      actions={[]}
      badge={`${set.members} · ${dayLabel(set.latest)}`}
      media={media && { ...media, title: `Set of ${set.members}` }}
      onPress={onOpen}
      style={style}
    />
  );
}
