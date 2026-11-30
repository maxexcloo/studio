import {
  ActionIcon,
  Alert,
  Button,
  Group,
  Menu,
  SimpleGrid,
  Stack,
  Text,
  VisuallyHidden,
} from "@mantine/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";

import {
  type GalleryCollectionSort,
  galleryCollectionSortLabels,
} from "../../../../shared/gallery-sort";
import { menuWidth } from "../../theme";
import { ActionMenuItems, useActionMenuBounds } from "../../ui/ActionBar";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { plural } from "../../ui/plural";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { FilterChoices } from "../../ui/SectionToolbar";
import { useRemembered } from "../auth/useRemembered";
import { ratingChoices } from "../gallery/GalleryFilters";
import { GalleryToolbar } from "../gallery/GalleryToolbar";
import { itemAction } from "../gallery/itemActions";
import { mediaTitle } from "../gallery/mediaLabels";
import { MediaTile } from "../gallery/MediaTile";
import { useGalleryColumns, useHoldToSelect } from "../gallery/useGalleryLayout";
import { ComparisonRatingButtons, useRateComparison } from "./ComparisonRatingButtons";
import { type Comparison, againItems, comparisonTitle, comparisonsQuery } from "./queries";
import { useStageComparison } from "./variants";

import toolbarClasses from "../../ui/PageToolbar.module.css";
import galleryClasses from "../gallery/GalleryPage.module.css";
import tileClasses from "../gallery/MediaTileActions.module.css";

/**
 * The gallery's Comparisons view: a card per comparison or kept Dream comparison, newest first,
 * opening all its variants.
 */
export function ComparisonList({ view }: { view: ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();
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
    // A run's variants are named by their labels as given, which their set titles title-case.
    const title =
      comparison.axis || comparison.dream
        ? comparisonTitle(comparison)
        : cover.resultSet?.id === comparison.id
          ? comparison.variants.find(({ item }) => item === cover)!.label
          : mediaTitle(cover);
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
    return [{ comparison, cover: { ...cover, rating: undefined }, title }];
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
  const count = { image: 0, video: 0 };
  for (const { comparison } of cards)
    for (const { item } of comparison.variants)
      if (item?.url && (item.type === "image" || item.type === "video")) count[item.type]++;
  const results = [
    count.image && plural(count.image, "Image"),
    count.video && plural(count.video, "Video"),
  ]
    .filter(Boolean)
    .join(" · ");
  // Holding a card's tile opens its menu, which is keyed by the cover's ID.
  const [menu, setMenu] = useState<string | null>(null);
  const hold = useHoldToSelect(
    cards.map(({ cover }) => cover),
    undefined,
    setMenu,
  );
  const open = (comparison: Comparison) =>
    void navigate(`/compare/${encodeURIComponent(comparison.id)}`, {
      state: { comparisonSearch: location.search },
    });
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
      ) : comparisons.error ? (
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
        <SimpleGrid cols={columns} spacing="sm" style={{ alignItems: "start" }} {...hold.handlers}>
          {cards.map(({ comparison, cover, title }) => (
            <Stack key={comparison.id} gap={4} miw={0}>
              <MediaTile
                item={cover}
                hold={hold}
                caption="none"
                label={`Open Comparison: ${title}`}
                style={{ aspectRatio: `${cover.width || 1} / ${cover.height || 1}` }}
                onOpen={() => open(comparison)}
                onMenu={() => setMenu(cover.id)}
                actions={
                  <ComparisonActions
                    comparison={comparison}
                    title={title}
                    opened={menu === cover.id}
                    onOpenedChange={(opened) => setMenu(opened ? cover.id : null)}
                    onOpen={() => open(comparison)}
                  />
                }
              />
              <Group justify="space-between" gap="xs" wrap="nowrap">
                <Stack gap={0} miw={0}>
                  <Text size="sm" fw={500} truncate title={title}>
                    {title}
                  </Text>
                  <Text size="xs" c="dimmed">
                    {plural(comparison.variants.length, "Variant")}
                    {comparison.winnerItemId && " · Winner Picked"}
                  </Text>
                </Stack>
                <ComparisonRatingButtons comparison={comparison} />
              </Group>
            </Stack>
          ))}
        </SimpleGrid>
      ) : (
        <EmptyState fill>
          {rating === "liked"
            ? "No Liked Comparisons"
            : rating === "disliked"
              ? "No Disliked Comparisons"
              : rating === "unrated"
                ? "No Unrated Comparisons"
                : "No Comparisons"}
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
    mutationFn: () => stage.again(againItems(comparison), comparison.id),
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
