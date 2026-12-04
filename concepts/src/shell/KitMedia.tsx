import { useRef, useState } from "react";

import {
  Button,
  FormGroup,
  FormRow,
  Grid,
  type GridHandle,
  IconButton,
  IconToggle,
  Media,
  RadialMenu,
  Stack,
  Stage,
  SwipeCard,
  type SwipeCardHandle,
  ThumbnailStrip,
  Tile,
  toast,
  Viewer,
} from "@/kit";
import { catalogue, type MediaItem } from "@/media/catalogue";

import { KitSection } from "./KitSection";

import styles from "./KitPage.module.css";

const RADIAL = [
  { icon: "like" as const, id: "like", label: "Like" },
  { icon: "upscale" as const, id: "upscale", label: "Upscale" },
  { icon: "edit" as const, id: "edit", label: "Edit" },
  { icon: "share" as const, id: "share", label: "Share" },
  { destructive: true, icon: "trash" as const, id: "delete", label: "Delete" },
];

/** Media components: Stage with strip and undo, swipe card, radial menu, grid and viewer. */
export default function KitMedia() {
  const [items, setItems] = useState<MediaItem[]>(catalogue.slice(0, 12));
  const [stage, setStage] = useState(0);
  const [card, setCard] = useState(0);
  const [viewer, setViewer] = useState<number>();
  const [sound, setSound] = useState(false);
  const grid = useRef<GridHandle>(null);
  const swipe = useRef<SwipeCardHandle>(null);

  const remove = () => {
    const removed = items[stage];
    if (!removed) return;
    const at = stage;
    setItems(items.filter((item) => item !== removed));
    toast({
      action: {
        label: "Undo",
        onAction: () => {
          setItems((current) => [...current.slice(0, at), removed, ...current.slice(at)]);
          setStage(at);
        },
      },
      title: `Removed ${removed.title}`,
    });
  };

  return (
    <>
      <KitSection title="Stage">
        <div className={styles.stage}>
          <Stage index={stage} items={items} label="Sample Media" onIndexChange={setStage} />
        </div>
        <ThumbnailStrip index={stage} items={items} label="Thumbnails" onIndexChange={setStage} />
        <Stack direction="row" gap={2}>
          <Button icon="trash" onPress={remove} variant="danger">
            Remove
          </Button>
          <p className={styles.note}>Undo restores the same item at the same place.</p>
        </Stack>
      </KitSection>

      <KitSection title="Swipe Card">
        <div className={styles.card}>
          <SwipeCard
            label="Sample card"
            onSwipe={(direction) => {
              toast({ title: direction === "keep" ? "Kept" : "Passed" });
              setCard((card + 1) % catalogue.length);
            }}
            ref={swipe}
          >
            {catalogue[card] && <Media item={catalogue[card]} />}
          </SwipeCard>
        </div>
        <Stack direction="row" gap={2}>
          <IconButton icon="dislike" label="Pass" onPress={() => swipe.current?.swipe("pass")} />
          <IconButton icon="like" label="Keep" onPress={() => swipe.current?.swipe("keep")} />
          <p className={styles.note}>
            Drag and throw, or use the buttons. Counts on the input meter.
          </p>
        </Stack>
      </KitSection>

      <KitSection title="Radial Menu">
        <div className={styles.tile}>
          <RadialMenu
            actions={RADIAL}
            label="Image Actions"
            onAction={(id) => toast({ title: `Chose ${id}` })}
          >
            {catalogue[2] && <Tile item={catalogue[2]} />}
          </RadialMenu>
        </div>
        <p className={styles.note}>
          Long-press, slide to an action and release; right-click on desktop.
        </p>
      </KitSection>

      <KitSection title="Grid and Viewer">
        <Grid items={catalogue} label="Sample Gallery" onAction={setViewer} ref={grid} />
      </KitSection>

      <Viewer
        footer={(item) =>
          item.kind === "video" && (
            <IconToggle
              icon="muted"
              isSelected={sound}
              label="Sound"
              onChange={setSound}
              selectedIcon="sound"
              tone="media"
            />
          )
        }
        index={viewer ?? 0}
        isOpen={viewer !== undefined}
        items={catalogue}
        onIndexChange={setViewer}
        onOpenChange={(open) => !open && setViewer(undefined)}
        origin={(index) => grid.current?.reveal(index)}
        panel={(item) => (
          <FormGroup title="Details">
            <FormRow label="Title">{item.title}</FormRow>
            <FormRow label="Size">{`${item.width} × ${item.height}`}</FormRow>
            <FormRow label="Kind">{item.kind}</FormRow>
          </FormGroup>
        )}
        renderSlide={(item, { active }) => (
          <Media active={active} fit="contain" item={item} quality="full" sound={sound} />
        )}
      />
    </>
  );
}
