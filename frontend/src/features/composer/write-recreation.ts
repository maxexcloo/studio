// Recreate With AI: for an image or video Studio has no prompt for, the assistant describes it
// (from sampled keyframes for a video) and writes a prompt for the chosen model. Studio writes it
// in the background; its `chat.recreation` event brings it, so this watches the answer rather than
// polling.
import { QueryObserver } from "@tanstack/solid-query";

import type { ChatRecreation, StoreMedia } from "../../api/types.gen";
import { firstReady } from "../../data/models";
import { chatQueries, type Recreation } from "../../data/plugins/chat/queries";
import { queryClient } from "../../queries/client";
import { useMediaModels } from "../../queries/models";
import { hasPlugin, useMe, useWorkDefaults } from "../../queries/settings";
import { toast } from "../../ui/toast";
import { composer, referenceOf, stageRecreation } from "./draft";
import { useOpenComposer } from "./over";

const done = (data?: Recreation): data is ChatRecreation => !!data && !("status" in data);

/** The item's recreation for the model, once its answer or, while Studio writes it, its event. */
export async function recreation(id: number, model: string) {
  const options = chatQueries.recreation(id, model);
  // A written recreation is kept; one that failed, or never came, is asked for again.
  const kept = queryClient.getQueryData<Recreation>(options.queryKey);
  if (done(kept) && !kept.error) return kept;
  queryClient.removeQueries({ exact: true, queryKey: options.queryKey });
  const observer = new QueryObserver(queryClient, { ...options, retry: false });
  const written = await new Promise<ChatRecreation>((resolve, reject) => {
    const stop = observer.subscribe(({ data, error }) => {
      if (error) reject(error);
      else if (done(data)) resolve(data);
      else return;
      stop();
    });
  });
  if (written.error) throw new Error(written.error);
  return written;
}

/**
 * Writes an image's or video's recreation for the model the composer's draft would run, and opens
 * the composer on it, with the item (or a video's opening frame) as a reference when `reference`.
 * Stop stops waiting for it, and a failure offers `instead` beside why.
 */
export function useRecreateWithAI() {
  const openComposer = useOpenComposer();
  const me = useMe();
  const work = useWorkDefaults();
  const models = useMediaModels();
  // The model the composer would run: the draft's, else Studio's default, else the first ready.
  const model = (kind: "image" | "video" = "image") =>
    kind === "video"
      ? composer.video.model || work.data?.videoModel || firstReady(models.list("video"))?.id
      : composer.image.model || work.data?.imageModel || firstReady(models.list("image"))?.id;
  return {
    /** Whether Studio writes recreations for this account and kind: Chat on, the prompt assistant allowed and a model to write for. */
    available: (kind: "image" | "video" = "image") =>
      hasPlugin(me, "chat") && !!me.data?.access.features?.promptAssistant && !!model(kind),
    run: (
      m: StoreMedia,
      reference: boolean,
      instead?: { label: string; onClick: () => void },
      targetKind?: "image" | "video",
    ) => {
      const kind: "image" | "video" = targetKind ?? (m.kind === "video" ? "video" : "image");
      const target = model(kind);
      if (!target) return;
      let cancelled = false;
      const toastId = toast.loading("Writing a prompt…", {
        action: {
          label: "Stop",
          onClick: () => {
            cancelled = true;
            toast.dismiss(toastId);
          },
        },
      });
      const frame = reference
        ? m.kind === "video"
          ? referenceOf(m, 0)
          : Promise.resolve(m.id)
        : Promise.resolve(undefined);
      Promise.all([recreation(m.id, target), frame]).then(
        ([written, refId]) => {
          if (cancelled) return;
          stageRecreation(m, written, refId, kind);
          toast.dismiss(toastId);
          openComposer();
        },
        (e: Error) => !cancelled && toast.error(e.message, { id: toastId, action: instead }),
      );
    },
  };
}
