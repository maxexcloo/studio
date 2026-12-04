import { useRef } from "react";

import { ItemActions } from "@/core";
import { Grid, type GridHandle, setParams, Surface, TopBar, useRoute, Viewer } from "@/kit";
import { catalogue } from "@/media/catalogue";

/**
 * Placeholder space: everything made, newest first, opening into the viewer from its tile. The
 * open item is the URL's `item`, so a reload or app launch reopens it.
 */
export default function GallerySpace() {
  const id = useRoute().params.get("item");
  const index = Math.max(
    0,
    catalogue.findIndex((item) => item.id === id),
  );
  const show = (position?: number) =>
    setParams({ item: position === undefined ? undefined : catalogue[position]?.id });
  const grid = useRef<GridHandle>(null);
  return (
    <Surface label="Gallery" top={<TopBar title="Gallery" />}>
      <Grid items={catalogue} label="Gallery" onAction={show} ref={grid} />
      <Viewer
        actions={(item) => <ItemActions item={item} onLeave={() => show()} />}
        index={index}
        isOpen={id !== null}
        items={catalogue}
        onIndexChange={show}
        onOpenChange={(open) => !open && show()}
        origin={(position) => grid.current?.reveal(position)}
      />
    </Surface>
  );
}
