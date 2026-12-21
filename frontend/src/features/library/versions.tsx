import { For } from "solid-js";

import type { LibraryEntry } from "../../api/types.gen";
import { dateTime } from "../../lib/format";
import { useRecordVersions } from "../../queries/library";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";

/** A record's earlier versions, each restorable into the editor. */
export function Versions(props: {
  kind: string;
  id: string;
  onRestore: (v: LibraryEntry) => void;
}) {
  const versions = useRecordVersions(
    () => props.kind,
    () => props.id,
  );
  return (
    <div class="divide-y divide-separator rounded-lg bg-(--card-surface) px-4">
      <For each={versions.data} fallback={<Empty compact>No earlier versions.</Empty>}>
        {(v) => (
          <div class="flex min-h-row items-center gap-3 py-2">
            <div class="min-w-0 flex-1">
              <p class="text-sm">Version {v.version}</p>
              <p class="text-xs text-muted">
                {dateTime(v.savedAt)} · {v.savedBy}
              </p>
            </div>
            <Button size="sm" variant="secondary" onClick={() => props.onRestore(v)}>
              Restore
            </Button>
          </div>
        )}
      </For>
    </div>
  );
}
