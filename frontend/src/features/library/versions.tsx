import { For, Show } from "solid-js";

import type { LibraryEntry } from "../../api/types.gen";
import { dateTime } from "../../lib/format";
import { useRecordVersions } from "../../queries/library";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";
import { RecordRow } from "../../ui/group";

/** A record's versions, the earlier ones restorable into the editor. */
export function Versions(props: {
  kind: string;
  id: string;
  current: number;
  onRestore: (v: LibraryEntry) => void;
}) {
  const versions = useRecordVersions(
    () => props.kind,
    () => props.id,
  );
  return (
    <div class="divide-y divide-separator rounded-lg bg-(--card-surface) px-4">
      <For each={versions.data} fallback={<Empty compact>No versions.</Empty>}>
        {(v) => (
          <RecordRow
            name={`Version ${v.version}`}
            flags={[v.version === props.current && "Current"]}
            meta={[v.name, dateTime(v.savedAt), v.savedBy].filter(Boolean).join(" · ")}
            trailing={
              <Show when={v.version !== props.current}>
                <Button size="sm" variant="secondary" onClick={() => props.onRestore(v)}>
                  Restore
                </Button>
              </Show>
            }
          />
        )}
      </For>
    </div>
  );
}
