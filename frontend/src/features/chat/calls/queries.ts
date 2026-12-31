import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../../api/client";
import type { JSONValue } from "../../../api/types.gen";
import { queryClient, shared } from "../../../queries/client/client";
import { chatQueries } from "../conversation/cache";

/** The tools chat offers, by name, with their titles. */
export const useChatTools = shared(() =>
  useQuery(
    () => chatQueries.tools(),
    () => queryClient,
  ),
);
/**
 * Runs a call from the thread again as the person's own, with the arguments they changed; an
 * editor's failure shows in the editor.
 */
export const useRunCall = (inline = false) =>
  useMutation(() => ({
    meta: inline ? { inlineError: true } : undefined,
    mutationFn: (v: { id: string; callId: string; arguments?: JSONValue }) =>
      api.request("POST /api/plugins/chat/conversations/{id}/calls/{callId}/run", {
        params: { id: v.id, callId: v.callId },
        body: { arguments: v.arguments },
      }),
  }));
/** Lets a held outside call run: once, or every time with `always`; the reply carries on. */
export const useAllowCall = () =>
  useMutation(() => ({
    mutationFn: (v: { id: string; callId: string; always: boolean }) =>
      api.request("POST /api/plugins/chat/conversations/{id}/calls/{callId}/allow", {
        params: { id: v.id, callId: v.callId },
        body: { always: v.always },
      }),
  }));
