import { type QueryKey, hashKey, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import type { MediaItem } from "../../types";
import { assistantQuery } from "../generation/PromptAssistant";
import { motionIdeasQuery, nextStepsQuery } from "../taste/suggestions";
import { canSuggestChangeForItem } from "./useItemChange";

export const reviewSuggestionCount = 5;

type Prefetch = { key: QueryKey; request: Promise<void>; owned: boolean };

const specificQueries = (item: MediaItem) =>
  item.type === "image"
    ? [
        nextStepsQuery(item, undefined, "recreate"),
        nextStepsQuery(item, undefined, "edit"),
        motionIdeasQuery(item),
      ]
    : [];

export function usePrefetchResultSuggestions(current?: MediaItem, reviewItems?: MediaItem[]) {
  const client = useQueryClient();
  const available = useQuery({ ...assistantQuery, enabled: !!current }).data?.available;
  const attempted = useRef(new Set<string>());
  const pending = useRef<Prefetch | undefined>(undefined);

  useEffect(() => {
    const queries =
      available && current && canSuggestChangeForItem(current)
        ? [
            ...(reviewItems || current.type === "video" ? [nextStepsQuery(current)] : []),
            ...(reviewItems
              ?.filter((item) => item.id !== current.id && canSuggestChangeForItem(item))
              .slice(0, reviewSuggestionCount)
              .map((item) => nextStepsQuery(item)) ?? []),
            ...specificQueries(current),
          ]
        : [];
    const previous = pending.current;
    if (previous?.owned) {
      const key = hashKey(previous.key);
      if (!queries.some((query) => hashKey(query.queryKey) === key)) {
        void client.cancelQueries({
          queryKey: previous.key,
          exact: true,
          predicate: (query) => {
            // An opened menu can be using the same request as the prefetch.
            if (query.isActive() || query.state.fetchStatus === "idle") return false;
            attempted.current.delete(key);
            return true;
          },
        });
      }
    }
    if (!queries.length) return;
    let cancelled = false;
    async function prefetch() {
      for (const query of queries) {
        // Reorder the remaining work after navigation, with only one background write at a time.
        await pending.current?.request;
        if (cancelled) return;
        const key = hashKey(query.queryKey);
        const state = client.getQueryState(query.queryKey);
        if (attempted.current.has(key) && (state?.dataUpdatedAt || state?.errorUpdatedAt)) continue;
        attempted.current.add(key);
        const entry = {
          key: query.queryKey,
          request: client.prefetchQuery(query),
          owned: !state || state.fetchStatus === "idle",
        };
        pending.current = entry;
        void entry.request.then(() => {
          if (pending.current === entry) pending.current = undefined;
        });
      }
    }
    const idle = window.requestIdleCallback ?? setTimeout;
    const cancelIdle = window.cancelIdleCallback ?? clearTimeout;
    const handle = idle(() => void prefetch());
    return () => {
      cancelled = true;
      cancelIdle(handle);
    };
  }, [available, client, current, reviewItems]);
}
