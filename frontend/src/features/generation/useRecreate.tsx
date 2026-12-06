import { Text } from "@mantine/core";
import { useState } from "react";

import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { type Draft, draftFor, setDraft } from "./composer/draft";
import type { Kind } from "./composer/models";
import { useOpenComposer } from "./openComposer";

export type Recipe = { prompt: string; negative: string };

/** The draft for `kind` with a recipe's prompt and negative prompt, on the model chosen there. */
function recipeDraft(kind: Kind, { prompt, negative }: Recipe): Draft {
  const draft = draftFor(kind);
  const { negative_prompt: _, ...settings } = draft.settings;
  return {
    ...draft,
    parentId: undefined,
    action: undefined,
    prompt,
    settings: negative ? { ...settings, negative_prompt: negative } : settings,
  };
}

/**
 * Loads a prompt someone else made into the composer for its kind and opens it there, asking
 * first where that replaces a prompt the draft already holds. Render `confirm` beside the action.
 */
export function useRecreate() {
  const openComposer = useOpenComposer();
  const [pending, setPending] = useState<{ kind: Kind; recipe: Recipe }>();
  const apply = (kind: Kind, recipe: Recipe) => {
    setDraft(recipeDraft(kind, recipe));
    openComposer(kind);
  };
  const recreate = (kind: Kind, recipe: Recipe) => {
    const prompt = draftFor(kind).prompt.trim();
    if (prompt && prompt !== recipe.prompt) setPending({ kind, recipe });
    else apply(kind, recipe);
  };
  const confirm = (
    <ConfirmDialog
      opened={Boolean(pending)}
      title="Replace Prompt"
      action="Replace"
      pending={false}
      onConfirm={() => {
        if (pending) apply(pending.kind, pending.recipe);
        setPending(undefined);
      }}
      onClose={() => setPending(undefined)}
    >
      <Text size="sm">The composer's prompt is replaced with this one.</Text>
    </ConfirmDialog>
  );
  return { recreate, confirm };
}
