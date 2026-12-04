import { Media } from "@/kit";
import type { MediaItem } from "@/media/catalogue";

import styles from "./Strip.module.css";

type StripProps = {
  current?: MediaItem;
  items: MediaItem[];
  label: string;
  onSelect: (item: MediaItem) => void;
  /** "bar" floats over media; "inline" sits in a details list. */
  tone?: "bar" | "inline";
};

/** A row of small thumbnails: a generation's set, an item's edits or its lineage. */
export function Strip({ current, items, label, onSelect, tone = "inline" }: StripProps) {
  return (
    <div aria-label={label} className={styles.strip} data-tone={tone} role="toolbar">
      {items.map((item) => (
        <button
          aria-current={item.id === current?.id || undefined}
          aria-label={item.title}
          className={styles.thumb}
          key={item.id}
          onClick={() => onSelect(item)}
          type="button"
        >
          <Media item={item} />
          {item.kind === "video" && <span className={styles.badge} />}
        </button>
      ))}
    </div>
  );
}
