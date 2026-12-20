import { Copy } from "lucide";
import { createSignal, For, Show } from "solid-js";

import type { LibraryEntry } from "../../api/types.gen";
import { useDuplicates, useMerge } from "../../queries/library";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { Empty } from "../../ui/empty";
import { Group } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { DialogFooter, Modal } from "../../ui/modal";

/** Models' Duplicates, shown only while some models share a name. */
export function Duplicates() {
  const dupes = useDuplicates(() => "models");
  const [open, setOpen] = createSignal(false);
  return (
    <Show when={Object.keys(dupes.data ?? {}).length}>
      <Button variant="ghost" label="Duplicates" onClick={() => setOpen(true)}>
        <Icon of={Copy} />
      </Button>
      <Dialog open={open()} onClose={() => setOpen(false)} />
    </Show>
  );
}

/** Models that share a name, merged one group at a time into its first record. */
function Dialog(props: { open: boolean; onClose: () => void }) {
  const dupes = useDuplicates(() => "models");
  const merge = useMerge();
  const [merging, setMerging] = createSignal<LibraryEntry[]>();
  const groups = () => Object.entries(dupes.data ?? {});
  return (
    <Modal
      open={props.open}
      onOpenChange={() => props.onClose()}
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
          Merging keeps the first record, fills in any settings it lacks and deletes the others.
        </p>
        <For each={groups()} fallback={<Empty compact>No duplicates.</Empty>}>
          {([name, list]) => (
            <Group>
              <div class="flex min-h-row items-center gap-3 py-2">
                <div class="min-w-0 flex-1">
                  <p class="text-sm">{name}</p>
                  <p class="truncate text-xs text-muted">{list?.map((e) => e.id).join(", ")}</p>
                </div>
                <Button size="sm" variant="secondary" onClick={() => setMerging(list!)}>
                  Merge
                </Button>
              </div>
            </Group>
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
