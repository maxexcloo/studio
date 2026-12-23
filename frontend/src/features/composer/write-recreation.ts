// Recreate With AI: for an image Studio has no prompt for, the assistant describes it and writes a
// prompt for the image model. Studio writes it in the background; its `chat.recreation` event
// brings it, so this watches the answer rather than polling.
import { useNavigate } from "@solidjs/router";
import { QueryObserver } from "@tanstack/solid-query";

import type { ChatRecreation, StoreMedia } from "../../api/types.gen";
import { firstReady } from "../../data/models";
import { chatQueries, type Recreation } from "../../data/plugins/chat/queries";
import { queryClient } from "../../queries/client";
import { useMediaModels } from "../../queries/models";
import { hasPlugin, useMe, useWorkDefaults } from "../../queries/settings";
import { toast } from "../../ui/toast";
import { setBrowsing } from "../browse/open";
import { composer, stageRecreation } from "./draft";

const done = (data?: Recreation): data is ChatRecreation => !!data && !("status" in data);

/** The item's recreation for the model, once its answer or, while Studio writes it, its event. */
async function recreation(id: number, model: string) {
  const options = chatQueries.recreation(id, model);
  // A written recreation is kept; one that failed, or never came, is asked for again.
  const kept = queryClient.getQueryData<Recreation>(options.queryKey);
  if (!done(kept) || kept.error)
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
 * Writes an image's recreation for the model the composer's image draft would run, and opens the
 * composer on it, with the image as a reference when `image`. Stop stops waiting for it, and a
 * failure offers `instead` beside why.
 */
export function useRecreateWithAI() {
  const navigate = useNavigate();
  const me = useMe();
  const work = useWorkDefaults();
  const models = useMediaModels();
  // The model the composer would run: the draft's, else Studio's default, else the first ready.
  const model = () =>
    composer.image.model || work.data?.imageModel || firstReady(models.list("image"))?.id;
  return {
    /** Whether Studio writes recreations for this account: Chat on, the prompt assistant allowed and a model to write for. */
    available: () =>
      hasPlugin(me, "chat") && !!me.data?.access.features?.promptAssistant && !!model(),
    run: (m: StoreMedia, image: boolean, instead?: { label: string; onClick: () => void }) => {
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
      recreation(m.id, model()!).then(
        (written) => {
          if (cancelled) return;
          stageRecreation(m.id, written, image);
          toast.dismiss(toastId);
          // Browse opened over the composer's own page stays through a navigation to it.
          setBrowsing(undefined);
          navigate("/create");
        },
        (e: Error) => !cancelled && toast.error(e.message, { id: toastId, action: instead }),
      );
    },
  };
}
