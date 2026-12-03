import { type QueryKey, hashKey, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import type { MediaItem } from "../../types";
import { assistantQuery } from "../generation/PromptAssistant";
import { nextStepsQuery, preparedResultMenusQuery, resultMenuKeys } from "../taste/suggestions";
import { canSuggestChangeForItem } from "./useItemChange";

export const reviewSuggestionCount = 5;

type Prefetch = { key: QueryKey; request: Promise<void> };
const savedKey = (key: QueryKey) => [...key, "saved"];

export function usePrefetchResultSuggestions(current?: MediaItem, reviewItems?: MediaItem[]) {
  const client = useQueryClient();
  const available = useQuery({ ...assistantQuery, enabled: !!current }).data?.available;
  const pending = useRef<Prefetch | undefined>(undefined);

  useEffect(() => {
    const prepared = current?.type === "image" ? preparedResultMenusQuery(current) : null;
    const queries =
      available && current && canSuggestChangeForItem(current)
        ? [
            ...(reviewItems || current.type === "video" ? [nextStepsQuery(current)] : []),
            ...(reviewItems
              ?.filter((item) => item.id !== current.id && canSuggestChangeForItem(item))
              .slice(0, reviewSuggestionCount)
              .map((item) => nextStepsQuery(item)) ?? []),
            ...(prepared ? [prepared] : []),
          ]
        : [];
    const previous = pending.current;
    if (previous) {
      const key = hashKey(previous.key);
      if (!queries.some((query) => hashKey(savedKey(query.queryKey)) === key)) {
        void client.cancelQueries({
          queryKey: previous.key,
          exact: true,
        });
      }
    }
    if (!queries.length) return;
    let cancelled = false;
    let handle: ReturnType<typeof setTimeout> | number | undefined;
    const idle = window.requestIdleCallback ?? setTimeout;
    const cancelIdle = window.cancelIdleCallback ?? clearTimeout;
    async function prefetch() {
      for (const [index, query] of queries.entries()) {
        // The current result loads at once, so its menu is warm on entry; the rest wait for idle time.
        if (index === 1)
          await new Promise<void>((resolve) => {
            handle = idle(() => resolve());
          });
        // Reorder the remaining work after navigation, with only one background write at a time.
        await pending.current?.request;
        if (cancelled) return;
        const keys = query === prepared && current ? resultMenuKeys(current) : null;
        const missing = (key: QueryKey) => {
          const state = client.getQueryState(key);
          return !state?.data && state?.fetchStatus !== "fetching";
        };
        if (!(keys ? Object.values(keys).some(missing) : missing(query.queryKey))) continue;
        const preload = [...query.queryKey, "saved"];
        const entry = {
          key: preload,
          request: client.fetchQuery({ ...query, queryKey: preload }).then(
            (answer) => {
              if (keys && answer.resultMenus) {
                for (const menu of ["viewer", "edit", "recreate", "animate"] as const) {
                  const suggestions = answer.resultMenus[menu];
                  if (suggestions.length && missing(keys[menu]))
                    client.setQueryData(keys[menu], { suggestions });
                }
              } else if (!keys && answer.suggestions.length && missing(query.queryKey)) {
                client.setQueryData(query.queryKey, answer);
              }
            },
            () => undefined,
          ),
        };
        pending.current = entry;
        void entry.request.then(() => {
          if (pending.current === entry) pending.current = undefined;
        });
      }
    }
    void prefetch();
    return () => {
      cancelled = true;
      if (handle !== undefined) cancelIdle(handle as number);
    };
  }, [available, client, current, reviewItems]);
}
