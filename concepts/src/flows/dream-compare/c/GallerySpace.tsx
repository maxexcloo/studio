import { useState } from "react";

import { ItemActions } from "@/core";
import { Button, Grid, IconButton, Menu, Surface, TopBar, Viewer } from "@/kit";
import { catalogue } from "@/media/catalogue";
import { useDream } from "@/plugins/dream/engine";
import { dreamMenu, runDreamMenu } from "@/plugins/dream/menu";
import { type SheetId, Sheets } from "@/plugins/dream/Sheets";

import { ForYou } from "./ForYou";

import styles from "./GallerySpace.module.css";

type Tab = "foryou" | "library";

/**
 * Gallery with Dream as a For You feed beside the Library. What you keep in For You lands at
 * the top of the Library straight away.
 */
export default function GallerySpace() {
  const dream = useDream({ buffer: 3 });
  const [tab, setTab] = useState<Tab>("foryou");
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
              <IconButton icon="more" label="Gallery Menu" />
            </Menu>
          }
          title="Gallery"
        />
      }
    >
      <div className={styles.tabs} role="group" aria-label="Gallery View">
        <Button onPress={() => setTab("foryou")} variant={tab === "foryou" ? "secondary" : "plain"}>
          For You
        </Button>
        <Button
          onPress={() => setTab("library")}
          variant={tab === "library" ? "secondary" : "plain"}
        >
          Library
        </Button>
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
