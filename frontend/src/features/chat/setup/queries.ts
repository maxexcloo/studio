import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../../api/client";
import type { StoreChatPreset } from "../../../api/types.gen";
import { queryClient } from "../../../queries/client/client";
import { chatKeys, chatQueries } from "../conversation/cache";

/** The presets administrators offer to everyone, of those the account may use. */
export const useSharedPresets = () =>
  useQuery(() => ({ ...chatQueries.presets(), select: (list) => list ?? [] }));
/** Offers a preset to everyone, in place of the one saved under `saved` or its own name. */
export const useSaveSharedPreset = () =>
  useMutation(() => ({
    mutationFn: (v: { preset: StoreChatPreset; saved?: string }) =>
      api.request("PUT /api/plugins/chat/presets", { query: { name: v.saved }, body: v.preset }),
    onSuccess: (list) => queryClient.setQueryData(chatKeys.presets, list),
  }));
export const useDeleteSharedPreset = () =>
  useMutation(() => ({
    mutationFn: (name: string) =>
      api.request("DELETE /api/plugins/chat/presets", { query: { name } }),
    onSuccess: (list) => queryClient.setQueryData(chatKeys.presets, list),
  }));
