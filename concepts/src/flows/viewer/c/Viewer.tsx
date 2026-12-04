import { type KeyboardEvent, useState } from "react";

import {
  Button,
  IconButton,
  IconToggle,
  Media,
  Menu,
  PromptBar,
  State,
  ThumbnailStrip,
  toast,
  Viewer,
} from "@/kit";
import { editsOf, generationOf, lineageOf } from "@/plugins/gallery/viewer/data";
import type { ViewerProps } from "@/plugins/gallery/viewer/types";
import { useViewer } from "@/plugins/gallery/viewer/useViewer";

import styles from "./Viewer.module.css";

type Kind = "animate" | "edit" | "remix";

const KINDS: { id: Kind; label: string; placeholder: string }[] = [
  { id: "edit", label: "Edit", placeholder: "Change something: make it night" },
  { id: "remix", label: "Remix", placeholder: "Same idea, new take: add rain" },
  { id: "animate", label: "Animate", placeholder: "Describe the motion: slow push in" },
];

/** Escape in the prompt leaves the prompt, not the viewer. */
const keepEscape = (event: KeyboardEvent) => {
  if (event.key !== "Escape" || !(event.target instanceof HTMLTextAreaElement)) return;
  event.stopPropagation();
  event.target.blur();
};

/** Canvas: the viewer is where you keep making. A prompt edits the item in place as a new version. */
export default function ViewerC(props: ViewerProps) {
  const viewer = useViewer(props);
  const { actions, item } = viewer;
  const [kind, setKind] = useState<Kind>("edit");
  const [peek, setPeek] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const generation = generationOf(item);
  const family = [...lineageOf(item), ...generation.items, ...editsOf(item)];
  const { parent } = generation;

  // Synthetic: a sample result stands in for the new version, then the viewer moves to it.
  const make = (instruction: string) => {
    setPending(instruction);
    setPrompt("");
    window.setTimeout(() => {
      setPending(null);
      const result = props.items[(props.index + 7) % props.items.length];
      if (result) viewer.select(result);
      toast({ kind: "success", title: `New version: “${instruction}”` });
    }, 1800);
  };

  const current = KINDS.find((entry) => entry.id === kind) ?? KINDS[0];
  const composer = (
    <div onKeyDown={keepEscape} role="presentation">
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
    </div>
  );

  const versions = (
    <div className={styles.versions}>
      {family.length > 1 && (
        <ThumbnailStrip
          index={family.indexOf(item)}
          items={family}
          label="Versions"
          onIndexChange={(position) => family[position] && viewer.select(family[position])}
        />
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

  return (
    <>
      <Viewer
        actions={() => (
          <>
            {parent && (
              <IconButton
                icon="undo"
                label="Hold to See What It Was Made From"
                onPressEnd={() => setPeek(false)}
                onPressStart={() => setPeek(true)}
                tone="media"
              />
            )}
            <IconToggle
              icon="like"
              isSelected={actions.rating === 1}
              label="Like"
              onChange={() => actions.run("like")}
              tone="media"
            />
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
        )}
        footer={() => (
          <>
            {viewer.videoBar}
            <div className={styles.narrow}>
              {versions}
              {composer}
            </div>
          </>
        )}
        index={props.index}
        isOpen={props.isOpen}
        items={props.items}
        onIndexChange={viewer.go}
        onOpenChange={props.onOpenChange}
        origin={props.origin}
        ref={viewer.viewer}
        panel={() => (
          <div className={styles.aside}>
            <div className={styles.wide}>
              {versions}
              {composer}
            </div>
            {viewer.detailsPanel}
          </div>
        )}
        renderSlide={(entry, state) => (
          <div className={styles.media}>
            {viewer.slide(entry, state)}
            {state.active && peek && parent && (
              <div className={styles.peek}>
                <Media active fit="contain" item={parent} quality="full" />
              </div>
            )}
          </div>
        )}
      />
    </>
  );
}
