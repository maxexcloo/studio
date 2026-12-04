import { useRef, useState } from "react";

import {
  BottomBar,
  Button,
  IconButton,
  Media,
  Menu,
  PromptBar,
  Sheet,
  Stage,
  State,
  TopBar,
  ZoomView,
} from "@/kit";
import type { MediaItem } from "@/media/catalogue";
import { useItemActions } from "@/plugins/gallery/viewer/actions";
import { Compare, comparisonFor } from "@/plugins/gallery/viewer/Compare";
import { editsOf, generationOf, lineageOf } from "@/plugins/gallery/viewer/data";
import { Details } from "@/plugins/gallery/viewer/Details";
import { Shell } from "@/plugins/gallery/viewer/Shell";
import { Strip } from "@/plugins/gallery/viewer/Strip";
import type { ViewerProps } from "@/plugins/gallery/viewer/types";
import { VideoBar } from "@/plugins/gallery/viewer/VideoBar";

import styles from "./Viewer.module.css";

type Mode = "compare" | "peek" | "view" | "zoom";
type Kind = "animate" | "edit" | "remix";

const KINDS: { id: Kind; label: string; placeholder: string }[] = [
  { id: "edit", label: "Edit", placeholder: "Change something: make it night" },
  { id: "remix", label: "Remix", placeholder: "Same idea, new take: add rain" },
  { id: "animate", label: "Animate", placeholder: "Describe the motion: slow push in" },
];

/** Canvas: the viewer is where you keep making. A prompt edits the item in place as a new version. */
export default function ViewerC(props: ViewerProps) {
  const { index, items, library, notify, onIndexChange } = props;
  const item = items[index] as MediaItem;
  const scope = useRef<HTMLDivElement>(null);
  const [closing, setClosing] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [details, setDetails] = useState(false);
  const [mode, setMode] = useState<Mode>("view");
  const [kind, setKind] = useState<Kind>("edit");
  const [prompt, setPrompt] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const generation = generationOf(item);
  const family = [...lineageOf(item), ...generation.items, ...editsOf(item)];
  const other = comparisonFor(item);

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

  // Synthetic: a sample result stands in for the new version, then the viewer moves to it.
  const make = (instruction: string) => {
    setPending(instruction);
    setPrompt("");
    window.setTimeout(() => {
      setPending(null);
      const result = items[(index + 7) % items.length];
      if (result) select(result);
      notify(`New version: “${instruction}”`);
    }, 1800);
  };

  const media =
    mode === "zoom" ? (
      <ZoomView key={item.id} label={item.title} src={item.src} />
    ) : mode === "compare" && other ? (
      <Compare item={item} other={other} />
    ) : (
      <>
        <Stage
          index={index}
          items={items}
          keyboard={!details}
          label="Media"
          onIndexChange={onIndexChange}
        />
        {mode === "peek" && other && (
          <div className={styles.peek}>
            <Media active fit="contain" item={other} quality="full" />
          </div>
        )}
      </>
    );

  const current = KINDS.find((entry) => entry.id === kind) ?? KINDS[0];
  const composer = (
    <PromptBar
      label="Change This"
      onChange={setPrompt}
      onSubmit={make}
      options={KINDS.map((entry) => (
        <Button
          key={entry.id}
          onPress={() => setKind(entry.id)}
          variant={entry.id === kind ? "secondary" : "plain"}
        >
          {entry.label}
        </Button>
      ))}
      pending={pending !== null}
      placeholder={current?.placeholder ?? ""}
      tools={
        <Menu
          actions={[
            { id: "reuse", label: "Start From Its Prompt" },
            { id: "iterate", label: "Open in Imagine" },
          ]}
          onAction={(id) =>
            id === "reuse" ? setPrompt(generation.prompt) : actions.run("iterate")
          }
        >
          <IconButton icon="plus" label="Prompt Tools" />
        </Menu>
      }
      value={prompt}
    />
  );

  const versions = (
    <div className={styles.versions}>
      {family.length > 1 && (
        <Strip current={item} items={family} label="Versions" onSelect={select} tone="bar" />
      )}
      {pending !== null && (
        <State
          description={`“${pending}” joins these versions when ready.`}
          kind="loading"
          title="Making a New Version"
          variant="inline"
        />
      )}
    </div>
  );

  const chrome =
    mode === "view" || mode === "peek" ? (
      <>
        <TopBar
          actions={
            <>
              <span className={styles.toggle} data-on={actions.rating === 1 || undefined}>
                <IconButton
                  icon="heart"
                  label={actions.labels.like}
                  onPress={() => actions.run("like")}
                  tone="media"
                />
              </span>
              <Menu
                actions={actions.menu([
                  "details",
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
            </>
          }
          leading={<IconButton icon="close" label="Close" onPress={close} tone="media" />}
          title={mode === "peek" ? "Made From · Tap to Return" : generation.model}
          tone="media"
        />
        <BottomBar tone="media">
          {item.kind === "video" && <VideoBar itemId={item.id} notify={notify} scope={scope} />}
          <div className={styles.narrow}>
            {versions}
            {composer}
          </div>
        </BottomBar>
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
        aside={
          <div className={styles.aside}>
            {versions}
            {composer}
            <Details item={item} onLeave={close} onSelect={select} />
          </div>
        }
        chrome={chrome}
        chromeHidden={hidden && mode === "view"}
        closing={closing}
        item={item}
        locked={mode === "zoom" || mode === "compare"}
        media={
          <div className={styles.media} ref={scope}>
            {media}
          </div>
        }
        onClosed={props.onClosed}
        onDoubleTap={() => item.kind === "image" && setMode("zoom")}
        onLongPress={() => other && setMode("peek")}
        onPinch={() => item.kind === "image" && setMode("zoom")}
        onRequestClose={() => {
          // Escape in the prompt leaves the prompt, not the viewer.
          if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
          else if (mode === "view") close();
          else setMode("view");
        }}
        onSwipeUp={() => setDetails(true)}
        onTap={() => (mode === "peek" ? setMode("view") : setHidden(!hidden))}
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
