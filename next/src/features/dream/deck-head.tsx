import { Pause, Play, Undo2 } from "lucide";

import { useDreamCount, useDreamState, usePause } from "../../queries/dream";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Segmented } from "../../ui/segmented";
import { Allocation } from "./allocation";
import { lastJudged, prefs, savePrefs } from "./state";

/** Images or Videos with their ready counts, remembered. */
export function KindSwitch(props: { onKind?: () => void }) {
  const count = useDreamCount();
  const option = (value: "image" | "video", label: string) => ({
    value,
    label: (
      <>
        {label} <span class="text-xs text-muted tabular-nums">{count.data[value].ready}</span>
      </>
    ),
  });
  return (
    <Segmented
      label="Kind"
      value={prefs.kind}
      onChange={(kind) => {
        props.onKind?.();
        savePrefs({ kind });
      }}
      options={[option("image", "Images"), option("video", "Videos")]}
    />
  );
}

/** The kind switch, Undo and Pause. */
export function DeckHead(props: { onUndo: () => void; onKind: () => void }) {
  const state = useDreamState();
  const pause = usePause();
  return (
    <div class="flex h-12 shrink-0 items-center gap-1">
      <KindSwitch onKind={props.onKind} />
      <span class="flex-1" />
      <Allocation />
      <Button
        variant="ghost"
        label="Undo"
        isDisabled={!lastJudged(prefs.kind)}
        onClick={props.onUndo}
      >
        <Icon of={Undo2} />
      </Button>
      <Button
        variant="ghost"
        label={state.data.paused ? "Resume Dream" : "Pause Dream"}
        onClick={() => pause.mutate(!state.data.paused)}
      >
        <Icon of={state.data.paused ? Play : Pause} />
      </Button>
    </div>
  );
}
