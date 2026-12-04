import { notifications } from "@mantine/notifications";
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";

import type { MediaItem } from "../../../../shared/media";
import type { Change, ChangeAction, ChangeRequest } from "../../../../shared/suggestions";
import { modelsQuery } from "../generation/GenerationProvider";
import { assistantQuery } from "../generation/PromptAssistant";
import { askChange } from "../taste/suggestions";
import { automaticEditProfile } from "./editProfile";
import { useItemMutation } from "./useItemMutation";
import { useItemState } from "./useItemState";
import { type Iteration, useAnimateModifiers } from "./useMediaAction";

export const canSuggestChangeForItem = (item: MediaItem) =>
  item.status === "done" && Boolean(item.url);

/** Resolve the editor before writing, so the eventual edit runs with the same profile. */
export async function askItemChange(
  client: QueryClient,
  item: MediaItem,
  request: ChangeRequest,
  actions: ChangeAction[],
  prompt?: string,
  selectedEdit?: string,
) {
  const models = actions.includes("edit") ? await client.ensureQueryData(modelsQuery) : undefined;
  const profileId =
    models &&
    (selectedEdit || automaticEditProfile(models.profiles, item, models.defaults?.editModel)?.id);
  const availableActions = profileId ? actions : actions.filter((action) => action !== "edit");
  if (!availableActions.length) throw new Error("No image model is ready for edits.");
  const answer = await askChange(item, request, availableActions, prompt, profileId);
  return { answer, profileId };
}

export interface ItemChange<T> {
  proposal: Change;
  typed: T;
  profileId?: string;
  freshSeed: boolean;
  count?: number;
}

export type QueueIteration = (
  iteration: Iteration,
  onQueued?: () => void,
  onRejected?: () => void,
) => void;

/** Writes a change to a finished result and queues the instructed action now or after review. */
export function useItemChange<T extends string>(
  item: MediaItem,
  {
    iterate,
    review,
    show,
    restore,
    saved,
  }: {
    iterate: QueueIteration;
    review: boolean;
    show: (proposal: Change) => void;
    restore: (typed: T) => void;
    saved?: Map<string, ItemChange<T>>;
  },
) {
  const video = item.type === "video";
  const client = useQueryClient();
  const assistant = useQuery(assistantQuery);
  const { ticked: modifiers } = useAnimateModifiers();
  const [change, setChange] = useItemState(item.id, () => saved?.get(item.id));
  // The item's latest change, which a run that settles later checks it still shows.
  const current = useRef({ itemId: item.id, change });
  if (current.current.itemId !== item.id) current.current = { itemId: item.id, change };
  function save(next?: ItemChange<T>) {
    if (current.current.itemId === item.id) current.current = { itemId: item.id, change: next };
    if (next) saved?.set(item.id, next);
    else saved?.delete(item.id);
    setChange(next);
  }
  const ask = useItemMutation(item.id, "ask-change", {
    mutationFn: async ({
      request,
      typed,
      action,
      profileId,
    }: {
      request: ChangeRequest;
      typed: T;
      action?: ChangeAction | ChangeAction[];
      profileId?: string;
      preview: boolean;
      freshSeed: boolean;
      count?: number;
    }) => {
      const actions: ChangeAction[] = action
        ? Array.isArray(action)
          ? action
          : [action]
        : video
          ? ["animate"]
          : ["edit", "recreate", "animate"];
      return askItemChange(client, item, request, actions, typed, profileId);
    },
    onSuccess: ({ answer, profileId }, { preview, freshSeed, typed, count }) => {
      if (answer.reason) notifications.show({ message: answer.reason });
      else if (!preview) {
        const proposal = answer.suggestions[0];
        const next = { proposal, typed, profileId, freshSeed, count };
        run(
          proposal.prompt,
          next,
          undefined,
          saved &&
            (() => {
              if (current.current.itemId !== item.id || current.current.change) return;
              save(next);
              show(proposal);
            }),
        );
      }
    },
  });
  function run(
    prompt: string,
    { proposal, profileId, freshSeed, count, typed }: ItemChange<T>,
    onQueued?: () => void,
    onRejected?: () => void,
  ) {
    const action = proposal.action;
    // An image's animation, as proposed, has Animate's writer word the request for the video
    // model; a prompt the person edited runs as they wrote it.
    if (action === "animate" && !video && prompt.trim() === proposal.prompt.trim())
      iterate(
        {
          kind: "animate",
          theme: "custom",
          instruction: proposal.request,
          modifiers,
          source: typed,
        },
        onQueued,
        onRejected,
      );
    else
      iterate(
        {
          kind: "prompt",
          prompt: prompt.trim(),
          operation:
            action === "edit" ? "refine" : action === "animate" && !video ? "animate" : "image",
          sameSeed: action === "recreate" && !freshSeed,
          count: action === "recreate" ? count : undefined,
          ...(action === "edit" && { profileId }),
        },
        onQueued,
        onRejected,
      );
  }
  return {
    available: Boolean(assistant.data?.available) && canSuggestChangeForItem(item),
    pending: ask.isPending,
    proposal: change?.proposal,
    typed: change?.typed,
    freshSeed: change?.freshSeed,
    send(
      request: ChangeRequest,
      text: T,
      action?: ChangeAction | ChangeAction[],
      editProfileId?: string,
      {
        freshSeed = false,
        preview = review,
        count,
      }: { freshSeed?: boolean; preview?: boolean; count?: number } = {},
    ) {
      const typed = change?.typed ?? text;
      const profileId = (Array.isArray(action) ? action.includes("edit") : action === "edit")
        ? editProfileId
        : undefined;
      ask.mutate(
        { request, typed, action, profileId, preview, freshSeed, count },
        {
          onSuccess: ({ answer, profileId }) => {
            if (!preview || answer.reason) return;
            const [proposal] = answer.suggestions;
            save({ proposal, typed, profileId, freshSeed, count });
            show(proposal);
          },
        },
      );
    },
    undo() {
      if (change) restore(change.typed);
      save();
    },
    run(prompt: string, onQueued?: () => void) {
      if (!change) return;
      run(prompt, change, () => {
        if ((saved ? saved.get(item.id) : current.current.change) !== change) return;
        save();
        onQueued?.();
      });
    },
  };
}
