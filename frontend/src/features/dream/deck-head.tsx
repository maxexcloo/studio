import { Pause, Play, RotateCcw } from "lucide";
import { Show } from "solid-js";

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

/** Retries every failed card, with the newest failure's reason as its tooltip. */
function RetryFailed() {
  const count = useDreamCount();
  const retry = useRetryFailed();
  const failed = () => count.data.image.failed + count.data.video.failed;
  const reason = () =>
    count.data[prefs.kind].error ?? count.data.image.error ?? count.data.video.error;
  return (
    <Show when={failed()}>
      <Button
        variant="ghost"
        size="sm"
        aria-label={`Retry ${failed()} Failed`}
        title={reason()}
        onClick={() => retry.mutate()}
      >
        <Icon of={RotateCcw} />
        {failed()} Failed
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
