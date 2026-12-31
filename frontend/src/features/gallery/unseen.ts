import { createEffect, createMemo, createSignal } from "solid-js";

import {
  choices,
  galleryPage,
  output,
  transient,
  type Kind,
} from "../../app/gallery/gallery-state";
import { page } from "../../app/pages/pages";
import { VIDEO_AUDIO } from "../../data/cache/queries";
import { usePreferences, useSavePreferences } from "../../queries/account/settings";
import { useMediaList } from "../../queries/media/media";
import { activeCount } from "./filters/filters";

const SEEN = { audio: "seenAudio", image: "seenImages", video: "seenVideos" } as const;
type Seen = Partial<Record<keyof typeof SEEN, number>>;
const defined = (at: Seen): Seen =>
  Object.fromEntries(Object.entries(at).filter(([, v]) => v !== undefined));

/**
 * The results new since the last visit: later than the last-seen time of their kind as the page
 * opened, plus any that arrive while it shows, until `dismiss`. The last-seen times themselves move
 * up to the newest results whenever the plain newest-first list shows at the top.
 */
export function useUnseen(kind: () => Kind) {
  const c = () => choices(kind());
  // Always the plain list's query: following the view's query here hangs the page on entering Review.
  const list = useMediaList(() => ({
    kind: kind() === "image" ? "image" : output("video") || VIDEO_AUDIO,
    sort: "newest",
  }));
  const prefs = usePreferences();
  const save = useSavePreferences();
  const [atTop, setAtTop] = createSignal(true);
  const kinds = () =>
    kind() === "image"
      ? (["image"] as const)
      : (["video", "audio"] as const).filter((k) => !output("video") || output("video") === k);
  const plain = () =>
    c().view === "all" &&
    c().sort === "newest" &&
    !c().q.trim() &&
    !activeCount(c()) &&
    !Object.keys(transient(kind())).length;
  const items = () => list.items();
  const seen = (): Seen =>
    prefs.isSuccess
      ? Object.fromEntries(kinds().map((k) => [k, prefs.data?.[SEEN[k]] ?? undefined]))
      : {};
  const shown = () => page() === galleryPage(kind());
  // The last-seen times as the page opened; leaving the page forgets them, so the next visit counts
  // afresh. A kind listed later in the visit joins as it is.
  const [visit, setVisit] = createSignal<Seen>({});
  createEffect(
    () => (shown() && prefs.isSuccess ? seen() : undefined),
    (at) => void setVisit((was) => (at ? { ...at, ...defined(was) } : {})),
  );
  const own = createMemo(() => items().filter((m) => m.origin !== "dream"));
  const unseen = createMemo(() => {
    if (!plain()) return 0;
    const at = visit();
    // A kind never looked at before has nothing new.
    return own().filter((m) => m.createdAt > (at[m.kind as keyof Seen] ?? Infinity)).length;
  });
  /** When the newest result listed of each kind was made. */
  const newest = (): Seen =>
    defined(
      Object.fromEntries(
        kinds().map((k) => [k, own().find((m) => m.kind === k)?.createdAt] as const),
      ),
    );
  const dismiss = () => setVisit((was) => ({ ...was, ...newest() }));
  createEffect(
    () => ({
      newest: newest(),
      ready: prefs.isSuccess && plain() && atTop() && shown(),
      seen: seen(),
    }),
    ({ newest, ready, seen }) => {
      if (!ready) return;
      const later = Object.entries(newest).filter(([k, at]) => at > (seen[k as keyof Seen] ?? 0));
      if (later.length)
        save.mutate(Object.fromEntries(later.map(([k, at]) => [SEEN[k as keyof Seen], at])));
    },
  );
  return { atTop, setAtTop, unseen, dismiss };
}
