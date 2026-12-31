import { useLocation } from "@solidjs/router";
import { useQuery } from "@tanstack/solid-query";
import { createEffect, createMemo, createSignal } from "solid-js";

import type { ChatMessage, StoreJob } from "../../../api/types.gen";
import { isViewer, setListing } from "../../../app/viewer/viewer-link";
import { cachedJob } from "../../../data/items/jobs";
import { queryClient, ready } from "../../../queries/client/client";
import { same, useJobs } from "../../../queries/jobs/job-batch";
import { toolOutcome } from "../answers/tools";
import { loadBackTo } from "../conversation/cache";
import { chatResults } from "../conversation/queries";
import { followUpsOf } from "../results/follow-ups";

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
  /** Whether every message is read; the earlier ones are, once a viewer opens. */
  complete: () => boolean,
  messages: () => ChatMessage[],
  /** The replies of the calls that make something. */
  results: () => string[],
  /** What was started from a result, in this chat or another. */
  followUps: () => StoreJob[],
) {
  const location = useLocation();
  const made = useQuery(() => chatResults(chat()));
  // A long chat's jobs are many, so they are read only once a viewer pages through what they made.
  const open = createMemo(() => isViewer(location.pathname));
  const [failed, setFailed] = createSignal<string>();
  createEffect(
    () => (open() && !complete() ? chat() : undefined),
    (id) => {
      if (!id) return;
      setFailed(undefined);
      loadBackTo(queryClient, id, 0).catch(() => setFailed(id));
    },
  );
  const outcomes = createMemo(() => (open() ? results().map(toolOutcome) : []));
  const jobs = useJobs(() => outcomes().flatMap((outcome) => outcome.jobs));
  const own = createMemo(() => shownItems(ready(made)?.ids ?? [], jobs.list(), outcomes(), []), {
    equals: same,
  });
  // The thread keeps those started in every chat it has shown, and each chat lists its own: from its
  // results, as its cards do, not from a picture sent in it that another chat made.
  const since = useJobs(() =>
    open() ? followUpsOf(own(), followUps(), (job) => cachedJob(queryClient, job.id) ?? job) : [],
  );
  const ids = createMemo(() => shownItems(own(), since.list(), [], messages()), { equals: same });
  // Whole from the start, as an item found late would join the end of a viewer already open; one
  // open keeps the list it has while more is read.
  const whole = createMemo<{ at: string; ids?: number[] }>((was) => {
    const at = `${chat()} ${open()}`;
    // Earlier messages that couldn't be read leave the list with those that were.
    const reading = open() && !complete() && failed() !== chat();
    if (made.isPending || jobs.loading() || since.loading() || reading)
      return was?.at === at ? was : { at };
    return { at, ids: ids() };
  });
  const known = () => whole().ids;
  createEffect(
    () => `/chat/${chat()}`,
    (from) => {
      const page = { from, ids: known };
      setListing(page);
      return () => void setListing((now) => (now === page ? undefined : now));
    },
  );
}
