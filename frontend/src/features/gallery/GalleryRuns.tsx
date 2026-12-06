import { Alert, Button, SimpleGrid, Stack, VisuallyHidden } from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { api, queries } from "studio-web";
import type { StoreGallerySet } from "studio-web/types";

import { plural } from "../../../shared/plural";
import { EmptyState } from "../../ui/EmptyState";
import { LoadingState } from "../../ui/LoadingState";
import { useRemembered } from "../auth/useRemembered";
import { useProfiles } from "../generation/composer/models";
import type { Kind } from "./galleryState";
import { GalleryToolbar } from "./GalleryToolbar";
import { modelName } from "./MediaDetailsRows";
import { MorePages } from "./MorePages";
import { NameDialog } from "./NameDialog";
import { RunCard, ThreadHeading, runTitle } from "./RunCard";
import { foldRuns } from "./runFolds";
import { useGalleryColumns } from "./useGalleryLayout";

import toolbarClasses from "../../ui/PageToolbar.module.css";
import classes from "./GalleryPage.module.css";

const runSorts = {
  newest: "Newest First",
  oldest: "Oldest First",
  most: "Most Items",
  fewest: "Fewest Items",
  name: "Name A–Z",
  nameReverse: "Name Z–A",
};
type RunSort = keyof typeof runSorts;

/** Where the list was when a run opened, so Back returns to it. */
let returning: { id: string; top: number } | null = null;

/**
 * The Runs view: a card per run of this output's items, those in a row from one chat, MCP
 * conversation, Dream project or comparison under its heading; opening one shows it in the gallery.
 */
export function GalleryRuns({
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
  const [sort, setSort] = useRemembered<RunSort>("gallery-sets-sort", "newest");
  const [renaming, setRenaming] = useState<StoreGallerySet>();
  const { profiles } = useProfiles();
  // The set.updated event retitles the run's card and items.
  const rename = useMutation({
    meta: { inlineError: true },
    mutationFn: ({ id, title }: { id: string; title: string }) =>
      api.request("PUT /api/sets/{set}", { body: { title }, params: { set: id } }),
    onSuccess: () => setRenaming(undefined),
  });
  const filter = { kind, ...(search && { q: search }), ...(sort !== "newest" && { sort }) };
  const listing = useInfiniteQuery(queries.sets(filter));
  const runs = listing.data?.pages.flatMap((page) => page.items ?? []) ?? [];
  const opened = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!returning || listing.isPending) return;
    window.scrollTo({ top: returning.top, behavior: "instant" });
    opened.current?.focus({ preventScroll: true });
    returning = null;
  }, [listing.isPending]);
  return (
    <Stack gap="sm" className={classes.page}>
      <VisuallyHidden component="h1">Runs</VisuallyHidden>
      <div className={toolbarClasses.band}>
        <GalleryToolbar
          view={view}
          query={query}
          onQueryChange={setQuery}
          searchLabel="Search Runs"
          sort={{ label: "Sort Runs", groups: [runSorts], value: sort, onChange: setSort }}
          results={listing.hasNextPage || !runs.length ? undefined : plural(runs.length, "Run")}
          tileSize
        />
      </div>
      {listing.isPending ? (
        <LoadingState fill label="Loading Runs" />
      ) : listing.isError && !listing.data ? (
        <Alert color="red" title="Couldn't Load Runs">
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
      ) : runs.length ? (
        foldRuns(runs).map((fold) => (
          <Stack key={fold.runs[0]!.id} gap="sm">
            {fold.thread && <ThreadHeading run={fold.runs[0]!} count={fold.runs.length} />}
            <SimpleGrid cols={columns} spacing="sm">
              {fold.runs.map((run) => (
                <RunCard
                  key={run.id}
                  run={run}
                  model={run.model && modelName(run, profiles)}
                  inThread={Boolean(fold.thread)}
                  coverRef={returning?.id === run.id ? opened : undefined}
                  open={() => {
                    returning = { id: run.id, top: window.scrollY };
                    onOpen(run);
                  }}
                  rename={() => setRenaming(run)}
                />
              ))}
            </SimpleGrid>
          </Stack>
        ))
      ) : (
        <EmptyState>{search ? "No matches." : "No runs."}</EmptyState>
      )}
      <MorePages listing={listing} results={JSON.stringify(filter)} />
      <NameDialog
        key={renaming?.id ?? ""}
        opened={renaming !== undefined}
        title="Rename Run"
        noun="run"
        initial={renaming ? runTitle(renaming) : ""}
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
