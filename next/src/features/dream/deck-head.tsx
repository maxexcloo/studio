import { Pause, Play } from "lucide";

import { useDreamCount, useDreamState, usePause, useUndoVerdict } from "../../queries/dream";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Select } from "../../ui/select";
import { lastJudged, popJudged, prefs, savePrefs } from "./state";

/** Images or Videos, remembered; on the deck each shows how many cards are ready. */
export function KindSwitch(props: { counts?: boolean }) {
  const count = useDreamCount();
  const label = (kind: "image" | "video", name: string) =>
    props.counts && count.isSuccess ? `${name} (${count.data[kind].ready})` : name;
  return (
    <Select
      label="Kind"
      class={props.counts ? "w-32 shrink-0" : "w-24 shrink-0"}
      value={prefs.kind}
      onChange={(kind) => savePrefs({ kind: kind as typeof prefs.kind })}
      options={[
        { value: "image", label: label("image", "Images") },
        { value: "video", label: label("video", "Videos") },
      ]}
    />
  );
}

/** Takes the last judged card back. */
export function useUndoLast() {
  const undo = useUndoVerdict();
  return () => {
    const c = lastJudged(prefs.kind);
    if (!c) return;
    popJudged(prefs.kind);
    undo.mutate(c);
  };
}

/** The deck's controls in the Dream header: kind and Pause. */
export function DeckControls() {
  const state = useDreamState();
  const pause = usePause();
  return (
    <>
      <KindSwitch counts />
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
