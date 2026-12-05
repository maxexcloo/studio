// Test fixtures shared by unit tests.
import type { QueryClient } from "@tanstack/react-query";

import type { StoreJob, StoreMedia } from "./api/types.gen.ts";
import type { Pages } from "./cache/lists.ts";

export const media = (id: number, extra: Partial<StoreMedia> = {}): StoreMedia => ({
  createdAt: id * 1000,
  duration: 0,
  favourite: false,
  height: 1,
  id,
  kind: "image",
  mime: "image/png",
  model: "fixture",
  notes: "",
  params: null,
  prompt: "",
  review: "pending",
  setId: "",
  source: "generation",
  title: "",
  verdict: "neutral",
  width: 1,
  ...extra,
});

export const job = (id: number, extra: Partial<StoreJob> = {}): StoreJob => ({
  createdAt: id,
  id,
  kind: "image",
  model: "fixture",
  progress: 0,
  queuePosition: 0,
  resultIds: null,
  retryable: false,
  status: "queued",
  updatedAt: id,
  ...extra,
});

export function pages<T>(items: T[][], last?: string): Pages<T> {
  return {
    pageParams: items.map((_, i) => (i === 0 ? undefined : String(i))),
    pages: items.map((page, i) => ({
      items: page,
      ...(i === items.length - 1 && last ? { nextCursor: last } : {}),
    })),
  };
}

export function ids(client: QueryClient, key: readonly unknown[]) {
  return client
    .getQueryData<Pages<{ id: number }>>(key)
    ?.pages.map((page) => page.items?.map((item) => item.id));
}
