import { createSignal, onCleanup, Show } from "solid-js";

import type { LibraryEntry } from "../../../api/types.gen";
import { dataOf } from "../../../app/library/library-data";
import { editing, openEditor, request } from "../../../app/openers/record-editor";
import { count } from "../../../lib/values/format";
import { Button } from "../../../ui/buttons/button";
import { useInstalls } from "../../civitai/civitai-actions";
import { unreviewed } from "../list/review";
import { checkEach, stopRun } from "./check-run";
import { fillLora } from "./queries";

/**
 * Above the LoRAs while any is not reviewed: how many, and a button that opens each in the editor,
 * one after another, to correct and mark reviewed.
 */
export function CheckLoras(props: { loras: LibraryEntry[] }) {
  const installs = useInstalls();
  const [reading, setReading] = createSignal(false);
  const left = () => props.loras.filter(unreviewed);
  // Studio fills in a new LoRA's record as it arrives; one it hasn't is filled in as it opens.
  const read = async (l: LibraryEntry) => {
    if (dataOf(l).filled || !installs() || !l.installed) return { entry: l };
    return fillLora(l.id).then(
      (filled) => ({ entry: filled.entry, filled }),
      () => ({ entry: l }),
    );
  };
  const start = () => {
    // Those already filled in come first, as reading one can take a while.
    const ready = (l: LibraryEntry) => Number(!!dataOf(l).filled);
    const ids = left()
      .sort((a, b) => ready(b) - ready(a))
      .map((l) => l.id);
    setReading(true);
    void checkEach(ids, {
      // As it stands now, which may have changed since the first opened.
      read: (id) => {
        const entry = left().find((l) => l.id === id);
        return entry && read(entry);
      },
      shown: request,
      open: openEditor,
    }).finally(() => setReading(false));
  };
  // Left before the first opened; one already open goes on.
  onCleanup(() => !editing() && stopRun());
  return (
    <Show when={left().length}>
      <div class="flex items-center justify-between gap-3 text-sm">
        <span class="text-muted">{count(left().length, "LoRA")} not reviewed</span>
        <Button
          variant="secondary"
          size="sm"
          pending={reading()}
          title="Opens each to correct and mark reviewed."
          onClick={start}
        >
          Check Each
        </Button>
      </div>
    </Show>
  );
}
