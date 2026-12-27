import { api } from "../../api/client";
import type { StoreMedia } from "../../api/types.gen";
import { GALLERIES, type Kind } from "./state";

/**
 * Opens the gallery narrowed to what a chat or Dream project made, on the page that holds it: Images,
 * unless it made only clips or audio. With `review`, opens Review on what it has left to judge.
 */
export async function showResults(
  navigate: (to: string) => void,
  from: { origin: "chat" | "dream"; ref: string; title: string },
  review = false,
) {
  const { origin, ref, title } = from;
  const first = (kind?: Kind): Promise<StoreMedia | undefined> =>
    api
      .request("GET /api/media", {
        query: {
          kind,
          origin,
          "origin-ref": ref,
          limit: "1",
          ...(review && { review: "pending", verdict: "neutral", viewed: "false" }),
        },
      })
      .then(
        (r) => r.items?.[0],
        () => undefined,
      );
  const { kind = "image" } =
    (await first("image")) ?? (await first(review ? "video" : undefined)) ?? {};
  navigate(
    `${GALLERIES[kind as Kind]}?origin=${origin}&origin-ref=${ref}&title=${encodeURIComponent(title)}${review ? "&view=review" : ""}`,
  );
}
