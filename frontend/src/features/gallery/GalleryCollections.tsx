import {
  Alert,
  Anchor,
  AspectRatio,
  Button,
  Center,
  Image,
  SimpleGrid,
  Stack,
  VisuallyHidden,
} from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { useInfiniteQuery } from "@tanstack/react-query";
import { type ReactNode, useLayoutEffect, useRef } from "react";

import type { GalleryFilterValues } from "../../../../shared/gallery-filters";
import {
  type GalleryCollectionSort,
  galleryCollectionSortLabels,
} from "../../../../shared/gallery-sort";
import { type MediaKind, videoPosterUrl } from "../../../../shared/media";
import { plural } from "../../../../shared/plural";
import { formatDateTime } from "../../ui/dates";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { useAccount } from "../auth/AccountGate";
import { useRemembered } from "../auth/useRemembered";
import { chatConversationPath } from "../chat/links";
import { CollectionCard } from "./CollectionCard";
import { GalleryFilterPanel, emptyGalleryFilters, useActiveFilters } from "./GalleryFilters";
import { GalleryToolbar } from "./GalleryToolbar";
import { videoDuration } from "./mediaLabels";
import { MorePages } from "./MorePages";
import { type CollectionGroup, type GalleryCollection, galleryCollectionsQuery } from "./queries";
import { useGalleryColumns } from "./useGalleryLayout";
import { VideoDurationBadge } from "./VideoDurationBadge";
import { type GalleryState, galleryPath } from "./viewerLink";

import toolbarClasses from "../../ui/PageToolbar.module.css";
import classes from "./GalleryPage.module.css";

export interface CollectionReturn {
  id: string;
  top: number;
}

export function GalleryCollections({
  kind,
  group,
  query,
  onQueryChange,
  filters,
  onFiltersChange,
  view,
  returning,
  onRestore,
  onOpen,
}: {
  kind: MediaKind;
  group: CollectionGroup;
  query: string;
  onQueryChange: (query: string) => void;
  filters: GalleryFilterValues;
  onFiltersChange: (filters: GalleryFilterValues) => void;
  view: ReactNode;
  returning?: CollectionReturn;
  onRestore: () => void;
  onOpen: (
    collection: GalleryCollection,
    scope: Pick<GalleryState, "chat" | "set">,
    filters: GalleryFilterValues,
  ) => void;
}) {
  const { columns } = useGalleryColumns();
  const chatUrl = useAccount().data?.chatUrl;
  const [search] = useDebouncedValue(query.trim(), 250);
  const [sort, setSort] = useRemembered<GalleryCollectionSort>(`gallery-${group}-sort`, "newest");
  const chips = useActiveFilters({ kind, value: filters, onChange: onFiltersChange });
  const listing = useInfiniteQuery(galleryCollectionsQuery(kind, group, search, sort, filters));
  const title = group === "chats" ? "Chats" : "Sets";
  const searchLabel = `Search ${title}`;
  const selected = useRef<HTMLAnchorElement>(null);
  const collections = listing.data?.pages.flatMap((page) => page.collections) ?? [];
  const count = listing.data?.pages[0]?.total;
  useLayoutEffect(() => {
    if (!returning || listing.isPending) return;
    window.scrollTo({ top: returning.top, behavior: "instant" });
    selected.current?.focus({ preventScroll: true });
    onRestore();
  }, [returning, listing.isPending, onRestore]);

  return (
    <Stack gap="sm" className={classes.page}>
      <VisuallyHidden component="h1">{title}</VisuallyHidden>
      <div className={toolbarClasses.band}>
        <GalleryToolbar
          view={view}
          query={query}
          onQueryChange={onQueryChange}
          searchLabel={searchLabel}
          sort={{
            label: `Sort ${title}`,
            groups: [galleryCollectionSortLabels],
            value: sort,
            onChange: setSort,
          }}
          results={count ? plural(count, group === "chats" ? "Chat" : "Set") : undefined}
          filters={{
            label: "Gallery Filters",
            chips,
            clear: () => onFiltersChange(emptyGalleryFilters),
            panel: (
              <GalleryFilterPanel
                kind={kind}
                value={filters}
                onChange={onFiltersChange}
                rating
                viewed
                mediaFacets={false}
              />
            ),
          }}
          tileSize
        />
      </div>
      {listing.isPending ? (
        <LoadingState fill label={`Loading ${title}`} />
      ) : listing.isError && !listing.data ? (
        <Alert color="red" title={`Couldn't Load ${title}`}>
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
      ) : collections.length ? (
        <SimpleGrid cols={columns} spacing="sm">
          {collections.map((collection) => {
            const { id, title, subject, count, at, url, thumbnailUrl } = collection;
            const cover = thumbnailUrl || (kind === "image" ? url : videoPosterUrl(url));
            const scope = { [group === "chats" ? "chat" : "set"]: id };
            return (
              <CollectionCard
                key={id}
                title={title}
                titleLink={group === "chats" && chatUrl ? chatConversationPath(id) : null}
                details={[
                  subject,
                  plural(count, kind === "image" ? "Image" : "Video"),
                  at !== null && (
                    <time dateTime={new Date(at).toISOString()}>{formatDateTime(at)}</time>
                  ),
                ].filter(Boolean)}
                cover={
                  <Anchor
                    ref={returning?.id === id ? selected : undefined}
                    href={`${galleryPath(kind)}?${new URLSearchParams(scope)}`}
                    aria-label={group === "chats" ? `View Results for ${title}` : title}
                    display="block"
                    pos="relative"
                    onClick={(event) => {
                      if (
                        event.button ||
                        event.metaKey ||
                        event.ctrlKey ||
                        event.shiftKey ||
                        event.altKey
                      )
                        return;
                      event.preventDefault();
                      onOpen(collection, scope, filters);
                    }}
                  >
                    <AspectRatio
                      ratio={16 / 10}
                      bg="var(--mantine-color-default-hover)"
                      style={{ borderRadius: "var(--mantine-radius-lg)", overflow: "hidden" }}
                    >
                      {cover ? (
                        <Image src={cover} alt="" loading="lazy" />
                      ) : (
                        <Center c="dimmed">
                          {kind === "image" ? <icons.image size={24} /> : <icons.video size={24} />}
                        </Center>
                      )}
                    </AspectRatio>
                    <VideoDurationBadge duration={videoDuration({ ...collection, type: kind })} />
                  </Anchor>
                }
              />
            );
          })}
        </SimpleGrid>
      ) : (
        <EmptyState>{search ? "No matches." : `No ${title.toLowerCase()}.`}</EmptyState>
      )}
      <MorePages listing={listing} results={JSON.stringify([kind, group, search, sort])} />
    </Stack>
  );
}
