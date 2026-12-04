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
  isOpen: boolean;
  items: MediaItem[];
  library: Library;
  onIndexChange: (index: number) => void;
  onOpenChange: (open: boolean) => void;
  /** The gallery tile's rect for an index, scrolled into view (Grid's `reveal`). */
  origin: (index: number) => DOMRect | undefined;
};
