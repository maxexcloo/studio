// Recreate With AI: for an image Studio has no prompt for, the assistant describes it and writes a
// prompt for the image model. Studio writes it in the background; its `chat.recreation` event
// brings it, so this watches the answer rather than polling.
import { useNavigate } from "@solidjs/router";
import { QueryObserver } from "@tanstack/solid-query";

import type { ChatRecreation, StoreMedia } from "../../api/types.gen";
import { chatQueries, type Recreation } from "../../data/plugins/chat/queries";
import { queryClient } from "../../queries/client";
import { useWorkDefaults } from "../../queries/settings";
import { toast } from "../../ui/toast";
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
 * Writes an image's recreation for the composer's image model, else Studio's default, and opens the
 * composer on it, with the image as a reference when `image`. Cancel stops waiting for it.
 */
export function useRecreateWithAI() {
  const navigate = useNavigate();
  const work = useWorkDefaults();
  const model = () => composer.image.model || work.data?.imageModel;
  return {
    available: () => !!model(),
    run: (m: StoreMedia, image: boolean) => {
      let cancelled = false;
      const toastId = toast.loading("Writing a prompt…", {
        action: {
          label: "Cancel",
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
          navigate("/create");
        },
        (e: Error) => !cancelled && toast.error(e.message, { id: toastId }),
      );
    },
  };
}
