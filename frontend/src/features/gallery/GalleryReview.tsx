import { Alert, Button, Group, Stack, VisuallyHidden } from "@mantine/core";
import { useInfiniteQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useId, useMemo, useState } from "react";

import { type GalleryReviewSort, galleryReviewSortLabels } from "../../../../shared/gallery-sort";
import { ChipPopup } from "../../ui/ChipPopup";
import { EmptyState } from "../../ui/EmptyState";
import { FilterChoices } from "../../ui/SectionToolbar";
import { SortMenu } from "../../ui/SortMenu";
import { DreamDeck, type Judgement } from "../dream/DreamDeck";
import { FilterButton } from "../generation/Picker";
import {
  type GalleryViewed,
  ShowToggles,
  dateCutoff,
  galleryDates,
  ratingChoices,
  viewedChoices,
} from "./GalleryFilters";
import { type GalleryListing, type GalleryReviewRating, galleryReviewQuery } from "./queries";
import { reviewSuggestionCount } from "./usePrefetchResultSuggestions";

import toolbarClasses from "../../ui/PageToolbar.module.css";
import classes from "../dream/DreamPage.module.css";
import filterClasses from "./GalleryFilters.module.css";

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
  const [origin, setOrigin] = useState(listing.filters.origin);
  const [filtering, setFiltering] = useState(false);
  const [viewed, setViewed] = useState<GalleryViewed>(listing.filters.viewed);
  const [sort, setSort] = useState<GalleryReviewSort>("newest");
  const [seed] = useState(() => crypto.randomUUID());
  const [rating, setRating] = useState<GalleryReviewRating>(listing.filters.rating || "unrated");
  const times = [
    ...galleryDates,
    ...(leftAt ? [{ value: "visit", label: "New Since Last Visit" }] : []),
  ];
  const since = !time
    ? 0
    : time === "visit"
      ? leftAt + 1
      : dateCutoff(time as Parameters<typeof dateCutoff>[0]).getTime();
  const filters = { ...listing.filters, origin, viewed };
  const filterCount =
    origin.length + Number(Boolean(viewed)) + Number(Boolean(time)) + Number(rating !== "unrated");
  const clear = () => {
    setOrigin([]);
    setRating("unrated");
    setTime("");
    setViewed("");
  };
  return (
    <section className={classes.page} aria-labelledby={id}>
      <VisuallyHidden id={id} component="h1">
        Review
      </VisuallyHidden>
      <div className={toolbarClasses.band}>
        <Group gap="xs" mih={44} wrap="nowrap" className={filterClasses.mode}>
          {view}
          <div className={filterClasses.chips} />
          <ChipPopup
            title="Filters"
            spacious={false}
            opened={filtering}
            onOpenedChange={setFiltering}
            onClear={clear}
            clearDisabled={!filterCount}
            target={
              <FilterButton
                label="Review Filters"
                count={filterCount}
                opened={filtering}
                onClick={() => setFiltering(!filtering)}
              />
            }
          >
            <Stack gap="md">
              <ShowToggles
                label="Origin"
                value={filters}
                onChange={({ origin }) => setOrigin(origin)}
              />
              <FilterChoices
                label="Rating"
                data={ratingChoices.filter(({ value }) => value !== "all")}
                value={rating === "all" ? null : rating}
                onChange={(value) => setRating((value ?? "all") as GalleryReviewRating)}
              />
              <FilterChoices
                label="Time"
                data={times}
                value={time || null}
                onChange={(value) => setTime(value ?? "")}
              />
              <FilterChoices
                label="Viewed Status"
                data={viewedChoices.filter(({ value }) => value)}
                value={viewed || null}
                onChange={(value) => setViewed((value ?? "") as GalleryViewed)}
              />
            </Stack>
          </ChipPopup>
          <SortMenu
            label="Sort Review"
            groups={[galleryReviewSortLabels]}
            value={sort}
            onChange={setSort}
            withinPortal
          />
        </Group>
      </div>
      <GalleryReviewDeck
        key={`${rating}:${time}`}
        listing={{ ...listing, filters }}
        rating={rating}
        since={since}
        sort={sort}
        seed={seed}
      />
    </section>
  );
}

function GalleryReviewDeck({
  listing,
  rating,
  since,
  sort,
  seed,
}: {
  listing: GalleryListing;
  rating: GalleryReviewRating;
  since: number;
  sort: GalleryReviewSort;
  seed: string;
}) {
  const [decided, setDecided] = useState<Set<string>>(() => new Set());
  const [history, setHistory] = useState<Judgement[]>([]);
  const review = useInfiniteQuery(galleryReviewQuery(listing, rating, since, sort, seed));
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
      key={`${sort}:${listing.filters.viewed}`}
      quickRating
      items={[]}
      setDecided={setDecided}
      history={history}
      setHistory={setHistory}
      returnItems={() => {}}
      libraryItems={items}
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
            {rating === "unrated" && !listing.filters.viewed
              ? "No Unrated Results"
              : "No Results to Review"}
          </EmptyState>
        )
      }
    />
  );
}
