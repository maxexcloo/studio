// What an item's dialogs ask: its new title and notes, and where in a picture a fault is.
import { useMutation } from "@tanstack/solid-query";
import { merge } from "solid-js";

import { api } from "../../../api/client";
import { renameMutation } from "../../../data/changes/mutations";
import { optimistic, queryClient } from "../../../queries/client/client";

/** Renames at once, keeping the pending state and failure its dialog shows. */
export function useRename() {
  const { onError, onMutate, ...options } = renameMutation(queryClient);
  const rename = useMutation(() => options);
  return merge(rename, {
    mutate: optimistic(rename, (vars: Parameters<typeof rename.mutate>[0]) => {
      const change = onMutate!(vars, undefined as never);
      return (error: Error) => onError!(error, vars, change as never, undefined as never);
    }),
    get error() {
      return rename.error as Error | null;
    },
  });
}

/** Where in a picture the fault a person names is, and what that part should show, from the same model. */
export const findFault = (mediaId: number, fault: string, signal: AbortSignal) =>
  api.request("POST /api/assistant/inspect", { body: { mediaId, fault }, signal });
