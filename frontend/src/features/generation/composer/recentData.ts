// Recent prompts: Studio records each run's prompt while the account keeps them (preferences'
// `promptHistory`), pinned (liked) first, then newest. Prompt events refresh the lists; each
// change applies at once and rolls back if Studio refuses it.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, composerKeys, composerQueries, keys, queries } from "studio-web";
import type { StorePreferences, StorePromptRecord } from "studio-web/types";

import { useSettled } from "./settled";

type Records = StorePromptRecord[] | null;

export function useRecentPrompts(search: string, enabled: boolean) {
  const settled = useSettled(search.trim(), 250);
  return useQuery({ ...composerQueries.prompts(settled), enabled });
}

/** Patches every cached list at once and returns how to put them back. */
function useListPatch() {
  const client = useQueryClient();
  return (change: (list: StorePromptRecord[]) => StorePromptRecord[]) => {
    const lists = client.getQueriesData<Records>({ queryKey: composerKeys.promptLists });
    for (const [key, list] of lists) if (list) client.setQueryData(key, change(list));
    return () => {
      for (const [key, list] of lists) client.setQueryData(key, list);
    };
  };
}

export function useRecentChanges() {
  const client = useQueryClient();
  const patch = useListPatch();
  const settle = () => void client.invalidateQueries({ queryKey: composerKeys.promptLists });
  const optimistic = {
    onError: (_e: unknown, _v: unknown, undo?: () => void) => undo?.(),
    onSettled: settle,
  };
  const pin = useMutation({
    mutationFn: ({ id, pinned }: { id: number; pinned: boolean }) =>
      api.request("PATCH /api/prompts/{id}", { body: { pinned }, params: { id: String(id) } }),
    onMutate: ({ id, pinned }) =>
      patch((list) => list.map((each) => (each.id === id ? { ...each, pinned } : each))),
    ...optimistic,
  });
  const forget = useMutation({
    mutationFn: (id: number) =>
      api.request("DELETE /api/prompts/{id}", { params: { id: String(id) } }),
    onMutate: (id) => patch((list) => list.filter((each) => each.id !== id)),
    ...optimistic,
  });
  // Clear forgets every prompt that isn't liked.
  const clear = useMutation({
    mutationFn: () => api.request("DELETE /api/prompts"),
    onMutate: () => patch((list) => list.filter((each) => each.pinned)),
    ...optimistic,
  });
  return { clear, forget, pin };
}

/** Whether Studio keeps the account's prompts; off drops the unliked ones from view at once. */
export function useKeepRecent() {
  const client = useQueryClient();
  const preferences = useQuery(queries.preferences());
  const patch = useListPatch();
  const change = useMutation({
    mutationFn: (promptHistory: boolean) =>
      api.request("PATCH /api/preferences", { body: { promptHistory } }),
    onMutate: (promptHistory) => {
      const previous = client.getQueryData<StorePreferences>(keys.preferences);
      client.setQueryData(keys.preferences, { ...previous, promptHistory });
      const undo = promptHistory ? () => {} : patch((list) => list.filter((each) => each.pinned));
      return () => {
        client.setQueryData(keys.preferences, previous);
        undo();
      };
    },
    onError: (_error, _value, undo) => undo?.(),
    onSuccess: (saved) => client.setQueryData(keys.preferences, saved),
  });
  // Studio keeps prompts unless the account turned it off.
  return {
    change,
    keep: preferences.data && preferences.data.promptHistory !== false,
    loaded: preferences.isSuccess,
  };
}
