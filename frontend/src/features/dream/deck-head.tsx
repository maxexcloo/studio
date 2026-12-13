import { Pause, Play, RotateCcw } from "lucide";
import { Show } from "solid-js";

import { desktop } from "../../lib/viewport";
import {
  useDreamCount,
  useDreamState,
  usePause,
  useRetryFailed,
  useUndoVerdict,
} from "../../queries/dream";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { TabList } from "../../ui/tabs";
import {
  lastJudged,
  popJudged,
  prefs,
  pushJudged,
  reviveLater,
  savePrefs,
  type Judgement,
} from "./state";

export const KINDS = [
  { value: "image", label: "Images" },
  { value: "video", label: "Videos" },
] as const;

/** Images or Videos, remembered, with the cards ready in each when the deck shows them. */
export function KindSwitch(props: { ready?: boolean }) {
  const count = useDreamCount();
  // Stable objects with live counts: new ones would rebuild the tabs and strand the indicator.
  const options = KINDS.map((k) => ({
    ...k,
    get count() {
      return props.ready ? count.data[k.value].ready : undefined;
    },
  }));
  return (
    <TabList
      label="Kind"
      compact
      value={prefs.kind}
      onChange={(kind) => savePrefs({ kind })}
      options={options}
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

/** The failed cards and one action to retry them all, with the newest failure's reason. */
export function useFailed() {
  const count = useDreamCount();
  const retry = useRetryFailed();
  return {
    count: () => count.data.image.failed + count.data.video.failed,
    reason: () => count.data[prefs.kind].error ?? count.data.image.error ?? count.data.video.error,
    retry: () => retry.mutate(),
  };
}

/** Retries every failed card; phones keep it in the Dream menu, where the header has no room. */
function RetryFailed() {
  const failed = useFailed();
  return (
    <Show when={desktop() && failed.count()}>
      <Button
        variant="ghost"
        size="sm"
        aria-label={`Retry ${failed.count()} Failed`}
        title={failed.reason()}
        onClick={failed.retry}
      >
        <Icon of={RotateCcw} />
        {failed.count()} Failed
      </Button>
    </Show>
  );
}

/** The deck's controls in the Dream header: kind, failed cards and Pause. */
export function DeckControls() {
  const state = useDreamState();
  const pause = usePause();
  return (
    <>
      <KindSwitch ready />
      <RetryFailed />
      <Button
        variant="ghost"
        label={state.data.paused ? "Resume Dream" : "Pause Dream"}
        onClick={() => pause.mutate(!state.data.paused)}
      >
        <Icon of={state.data.paused ? Play : Pause} />
      </Button>
    </>
  );
}
