import { useEffect, useRef } from "react";

import type { MediaItem } from "@/media/catalogue";

import { Tile } from "./Tile";

import styles from "./ThumbnailStrip.module.css";

type ThumbnailStripProps = {
  /** The current item, marked and kept in view; omit when none is current. */
  index?: number;
  items: MediaItem[];
  label: string;
  onIndexChange: (index: number) => void;
};

/** A row of small tiles under a Stage; the current one is marked and kept in view. */
export function ThumbnailStrip({ index, items, label, onIndexChange }: ThumbnailStripProps) {
  const strip = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (index === undefined) return;
    const tile = strip.current?.children[index];
    tile?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
  }, [index]);

  return (
    <div aria-label={label} className={styles.strip} ref={strip} role="group">
      {items.map((item, position) => (
        <div className={styles.cell} key={item.id}>
          <Tile
            badge={null}
            isSelected={position === index}
            item={item}
            onPress={() => onIndexChange(position)}
          />
        </div>
      ))}
    </div>
  );
}
