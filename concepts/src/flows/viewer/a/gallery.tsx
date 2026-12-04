import { type ComponentType, useEffect, useRef, useState } from "react";

import type { StudioPlugin } from "@/core";
import { Grid, Surface, TopBar } from "@/kit";
import { catalogue, type MediaItem } from "@/media/catalogue";
import { plugins } from "@/plugins/enabled";

import { Toast, type ToastMessage } from "./Toast";

import styles from "./gallery.module.css";

export type Library = {
  rate: (item: MediaItem, value: -1 | 1) => void;
  rating: (item: MediaItem) => -1 | 0 | 1;
  remove: (item: MediaItem) => void;
};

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

/** Scrolls the gallery so the item's tile is on screen, rendering it first if virtualised away. */
function reveal(host: HTMLElement, index: number, count: number) {
  const owner = host.closest<HTMLElement>("[data-scroll-owner]");
  const find = () => host.querySelector<HTMLElement>(`[aria-posinset="${index + 1}"]`);
  const show = (cell: HTMLElement) => {
    for (const other of host.querySelectorAll("[data-viewer-source]"))
      other.removeAttribute("data-viewer-source");
    cell.setAttribute("data-viewer-source", "");
    cell.scrollIntoView({ block: "nearest" });
  };
  const cell = find();
  if (cell) return show(cell);
  if (!owner) return;
  owner.scrollTop = (index / count) * host.offsetHeight - owner.clientHeight / 2;
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const late = find();
      if (late) show(late);
    }),
  );
}

function GallerySpace({ Viewer }: { Viewer: ComponentType<ViewerProps> }) {
  const host = useRef<HTMLDivElement>(null);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [ratings, setRatings] = useState<ReadonlyMap<string, -1 | 1>>(new Map());
  const [open, setOpen] = useState<number | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const items = catalogue.filter((item) => !removed.has(item.id));

  const notify = (message: string, undo?: () => void) =>
    setToast({ id: performance.now(), message, undo });

  const library: Library = {
    rate: (item, value) => {
      const next = new Map(ratings);
      if (next.get(item.id) === value) next.delete(item.id);
      else next.set(item.id, value);
      setRatings(next);
    },
    rating: (item) => ratings.get(item.id) ?? 0,
    remove: (item) => {
      setRemoved((current) => new Set([...current, item.id]));
      notify("Moved to Trash. It stays there for 30 days.", () =>
        setRemoved((current) => new Set([...current].filter((id) => id !== item.id))),
      );
    },
  };

  useEffect(() => {
    if (open !== null && host.current) reveal(host.current, open, items.length);
  }, [open, items.length]);

  const origin = (item: MediaItem) =>
    host.current?.querySelector<HTMLElement>(`[aria-posinset="${items.indexOf(item) + 1}"]`) ??
    null;

  return (
    <Surface label="Gallery" top={<TopBar title="Gallery" />}>
      <div className={styles.host} data-open={open !== null || undefined} ref={host}>
        <Grid items={items} label="Gallery" onAction={setOpen} />
      </div>
      {open !== null && items.length > 0 && (
        <Viewer
          index={Math.min(open, items.length - 1)}
          items={items}
          library={library}
          notify={notify}
          onClosed={() => {
            setOpen(null);
            for (const cell of host.current?.querySelectorAll("[data-viewer-source]") ?? [])
              cell.removeAttribute("data-viewer-source");
          }}
          onIndexChange={setOpen}
          origin={origin}
        />
      )}
      <Toast message={toast} onDone={() => setToast(null)} />
    </Surface>
  );
}

/** Today's plugins with the Gallery space swapped for one that opens the given viewer. */
export function withViewer(Viewer: ComponentType<ViewerProps>): StudioPlugin[] {
  const Space = () => <GallerySpace Viewer={Viewer} />;
  return plugins.map((plugin) =>
    plugin.id === "gallery"
      ? {
          ...plugin,
          spaces: plugin.spaces?.map((space) => ({
            ...space,
            component: () => Promise.resolve({ default: Space }),
          })),
        }
      : plugin,
  );
}
