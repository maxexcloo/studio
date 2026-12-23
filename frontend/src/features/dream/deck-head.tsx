import { Pause, Play } from "lucide";
import { Show } from "solid-js";

import { reportError } from "../../queries/client";
import { isDecided, sendUndo, useDreamCount, useDreamState, usePause } from "../../queries/dream";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Segmented } from "../../ui/segmented";
import {
  bringBack,
  isOff,
  lastJudged,
  letGo,
  popJudged,
  prefs,
  pushJudged,
  reviveLater,
  savePrefs,
  setFront,
  setMember,
  takeOff,
} from "./state";

export const KINDS = [
  { value: "image", label: "Images" },
  { value: "video", label: "Videos" },
] as const;

/** Images or Videos, remembered, each with the cards ready in it. */
export function KindSwitch() {
  const count = useDreamCount();
  return (
    <Segmented
      label="Kind"
      class="shrink-0"
      value={prefs.kind}
      onChange={(kind) => savePrefs({ kind })}
      options={KINDS.map((k) => ({
        value: k.value,
        label: (
          <>
            {k.label}
            <Show when={count.data[k.value].ready}>
              {(n) => <span class="ml-1 font-normal text-muted tabular-nums">{n()}</span>}
            </Show>
          </>
        ),
      }))}
    />
  );
}

/**
 * Takes the last judged card, or result of a card with several, back onto the top of the deck at
 * once, so each Undo steps back one more verdict; the card leaves again if Studio refuses.
 */
export function undoLast() {
  const j = lastJudged(prefs.kind);
  if (!j) return;
  popJudged(prefs.kind);
  reviveLater(j);
  if (j.media !== undefined) {
    setMember(j.card.id, j.media);
    setFront(j.card.id, j.media);
  }
  // A result of a card still being judged was never sent.
  if (j.media !== undefined && !isOff(j.card.id)) return;
  bringBack(j.card);
  takeOff(j.card.id, false);
  sendUndo(j.card).catch((error: unknown) => {
    takeOff(j.card.id, true);
    letGo(j.card.id);
    // A card that can no longer be undone leaves the stack, so Undo reaches the one before it.
    if (isDecided(error)) return;
    pushJudged(j);
    reportError(error);
  });
}

/** Pause or Resume Dream, before its menu unless an administrator set whether it runs. */
export function PauseToggle() {
  const state = useDreamState();
  const pause = usePause();
  return (
    <Show when={!state.data.locked?.includes("paused")}>
      <Button
        variant="ghost"
        label={state.data.paused ? "Resume" : "Pause"}
        onClick={() => pause.mutate(!state.data.paused)}
      >
        <Icon of={state.data.paused ? Play : Pause} class="fill-current" />
      </Button>
    </Show>
  );
}
