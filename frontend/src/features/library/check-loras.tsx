import { createSignal, Show } from "solid-js";

import type { LibraryEntry } from "../../api/types.gen";
import { count } from "../../lib/format";
import { fillLora } from "../../queries/library";
import { Button } from "../../ui/button";
import { useInstalls } from "../civitai/civitai-actions";
import { openEditor } from "./editor";
import { dataOf } from "./parts";
import { unreviewed } from "./review";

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
  const open = async (ids: string[], at: number): Promise<void> => {
    // As it stands now: one reviewed, removed or changed since the first opened is read afresh.
    const entry = left().find((l) => l.id === ids[at]);
    if (!entry) {
      if (at < ids.length) return open(ids, at + 1);
      openEditor(undefined);
      return;
    }
    setReading(true);
    const request = await read(entry);
    setReading(false);
    openEditor({
      ...request,
      step: {
        title: `Check LoRA ${at + 1} of ${ids.length}`,
        next: () => open(ids, at + 1),
      },
    });
  };
  const start = () => {
    // Those already filled in come first, as reading one can take a while.
    const ready = (l: LibraryEntry) => Number(!!dataOf(l).filled);
    void open(
      left()
        .sort((a, b) => ready(b) - ready(a))
        .map((l) => l.id),
      0,
    );
  };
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
