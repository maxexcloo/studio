// Iterations on finished media through Studio's recreate route: the same settings with a new seed,
// an edit that keeps the image as its reference, or a clip animated from it.
import { useMutation } from "@tanstack/react-query";
import { router } from "expo-router";
import { api } from "studio-web";
import type { StudioRequest } from "studio-web/types";

import { useProfiles } from "@/data/compose";
import type { MediaItem } from "@/data/media";
import { notify, tap } from "@/ui/feedback";
import type { Action } from "@/ui/types";

type Recreate = StudioRequest<"POST /api/media/recreate">;

export function useIterate(onQueued?: () => void) {
  const { profiles } = useProfiles();
  const recreate = useMutation({
    mutationFn: (body: Recreate) => api.request("POST /api/media/recreate", { body }),
    onError: (error) => notify(error.message, "warning"),
    // The queued jobs arrive in Create's feed through their events.
    onSuccess: () => {
      onQueued?.();
      router.navigate("/create");
    },
  });
  const run = (body: Omit<Recreate, "ids">, item: MediaItem) => {
    tap();
    recreate.mutate({ ...body, ids: [item.id] });
  };
  const animator = profiles.find((profile) => profile.kind === "video" && profile.references > 0);
  const editor = (item: MediaItem) =>
    profiles.find((profile) => profile.id === item.model && profile.edit) ??
    profiles.find((profile) => profile.edit);

  /** The Iterate menu: Vary, Edit with the prompt as written, and Animate. */
  const actions = (item: MediaItem, prompt: string): Action[] => {
    const edit = item.kind === "image" ? editor(item) : undefined;
    return [
      { icon: "vary", key: "vary", onPress: () => run({}, item), title: "More Like This" },
      ...(edit
        ? [
            {
              icon: "iterate" as const,
              key: "edit",
              onPress: () => run({ kind: "image", model: edit.id, prompt, reference: true }, item),
              title: "Edit with Prompt",
            },
          ]
        : []),
      ...(animator && item.kind === "image"
        ? [
            {
              icon: "video" as const,
              key: "animate",
              onPress: () => run({ kind: "video", model: animator.id, reference: true }, item),
              title: "Animate",
            },
          ]
        : []),
    ];
  };

  /** Runs the item's settings again with this prompt. */
  const rerun = (item: MediaItem, prompt: string) => run({ prompt }, item);
  return { actions, busy: recreate.isPending, rerun };
}
