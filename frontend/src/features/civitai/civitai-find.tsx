import { createEffect, createSignal, onCleanup, Show, untrack } from "solid-js";

import type { CivitaiItem } from "../../api/types.gen";
import { whole } from "../../lib/values/format";
import { ready } from "../../queries/client/client";
import { Button } from "../../ui/buttons/button";
import { Empty, LoadingState } from "../../ui/marks/empty";
import type { Pages } from "../../ui/pages/load-more";
import { Pending } from "../browse/frame";
import { isMedia, SCREENFUL, view } from "./civitai-options";
import { useCivitaiPlaces } from "./queries";

/** Whether an image or video's prompt, creator, base model or tags hold every word of a search. */
export function matches(item: CivitaiItem, q: string) {
  if (!q) return true;
  const text = [
    item.generation?.prompt,
    item.username,
    item.baseModel,
    ...(item.tags ?? []).map((t) => t.name),
  ]
    .join(" ")
    .toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

/** Whether an image or video has a tag by name, where one is asked for. */
export const tagged = (item: CivitaiItem, tag: string | undefined) =>
  !tag || !!item.tags?.some((t) => t.name.toLowerCase() === tag.toLowerCase());

/** How many are read for a search before it asks, and the most it reads in all. */
const STEP = 2000;
const MOST = 10_000;

/**
 * Reading on for what narrows a listing here, as Civitai can't search prompts: while a stretch
 * finds less than a screenful it reads 2,000 by itself, then Search More reads 2,000 more, up to
 * 10,000 in all. Such pages are asked for a moment apart, within Civitai's rate limit.
 */
export function useScan(on: {
  place: () => string;
  read: () => number;
  found: () => number;
  source: () => Pages;
}) {
  const [since, setSince] = createSignal({ place: "", read: 0, found: 0 });
  const [pacing, setPacing] = createSignal(false, { ownedWrite: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancelTimer = () => {
    clearTimeout(timer);
    timer = undefined;
    setPacing(false);
  };
  createEffect(() => on.place(), cancelTimer);
  onCleanup(cancelTimer);
  const from = () => (since().place === on.place() ? since() : { read: 0, found: 0 });
  const sparse = () => on.found() - from().found < SCREENFUL;
  const paused = () => isMedia() && sparse() && on.read() - from().read >= STEP;
  const spent = () => paused() && on.read() >= MOST;
  const next = () => {
    const target = untrack(on.place);
    if (untrack(paused))
      setSince({ place: target, read: untrack(on.read), found: untrack(on.found) });
    if (!untrack(sparse) || !untrack(on.read)) return on.source().fetchNextPage();
    clearTimeout(timer);
    setPacing(true);
    timer = setTimeout(() => {
      timer = undefined;
      setPacing(false);
      if (untrack(on.place) === target) void on.source().fetchNextPage();
    }, 250);
  };
  return {
    paused,
    /** Whether it reads on by itself for matches it is short of. */
    searching: () => sparse() && on.read() > on.found(),
    more: {
      get hasNextPage() {
        return on.source().hasNextPage && !spent();
      },
      get isFetchingNextPage() {
        return pacing() || on.source().isFetchingNextPage;
      },
      get isFetchNextPageError() {
        return on.source().isFetchNextPageError;
      },
      fetchNextPage: next,
    },
  };
}

/** How many of those read a search of images or videos has found. */
export const found = (found: number, read: number) =>
  `${whole(found)} of the ${whole(read)} ${view.tab} read so far`;
/** How far a search has read, beside Search More. */
export const searchedSoFar = (read: number) => `Searched ${whole(read)}`;

/** Empty listing state while scanning pages, once nothing matches, or with nobody followed. */
export function NoMatches(props: { more: Pages; paused: boolean; read: number; media: boolean }) {
  const places = useCivitaiPlaces();
  const nobody = () => view.following && !ready(places)?.some((p) => p.kind === "creator");
  return (
    <Show
      when={!nobody()}
      fallback={
        <Show when={ready(places)} fallback={<Pending what="Following" query={places} />}>
          <Empty>Nobody Followed</Empty>
        </Show>
      }
    >
      <Show
        when={!props.more.hasNextPage || props.paused}
        fallback={!props.more.isFetchNextPageError && <LoadingState label="Searching" />}
      >
        <Empty
          action={
            props.more.hasNextPage && (
              <Button variant="secondary" onClick={() => void props.more.fetchNextPage()}>
                Search More
              </Button>
            )
          }
        >
          <span class="block text-foreground">No Matches</span>
          <Show when={props.media && props.read}>
            <span role="status" class="block tabular-nums">
              {found(0, props.read)}
            </span>
          </Show>
        </Empty>
      </Show>
    </Show>
  );
}
