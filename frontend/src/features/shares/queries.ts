import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../api/client";
import { shareKeys } from "../../data/plugin-cache/shares";
import { queryClient } from "../../queries/client/client";
import { clearLinks } from "./events";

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
/** Ends every public link the account has shared. */
export const useRevokeAllLinks = () =>
  useMutation(() => ({
    mutationFn: () => api.request("DELETE /api/plugins/shares/links"),
    onSuccess: () => clearLinks(queryClient),
  }));
