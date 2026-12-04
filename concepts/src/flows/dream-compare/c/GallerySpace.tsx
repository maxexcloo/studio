import { useState } from "react";

import { ItemActions } from "@/core";
import { Button, Grid, IconButton, Menu, Surface, TopBar, Viewer } from "@/kit";
import { catalogue } from "@/media/catalogue";

import { type Status, useDream } from "./engine";
import { ForYou } from "./ForYou";
import { type SheetId, Sheets } from "./Sheets";

import styles from "./GallerySpace.module.css";

const PREVIEWS: { id: "exploring" | "learning" | Status; label: string }[] = [
  { id: "learning", label: "Learning" },
  { id: "exploring", label: "Exploring" },
  { id: "paused", label: "Paused" },
  { id: "quota", label: "Quota Reached" },
  { id: "failed", label: "Failed" },
  { id: "offline", label: "Offline" },
];

type Tab = "foryou" | "library";

/**
 * Gallery with Dream as a For You feed beside the Library. What you keep in For You lands at
 * the top of the Library straight away.
 */
export default function GallerySpace() {
  const dream = useDream();
  const [tab, setTab] = useState<Tab>("foryou");
  const [sheet, setSheet] = useState<SheetId>();
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  // Kept pieces move to the top; the synthetic catalogue already holds them further down.
  const library = [...new Set([...dream.kept, ...catalogue])];

  const onMenu = (id: string) => {
    if (id === "settings" || id === "taste") setSheet(id);
    else if (id === "undo") dream.undo();
    else {
      setTab("foryou");
      dream.preview(id as (typeof PREVIEWS)[number]["id"]);
    }
  };

  return (
    <Surface
      label="Gallery"
      top={
        <TopBar
          actions={
            <Menu
              actions={[
                { icon: "settings", id: "settings", label: "Dream Settings" },
                { icon: "sparkle", id: "taste", label: "Learnt From You" },
                { id: "undo", label: "Undo Last Verdict" },
                ...PREVIEWS.map((preview, position) => ({
                  id: preview.id,
                  label: `Preview: ${preview.label}`,
                  section: position === 0,
                })),
              ]}
              onAction={onMenu}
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
