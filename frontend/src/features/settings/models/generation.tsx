import { useMutation } from "@tanstack/solid-query";
import { Show } from "solid-js";

import { api } from "../../../api/client";
import type { HttpapiWorkFormInput } from "../../../api/types.gen";
import { useStudioDefaults } from "../../../queries/account/settings";
import { Group } from "../../../ui/rows/group";
import { Placed } from "../../config/placed";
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

/** Saves what new work starts with, for everyone. */
const useSaveWorkDefaults = () =>
  useMutation(() => ({
    mutationFn: (body: HttpapiWorkFormInput) => api.request("PUT /api/admin/work", { body }),
  }));
