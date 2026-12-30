import { reviewChoices, type Kind } from "../../../app/gallery/gallery-state";
import { Review } from "../../../app/pages/slots";
import { queries } from "../../../data/cache/queries";
import { queryClient } from "../../../queries/client/client";
import { filterOf } from "../filters/filters";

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
    void import("./image-ahead")
      .then(({ warmDeckImages }) => warmDeckImages(first, { skipSlow: true }))
      .catch(() => {});
  };
  if (queryClient.getQueryData(options.queryKey)) return warm();
  void queryClient.prefetchInfiniteQuery(options).then(warm, () => {});
}
