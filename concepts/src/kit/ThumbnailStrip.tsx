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

/**
 * A row of small tiles under a Stage, full width and centred; the current one is marked and
 * kept in the middle.
 */
export function ThumbnailStrip({ index, items, label, onIndexChange }: ThumbnailStripProps) {
  const strip = useRef<HTMLDivElement>(null);

  // Centres the current tile by scrolling the strip only, never the page around it; the first
  // placement is instant.
  const placed = useRef(false);
  useEffect(() => {
    const element = strip.current;
    const tile =
      index === undefined ? undefined : (element?.children[index] as HTMLElement | undefined);
    if (!element || !tile) return;
    const left = tile.offsetLeft - (element.clientWidth - tile.offsetWidth) / 2;
    element.scrollTo({ behavior: placed.current ? "smooth" : "instant", left });
    placed.current = true;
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
