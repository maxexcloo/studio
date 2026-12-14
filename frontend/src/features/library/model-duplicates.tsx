import { For } from "solid-js";

import { useDuplicates, useMerge } from "../../queries/library";
import { Button } from "../../ui/button";
import { Group } from "../../ui/group";
import { Modal } from "../../ui/modal";

export function Duplicates(props: { onClose: () => void }) {
  const dupes = useDuplicates(() => "models");
  const merge = useMerge();
  const groups = () => Object.entries(dupes.data ?? {});
  return (
    <Modal open onOpenChange={() => props.onClose()} title="Duplicates" size="lg">
      <div class="space-y-3 px-6 pb-5">
        <For each={groups()} fallback={<p class="text-sm text-muted">No duplicates.</p>}>
          {([name, list]) => (
            <Group>
              <div class="flex min-h-row items-center gap-3 py-2">
                <div class="min-w-0 flex-1">
                  <p class="text-sm">{name}</p>
                  <p class="truncate text-xs text-muted">{list?.map((e) => e.id).join(", ")}</p>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    merge.mutate({
                      kind: "models",
                      target: { id: list![0].id, version: list![0].version },
                      sources: list!.slice(1).map((e) => ({ id: e.id, version: e.version })),
                    })
                  }
                >
                  Merge
                </Button>
              </div>
            </Group>
          )}
        </For>
      </div>
    </Modal>
  );
}
