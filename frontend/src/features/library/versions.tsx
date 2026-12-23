import { For, Show } from "solid-js";

import type { LibraryEntry } from "../../api/types.gen";
import { dateTime } from "../../lib/format";
import { useRecordVersions } from "../../queries/library";
import { Button } from "../../ui/button";
import { Group, RecordRow } from "../../ui/group";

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
    <Group empty={versions.data?.length ? undefined : "No Versions"}>
      <For each={versions.data}>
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
    </Group>
  );
}
