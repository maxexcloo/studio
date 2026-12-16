import { Pause, Play, Undo2 } from "lucide";
import { Show } from "solid-js";

import { desktop } from "../../lib/viewport";
import { reportError } from "../../queries/client";
import { sendUndo, useDreamCount, useDreamState, usePause } from "../../queries/dream";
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

/** Undo, beside the kind switch: steps back the last verdict of the kind shown. */
export function UndoButton() {
  return (
    <Button variant="ghost" label="Undo" disabled={!lastJudged(prefs.kind)} onClick={undoLast}>
      <Icon of={Undo2} />
    </Button>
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
  if (j.media !== undefined) setMember(j.card.id, j.media);
  // A result of a card still being judged was never sent.
  if (j.media !== undefined && !isOff(j.card.id)) return;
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
