import {
  Alert,
  AspectRatio,
  Button,
  Card,
  Center,
  Group,
  Image,
  SimpleGrid,
  Stack,
  Text,
  Tooltip,
  VisuallyHidden,
} from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

import {
  type GalleryCollectionSort,
  galleryCollectionSortLabels,
} from "../../../../shared/gallery-sort";
import { videoPosterUrl } from "../../../../shared/media";
import type { MediaKind } from "../../types";
import { formatDateTime } from "../../ui/dates";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { plural } from "../../ui/plural";
import { SearchInput } from "../../ui/SearchInput";
import { SortMenu } from "../../ui/SortMenu";
import { usePhone } from "../../ui/usePhone";
import { useRemembered } from "../auth/useRemembered";
import { iconChipProps } from "../generation/chip";
import { MorePages } from "./MorePages";
import { type CollectionGroup, type GalleryCollection, galleryCollectionsQuery } from "./queries";
import { useGalleryColumns } from "./useGalleryLayout";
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
  view,
  returning,
  onRestore,
  onOpen,
}: {
  kind: MediaKind;
  group: CollectionGroup;
  query: string;
  onQueryChange: (query: string) => void;
  view: ReactNode;
  returning?: CollectionReturn;
  onRestore: () => void;
  onOpen: (collection: GalleryCollection, scope: Pick<GalleryState, "chat" | "set">) => void;
}) {
  const phone = usePhone();
  const { columns } = useGalleryColumns();
  const [searchOpen, setSearchOpen] = useState(Boolean(query));
  const [search] = useDebouncedValue(query.trim(), 250);
  const [sort, setSort] = useRemembered<GalleryCollectionSort>(`gallery-${group}-sort`, "newest");
  const listing = useInfiniteQuery(galleryCollectionsQuery(kind, group, search, sort));
  const title = group === "chats" ? "Chats" : "Sets";
  const searchLabel = `Search ${title}`;
  const selected = useRef<HTMLAnchorElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const collections = listing.data?.pages.flatMap((page) => page.collections) ?? [];
  useLayoutEffect(() => {
    if (!returning || listing.isPending) return;
    window.scrollTo({ top: returning.top, behavior: "instant" });
    selected.current?.focus({ preventScroll: true });
    onRestore();
  }, [returning, listing.isPending, onRestore]);

  const searchField = (
    <SearchInput
      aria-label={searchLabel}
      value={query}
      flex={1}
      maw={360}
      ref={searchInput}
      onChange={(event) => onQueryChange(event.currentTarget.value)}
      onClear={() => onQueryChange("")}
      onClose={
        phone
          ? () => {
              setSearchOpen(false);
              onQueryChange("");
              requestAnimationFrame(() => searchButton.current?.focus());
            }
          : undefined
      }
    />
  );
  return (
    <Stack gap="sm" className={classes.page}>
      <VisuallyHidden component="h1">{title}</VisuallyHidden>
      <div className={toolbarClasses.band}>
        <Group gap="xs" mih={44} wrap="nowrap">
          {view}
          {!phone
            ? searchField
            : !searchOpen && (
                <Tooltip label={searchLabel}>
                  <Button
                    {...iconChipProps}
                    aria-label={searchLabel}
                    ref={searchButton}
                    onClick={() => {
                      setSearchOpen(true);
                      requestAnimationFrame(() => searchInput.current?.focus());
                    }}
                  >
                    <Search size={16} />
                  </Button>
                </Tooltip>
              )}
          <SortMenu
            label={`Sort ${title}`}
            groups={[galleryCollectionSortLabels]}
            value={sort}
            onChange={setSort}
            withinPortal
          />
        </Group>
        {phone && searchOpen && searchField}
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
        <SimpleGrid cols={Math.min(columns, 4)} spacing="sm">
          {collections.map((collection) => {
            const { id, title, subject, count, at, url, thumbnailUrl } = collection;
            const cover = thumbnailUrl || (kind === "image" ? url : videoPosterUrl(url));
            const scope = { [group === "chats" ? "chat" : "set"]: id };
            return (
              <Card
                key={id}
                component="a"
                ref={returning?.id === id ? selected : undefined}
                href={`${galleryPath(kind)}?${new URLSearchParams(scope)}`}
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
                  onOpen(collection, scope);
                }}
                withBorder
                p="sm"
              >
                <Card.Section>
                  <AspectRatio ratio={16 / 10} bg="var(--mantine-color-default-hover)">
                    {cover ? (
                      <Image src={cover} alt="" loading="lazy" />
                    ) : (
                      <Center c="dimmed">
                        {kind === "image" ? <icons.image size={24} /> : <icons.video size={24} />}
                      </Center>
                    )}
                  </AspectRatio>
                </Card.Section>
                <Text fw={600} lineClamp={2} mt="xs">
                  {title}
                </Text>
                {subject && (
                  <Text size="sm" c="dimmed" lineClamp={1}>
                    {subject}
                  </Text>
                )}
                <Text size="xs" c="dimmed">
                  {plural(count, kind === "image" ? "Image" : "Video")}
                </Text>
                {at !== null && (
                  <Text component="time" dateTime={new Date(at).toISOString()} size="xs" c="dimmed">
                    {formatDateTime(at)}
                  </Text>
                )}
              </Card>
            );
          })}
        </SimpleGrid>
      ) : (
        <EmptyState>{search ? `No Matching ${title}` : `No ${title}`}</EmptyState>
      )}
      <MorePages listing={listing} results={JSON.stringify([kind, group, search, sort])} />
    </Stack>
  );
}
