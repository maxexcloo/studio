import { useState } from "react";

import { Grid, IconButton, Surface, TopBar } from "@/kit";
import { catalogue } from "@/media/catalogue";
import { FrameContext } from "@/plugins/library/frame";
import { useSections } from "@/plugins/settings/sections";
import { paneShell } from "@/plugins/settings/Split";

import { Hub } from "./Hub";

/** Any space stands in here: its top bar carries the profile button that opens the hub. */
export default function SheetConcept() {
  const [hub, setHub] = useState(true);
  const [browsing, setBrowsing] = useState<string>();
  const source = useSections().find((section) => section.id === browsing);

  if (source)
    return (
      <FrameContext value={paneShell({ label: "Gallery", onPress: () => setBrowsing(undefined) })}>
        {source.render()}
      </FrameContext>
    );

  return (
    <Surface
      label="Gallery"
      top={
        <TopBar
          leading={
            <IconButton
              icon="settings"
              label="Profile, Library & Settings"
              onPress={() => setHub(true)}
              tone="glass"
            />
          }
          title="Gallery"
        />
      }
    >
      <Grid items={catalogue} label="Gallery" />
      <Hub isOpen={hub} onBrowse={setBrowsing} onOpenChange={setHub} />
    </Surface>
  );
}
