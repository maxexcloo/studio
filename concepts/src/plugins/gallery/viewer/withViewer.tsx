import { type ComponentType, useRef, useState } from "react";

import type { StudioPlugin } from "@/core";
import { Grid, type GridHandle, Surface, toast, TopBar } from "@/kit";
import { catalogue } from "@/media/catalogue";
import { plugins } from "@/plugins/enabled";

import type { Library, ViewerProps } from "./types";

function GallerySpace({ Viewer }: { Viewer: ComponentType<ViewerProps> }) {
  const grid = useRef<GridHandle>(null);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [ratings, setRatings] = useState<ReadonlyMap<string, -1 | 1>>(new Map());
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const items = catalogue.filter((item) => !removed.has(item.id));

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
      toast({
        action: {
          label: "Undo",
          onAction: () =>
            setRemoved((current) => new Set([...current].filter((id) => id !== item.id))),
        },
        title: "Moved to Trash. It stays there for 30 days.",
      });
    },
  };

  return (
    <Surface label="Gallery" top={<TopBar title="Gallery" />}>
      <Grid
        items={items}
        label="Gallery"
        onAction={(next) => {
          setIndex(next);
          setOpen(true);
        }}
        ref={grid}
      />
      {items.length > 0 && (
        <Viewer
          index={Math.min(index, items.length - 1)}
          isOpen={open}
          items={items}
          library={library}
          onIndexChange={setIndex}
          onOpenChange={setOpen}
          origin={(position) => grid.current?.reveal(position)}
        />
      )}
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
