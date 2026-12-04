import { useState } from "react";

import { ItemActions } from "@/core";
import { actionProps, Grid, IconButton, Menu, Segmented, Surface, TopBar, Viewer } from "@/kit";
import { catalogue } from "@/media/catalogue";
import { useDream } from "@/plugins/dream/engine";
import { dreamMenu, runDreamMenu } from "@/plugins/dream/menu";
import { type SheetId, Sheets } from "@/plugins/dream/Sheets";

import { ForYou } from "./ForYou";

import styles from "./GallerySpace.module.css";

const TABS = [
  { id: "foryou", label: "For You" },
  { id: "library", label: "Library" },
];

/**
 * Gallery with Dream as a For You feed beside the Library. What you keep in For You lands at
 * the top of the Library straight away.
 */
export default function GallerySpace() {
  const dream = useDream({ buffer: 3 });
  const [tab, setTab] = useState("foryou");
  const [sheet, setSheet] = useState<SheetId>();
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  // Kept pieces move to the top; the synthetic catalogue already holds them further down.
  const library = [...new Set([...dream.kept, ...catalogue])];

  return (
    <Surface
      label="Gallery"
      top={
        <TopBar
          actions={
            <Menu
              actions={dreamMenu}
              onAction={(id) => {
                // Previews show in the feed.
                if (!["settings", "taste", "undo"].includes(id)) setTab("foryou");
                runDreamMenu(id, dream, setSheet);
              }}
            >
              <IconButton {...actionProps("more")} />
            </Menu>
          }
          title="Gallery"
        />
      }
    >
      <div className={styles.tabs}>
        <Segmented label="Gallery View" onChange={setTab} segments={TABS} value={tab} />
      </div>
      {tab === "foryou" ? (
        <ForYou dream={dream} onTaste={() => setSheet("taste")} />
      ) : (
        <div className={styles.library}>
          <Grid
            items={library}
            label="Library"
            onAction={(next) => {
              setIndex(next);
              setOpen(true);
            }}
          />
        </div>
      )}
      <Viewer
        actions={(item) => <ItemActions item={item} onLeave={() => setOpen(false)} />}
        index={index}
        isOpen={open}
        items={library}
        onIndexChange={setIndex}
        onOpenChange={setOpen}
      />
      <Sheets dream={dream} onClose={() => setSheet(undefined)} open={sheet} />
    </Surface>
  );
}
