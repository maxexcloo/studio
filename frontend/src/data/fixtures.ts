// Test fixtures shared by unit tests.
import type { QueryClient } from "@tanstack/query-core";
import { vi } from "vitest";

import type { StoreGallerySet, StoreJob, StoreMedia } from "../api/types.gen.ts";
import type { Pages } from "./cache/lists.ts";

export const media = (id: number, extra: Partial<StoreMedia> = {}): StoreMedia => ({
  caption: "",
  createdAt: id * 1000,
  duration: 0,
  height: 1,
  id,
  kind: "image",
  loraNames: {},
  mime: "image/png",
  model: "fixture",
  modelName: "fixture",
  notes: "",
  origin: "composer",
  prompt: "",
  review: "pending",
  settings: {},
  tags: [],
  title: "",
  verdict: "neutral",
  width: 1,
  ...extra,
});

export const gallerySet = (id: number, extra: Partial<StoreGallerySet> = {}): StoreGallerySet => ({
  hasVideo: false,
  id,
  latest: 0,
  members: 1,
  model: "fixture",
  name: `Set ${id}`,
  origin: "composer",
  ...extra,
});

export const job = (id: number, extra: Partial<StoreJob> = {}): StoreJob => ({
  createdAt: id,
  groupId: id,
  id,
  kind: "image",
  model: "fixture",
  origin: "composer",
  progress: 0,
  provider: "radiance",
  queuePosition: 0,
  results: null,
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

/** A fetch whose every call returns a stream the test writes to and ends. */
export function server() {
  const calls: {
    headers: Record<string, string>;
    signal: AbortSignal;
    url: string;
    write: (text: string) => void;
    end: () => void;
  }[] = [];
  const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) });
    const signal = init?.signal as AbortSignal;
    signal.addEventListener("abort", () =>
      controller.error(new DOMException("Aborted", "AbortError")),
    );
    calls.push({
      end: () => controller.close(),
      headers: init?.headers as Record<string, string>,
      signal,
      url: String(url),
      write: (text) => controller.enqueue(new TextEncoder().encode(text)),
    });
    return new Response(body, { status: 200 });
  });
  return { calls, fetch: fetch as unknown as typeof globalThis.fetch };
}

/** Queue counts with nothing waiting, overridden by `counts`. */
export const queueState = (counts: object) => ({
  done: null,
  failed: 0,
  held: false,
  heldGroups: [],
  paused: false,
  queued: 0,
  running: 0,
  ...counts,
});
