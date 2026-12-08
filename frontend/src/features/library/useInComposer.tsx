import { Menu } from "@mantine/core";

import { iconSizes } from "../../theme";
import { icons } from "../../ui/icons";
import { type Draft, draftFor, setDraft } from "../generation/composer/draft";
import { newLora } from "../generation/composer/loraActions";
import type { Kind } from "../generation/composer/models";
import { useOpenComposer } from "../generation/openComposer";

/**
 * Library's Use in Composer: puts a model, LoRA or person into the composer's draft for its
 * output, keeping the rest of the draft, and opens the composer there.
 */
export function useInComposer() {
  const open = useOpenComposer();
  const stage = (kind: Kind, change: (draft: Draft) => Draft) => {
    setDraft(change(draftFor(kind)));
    open(kind);
  };
  const item = (onClick: () => void) => (
    <Menu.Item leftSection={<icons.prompt size={iconSizes.md} />} onClick={onClick}>
      Use in Composer
    </Menu.Item>
  );
  return {
    model: (kind: Kind, id: string) =>
      item(() => stage(kind, (draft) => ({ ...draft, model: id }))),
    /** A LoRA joins the image draft's stack at its default strength, else Radiance's usual 1. */
    lora: (name: string, strength?: number) =>
      item(() =>
        stage("image", (draft) =>
          draft.loras.some((lora) => lora.name === name)
            ? draft
            : {
                ...draft,
                loras: [
                  ...draft.loras,
                  { ...newLora(name, undefined), ...(strength && { strength }) },
                ],
              },
        ),
      ),
    person: (name: string) =>
      item(() =>
        stage("image", (draft) =>
          draft.prompt.toLowerCase().includes(`@${name.toLowerCase()}`)
            ? draft
            : { ...draft, prompt: [draft.prompt.trimEnd(), `@${name}`].filter(Boolean).join(" ") },
        ),
      ),
  };
}
