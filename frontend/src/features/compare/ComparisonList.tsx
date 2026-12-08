import { Alert, Button, SimpleGrid, Stack, Title, VisuallyHidden } from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { dreamQueries } from "studio-web";
import { type ComparisonFilter, compareQueries } from "studio-web/compare";

import { EmptyState } from "../../ui/EmptyState";
import { FilterChoices } from "../../ui/FilterChoices";
import { LoadingState } from "../../ui/LoadingState";
import { plural } from "../../ui/plural";
import { usePlugin } from "../auth/AccountGate";
import { useRemembered } from "../auth/useRemembered";
import { GalleryToolbar } from "../gallery/GalleryToolbar";
import { MorePages } from "../gallery/MorePages";
import { useGalleryColumns } from "../gallery/useGalleryLayout";
import { useHoldToSelect } from "../gallery/useHoldToSelect";
import type { CompareState } from "./CompareHeader";
import { ComparisonCard } from "./ComparisonCard";
import type { Comparison } from "./comparisons";
import { waitingComparisons } from "./dreamComparisons";
import { DreamWaiting } from "./DreamWaiting";
import { useComparisonMenu } from "./useComparisonMenu";

import toolbarClasses from "../../ui/PageToolbar.module.css";
import galleryClasses from "../gallery/GalleryPage.module.css";

const sorts = {
  newest: "Newest First",
  oldest: "Oldest First",
  most: "Most Variants",
  fewest: "Fewest Variants",
  name: "Name A–Z",
  nameReverse: "Name Z–A",
};
type Sort = keyof typeof sorts;
const ratings = [
  { value: "like", label: "Liked", empty: "No liked comparisons." },
  { value: "dislike", label: "Disliked", empty: "No disliked comparisons." },
  { value: "neutral", label: "Unrated", empty: "No unrated comparisons." },
];
const shows = [{ value: "archived", label: "Archived" }];

/** Where the list was when a comparison opened, so Back returns to it. */
let returning: { id: number; top: number } | null = null;

/**
 * The gallery's Comparisons view: Dream's comparisons waiting for a verdict, then a card per saved
 * comparison in the chosen order, with search, a rating filter and the archive in the URL. All leaves
 * out disliked comparisons, as the gallery does.
 */
export function ComparisonList({ view }: { view: ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const update = (name: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    setParams(next, { replace: true, state: location.state });
  };
  const [query, setQuery] = useState(params.get("q") ?? "");
  const [search] = useDebouncedValue(query.trim(), 250);
  const searched = useEffectEvent((search: string) => {
    if (search !== (params.get("q") ?? "")) update("q", search);
  });
  useLayoutEffect(() => searched(search), [search]);
  const [sort, setSort] = useRemembered<Sort>("gallery-comparisons-sort", "newest");
  const rating = ratings.find(({ value }) => value === params.get("rating"));
  const archived = params.get("archived") === "true";
  const filter: ComparisonFilter = {
    ...(search && { q: search }),
    ...(rating && { rating: rating.value }),
    ...(sort !== "newest" && { sort }),
    ...(archived && { archived: "true" }),
  };
  const compare = usePlugin("compare");
  const dream = usePlugin("dream");
  const listing = useInfiniteQuery({ ...compareQueries.list(filter), enabled: compare });
  const unfiltered = !search && !rating && !archived;
  const waiting = waitingComparisons(
    useQuery({ ...dreamQueries.comparisons("image"), enabled: dream && unfiltered }).data,
  );
  const comparisons = (listing.data?.pages.flatMap((page) => page.comparisons ?? []) ?? []).filter(
    (comparison) => rating || comparison.rating !== "dislike",
  );
  const { columns } = useGalleryColumns();
  const menu = useComparisonMenu();
  const [opened, setOpened] = useState<number | null>(null);
  const hold = useHoldToSelect((id) => setOpened(Number(id)));
  const opener = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!returning || listing.isPending) return;
    window.scrollTo({ top: returning.top, behavior: "instant" });
    opener.current?.focus({ preventScroll: true });
    returning = null;
  }, [listing.isPending]);
  const open = (comparison: Comparison) => {
    returning = { id: comparison.id, top: window.scrollY };
    void navigate(`/compare/${comparison.id}`, {
      state: { comparisonSearch: location.search } satisfies CompareState,
    });
  };
  const chips = [
    ...(rating
      ? [{ key: "rating", label: rating.label, remove: () => update("rating", null) }]
      : []),
    ...(archived
      ? [{ key: "archived", label: "Archived", remove: () => update("archived", null) }]
      : []),
  ];
  return (
    <Stack gap="sm" className={galleryClasses.page}>
      <VisuallyHidden component="h1">Comparisons</VisuallyHidden>
      <div className={toolbarClasses.band}>
        <GalleryToolbar
          view={view}
          query={query}
          onQueryChange={setQuery}
          searchLabel="Search Comparisons"
          sort={{ label: "Sort Comparisons", groups: [sorts], value: sort, onChange: setSort }}
          results={
            listing.hasNextPage || !comparisons.length
              ? undefined
              : plural(comparisons.length, "Comparison")
          }
          tileSize
          filters={{
            label: "Comparison Filters",
            chips,
            clear: () => {
              update("rating", null);
              update("archived", null);
            },
            panel: (
              <>
                <FilterChoices
                  label="Rating"
                  data={ratings}
                  value={rating?.value ?? null}
                  onChange={(value) => update("rating", value)}
                />
                <FilterChoices
                  label="Show"
                  data={shows}
                  value={archived ? "archived" : null}
                  onChange={(value) => update("archived", value && "true")}
                />
              </>
            ),
          }}
        />
      </div>
      {unfiltered && <DreamWaiting waiting={waiting} columns={columns} />}
      {compare && listing.isPending ? (
        <LoadingState fill label="Loading Comparisons" />
      ) : compare && listing.isError && !listing.data ? (
        <Alert color="red" title="Couldn't Load Comparisons">
          <Stack gap="sm" align="flex-start">
            {listing.error.message}
            <Button
              size="compact-sm"
              variant="default"
              disabled={listing.isFetching}
              onClick={() => void listing.refetch()}
            >
              Retry
            </Button>
          </Stack>
        </Alert>
      ) : comparisons.length ? (
        <>
          {unfiltered && waiting.length > 0 && (
            <Title order={2} size="sm" fw={600}>
              Saved
            </Title>
          )}
          <SimpleGrid
            cols={columns}
            spacing="sm"
            style={{ alignItems: "start" }}
            {...hold.handlers}
          >
            {comparisons.map((comparison) => (
              <ComparisonCard
                key={comparison.id}
                comparison={comparison}
                opener={returning?.id === comparison.id ? opener : undefined}
                menu={{
                  opened: opened === comparison.id,
                  onOpenedChange: (shown) => setOpened(shown ? comparison.id : null),
                  groups: menu.groups(comparison, () => open(comparison)),
                }}
                onOpen={() => {
                  if (!hold.consumeHold(String(comparison.id))) open(comparison);
                }}
              />
            ))}
          </SimpleGrid>
        </>
      ) : waiting.length ? null : (
        <EmptyState fill>
          {search
            ? "No matches."
            : archived
              ? "No archived comparisons."
              : (rating?.empty ?? "No comparisons.")}
        </EmptyState>
      )}
      <MorePages listing={listing} results={JSON.stringify(filter)} />
      {menu.dialogs}
    </Stack>
  );
}
