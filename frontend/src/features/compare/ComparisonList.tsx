import {
  ActionIcon,
  Alert,
  Button,
  Group,
  Menu,
  SimpleGrid,
  Stack,
  VisuallyHidden,
} from "@mantine/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";

import {
  type GalleryCollectionSort,
  galleryCollectionSortLabels,
} from "../../../shared/gallery-sort";
import { plural } from "../../../shared/plural";
import { menuWidth } from "../../theme";
import { ActionMenuItems, useActionMenuBounds } from "../../ui/ActionBar";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { FilterChoices } from "../../ui/SectionToolbar";
import { useFailureBanner } from "../../ui/useFailureBanner";
import { useRemembered } from "../auth/useRemembered";
import { CollectionCard } from "../gallery/CollectionCard";
import { ratingChoices } from "../gallery/GalleryFilters";
import { GalleryToolbar } from "../gallery/GalleryToolbar";
import { itemAction } from "../gallery/itemActions";
import { videoDuration } from "../gallery/mediaLabels";
import { mediaSource } from "../gallery/mediaSource";
import { MediaTile } from "../gallery/MediaTile";
import { useGalleryColumns } from "../gallery/useGalleryLayout";
import { useHoldToSelect } from "../gallery/useHoldToSelect";
import { VideoDurationBadge } from "../gallery/VideoDurationBadge";
import { ComparisonRatingButtons, useRateComparison } from "./ComparisonRatingButtons";
import {
  type Comparison,
  type ComparisonLocationState,
  againItems,
  comparisonTitle,
  comparisonsQuery,
} from "./queries";
import { useStageComparison } from "./variants";

import toolbarClasses from "../../ui/PageToolbar.module.css";
import galleryClasses from "../gallery/GalleryPage.module.css";
import tileClasses from "../gallery/MediaTileActions.module.css";
import classes from "./ComparisonList.module.css";

let openedCard: { key: string; id: string; top: number } | undefined;

/**
 * The gallery's Comparisons view: a card per comparison or kept Dream comparison, newest first,
 * opening all its variants.
 */
