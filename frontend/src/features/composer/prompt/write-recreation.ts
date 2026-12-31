// Recreate With AI: for an image or video Studio has no prompt for, the assistant describes it
// (from sampled keyframes for a video) and writes a prompt for the chosen model. Studio writes it
// in the background; its `assistant.recreation` event brings it, so this watches the answer rather than
// polling.
import { QueryObserver } from "@tanstack/solid-query";
import { createEffect, createRoot, untrack } from "solid-js";

import type { AssistantRecreation, StoreMedia } from "../../../api/types.gen";
import { useOpenComposer } from "../../../app/viewer/over";
import { modelWait } from "../../../data/models/model-wait";
import { firstReady } from "../../../data/models/models";
import { assistantQueries, type Recreation } from "../../../data/prompts/assistant";
import { useMe } from "../../../queries/account/settings";
import { queryClient } from "../../../queries/client/client";
import { useMediaModels } from "../../../queries/models/models";
import { useModelClasses, useWorkDefaults } from "../../../queries/models/work";
import { notice, toast } from "../../../ui/notices/toast";
import { composer, referenceOf, stageRecreation } from "../draft/draft";

const done = (data?: Recreation): data is AssistantRecreation => !!data && !("status" in data);

/** The item's recreation for the model, once its answer or, while Studio writes it, its event, or never once `signal` ends the wait. */
export async function recreation(id: number, model: string, signal?: AbortSignal) {
  const options = assistantQueries.recreation(id, model);
  // A written recreation is kept; one that failed, or never came, is asked for again.
  const kept = queryClient.getQueryData<Recreation>(options.queryKey);
  if (done(kept) && !kept.error) return kept;
  queryClient.removeQueries({ exact: true, queryKey: options.queryKey });
  const observer = new QueryObserver(queryClient, { ...options, retry: false });
  const written = await new Promise<AssistantRecreation>((resolve, reject) => {
    const stop = observer.subscribe(({ data, error }) => {
      if (error) reject(error);
      else if (done(data)) resolve(data);
      else return;
      stop();
    });
    signal?.addEventListener("abort", stop);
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
  const models = useMediaModels(),
    classes = useModelClasses();
  // The model the composer would run: the draft's, else Studio's default, else the first ready.
  const model = (kind: "image" | "video" = "image") =>
    classes.resolve(kind, composer[kind].model) ||
    work.data[`${kind}Model`] ||
    firstReady(models.list(kind))?.id;
  return {
    /** Whether Studio writes recreations for this account and kind: the prompt assistant allowed and a model to write for. */
    available: (kind: "image" | "video" = "image") =>
      !!me.data?.access.features?.promptAssistant && !!model(kind),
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
      const waiting = new AbortController();
      /** Ends all it still waits for, so nothing comes over what the notice says next. */
      const end = () => {
        unfollow();
        waiting.abort();
      };
      const action = {
        label: "Stop",
        onClick: () => {
          cancelled = true;
          end();
          toast.dismiss(toastId);
        },
      };
      const toastId = toast.loading("Writing a prompt…", { action });
      // Meanwhile it says what the text model waits on, unless another notification took its place.
      const unfollow = createRoot((stop) => {
        createEffect(
          () => modelWait(),
          (wait) => {
            if (untrack(notice)?.id === toastId)
              toast.loading(wait || "Writing a prompt…", { id: toastId, action });
          },
        );
        return stop;
      });
      const frame = reference
        ? m.kind === "video"
          ? referenceOf(m, 0)
          : Promise.resolve(m.id)
        : Promise.resolve(undefined);
      void Promise.all([recreation(m.id, target, waiting.signal), frame])
        .finally(end)
        .then(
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
