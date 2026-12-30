import { createSignal, For, untrack } from "solid-js";

import type { LibraryEntry } from "../../../api/types.gen";
import { useDuplicates, useMerge } from "../../../queries/library";
import { Button } from "../../../ui/buttons/button";
import { Confirm } from "../../../ui/dialogs/confirm";
import { Select } from "../../../ui/fields/select";
import { DialogFooter, Modal } from "../../../ui/layers/modal";
import { Empty } from "../../../ui/marks/empty";
import { Group } from "../../../ui/rows/group";

/** One group of same-named records: the one to keep, whose settings win, and Merge. */
function DuplicateGroup(props: {
  name: string;
  list: LibraryEntry[];
  onMerge: (kept: string) => void;
}) {
  const [kept, setKept] = createSignal(untrack(() => props.list[0]!.id));
  return (
    <Group>
      <div class="flex min-h-row items-center gap-3 py-2">
        <p class="min-w-0 flex-1 truncate text-sm">{props.name}</p>
        <Select
          hideLabel
          label={`Keep for ${props.name}`}
          value={kept()}
          options={props.list.map((e) => ({ value: e.id, label: `${e.id} · v${e.version}` }))}
          onChange={setKept}
        />
        <Button variant="secondary" onClick={() => props.onMerge(kept())}>
          Merge
        </Button>
      </div>
    </Group>
  );
}

/** Models that share a name, merged one group at a time into the record chosen to keep. */
export function Duplicates(props: { open: boolean; onClose: () => void }) {
  const dupes = useDuplicates(() => "models");
  const merge = useMerge();
  // The group being merged, the record to keep first.
  const [merging, setMerging] = createSignal<LibraryEntry[]>();
  const groups = () => Object.entries(dupes.data ?? {});
  return (
    <Modal
      open={props.open}
      onOpenChange={(open) => !open && props.onClose()}
      title="Duplicates"
      size="lg"
      footer={
        <DialogFooter>
          <Button onClick={() => props.onClose()}>Done</Button>
        </DialogFooter>
      }
    >
      <div class="space-y-3">
        <p class="text-sm text-muted">
          Merging keeps the chosen record, fills in any settings it lacks and deletes the others.
        </p>
        <For each={groups()} fallback={<Empty compact>No Duplicates</Empty>}>
          {([name, list]) => (
            <DuplicateGroup
              name={name}
              list={list!}
              onMerge={(kept) =>
                setMerging([...list!].sort((a, b) => +(b.id === kept) - +(a.id === kept)))
              }
            />
          )}
        </For>
      </div>
      <Confirm
        open={!!merging()}
        onOpenChange={(o) => !o && setMerging(undefined)}
        title="Merge Duplicates"
        action="Merge"
        danger
        onConfirm={() => {
          const [target, ...sources] = merging()!;
          merge.mutate({
            kind: "models",
            target: { id: target!.id, version: target!.version },
            sources: sources.map((e) => ({ id: e.id, version: e.version })),
          });
        }}
      >
        <p>
          Merge {(merging()?.length ?? 1) - 1} into {merging()?.[0]?.id}? The others are deleted.
        </p>
      </Confirm>
    </Modal>
  );
}
