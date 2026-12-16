// Recreate with AI: for an image Studio has no prompt for, the assistant describes it and writes a
// prompt for the image model. Studio writes it in the background; its `chat.recreation` event
// brings it, so this watches the answer rather than polling.
import { useNavigate } from "@solidjs/router";
import { QueryObserver } from "@tanstack/solid-query";

import { api } from "../../api/client";
import type { ChatRecreation, StoreMedia } from "../../api/types.gen";
import { chatKeys, type Recreation } from "../../data/plugins/chat/queries";
import { queryClient } from "../../queries/client";
import { useWorkDefaults } from "../../queries/settings";
import { toast } from "../../ui/toast";
import { stageRecreation } from "./draft";

const done = (data?: Recreation): data is ChatRecreation => !!data && !("status" in data);

/** The item's recreation for the model, once its answer or, while Studio writes it, its event. */
async function recreation(id: number, model: string) {
  const queryKey = chatKeys.recreation(id, model);
  queryClient.removeQueries({ exact: true, queryKey });
  const observer = new QueryObserver<Recreation>(queryClient, {
    queryKey,
    queryFn: async () => {
      const answer = await api.request("GET /api/plugins/chat/recreate/{id}", {
        params: { id: String(id) },
        query: { model },
      });
      // The event can arrive before the answer that it is being written.
      const filled = queryClient.getQueryData<Recreation>(queryKey);
      return done(answer) || !done(filled) ? answer : filled;
    },
    retry: false,
  });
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

/** Writes an image's recreation for Studio's default image model and opens the composer on it, with the image as a reference when `image`. */
export function useRecreateWithAI() {
  const navigate = useNavigate();
  const work = useWorkDefaults();
  return {
    available: () => !!work.data?.imageModel,
    run: (m: StoreMedia, image: boolean) => {
      const toastId = toast.loading("Writing a prompt…");
      recreation(m.id, work.data!.imageModel!).then(
        (written) => {
          stageRecreation(m.id, written, image);
          toast.dismiss(toastId);
          navigate("/create");
        },
        (e: Error) => toast.error(e.message, { id: toastId }),
      );
    },
  };
}
