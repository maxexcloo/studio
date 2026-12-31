import { useMutation, useQuery } from "@tanstack/solid-query";
import { createMemo } from "solid-js";

import { api } from "../../../api/client";
import type { JSONValue } from "../../../api/types.gen";
import { loraStrength } from "../../../data/models/models";
import { queryClient, ready, shared } from "../../../queries/client/client";
import { useLibraryItems } from "../../../queries/library/library";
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

/** The strength a LoRA runs at when none is given. */
export const useLoraStrength = shared(() => {
  const entries = useLibraryItems(() => "loras");
  const strengths = createMemo(
    () =>
      new Map(
        (ready(entries) ?? []).map((e) => [
          e.id,
          loraStrength(e.data as Parameters<typeof loraStrength>[0]),
        ]),
      ),
  );
  return (name: string) => strengths().get(name) ?? loraStrength();
});
