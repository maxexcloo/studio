import { useState } from "react";

import { Spaces, useRegistry } from "@/core";
import { Grid, IconButton, Surface, TopBar } from "@/kit";
import { catalogue } from "@/media/catalogue";

import { managed } from "../plugins";
import { SectionPage } from "../sections";
import { Hub } from "./Hub";

/** Any space stands in here: its top bar carries the profile button that opens the hub. */
function ProfileSpace() {
  const [hub, setHub] = useState(true);
  const [browsing, setBrowsing] = useState<string>();
  const source = useRegistry().library.find((section) => section.id === browsing);

  if (source) return <SectionPage exit={() => setBrowsing(undefined)} section={source} />;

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

const plugins = managed(
  [
    {
      component: async () => ({ default: ProfileSpace }),
      icon: "gallery",
      id: "gallery",
      order: 0,
      title: "Gallery",
    },
  ],
  { standalone: true },
);

export default function SheetConcept() {
  return <Spaces initial="gallery" off={["cloud"]} plugins={plugins} />;
}
