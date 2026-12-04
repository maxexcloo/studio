import { Alert, Button, VisuallyHidden } from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import {
  type InfiniteData,
  type UseInfiniteQueryResult,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import { type ReactNode, useEffect, useId, useMemo, useState } from "react";

import type { GalleryFilterValues } from "../../../../shared/gallery-filters";
import { type GalleryReviewSort, galleryReviewSortLabels } from "../../../../shared/gallery-sort";
import { EmptyState } from "../../ui/EmptyState";
import { FilterChoices } from "../../ui/SectionToolbar";
import { useRemembered } from "../auth/useRemembered";
import { DreamDeck } from "../dream/DreamDeck";
import type { Judgement } from "../dream/verdicts";
import {
  GalleryFilterPanel,
  ShowToggles,
  emptyGalleryFilters,
  galleryDates,
  ratingChoices,
  useActiveFilters,
} from "./GalleryFilters";
import { GalleryToolbar } from "./GalleryToolbar";
import { type GalleryListing, type GalleryResultsPage, galleryReviewQueries } from "./queries";
import { reviewSuggestionCount } from "./usePrefetchResultSuggestions";

import toolbarClasses from "../../ui/PageToolbar.module.css";
import classes from "../dream/DreamPage.module.css";

export function GalleryReview({
  listing,
  leftAt,
  view,
}: {
  listing: GalleryListing;
  leftAt: number;
  view: ReactNode;
}) {
  const id = useId();
  const [time, setTime] = useState("");
  const { viewed: galleryViewed, ...initialFilters } = listing.filters;
  const [choices, setChoices] = useState<Omit<GalleryFilterValues, "viewed">>({
    ...initialFilters,
    rating: initialFilters.rating || "unrated",
  });
  const [rememberedViewed, rememberViewed] = useRemembered<GalleryFilterValues["viewed"] | null>(
    "gallery-review-viewed",
    null,
  );
  const filters: GalleryFilterValues = {
    ...choices,
    viewed:
      rememberedViewed ??
      (galleryViewed ||
        (choices.rating === "liked" || choices.rating === "disliked" ? "" : "unviewed")),
  };
  const setFilters = ({ viewed, ...next }: GalleryFilterValues) => {
    setChoices(next);
    if (viewed !== filters.viewed) rememberViewed(viewed);
  };
  const [search, setSearch] = useState(listing.search);
  const [debouncedSearch] = useDebouncedValue(search.trim(), 250);
  const [sort, setSort] = useRemembered<GalleryReviewSort>("gallery-review-sort", "newest");
  const [seed] = useState(() => crypto.randomUUID());
  const times = [
    ...galleryDates,
    ...(leftAt ? [{ value: "visit", label: "New Since Last Visit" }] : []),
  ];
  const since = time === "visit" ? leftAt + 1 : 0;
  const rating = filters.rating || "all";
  const resetRating = () => setFilters({ ...filters, rating: "unrated" });
  const chips = useActiveFilters(
    {
      kind: listing.kind,
      value: { ...filters, rating: "" },
      onChange: (next) => setFilters({ ...next, rating: filters.rating }),
    },
    [
      ...(rating !== "unrated"
        ? [
            {
              key: "rating",
              label: ratingChoices.find(({ value }) => value === rating)!.label,
              remove: resetRating,
            },
          ]
        : []),
      ...(time
        ? [
            {
              key: "time",
              label: "New Since Last Visit",
              remove: () => setTime(""),
            },
          ]
        : []),
    ],
  );
  const reviewListing = { ...listing, filters, search: debouncedSearch };
  const queries = galleryReviewQueries(reviewListing, rating, since, sort, seed);
  const review = useInfiniteQuery(queries.pages);
  const remaining = useQuery(queries.remaining);
  const latestPage = review.data?.pages.at(-1);
  const revisionDifference = (remaining.data?.revision ?? 0) - (latestPage?.revision ?? 0);
  const count =
    remaining.data &&
    (revisionDifference > 0 ||
      (revisionDifference === 0 && remaining.dataUpdatedAt >= review.dataUpdatedAt))
      ? remaining.data.totalApprox
      : latestPage?.totalApprox;
  return (
    <section className={classes.page} aria-labelledby={id}>
      <VisuallyHidden id={id} component="h1">
        Review
      </VisuallyHidden>
      <div className={toolbarClasses.band}>
        <GalleryToolbar
          view={view}
          query={search}
          onQueryChange={setSearch}
          searchLabel="Search Review"
          sort={{
            label: "Sort Review",
            groups: [galleryReviewSortLabels],
            value: sort,
            onChange: setSort,
          }}
          results={count !== undefined ? `${count.toLocaleString()} Left` : undefined}
          showResultsOnPhone
          filters={{
            label: "Review Filters",
            chips,
            chipsInPhonePanel: true,
            clear: () => {
              setFilters({ ...emptyGalleryFilters, rating: "unrated", viewed: filters.viewed });
              rememberViewed(null);
              setTime("");
            },
            panel: (
              <GalleryFilterPanel
                kind={listing.kind}
                value={filters}
                onChange={setFilters}
                rating
                viewed
                comparison
                datePicker={
                  <FilterChoices
                    label="Date"
                    data={times}
                    value={time || filters.date || null}
                    onChange={(value) => {
                      setTime(value === "visit" ? value : "");
                      setFilters({
                        ...filters,
                        date: value === "visit" ? "" : ((value ?? "") as typeof filters.date),
                      });
                    }}
                  />
                }
                toggles={<ShowToggles label="Origin" value={filters} onChange={setFilters} />}
              />
            ),
          }}
        />
      </div>
      <GalleryReviewDeck
        key={`${rating}:${since}:${filters.date}:${debouncedSearch}`}
        listing={reviewListing}
        review={review}
        onJudged={() => {
          void remaining.refetch();
        }}
        sort={sort}
      />
    </section>
  );
}

function GalleryReviewDeck({
  listing,
  review,
  onJudged,
  sort,
}: {
  listing: GalleryListing;
  review: UseInfiniteQueryResult<InfiniteData<GalleryResultsPage>>;
  onJudged: () => void;
  sort: GalleryReviewSort;
}) {
  const [decided, setDecided] = useState<Set<string>>(() => new Set());
  const [history, setHistory] = useState<Judgement[]>([]);
  const items = useMemo(
    () =>
      review.data?.pages.flatMap((page) => page.items.filter(({ id }) => !decided.has(id))) ?? [],
    [decided, review.data],
  );
  const { fetchNextPage, hasNextPage, isFetchingNextPage, isFetchNextPageError } = review;
  useEffect(() => {
    if (
      items.length <= reviewSuggestionCount &&
      hasNextPage &&
      !isFetchingNextPage &&
      !isFetchNextPageError
    )
      void fetchNextPage();
  }, [items.length, fetchNextPage, hasNextPage, isFetchingNextPage, isFetchNextPageError]);
  return (
    <DreamDeck
      key={JSON.stringify([sort, listing.filters])}
      items={[]}
      setDecided={setDecided}
      history={history}
      setHistory={setHistory}
      returnItems={() => {}}
      libraryItems={items}
      onLibraryJudged={onJudged}
      libraryWaiting={
        review.isPending || isFetchingNextPage || (!!hasNextPage && !isFetchNextPageError)
      }
      media={listing.kind}
      empty={
        review.isError ? (
          <Alert color="red" title="Couldn't Load Results">
            <Button
              size="compact-sm"
              variant="default"
              onClick={() => void (hasNextPage ? fetchNextPage() : review.refetch())}
            >
              Retry
            </Button>
          </Alert>
        ) : (
          <EmptyState fill>
            {/* A search that found nothing, rather than one reviewed through. */}
            {listing.search && !history.length
              ? "No matches."
              : listing.filters.rating === "unrated" && !listing.filters.viewed
                ? "No unrated results."
                : "No results to review."}
          </EmptyState>
        )
      }
    />
  );
}