export function ComparisonList({ view }: { view: ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const cardGrid = useRef<HTMLDivElement>(null);
  const restored = useRef<string>(undefined);
  const returning = openedCard?.key === location.key ? openedCard : undefined;
  const [params, setParams] = useSearchParams();
  const query = params.get("q") || "";
  const update = (name: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    setParams(next, { replace: true, state: location.state });
  };
  const [sort, setSort] = useRemembered<GalleryCollectionSort>(
    "gallery-comparisons-sort",
    "newest",
  );
  const requested = params.get("rating");
  const rating =
    ratingChoices.find(({ value }) => value === requested && value !== "all")?.value ?? "all";
  const { columns } = useGalleryColumns();
  const comparisons = useQuery(comparisonsQuery);
  useFailureBanner(comparisons.isRefetchError ? comparisons.error : null);
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  // The winner, else the first variant with media, else the first still in the gallery, is the cover.
  const cards = (comparisons.data?.comparisons || []).flatMap((comparison) => {
    const rated = comparison.rating || "unrated";
    if (rating === "all" ? rated === "disliked" : rated !== rating) return [];
    const items = comparison.variants.flatMap(({ item }) => (item ? [item] : []));
    const cover =
      items.find((item) => item.id === comparison.winnerItemId) ||
      items.find((item) => item.url) ||
      items[0];
    if (!cover) return [];
    const title = comparisonTitle(comparison);
    const text = [
      title,
      comparison.prompt,
      ...comparison.variants.map(({ label }) => label),
      ...items.map((item) => item.prompt),
    ]
      .join(" ")
      .toLowerCase();
    if (!words.every((word) => text.includes(word))) return [];
    // The card's thumbs rate the comparison, so the cover shows no rating of its own.
    const companion = items
      .filter((item) => item.id !== cover.id && item.status === "done")
      .map((item) => {
        const source = mediaSource(item);
        const url = source.thumbnailUrl || (item.type === "image" ? source.displayUrl : undefined);
        return { url, item };
      })
      .find(({ url }) => url);
    return [{ comparison, cover: { ...cover, rating: undefined }, companion, title }];
  });
  cards.sort((left, right) => {
    const date = (left.comparison.createdAt || "").localeCompare(right.comparison.createdAt || "");
    const count = left.comparison.variants.length - right.comparison.variants.length;
    const name = left.title.localeCompare(right.title);
    return {
      newest: -date,
      oldest: date,
      most: -count || -date,
      fewest: count || -date,
      name,
      nameReverse: -name,
    }[sort];
  });
  const results = cards.length ? plural(cards.length, "Comparison") : "";
  const [menu, setMenu] = useState<string | null>(null);
  const hold = useHoldToSelect(setMenu);
  const open = (comparison: Comparison) => {
    openedCard = { key: location.key, id: comparison.id, top: window.scrollY };
    void navigate(`/compare/${encodeURIComponent(comparison.id)}`, {
      state: { comparisonSearch: location.search } satisfies ComparisonLocationState,
    });
  };
  useLayoutEffect(() => {
    if (!returning || comparisons.isPending || restored.current === location.key) return;
    const frame = requestAnimationFrame(() => {
      const target = cardGrid.current?.querySelector<HTMLElement>(
        `[data-comparison-id="${CSS.escape(returning.id)}"] [data-media-id]`,
      );
      restored.current = location.key;
      window.scrollTo({ top: returning.top, behavior: "instant" });
      target?.scrollIntoView({ block: "nearest", behavior: "instant" });
      target?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [comparisons.isPending, location.key, returning]);
  return (
    <Stack gap="sm" className={galleryClasses.page}>
      <VisuallyHidden component="h1">Comparisons</VisuallyHidden>
      <div className={toolbarClasses.band}>
        <GalleryToolbar
          view={view}
          query={query}
          onQueryChange={(value) => update("q", value)}
          searchLabel="Search Comparisons"
          results={results || undefined}
          sort={{
            label: "Sort Comparisons",
            groups: [galleryCollectionSortLabels],
            value: sort,
            onChange: setSort,
          }}
          tileSize
          filters={{
            label: "Comparison Filters",
            chips:
              rating === "all"
                ? []
                : [
                    {
                      key: "rating",
                      label: ratingChoices.find(({ value }) => value === rating)!.label,
                      remove: () => update("rating", ""),
                    },
                  ],
            clear: () => update("rating", ""),
            panel: (
              <FilterChoices
                label="Rating"
                data={ratingChoices.filter(({ value }) => value !== "all")}
                value={rating === "all" ? null : rating}
                onChange={(value) => update("rating", value ?? "")}
              />
            ),
          }}
        />
      </div>
      {comparisons.isPending ? (
        <LoadingState fill label="Loading Comparisons" />
      ) : comparisons.error && !comparisons.data ? (
        <Alert color="red" title="Couldn't Load Comparisons">
          <Stack gap="sm" align="flex-start">
            {comparisons.error.message}
            <Button
              size="compact-sm"
              variant="default"
              disabled={comparisons.isFetching}
              onClick={() => void comparisons.refetch()}
            >
              Retry
            </Button>
          </Stack>
        </Alert>
      ) : cards.length ? (
        <SimpleGrid
          ref={cardGrid}
          cols={columns}
          spacing="sm"
          style={{ alignItems: "start" }}
          {...hold.handlers}
        >
          {cards.map(({ comparison, cover, companion, title }) => (
            <CollectionCard
              key={comparison.id}
              title={title}
              details={[
                `${plural(comparison.variants.length, "Variant")}${comparison.winnerItemId ? " · Winner Picked" : ""}`,
              ]}
              trailing={<ComparisonRatingButtons comparison={comparison} />}
              cover={
                <div data-comparison-id={comparison.id}>
                  <MediaTile
                    item={cover}
                    hold={hold}
                    holdId={comparison.id}
                    caption="none"
                    label={`Open Comparison: ${title}`}
                    className={companion ? classes.pairedCover : undefined}
                    style={{
                      aspectRatio: companion
                        ? "4 / 3"
                        : `${cover.width || 1} / ${cover.height || 1}`,
                    }}
                    onOpen={() => open(comparison)}
                    onMenu={() => setMenu(comparison.id)}
                    actions={
                      <>
                        {companion && (
                          <div className={classes.companion}>
                            <img
                              src={companion.url}
                              alt=""
                              loading="lazy"
                              decoding="async"
                              draggable={false}
                            />
                            <VideoDurationBadge duration={videoDuration(companion.item)} />
                          </div>
                        )}
                        <ComparisonActions
                          comparison={comparison}
                          title={title}
                          opened={menu === comparison.id}
                          onOpenedChange={(opened) => setMenu(opened ? comparison.id : null)}
                          onOpen={() => open(comparison)}
                        />
                      </>
                    }
                  />
                </div>
              }
            />
          ))}
        </SimpleGrid>
      ) : (
        <EmptyState fill>
          {query.trim()
            ? "No matches."
            : rating === "liked"
              ? "No liked comparisons."
              : rating === "disliked"
                ? "No disliked comparisons."
                : rating === "unrated"
                  ? "No unrated comparisons."
                  : "No comparisons."}
        </EmptyState>
      )}
    </Stack>
  );
}

/** A comparison tile's menu: More on hover, right-click, the Menu key or holding opens it. */
function ComparisonActions({
  comparison,
  title,
  opened,
  onOpenedChange,
  onOpen,
}: {
  comparison: Comparison;
  title: string;
  opened: boolean;
  onOpenedChange: (opened: boolean) => void;
  onOpen: () => void;
}) {
  const bounds = useActionMenuBounds(opened);
  const rate = useRateComparison(comparison);
  const stage = useStageComparison();
  const again = useMutation({
    mutationFn: () => stage.again(againItems(comparison), comparison.id, { returnToSource: true }),
  });
  const rating = (id: "like" | "dislike") => {
    const value = id === "like" ? "liked" : "disliked";
    const pressed = comparison.rating === value;
    return itemAction(id, {
      pressed,
      disabled: rate.isPending,
      onClick: () => rate.mutate(pressed ? null : value),
    });
  };
  return (
    <Group
      className={tileClasses.actions}
      data-opened={opened || undefined}
      justify="flex-end"
      align="flex-start"
      wrap="nowrap"
    >
      <Menu
        {...bounds}
        opened={opened}
        onChange={onOpenedChange}
        position="bottom-end"
        width={menuWidth}
      >
        <PopupTooltip label="Actions">
          <Menu.Target>
            <ActionIcon
              className={`${tileClasses.control} ${tileClasses.more}`}
              aria-label={`Actions for ${title}`}
              variant="default"
              size={28}
            >
              <icons.more size={16} />
            </ActionIcon>
          </Menu.Target>
        </PopupTooltip>
        <Menu.Dropdown>
          <ActionMenuItems
            groups={[
              [
                { id: "open", label: "Open", icon: icons.compareSideBySide, onClick: onOpen },
                ...(againItems(comparison).length > 1
                  ? [
                      {
                        id: "again",
                        label: "Compare Again",
                        icon: icons.compare,
                        loading: again.isPending,
                        onClick: () => again.mutate(),
                      },
                    ]
                  : []),
              ],
              [rating("like"), rating("dislike")],
            ]}
          />
        </Menu.Dropdown>
      </Menu>
    </Group>
  );
}
