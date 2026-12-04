import type { ReactNode } from "react";
import { Button } from "react-aria-components";

import type { MediaItem } from "@/media/catalogue";

import { Media } from "./Media";

import styles from "./Tile.module.css";

type TileProps = {
  /** Plays video and loads full resolution, e.g. for a focused hero tile. */
  active?: boolean;
  /** Overlaid in the top corner, e.g. a status. Videos show "Video" unless this is null. */
  badge?: ReactNode;
  isSelected?: boolean;
  item: MediaItem;
  /** Accessible name when the press does something other than open the item, e.g. "Keep X". */
  label?: string;
  onPress?: () => void;
};

/** A pressable media tile: cover-fit media, press feedback, optional badge and selection. */
export function Tile({ active = false, badge, isSelected, item, label, onPress }: TileProps) {
  const corner = badge === undefined && item.kind === "video" ? "Video" : badge;
  return (
    <Button
      aria-label={label ?? item.title}
      aria-pressed={isSelected}
      className={styles.tile}
      data-selected={isSelected || undefined}
      onPress={onPress}
    >
      <Media active={active} item={item} quality={active ? "full" : "thumb"} />
      {corner && <span className={styles.badge}>{corner}</span>}
    </Button>
  );
}
