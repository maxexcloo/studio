import { Show } from "solid-js";

import { useSaveWorkDefaults } from "../../../queries/admin";
import { useStudioDefaults } from "../../../queries/settings";
import { Group } from "../../../ui/rows/group";
import { Placed } from "../config/placed";
import { ImageCountRow, VideoLengthRow } from "./default-rows";

/** Administration › Generation: how much everyone's new work makes until they choose their own, then how Studio runs, retries and pauses it. */
export default function Generation() {
  const work = useStudioDefaults();
  const save = useSaveWorkDefaults();
  const set = (patch: { imageCount?: number; videoSeconds?: number }) =>
    save.mutate({
      imageCount: work.data!.imageCount,
      videoSeconds: work.data!.videoSeconds,
      ...patch,
    });
  return (
    <Placed
      section="generation"
      groupOf={() => "Activity"}
      own={{
        "New Work": () => (
          <Show when={work.data}>
            {(w) => (
              <Group title="New Work">
                <ImageCountRow value={w()} onChange={set} />
                <VideoLengthRow value={w()} onChange={set} />
              </Group>
            )}
          </Show>
        ),
      }}
    />
  );
}
