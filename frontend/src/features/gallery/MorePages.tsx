import { Button, Center, Loader, Stack, Text } from "@mantine/core";
import type { UseInfiniteQueryResult } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Loads the listing's next page as its edge nears `root`'s view (the window's without one), keeping
 * the pages loaded; `above` the content, for a listing that pages upwards. A page that fails stops
 * the loading and offers Retry until `results`, the listing's search and filters, changes. Nothing
 * loads while `paused`.
 */
export function MorePages({
  listing,
  results,
  above = false,
  root = null,
  paused = false,
}: {
  listing: UseInfiniteQueryResult;
  results: string;
  above?: boolean;
  root?: Element | null;
  paused?: boolean;
}) {
  const trigger = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const [failedFor, setFailedFor] = useState(results);
  if (failedFor !== results) {
    setFailedFor(results);
    setFailed(false);
  }
  const [near, setNear] = useState(false);
  const { isFetching, dataUpdatedAt } = listing;
  const pageMargin = root || above ? 800 : 1600;
  const {
    hasNextPage: hasPage,
    isFetchingNextPage: fetching,
    isFetchNextPageError: fetchError,
  } = listing;
  const { fetchNextPage } = listing;
  const more = useCallback(
    () =>
      void fetchNextPage({ cancelRefetch: false }).then((result) =>
        setFailed(result.isFetchNextPageError),
      ),
    [fetchNextPage],
  );
  useEffect(() => {
    const element = trigger.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      (entries) => setNear(entries[entries.length - 1].isIntersecting),
      // A scrolling listing asks two of its screens ahead, so a page arrives before it shows.
      {
        root,
        rootMargin: `${above ? pageMargin : Math.max(pageMargin, 2 * (root?.clientHeight ?? 0))}px`,
      },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      setNear(false);
    };
  }, [above, hasPage, pageMargin, root]);
  // Each loaded page checks again: a quick page's fetching and fetched states can reach one render.
  useEffect(() => {
    if (!near || !hasPage || isFetching || failed || fetchError || paused) return;
    // Prepending holds the current tile in place and moves the trigger away before the observer runs.
    if (
      above &&
      trigger.current &&
      trigger.current.getBoundingClientRect().bottom <
        (root?.getBoundingClientRect().top ?? 0) - pageMargin
    )
      return;
    more();
  }, [
    near,
    hasPage,
    isFetching,
    fetchError,
    failed,
    more,
    paused,
    dataUpdatedAt,
    pageMargin,
    above,
    root,
  ]);
  if (!hasPage) return null;
  return (
    <Center ref={trigger} mih={44}>
      {failed || fetchError ? (
        <Stack gap={4} align="center">
          <Text size="sm" c="dimmed">
            More results couldn't be loaded.
          </Text>
          <Button variant="default" radius="xl" disabled={fetching} onClick={more}>
            Retry
          </Button>
        </Stack>
      ) : (
        fetching && <Loader size="sm" color="gray" aria-label="Loading More" />
      )}
    </Center>
  );
}
