import { useState } from "react";

import { ItemActions } from "@/core";
import { Grid, Surface, TopBar, Viewer } from "@/kit";
import { catalogue } from "@/media/catalogue";

/** Placeholder space: everything made, newest first, opening into the viewer. */
export default function GallerySpace() {
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  return (
    <Surface label="Gallery" top={<TopBar title="Gallery" />}>
      <Grid
        items={catalogue}
        label="Gallery"
        onAction={(next) => {
          setIndex(next);
          setOpen(true);
        }}
      />
      <Viewer
        actions={(item) => <ItemActions item={item} onLeave={() => setOpen(false)} />}
        index={index}
        isOpen={open}
        items={catalogue}
        onIndexChange={setIndex}
        onOpenChange={setOpen}
      />
    </Surface>
  );
}
