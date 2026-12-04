// Imagine's own state beside the shared job feed: chat turns, likes, queued upscales and a
// result to focus once the space shows.
import { useEffect, useEffectEvent, useSyncExternalStore } from "react";

import type { Job } from "@/media/jobs";

export type Message = {
  created: number;
  id: string;
  /** The model is still answering; its text is placed but not yet shown. */
  pending?: boolean;
  role: "model" | "user";
  text: string;
};

type Session = {
  /** A result key to open focused and selected, set by Iterate in Imagine. */
  focus?: string;
  liked: ReadonlySet<string>;
  messages: Message[];
  upscales: ReadonlySet<string>;
};

const listeners = new Set<() => void>();
let session: Session = { liked: new Set(), messages: [], upscales: new Set() };

function set(change: Partial<Session>) {
  session = { ...session, ...change };
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useSession = () => useSyncExternalStore(subscribe, () => session);

/** Adds chat turns, newest first, or replaces those already placed. */
export function post(...messages: Message[]) {
  const placed = new Set(session.messages.map((message) => message.id));
  const fresh = messages.filter((message) => !placed.has(message.id));
  const kept = session.messages.map(
    (message) => messages.find((change) => change.id === message.id) ?? message,
  );
  set({ messages: [...fresh, ...kept] });
}

export function toggleLike(key: string) {
  const liked = new Set(session.liked);
  if (!liked.delete(key)) liked.add(key);
  set({ liked });
}

export const queueUpscale = (key: string) => set({ upscales: new Set(session.upscales).add(key) });

export const requestFocus = (key: string) => set({ focus: key });

/** Hands a focus request to the space once, then clears it. */
export function useFocusRequest(onFocus: (key: string) => void) {
  const { focus } = useSession();
  const handle = useEffectEvent(onFocus);
  useEffect(() => {
    if (!focus) return;
    handle(focus);
    set({ focus: undefined });
  }, [focus]);
}

/** Jobs and chat turns in one timeline, newest first; a turn stays above work sent with it. */
export const timeline = (jobs: Job[], messages: Message[]) =>
  [...messages, ...jobs].toSorted((a, b) => b.created - a.created);
