// What the data layer doesn't keep: how long each reply thought, and the reasoning kept above it.
import { createStore } from "solid-js";

import { onAccountReset } from "../../../lib/saved/account-reset";
import { onEvent } from "../../../queries/account/events";
import { queryClient } from "../../../queries/client/client";
import { chatKeys, type Drafts } from "./cache";

/** How long each running reply has thought, and the reasoning kept above each finished one. */
const [timing, setTiming] = createStore<
  Record<string, { turn: string; started: number; secs?: number }>
>({});
export const [thoughts, setThoughts] = createStore<Record<number, { secs: number; text: string }>>(
  {},
);
export const thoughtSecs = (id: string) => timing[id]?.secs;
onAccountReset(() => {
  for (const set of [setTiming, setThoughts] as const)
    set((all: Record<string, unknown>) => {
      for (const id of Object.keys(all)) delete all[id];
    });
});

// These run before the data layer's handlers, which clear the draft a saved reply replaces.
onEvent("chat.thinking", ({ conversationId, turn }) =>
  setTiming((t) => {
    if (t[conversationId]?.turn !== turn) t[conversationId] = { turn, started: Date.now() };
  }),
);
onEvent("chat.delta", ({ conversationId }) =>
  setTiming((t) => {
    const r = t[conversationId];
    if (r && r.secs === undefined)
      r.secs = Math.max(1, Math.round((Date.now() - r.started) / 1000));
  }),
);
onEvent("chat.draft.dropped", ({ conversationId }) =>
  setTiming((t) => {
    delete t[conversationId];
  }),
);
onEvent("chat.message", ({ conversationId, message }) => {
  const thinking = queryClient.getQueryData<Drafts>(chatKeys.drafts)?.[conversationId]?.thinking;
  setTiming((t) => {
    if (message.role === "assistant" && thinking) {
      const r = t[conversationId];
      const secs = r?.secs ?? (r ? Math.max(1, Math.round((Date.now() - r.started) / 1000)) : 1);
      setThoughts((all) => {
        all[message.id] = { secs, text: thinking };
      });
    }
    delete t[conversationId];
  });
});
onEvent("chat.turn", ({ conversationId, status }) => {
  if (status !== "running")
    setTiming((t) => {
      delete t[conversationId];
    });
});
