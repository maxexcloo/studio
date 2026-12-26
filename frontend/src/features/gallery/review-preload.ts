import { lazy } from "solid-js";

import { queries } from "../../data/core";
import { queryClient } from "../../queries/client";
import { filterOf } from "./filters";
import { reviewChoices, type Kind } from "./state";

/** Gallery Review's deck, loaded on demand and warmed while idle or as View opens. */
export const Review = lazy(() => import("../dream/review").then((m) => ({ default: m.Review })));

/** Preloads Review's code, first page and, on fast links, its first two image display copies. */
export function preloadReview(kind: Kind) {
  void Review.preload();
  const options = queries.media(filterOf(kind, reviewChoices(kind)));
  const warm = () => {
    if (kind !== "image") return;
    const first = queryClient
      .getQueryData(options.queryKey)
      ?.pages[0]?.items?.filter((m) => m.kind === "image")
      .slice(0, 2);
    if (!first?.length) return;
    void import("../dream/image-ahead")
      .then(({ warmDeckImages }) => warmDeckImages(first, { skipSlow: true }))
      .catch(() => {});
  };
  if (queryClient.getQueryData(options.queryKey)) return warm();
  void queryClient.prefetchInfiniteQuery(options).then(warm, () => {});
}
