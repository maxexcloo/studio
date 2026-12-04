import type { ReactNode } from "react";
import { Button } from "react-aria-components";

import type { MediaItem } from "@/media/catalogue";

import { Media } from "./Media";

import styles from "./Tile.module.css";

type TileProps = {
  /** Overlaid in the top corner, e.g. a status. Videos show "Video" unless this is null. */
  badge?: ReactNode;
  isSelected?: boolean;
  item: MediaItem;
  onPress?: () => void;
};

/** A pressable media tile: cover-fit thumbnail, press feedback, optional badge and selection. */
export function Tile({ badge, isSelected, item, onPress }: TileProps) {
  const corner = badge === undefined && item.kind === "video" ? "Video" : badge;
  return (
    <Button
      aria-label={item.title}
      aria-pressed={isSelected}
      className={styles.tile}
      data-selected={isSelected || undefined}
      onPress={onPress}
    >
      <Media item={item} />
      {corner && <span className={styles.badge}>{corner}</span>}
    </Button>
  );
}
