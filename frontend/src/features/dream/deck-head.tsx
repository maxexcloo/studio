import { Pause, Play } from "lucide";
import { Show } from "solid-js";

import { desktop } from "../../lib/viewport";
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
/** Dream's toolbar pickers (the phone view picker and Kind): plain text with a caret, one style. */
export const PICKER = "shrink-0 text-base font-medium md:text-sm";

export const KINDS = [
  { value: "image", label: "Images" },
  { value: "video", label: "Videos" },
] as const;

/** Images or Videos, remembered, with the cards ready in each when the deck shows them and has some. */
export function KindSwitch(props: { ready?: boolean }) {
  const count = useDreamCount();
  const ready = (k: Kind) => (props.ready && count.data[k].ready) || undefined;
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
        <Button {...p} variant="ghost" menu class={`gap-1 px-2! ${PICKER}`}>
          <span>{current().label}</span>
          <Show when={ready(prefs.kind) !== undefined}>
            <span aria-hidden="true" class="font-normal text-muted tabular-nums">
              {ready(prefs.kind)}
            </span>
          </Show>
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

/**
 * Pause or Resume Dream, in the header on the deck, unless an administrator set whether it runs;
 * an icon named for its action on phones, so the toolbar keeps one row.
 */
export function PauseToggle() {
  const state = useDreamState();
  const pause = usePause();
  const action = () => (state.data.paused ? "Resume" : "Pause");
  return (
    <Show when={!state.data.locked?.includes("paused")}>
      <Button
        variant="ghost"
        class="gap-1"
        label={desktop() ? undefined : `${action()} Dream`}
        onClick={() => pause.mutate(!state.data.paused)}
      >
        <Icon of={state.data.paused ? Play : Pause} />
        <Show when={desktop()}>{action()}</Show>
      </Button>
    </Show>
  );
}
