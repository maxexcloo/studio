// What finished while the app was hidden or offline, from the events the stream replays as it
// returns, which end with the heartbeat that opens every stream. A `reset` (too much missed to
// replay) reads the newest media instead.
import type { StoreMedia, StudioEvent } from "../../api/types.gen.ts";
import type { Lifecycle } from "./stream.ts";

/** New media, newest first, and the conversations with a finished reply, latest first. */
export type Away = { media: StoreMedia[]; replies: string[] };

type Options = {
  lifecycle: Lifecycle;
  /** The account's newest media made since a time, for when the stream could not replay. */
  recent: (since: number) => Promise<StoreMedia[]>;
  report: (away: Away) => void;
};

export function watchAway({ lifecycle, recent, report }: Options) {
  let since: number | undefined;
  let gathered: (Away & { reset: boolean; since: number }) | undefined;

  async function finish() {
    const g = gathered;
    gathered = undefined;
    if (!g) return;
    const media = g.reset ? await recent(g.since).catch(() => []) : g.media;
    if (media.length || g.replies.length) report({ media, replies: g.replies });
  }

  lifecycle.subscribe(() => {
    if (!lifecycle.online() || !lifecycle.visible()) {
      // Going away again before the replay arrives counts from the first time.
      since ??= gathered?.since ?? Date.now();
      gathered = undefined;
    } else if (since !== undefined && !gathered) {
      gathered = { media: [], replies: [], reset: false, since };
      since = undefined;
    }
  });

  return (event: StudioEvent) => {
    if (!gathered) return;
    switch (event.type) {
      case "heartbeat":
        void finish();
        break;
      case "reset":
        gathered.reset = true;
        break;
      case "media.created":
        if (!event.payload.hidden) gathered.media.unshift(event.payload);
        break;
      case "media.deleted":
        gathered.media = gathered.media.filter((m) => m.id !== event.payload.id);
        break;
      case "chat.turn": {
        const { conversationId, error, status } = event.payload;
        if (status === "idle" && !error && !gathered.replies.includes(conversationId))
          gathered.replies.unshift(conversationId);
        break;
      }
    }
  };
}
