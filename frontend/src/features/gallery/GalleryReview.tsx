import { Suspense } from "react";

import { EmptyState } from "../../ui/EmptyState";
import { lazyLoaded } from "../../ui/lazyLoaded";
import { LoadingState } from "../../ui/LoadingState";
import type { GalleryListing } from "./useGalleryListing";

const [ReviewDeck] = lazyLoaded(() =>
  import("../dream/ReviewDeck").then((module) => module.ReviewDeck),
);

/** Review deals the listing's unrated, unreviewed items through Dream's deck, loaded as it opens. */
export function GalleryReview({
  listing,
  narrowed,
}: {
  listing: GalleryListing;
  /** A search or filter applies, so an empty deck found no matches. */
  narrowed: boolean;
}) {
  return (
    <Suspense fallback={<LoadingState fill label="Loading Review" />}>
      <ReviewDeck
        items={listing.items}
        pages={listing.list.older}
        scope={listing.scope}
        empty={<EmptyState fill>{narrowed ? "No matches." : "No unrated items."}</EmptyState>}
      />
    </Suspense>
  );
}
