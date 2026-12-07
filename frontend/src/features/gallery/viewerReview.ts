// Review Prompt: with it on, a change picked for an item in the viewer (a template, a suggestion or
// the person's words) comes back as a proposed prompt in the viewer's prompt field, where Run
// queues it; off, the change queues at once (POST /api/plugins/chat/edit). Unset, the Edit and
// Recreate menus run at once and the prompt field's own Ask for a Change reviews, as legacy did.
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import type { StoreMedia } from "studio-web/types";

import type { Action } from "../../ui/actions";
import { icons } from "../../ui/icons";
import { useRemembered } from "../auth/useRemembered";
import { askAssistant } from "../generation/composer/assistData";
import { useChatModel } from "../generation/composer/models";

export type ChangeMode = "edit" | "recreate";

/** A change to ask the assistant for: a change template, or the person's words. */
export type ChangeAsk = {
  mode: ChangeMode;
  /** The model that runs the change: an editing model for Edit, the item's own for Recreate. */
  model: string;
  /** What the proposal is called where the assistant summarises nothing. */
  label: string;
  change?: string;
  template?: string;
  count?: number;
};

/** A proposed prompt waiting in the field, with the text it replaced for Undo. */
export type Proposal = Omit<ChangeAsk, "change" | "template"> & { prompt: string; typed?: string };

/** The account's Review Prompt; `menu` is the default where it was never set. */
export function useReviewFirst(menu: boolean) {
  const [chosen, setChosen] = useRemembered<boolean | null>("viewer-review-first", null);
  const review = chosen ?? menu;
  const setting: Action = {
    id: "review-first",
    label: "Review Prompt",
    icon: icons.review,
    checked: review,
    keepOpen: true,
    onClick: () => setChosen(!review),
  };
  return { review, setting };
}

/**
 * Each item's proposal while the viewer is open, and `ask`, which fetches one. `onProposed` fills
 * the item's field and returns what was typed there, which the proposal keeps for Undo.
 */
export function useProposals(
  onProposed: (item: StoreMedia, proposal: Proposal) => string | undefined,
) {
  const writer = useChatModel();
  const [proposals, setProposals] = useState<Record<number, Proposal>>({});
  const asking = useMutation({
    mutationFn: async ({ item, ask }: { item: StoreMedia; ask: ChangeAsk }) => {
      const { change, template, ...rest } = ask;
      const draft = await askAssistant(writer!, {
        action: "ask-change",
        generationModel: ask.model,
        mode: ask.mode,
        prompt: item.prompt,
        ...(template ? { templateId: template } : { change }),
      });
      const prompt = draft.patch?.prompt;
      if (typeof prompt !== "string" || !prompt.trim() || prompt.trim() === item.prompt.trim())
        throw new Error(`That change doesn't alter what the ${item.kind} shows.`);
      return { ...rest, prompt };
    },
    onSuccess: (proposal, { item }) =>
      set(item.id, { ...proposal, typed: onProposed(item, proposal) }),
  });
  const set = (id: number, proposal: Proposal | undefined) =>
    setProposals(({ [id]: _, ...rest }) => (proposal ? { ...rest, [id]: proposal } : rest));
  return {
    proposals,
    set,
    ask: (item: StoreMedia, ask: ChangeAsk) => asking.mutate({ item, ask }),
    /** The item whose proposal is being asked for. */
    asking: asking.isPending ? asking.variables?.item.id : undefined,
  };
}
