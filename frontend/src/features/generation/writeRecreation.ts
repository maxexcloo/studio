// Recreate with AI: for an image Studio has no prompt for (an upload, or a Civitai or Reddit image
// imported for it), the assistant describes it and writes a prompt for the composer's image model,
// which opens prefilled for review. Studio writes it in the background and keeps it; its
// `chat.recreation` event brings it.
import {
  type QueryClient,
  QueryObserver,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { api } from "studio-web";
import { chatKeys, type Recreation } from "studio-web/chat";
import type { ChatRecreation, JSONValue } from "studio-web/types";

import { useAccess } from "./composer/access";
import type { Draft } from "./composer/draft";
import { useChatModel, useProfiles } from "./composer/models";
import { defaultProfile, useWork } from "./composer/profile";
import { runDraft } from "./openComposer";

const done = (data?: Recreation): data is ChatRecreation => !!data && !("status" in data);

/**
 * The item's recreation for the model, once its answer or, while Studio writes it, its event.
 * Watching the query keeps it active, so a stream reset asks again rather than waiting forever.
 */
async function recreation(client: QueryClient, id: number, model: string) {
  const queryKey = chatKeys.recreation(id, model);
  client.removeQueries({ exact: true, queryKey });
  const observer = new QueryObserver<Recreation>(client, {
    queryKey,
    queryFn: async () => {
      const answer = await api.request("GET /api/plugins/chat/recreate/{id}", {
        params: { id: String(id) },
        query: { model },
      });
      // The event can arrive before the answer that it is being written.
      const filled = client.getQueryData<Recreation>(queryKey);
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

type Ask = {
  /** The image's media ID, importing it first where it isn't in the gallery yet. */
  media: () => Promise<number>;
  /** Also attach the image as a reference. */
  image: boolean;
  model: string;
};

/**
 * Writes a recreation and stages it in the composer. `model` is the image model it writes for,
 * the composer's default, or none while the assistant can't write.
 */
export function useWriteRecreation(stage: (draft: Draft) => void) {
  const client = useQueryClient();
  const access = useAccess();
  const writer = useChatModel();
  const { profiles } = useProfiles();
  const work = useWork();
  const profile = defaultProfile(
    profiles.filter((each) => !each.cloud),
    "image",
    work,
  );
  const write = useMutation({
    mutationFn: async ({ image, media, model }: Ask) => {
      const id = await media();
      return { id, image, written: await recreation(client, id, model) };
    },
    onSuccess: ({ id, image, written }) => {
      const request: Record<string, JSONValue> = {
        loras: (written.loras ?? []).map(({ name, strength }) => ({ name, strength })),
        referenceIds: image ? [id] : [],
      };
      if (written.negative) request.negative_prompt = written.negative;
      if (written.size) request.size = written.size;
      stage(
        runDraft("image", written.model, written.prompt ?? "", request, {
          action: "recreate",
          parentId: id,
        }),
      );
    },
  });
  return { profile: access.assistant && writer ? profile : undefined, write };
}
