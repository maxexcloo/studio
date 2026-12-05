import {
  Alert,
  Anchor,
  AspectRatio,
  Button,
  Center,
  Image,
  SimpleGrid,
  ActionIcon,
  Stack,
  Tooltip,
  VisuallyHidden,
} from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { api, queries } from "studio-web";
import type { StoreGallerySet } from "studio-web/types";

import { plural } from "../../../shared/plural";
import { formatDateTime } from "../../ui/dates";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { useRemembered } from "../auth/useRemembered";
import { mediaThumb } from "../generation/composer/referenceMedia";
import { CollectionCard } from "./CollectionCard";
import type { Kind } from "./galleryState";
import { GalleryToolbar } from "./GalleryToolbar";
import { MorePages } from "./MorePages";
import { NameDialog } from "./NameDialog";
import { useGalleryColumns } from "./useGalleryLayout";

import toolbarClasses from "../../ui/PageToolbar.module.css";
import classes from "./GalleryPage.module.css";

const setSorts = {
  newest: "Newest First",
  oldest: "Oldest First",
  most: "Most Items",
  fewest: "Fewest Items",
  name: "Name A–Z",
  nameReverse: "Name Z–A",
};
type SetSort = keyof typeof setSorts;

const setTitle = (set: StoreGallerySet) => set.title || set.name || "Untitled Set";

/** Where the list was when a set opened, so Back returns to it. */
let returning: { id: string; top: number } | null = null;

/** The Sets view: a card per set of this output's items; opening one shows it in the gallery. */
export function GallerySets({
  kind,
  view,
  onOpen,
}: {
  kind: Kind;
  view: ReactNode;
  onOpen: (set: StoreGallerySet) => void;
}) {
  const { columns } = useGalleryColumns();
  const [query, setQuery] = useState("");
  const [search] = useDebouncedValue(query.trim(), 250);
  const [sort, setSort] = useRemembered<SetSort>("gallery-sets-sort", "newest");
  const [renaming, setRenaming] = useState<StoreGallerySet>();
  // The set.updated event retitles the set's card and items.
  const rename = useMutation({
    meta: { inlineError: true },
    mutationFn: ({ id, title }: { id: string; title: string }) =>
      api.request("PUT /api/sets/{set}", { body: { title }, params: { set: id } }),
    onSuccess: () => setRenaming(undefined),
  });
  const filter = { kind, ...(search && { q: search }), ...(sort !== "newest" && { sort }) };
  const listing = useInfiniteQuery(queries.sets(filter));
  const sets = listing.data?.pages.flatMap((page) => page.items ?? []) ?? [];
  const opened = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!returning || listing.isPending) return;
    window.scrollTo({ top: returning.top, behavior: "instant" });
    opened.current?.focus({ preventScroll: true });
    returning = null;
  }, [listing.isPending]);
  return (
    <Stack gap="sm" className={classes.page}>
      <VisuallyHidden component="h1">Sets</VisuallyHidden>
      <div className={toolbarClasses.band}>
        <GalleryToolbar
          view={view}
          query={query}
          onQueryChange={setQuery}
          searchLabel="Search Sets"
          sort={{ label: "Sort Sets", groups: [setSorts], value: sort, onChange: setSort }}
          results={listing.hasNextPage || !sets.length ? undefined : plural(sets.length, "Set")}
          tileSize
        />
      </div>
      {listing.isPending ? (
        <LoadingState fill label="Loading Sets" />
      ) : listing.isError && !listing.data ? (
        <Alert color="red" title="Couldn't Load Sets">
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
      ) : sets.length ? (
        <SimpleGrid cols={columns} spacing="sm">
          {sets.map((set) => (
            <CollectionCard
              key={set.id}
              title={setTitle(set)}
              trailing={
                <Tooltip label="Rename Set…">
                  <ActionIcon
                    aria-label={`Rename ${setTitle(set)}`}
                    variant="subtle"
                    color="gray"
                    size="sm"
                    onClick={() => setRenaming(set)}
                  >
                    <icons.rename size={14} />
                  </ActionIcon>
                </Tooltip>
              }
              details={[
                plural(set.members, "Item"),
                <time key="latest" dateTime={new Date(set.latest).toISOString()}>
                  {formatDateTime(set.latest)}
                </time>,
              ]}
              cover={
                <Anchor
                  ref={returning?.id === set.id ? opened : undefined}
                  component="button"
                  aria-label={setTitle(set)}
                  display="block"
                  w="100%"
                  onClick={() => {
                    returning = { id: set.id, top: window.scrollY };
                    onOpen(set);
                  }}
                >
                  <AspectRatio
                    ratio={16 / 10}
                    bg="var(--mantine-color-default-hover)"
                    style={{ borderRadius: "var(--mantine-radius-lg)", overflow: "hidden" }}
                  >
                    {set.cover ? (
                      <Image src={mediaThumb(set.cover)} alt="" loading="lazy" />
                    ) : (
                      <Center c="dimmed">
                        {set.hasVideo ? <icons.video size={24} /> : <icons.image size={24} />}
                      </Center>
                    )}
                  </AspectRatio>
                </Anchor>
              }
            />
          ))}
        </SimpleGrid>
      ) : (
        <EmptyState>{search ? "No matches." : "No sets."}</EmptyState>
      )}
      <MorePages listing={listing} results={JSON.stringify(filter)} />
      <NameDialog
        key={renaming?.id ?? ""}
        opened={renaming !== undefined}
        title="Rename Set"
        noun="set"
        initial={renaming ? setTitle(renaming) : ""}
        pending={rename.isPending}
        error={rename.error?.message}
        taken={() => false}
        onSave={(title) => renaming && rename.mutate({ id: renaming.id, title })}
        onClose={() => {
          setRenaming(undefined);
          rename.reset();
        }}
      />
    </Stack>
  );
}
