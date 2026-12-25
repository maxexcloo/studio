// The lists Dream draws new image ideas from; `dream.ideas` events bring each change.
import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../api/client";
import { dreamKeys, type IdeaLists, withList } from "../data/plugins/dream/queries";
import { dreamViews } from "../data/plugins/dream/views";
import { optimistic, queryClient } from "./client";

const key = dreamKeys.ideas;

export const useIdeaLists = () =>
  useQuery(() => ({ ...dreamViews.ideas(), select: (r) => r.lists ?? [] }));

/** Saves a list's entries; the page shows them at once, then as Studio tidied them. */
export const useSaveIdeaList = () => {
  const save = useMutation(() => ({
    mutationFn: ({ id, entries }: { id: string; entries: string[] }) =>
      api.request("PUT /api/plugins/dream/idea-lists/{list}", {
        params: { list: id },
        body: { entries },
      }),
    onSuccess: (list) => queryClient.setQueryData<IdeaLists>(key, withList(list)),
  }));
  return {
    mutate: optimistic(save, ({ id, entries }) => {
      const previous = queryClient.getQueryData<IdeaLists>(key);
      const list = previous?.lists?.find((l) => l.id === id);
      if (!list) return;
      queryClient.setQueryData<IdeaLists>(key, withList({ ...list, entries }));
      return () => queryClient.setQueryData(key, previous);
    }),
  };
};

/** Puts a list's shipped entries back. */
export const useResetIdeaList = () =>
  useMutation(() => ({
    mutationFn: (id: string) =>
      api.request("DELETE /api/plugins/dream/idea-lists/{list}", { params: { list: id } }),
    onSuccess: (list) => queryClient.setQueryData<IdeaLists>(key, withList(list)),
  }));
