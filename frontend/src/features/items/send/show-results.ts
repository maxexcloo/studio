import { useNavigate } from "@solidjs/router";

import { api } from "../../../api/client";
import type { StoreMedia } from "../../../api/types.gen";
import {
  galleryAt,
  galleryOf,
  type Kind,
  openNarrowed,
  showFacet,
  showSimilar,
} from "../../../app/gallery/gallery-state";
import type { MediaFilter } from "../../../data/cache/queries";
import { toast } from "../../../ui/notices/toast";

/** The newest item a filter keeps. */
const first = (query: MediaFilter): Promise<StoreMedia | undefined> =>
  api.request("GET /api/media", { query: { ...query, limit: "1" } }).then(
    (r) => r.items?.[0],
    () => undefined,
  );

/** Opens the gallery filtered to a character, on Videos where they are only in clips. */
export async function showCharacter(navigate: (to: string) => void, id: number) {
  const character = [String(id)];
  const clips = !(await first({ kind: "image", character })) && first({ kind: "video", character });
  showFacet(navigate, (await clips) ? "video" : "image", "character", String(id));
}

/**
 * Opens the gallery narrowed to what a chat or Dream project made, on the page that holds it: Images,
 * unless it made only videos or audio. With `review`, opens Review on what it has left to judge.
 */
export async function showResults(
  navigate: (to: string) => void,
  from: { origin: "chat" | "dream"; ref: string; title: string },
  review = false,
) {
  const { origin, ref, title } = from;
  const made = (kind?: Kind) =>
    first({
      kind,
      origin: [origin],
      "origin-ref": ref,
      ...(review && { review: "pending", verdict: "neutral", viewed: "false" }),
    });
  const { kind = "image" } =
    (await made("image")) ?? (await made(review ? "video" : undefined)) ?? {};
  navigate(
    `${galleryAt(kind)}?origin=${origin}&origin-ref=${ref}&title=${encodeURIComponent(title)}${review ? "&view=review" : ""}`,
  );
}

/** Similar: opens the gallery on what looks most like the items taken together, then runs `done`. */
export function useFindSimilar() {
  const navigate = useNavigate();
  return (of: string, items: StoreMedia[], title: string, done?: () => void) => {
    const kind = galleryOf(of);
    const ids = items.map((m) => m.id);
    // Asked first, so a gallery without an embedding model says so instead of failing to list.
    void api
      .request("GET /api/media", { query: { kind: of, similar: ids.map(String), limit: "1" } })
      .then(
        () => {
          done?.();
          openNarrowed(navigate, kind, () => showSimilar(kind, ids, title));
        },
        (e) => toast.error(e instanceof Error ? e.message : "Couldn't find similar items."),
      );
  };
}
