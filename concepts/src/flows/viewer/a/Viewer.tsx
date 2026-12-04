import { useRef, useState } from "react";

import {
  BottomBar,
  Button,
  IconButton,
  Menu,
  Sheet,
  Stage,
  Toolbar,
  TopBar,
  ZoomView,
} from "@/kit";
import type { MediaItem } from "@/media/catalogue";
import { useItemActions } from "@/plugins/gallery/viewer/actions";
import { Compare, comparisonFor } from "@/plugins/gallery/viewer/Compare";
import { generationOf } from "@/plugins/gallery/viewer/data";
import { Details } from "@/plugins/gallery/viewer/Details";
import { Shell } from "@/plugins/gallery/viewer/Shell";
import { Strip } from "@/plugins/gallery/viewer/Strip";
import type { ViewerProps } from "@/plugins/gallery/viewer/types";
import { VideoBar } from "@/plugins/gallery/viewer/VideoBar";

import styles from "./Viewer.module.css";

type Mode = "compare" | "view" | "zoom";

/** Photos-style: quiet top bar, a set strip and one bottom toolbar with Iterate as the primary. */
export default function ViewerA(props: ViewerProps) {
  const { index, items, library, notify, onIndexChange } = props;
  const item = items[index] as MediaItem;
  const scope = useRef<HTMLDivElement>(null);
  const [closing, setClosing] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [mode, setMode] = useState<Mode>("view");
  const [details, setDetails] = useState(false);
  const other = comparisonFor(item);
  const set = generationOf(item).items;

  const close = () => {
    setDetails(false);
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
    onDetails: () => setDetails(true),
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
        keyboard={!details}
        label="Media"
        onIndexChange={(next) => {
          setHidden(false);
          onIndexChange(next);
        }}
      />
    );

  const done = <Button onPress={() => setMode("view")}>Done</Button>;

  const chrome =
    mode === "view" ? (
      <>
        <TopBar
          actions={
            <Menu
              actions={actions.menu([
                "animate",
                "edit",
                "compare",
                "share",
                "download",
                "dislike",
                "delete",
              ])}
              onAction={actions.run}
            >
              <IconButton icon="more" label="More Actions" tone="media" />
            </Menu>
          }
          leading={<IconButton icon="close" label="Close" onPress={close} tone="media" />}
          title={`${index + 1} of ${items.length}`}
          tone="media"
        />
        <BottomBar tone="media">
          {item.kind === "video" && <VideoBar itemId={item.id} notify={notify} scope={scope} />}
          {set.length > 1 && (
            <Strip
              current={item}
              items={set}
              label="Results in This Set"
              onSelect={select}
              tone="bar"
            />
          )}
          <Toolbar label="Item Actions">
            <span className={styles.toggle} data-on={actions.rating === 1 || undefined}>
              <IconButton
                aria-pressed={actions.rating === 1}
                icon="heart"
                label={actions.labels.like}
                onPress={() => actions.run("like")}
                tone="media"
              />
            </span>
            <span className={styles.narrow}>
              <IconButton
                icon="list"
                label="Details"
                onPress={() => setDetails(true)}
                tone="media"
              />
            </span>
            <Button icon="imagine" onPress={() => actions.run("iterate")} variant="primary">
              Iterate
            </Button>
            <IconButton
              icon="download"
              label="Download"
              onPress={() => actions.run("download")}
              tone="media"
            />
            <IconButton
              icon="compare"
              label="Compare"
              onPress={() => actions.run("compare")}
              tone="media"
            />
          </Toolbar>
        </BottomBar>
      </>
    ) : (
      <TopBar
        leading={done}
        title={mode === "zoom" ? "Pinch, Drag or Double-Tap" : "Compare"}
        tone="media"
      />
    );

  return (
    <>
      <Shell
        aside={<Details item={item} onLeave={close} onSelect={select} />}
        chrome={chrome}
        chromeHidden={hidden && mode === "view"}
        closing={closing}
        item={item}
        locked={mode !== "view"}
        media={
          <div className={styles.media} ref={scope}>
            {media}
          </div>
        }
        onClosed={props.onClosed}
        onDoubleTap={() => item.kind === "image" && setMode("zoom")}
        onPinch={() => item.kind === "image" && setMode("zoom")}
        onRequestClose={() => (mode === "view" ? close() : setMode("view"))}
        onSwipeUp={() => setDetails(true)}
        onTap={() => setHidden(!hidden)}
        origin={props.origin}
      />
      <Sheet detents={[0.5, 1]} isOpen={details} onOpenChange={setDetails} title={item.title}>
        <Details
          item={item}
          onLeave={close}
          onSelect={(next) => {
            setDetails(false);
            select(next);
          }}
        />
      </Sheet>
    </>
  );
}
