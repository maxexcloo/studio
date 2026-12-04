import { useRef, useState } from "react";

import { BottomBar, Button, IconButton, Stage, TopBar, ZoomView } from "@/kit";
import type { MediaItem } from "@/media/catalogue";
import { type ActionId, useItemActions } from "@/plugins/gallery/viewer/actions";
import { Compare, comparisonFor } from "@/plugins/gallery/viewer/Compare";
import { generationOf } from "@/plugins/gallery/viewer/data";
import { Details } from "@/plugins/gallery/viewer/Details";
import { Shell } from "@/plugins/gallery/viewer/Shell";
import { Strip } from "@/plugins/gallery/viewer/Strip";
import type { ViewerProps } from "@/plugins/gallery/viewer/types";
import { VideoBar } from "@/plugins/gallery/viewer/VideoBar";

import { Radial } from "./Radial";

import styles from "./Viewer.module.css";

type Mode = "compare" | "view" | "zoom";

const RING: ActionId[] = [
  "like",
  "animate",
  "edit",
  "share",
  "compare",
  "download",
  "dislike",
  "delete",
];

/** Immersive: media only, a floating pill, actions fanned by long press, details pulled up. */
export default function ViewerB(props: ViewerProps) {
  const { index, items, library, notify, onIndexChange } = props;
  const item = items[index] as MediaItem;
  const scope = useRef<HTMLDivElement>(null);
  const [closing, setClosing] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [info, setInfo] = useState(false);
  const [mode, setMode] = useState<Mode>("view");
  const [ring, setRing] = useState<{ x: number; y: number } | null>(null);
  const other = comparisonFor(item);
  const set = generationOf(item).items;

  const close = () => {
    setInfo(false);
    setMode("view");
    setClosing(true);
  };
  const select = (next: MediaItem) => {
    const position = items.indexOf(next);
    if (position === -1) return notify("That one is in Trash.");
    setMode("view");
    onIndexChange(position);
  };
  const actions = useItemActions(item, {
    close,
    library,
    notify,
    onCompare: () => (other ? setMode("compare") : notify("Nothing to compare this with yet.")),
    onDetails: () => setInfo(true),
  });

  const media =
    mode === "zoom" ? (
      <ZoomView key={item.id} label={item.title} src={item.src} />
    ) : mode === "compare" && other ? (
      <Compare item={item} other={other} />
    ) : (
      <Stage
        index={index}
        items={items}
        keyboard={!ring}
        label="Media"
        onIndexChange={onIndexChange}
      />
    );

  const chrome =
    mode === "view" ? (
      <>
        <TopBar
          leading={<IconButton icon="close" label="Close" onPress={close} tone="media" />}
          tone="clear"
        />
        {set.length > 1 && (
          <div className={styles.rail}>
            <Strip
              current={item}
              items={set}
              label="Results in This Set"
              onSelect={select}
              tone="bar"
            />
          </div>
        )}
        <BottomBar tone="clear">
          {item.kind === "video" && <VideoBar itemId={item.id} notify={notify} scope={scope} />}
          <div className={styles.pill}>
            <span className={styles.toggle} data-on={actions.rating === 1 || undefined}>
              <IconButton
                icon="heart"
                label={actions.labels.like}
                onPress={() => actions.run("like")}
                tone="media"
              />
            </span>
            <Button icon="imagine" onPress={() => actions.run("iterate")} variant="primary">
              Iterate
            </Button>
            <IconButton
              icon="more"
              label="More Actions"
              onPress={(event) => {
                const box = event.target.getBoundingClientRect();
                setRing({ x: box.left + box.width / 2, y: box.top });
              }}
              tone="media"
            />
          </div>
          <p className={styles.hint}>Swipe up for details · hold for actions</p>
        </BottomBar>
        <section aria-label="Details" className={styles.panel} inert={!info || undefined}>
          <header className={styles.panelHeader}>
            <h2>{item.title}</h2>
            <IconButton
              icon="close"
              label="Close Details"
              onPress={() => setInfo(false)}
              tone="glass"
            />
          </header>
          <div className={styles.panelBody}>
            <Details item={item} onLeave={close} onSelect={select} />
          </div>
        </section>
      </>
    ) : (
      <TopBar
        leading={<Button onPress={() => setMode("view")}>Done</Button>}
        title={mode === "zoom" ? "Zoom" : "Compare"}
        tone="media"
      />
    );

  return (
    <>
      <Shell
        chrome={
          <div className={styles.chrome} data-info={info || undefined}>
            {chrome}
          </div>
        }
        chromeHidden={hidden && !info && mode === "view"}
        closing={closing}
        dismissible={!info}
        item={item}
        locked={mode !== "view"}
        media={
          <div className={styles.media} data-info={info || undefined} ref={scope}>
            {media}
          </div>
        }
        onClosed={props.onClosed}
        onDoubleTap={() => item.kind === "image" && setMode("zoom")}
        onLongPress={(x, y) => setRing({ x, y })}
        onPinch={() => item.kind === "image" && setMode("zoom")}
        onRequestClose={() =>
          ring ? setRing(null) : info ? setInfo(false) : mode === "view" ? close() : setMode("view")
        }
        onSwipeDown={() => setInfo(false)}
        onSwipeUp={() => setInfo(true)}
        onTap={() => (info ? setInfo(false) : setHidden(!hidden))}
        origin={props.origin}
      />
      {ring && (
        <Radial
          actions={RING.map((id) => ({
            destructive: id === "delete",
            id,
            label: actions.labels[id],
          }))}
          at={ring}
          onAction={actions.run}
          onDismiss={() => setRing(null)}
        />
      )}
    </>
  );
}
