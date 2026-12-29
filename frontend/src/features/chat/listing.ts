import { useLocation } from "@solidjs/router";
import { useQuery } from "@tanstack/solid-query";
import { createEffect, createMemo } from "solid-js";

import type { ChatMessage, StoreJob } from "../../api/types.gen";
import { ready } from "../../queries/client";
import { same, useJobs } from "../../queries/job-batch";
import { isViewer, listing, setListing } from "../viewer/link";
import { chatResults } from "./queries";
import { toolOutcome } from "./tools";

/**
 * Every item a chat shows, oldest first: what it made, what its calls' jobs made (a copied chat's
 * were made by the chat it was copied from), what was made since from its results, and the pictures
 * sent in it.
 */
export function shownItems(
  made: number[],
  jobs: (StoreJob | undefined)[],
  outcomes: { media: { id: number }[]; jobs: number[] }[],
  messages: Pick<ChatMessage, "images">[],
) {
  const ids = new Set(made);
  for (const job of jobs)
    if (job?.status === "done") for (const result of job.results ?? []) ids.add(result.id);
  // What a call that queued nothing answers with is what it found, which its own card pages through.
  for (const outcome of outcomes)
    if (outcome.jobs.length) for (const item of outcome.media) ids.add(item.id);
  for (const message of messages) for (const id of message.images ?? []) ids.add(id);
  return [...ids].sort((a, b) => a - b);
}

/** Keeps what the open chat shows as its page's `listing`, for a viewer opened over it. */
export function useChatListing(
  chat: () => string,
  messages: () => ChatMessage[],
  /** The replies of the calls that make something. */
  results: () => string[],
  followUps: () => StoreJob[],
) {
  const location = useLocation();
  const made = useQuery(() => chatResults(chat()));
  // A long chat's jobs are many, so they are read only once a viewer pages through what they made.
  const open = createMemo(() => isViewer(location.pathname));
  const outcomes = createMemo(() => (open() ? results().map(toolOutcome) : []));
  const jobs = useJobs(() => [
    ...outcomes().flatMap((outcome) => outcome.jobs),
    ...(open() ? followUps().map((job) => job.id) : []),
  ]);
  const ids = createMemo(
    () => shownItems(ready(made)?.ids ?? [], jobs.list(), outcomes(), messages()),
    { equals: same },
  );
  // Whole from the start, as an item found late would join the end of a viewer already open; one
  // open keeps the list it has while more is read.
  const whole = createMemo<{ at: string; ids?: number[] }>((was) => {
    const at = `${chat()} ${open()}`;
    if (made.isPending || jobs.loading()) return was?.at === at ? was : { at };
    return { at, ids: ids() };
  });
  const known = () => whole().ids;
  createEffect(
    () => `/chat/${chat()}`,
    (from) => {
      const own = { from, ids: known };
      setListing(own);
      return () => void setListing((now) => (now === own ? undefined : now));
    },
  );
}

/** The open chat's address, which a viewer over one of its items is opened from. */
export const chatPage = () => listing()?.from;
