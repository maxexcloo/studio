import { Media } from "@/kit";
import type { MediaItem } from "@/media/catalogue";

import { generationOf } from "./data";

import styles from "./Compare.module.css";

/** What an item is compared with by default: what it was made from, else a sibling in its set. */
export function comparisonFor(item: MediaItem) {
  const generation = generationOf(item);
  return generation.parent ?? generation.items.find((other) => other.id !== item.id);
}

/** Two results side by side (stacked on a portrait phone), each fitted to its half. */
export function Compare({ item, other }: { item: MediaItem; other: MediaItem }) {
  return (
    <div className={styles.compare}>
      {[other, item].map((entry, position) => (
        <figure className={styles.pane} key={entry.id}>
          <div className={styles.media}>
            <Media active fit="contain" item={entry} quality="full" />
          </div>
          <figcaption className={styles.caption}>
            {position === 1 ? "This" : generationOf(item).parent ? "Made From" : "Same Set"} ·{" "}
            {entry.title}
          </figcaption>
        </figure>
      ))}
    </div>
  );
}
