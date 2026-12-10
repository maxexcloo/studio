import { Pause, Play, Undo2 } from "lucide";

import { useDreamState, usePause, useUndoVerdict } from "../../queries/dream";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Select } from "../../ui/select";
import { lastJudged, popJudged, prefs, savePrefs } from "./state";

/** Images or Videos, remembered. */
export function KindSwitch() {
  return (
    <Select
      label="Kind"
      class="w-24 shrink-0"
      value={prefs.kind}
      onChange={(kind) => savePrefs({ kind: kind as typeof prefs.kind })}
      options={[
        { value: "image", label: "Images" },
        { value: "video", label: "Videos" },
      ]}
    />
  );
}

/** Takes the last judged card back; the deck clears its marks when the card changes. */
export function useUndoLast() {
  const undo = useUndoVerdict();
  return () => {
    const c = lastJudged(prefs.kind);
    if (!c) return;
    popJudged(prefs.kind);
    undo.mutate(c);
  };
}

/** The deck's controls in the Dream header: kind, status, Undo and Pause. */
export function DeckControls() {
  const state = useDreamState();
  const pause = usePause();
  const undo = useUndoLast();
  return (
    <>
      <KindSwitch />
      <Button variant="ghost" label="Undo" isDisabled={!lastJudged(prefs.kind)} onClick={undo}>
        <Icon of={Undo2} />
      </Button>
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
