import { createSignal, untrack } from "solid-js";

import type { LibraryEntry } from "../../api/types.gen";
import { useDeleteItem, useLibraryItems, useSaveItem } from "../../queries/library";
import { Button } from "../../ui/button";
import { DialogFooter, Modal } from "../../ui/modal";
import { Select } from "../../ui/select";
import { blank, openEditor } from "./editor";

const NONE = "unset";

/** A model's guide, the only place guides are edited: its guide binding for every task, saved under the model's ID. */
export function GuideDialog(props: { model: string; binding?: LibraryEntry; onClose: () => void }) {
  const guides = useLibraryItems(() => "guides");
  const save = useSaveItem();
  const remove = useDeleteItem();
  const current = untrack(
    () => (props.binding?.data as { guide?: string } | undefined)?.guide ?? "",
  );
  const [guide, setGuide] = createSignal(current || NONE);
  const unchanged = () => (guide() === NONE ? "" : guide()) === current;
  const chosen = () => guides.data?.find((g) => g.id === guide());
  // The record editor opens over Library, so this dialog closes first.
  const edit = (entry: LibraryEntry, isNew = false) => {
    props.onClose();
    openEditor({ entry, isNew });
  };
  const submit = () => {
    const done = () => props.onClose();
    if (guide() === NONE) {
      if (props.binding) void remove.mutate(props.binding).then(done, () => {});
      return;
    }
    void save
      .mutate({
        kind: "guide-bindings",
        id: props.model,
        name: props.model,
        description: "",
        data: { guide: guide(), model: props.model },
        uncensored: guides.data?.find((g) => g.id === guide())?.uncensored ?? false,
        version: props.binding?.version ?? 0,
      })
      .then(done, () => {});
  };
  return (
    <Modal open onOpenChange={() => props.onClose()} title={`${props.model} Guide`} size="sm">
      <div class="space-y-4 px-6 pb-5">
        <div class="space-y-1.5">
          <Select
            label="Guide"
            value={guide()}
            options={[
              { value: NONE, label: "No Guide" },
              ...(guides.data ?? []).map((g) => ({ value: g.id, label: g.name || g.id })),
            ]}
            onChange={setGuide}
          />
          <p class="text-xs text-muted">The guide prompt writers follow for this model.</p>
        </div>
        <div class="flex gap-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={!chosen()}
            onClick={() => edit(chosen()!)}
          >
            Edit Guide
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => edit({ ...blank("guides"), data: { instruction: "" } }, true)}
          >
            New Guide…
          </Button>
        </div>
        <DialogFooter>
          <Button variant="tertiary" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button disabled={unchanged() || save.isPending || remove.isPending} onClick={submit}>
            Save
          </Button>
        </DialogFooter>
      </div>
    </Modal>
  );
}
