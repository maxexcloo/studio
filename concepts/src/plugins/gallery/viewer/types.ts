import type { MediaItem } from "@/media/catalogue";

/** The gallery's ratings and Trash, as a viewer sees them. */
export type Library = {
  rate: (item: MediaItem, value: -1 | 1) => void;
  rating: (item: MediaItem) => -1 | 0 | 1;
  remove: (item: MediaItem) => void;
};

/** What the gallery hands a viewer concept. */
export type ViewerProps = {
  index: number;
  items: MediaItem[];
  library: Library;
  notify: (message: string, undo?: () => void) => void;
  onClosed: () => void;
  onIndexChange: (index: number) => void;
  /** The gallery tile for an item, once scrolled into view. */
  origin: (item: MediaItem) => HTMLElement | null;
};
