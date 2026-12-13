import { ChevronDown, Pause, Play } from "lucide";
import { Show } from "solid-js";

import { useDreamCount, useDreamState, usePause, useUndoVerdict } from "../../queries/dream";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import {
  lastJudged,
  popJudged,
  prefs,
  pushJudged,
  reviveLater,
  savePrefs,
  type Judgement,
} from "./state";

type Kind = "image" | "video";
export const KINDS = [
  { value: "image", label: "Images" },
  { value: "video", label: "Videos" },
] as const;

/** Images or Videos, remembered, with the cards ready in each when the deck shows them. */
export function KindSwitch(props: { ready?: boolean }) {
  const count = useDreamCount();
  const ready = (k: Kind) => (props.ready ? count.data[k].ready : undefined);
  const current = () => KINDS.find((k) => k.value === prefs.kind)!;
  return (
    <Menu
      label="Kind"
      placement="bottom-start"
      items={KINDS.map((k) => ({
        label: k.label,
        hint: ready(k.value)?.toString(),
        checked: prefs.kind === k.value,
        onSelect: () => savePrefs({ kind: k.value }),
      }))}
      trigger={(p) => (
        <Button
          {...p}
          variant="secondary"
          class="shrink-0 gap-1 px-2! text-base font-normal md:text-sm"
        >
          <span>{current().label}</span>
          <Show when={ready(prefs.kind) !== undefined}>
            <span aria-hidden="true" class="font-normal text-muted tabular-nums">
              {ready(prefs.kind)}
            </span>
          </Show>
          <Icon of={ChevronDown} class="shrink-0 text-muted" />
        </Button>
      )}
    />
  );
}

/** Takes the last judged card back. */
export function useUndoLast() {
  let taken: Judgement | undefined;
  const undo = useUndoVerdict(() => taken && pushJudged(taken));
  return () => {
    const j = lastJudged(prefs.kind);
    if (!j) return;
    popJudged(prefs.kind);
    reviveLater((taken = j));
    undo(j.card);
  };
}

/** Pause or Resume Dream, in the header on the deck. */
export function PauseToggle() {
  const state = useDreamState();
  const pause = usePause();
  return (
    <Button
      variant="ghost"
      label={state.data.paused ? "Resume Dream" : "Pause Dream"}
      onClick={() => pause.mutate(!state.data.paused)}
    >
      <Icon of={state.data.paused ? Play : Pause} />
    </Button>
  );
}
