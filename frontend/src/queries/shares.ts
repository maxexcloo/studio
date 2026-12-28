import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../api/client";
import { shareKeys } from "../data/plugins/shares/queries";
import { queryClient } from "./client";

/** Every public link the account has shared that still opens something, newest first. */
export const useSharedLinks = () =>
  useQuery(() => ({
    queryKey: shareKeys.links,
    queryFn: () => api.request("GET /api/plugins/shares/links"),
    select: (links) => links ?? [],
  }));
export const useRevokeLink = () =>
  useMutation(() => ({
    mutationFn: (link: string) =>
      api.request("DELETE /api/plugins/shares/links/{link}", { params: { link } }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: shareKeys.links }),
  }));
