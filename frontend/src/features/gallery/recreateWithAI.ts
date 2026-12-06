// Recreate with AI: for an image Studio has no prompt for (an upload or import), the assistant
// describes it and writes a prompt for the composer's image model, which opens prefilled for
// review, with the image as a reference where asked and the model takes one. Studio writes it in
// the background and keeps it; its `chat.recreation` event brings it.
import { type QueryClient, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "studio-web";
import { chatKeys, type Recreation } from "studio-web/chat";
import type { ChatRecreation, JSONValue, StoreMedia } from "studio-web/types";

import type { Action } from "../../ui/ActionBar";
import { icons } from "../../ui/icons";
import { defaultProfile, useWork } from "../generation/composer/profile";
import { runDraft } from "../generation/openComposer";
import type { ItemContext } from "./MediaActionsContext";

const done = (data?: Recreation): data is ChatRecreation => !!data && !("status" in data);

/** The item's recreation for the model, once its answer or, while Studio writes it, its event. */
async function recreation(client: QueryClient, id: number, model: string) {
  const key = chatKeys.recreation(id, model);
  client.removeQueries({ exact: true, queryKey: key });
  const answer = await api.request("GET /api/plugins/chat/recreate/{id}", {
    params: { id: String(id) },
    query: { model },
  });
  const written = done(answer)
    ? answer
    : await new Promise<ChatRecreation>((resolve) => {
        // The event can arrive before the answer that it is being written.
        const settle = () => {
          const data = client.getQueryData<Recreation>(key);
          if (!done(data)) return;
          stop();
          resolve(data);
        };
        const stop = client.getQueryCache().subscribe(settle);
        settle();
      });
  if (written.error) throw new Error(written.error);
  return written;
}

/** Recreate with AI's choices for an image without a prompt, or none. */
export function useRecreateWithAI(item: StoreMedia, context: ItemContext): Action[] {
  const client = useQueryClient();
  const work = useWork();
  const profile = defaultProfile(
    context.profiles.filter((each) => !each.cloud),
    "image",
    work,
  );
  const write = useMutation({
    mutationFn: async ({ image, model }: { image: boolean; model: string }) => ({
      image,
      written: await recreation(client, item.id, model),
    }),
    onSuccess: ({ image, written }) => {
      const request: Record<string, JSONValue> = {
        loras: (written.loras ?? []).map(({ name, strength }) => ({ name, strength })),
        referenceIds: image ? [item.id] : [],
      };
      if (written.negative) request.negative_prompt = written.negative;
      if (written.size) request.size = written.size;
      context.stage(
        runDraft("image", written.model, written.prompt ?? "", request, {
          action: "recreate",
          parentId: item.id,
        }),
      );
    },
  });
  if (!context.writing || item.kind !== "image" || item.prompt.trim() || !profile) return [];
  const run = (image: boolean) => write.mutate({ image, model: profile.id });
  return [
    {
      id: "recreate-ai",
      label: "Recreate with AI",
      icon: icons.assistant,
      loading: write.isPending,
      menu: [
        [
          { id: "recreate-ai-prompt", label: "Prompt Only", onClick: () => run(false) },
          {
            id: "recreate-ai-image",
            label: "Prompt & Image",
            disabled: !profile.references,
            onClick: () => run(true),
          },
        ],
      ],
    },
  ];
}
