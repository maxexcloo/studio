import { ChevronDown, Pause, Play } from "lucide";
import { Show } from "solid-js";

import { reportError } from "../../queries/client";
import { sendUndo, useDreamCount, useDreamState, usePause } from "../../queries/dream";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import {
  bringBack,
  lastJudged,
  letGo,
  popJudged,
  prefs,
  pushJudged,
  reviveLater,
  savePrefs,
  takeOff,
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

/**
 * Takes the last judged card back onto the top of the deck at once, so each Undo steps back one more
 * verdict; the card leaves again if Studio refuses.
 */
export function undoLast() {
  const j = lastJudged(prefs.kind);
  if (!j) return;
  popJudged(prefs.kind);
  reviveLater(j);
  bringBack(j.card);
  takeOff(j.card.id, false);
  sendUndo(j.card).catch((error: unknown) => {
    takeOff(j.card.id, true);
    letGo(j.card.id);
    pushJudged(j);
    reportError(error);
  });
}

/** Pause or Resume Dream, in the header on the deck, unless an administrator set whether it runs. */
export function PauseToggle() {
  const state = useDreamState();
  const pause = usePause();
  return (
    <Show when={!state.data.locked?.includes("paused")}>
      <Show
        when={state.data.paused}
        fallback={
          <Button variant="ghost" label="Pause Dream" onClick={() => pause.mutate(true)}>
            <Icon of={Pause} />
          </Button>
        }
      >
        <Button variant="secondary" class="gap-1" onClick={() => pause.mutate(false)}>
          <Icon of={Play} />
          <span>Resume</span>
        </Button>
      </Show>
    </Show>
  );
}
