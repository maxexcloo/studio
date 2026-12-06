// Recreate with AI in an image's Recreate menu, for an image without a prompt.
import type { StoreMedia } from "studio-web/types";

import type { Action } from "../../ui/ActionBar";
import { icons } from "../../ui/icons";
import { useWriteRecreation } from "../generation/writeRecreation";
import type { ItemContext } from "./MediaActionsContext";

/** Recreate with AI's choices for an image without a prompt, or none. */
export function useRecreateWithAI(item: StoreMedia, context: ItemContext): Action[] {
  const { profile, write } = useWriteRecreation(context.stage);
  if (item.kind !== "image" || item.prompt.trim() || !profile) return [];
  const run = (image: boolean) =>
    write.mutate({ image, media: async () => item.id, model: profile.id });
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
