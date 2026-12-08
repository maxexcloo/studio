import { useQueries, useQuery } from "@tanstack/react-query";
import { type Ref, useState } from "react";
import { type MediaFilter, queries } from "studio-web";

import { ViewMenu } from "../../ui/ViewMenu";
import { useAccount } from "../auth/AccountGate";
import { useGalleryExport } from "./GalleryExport";
import {
  type GalleryChoice,
  type Kind,
  type ShownChoice,
  filterOf,
  homeChoice,
  summaryFilter,
} from "./galleryState";
import { useSavedViews } from "./SavedViews";
import { useReviewFilters } from "./useGalleryChoice";
import { type GalleryListing, routeFilter } from "./useGalleryListing";
import type { GalleryRouteView } from "./viewerLink";

/** A built-in view, a saved one (`saved:` and its ID) or a collection (`collection:`). */
export type GalleryView =
  | "gallery"
  | "trash"
  | "uploads"
  | Exclude<GalleryRouteView, "chats">
  | `collection:${string}`
  | `saved:${string}`;

const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** How many items each built-in list holds, read once the menu opens, by the lists' own filters. */
function useCounts(kind: Kind, wanted: boolean) {
  const [reviewChoices] = useReviewFilters();
  const home = {
    ...homeChoice("newest"),
    kind,
    strictness: "similar" as const,
    transient: {},
    trash: false,
  };
  const lists: MediaFilter[] = [
    filterOf(home),
    filterOf({ ...home, uploads: true }),
    filterOf({ ...home, trash: true }),
    routeFilter({ ...home, filters: reviewChoices }, "review"),
  ].map(summaryFilter);
  const counts = useQueries({
    queries: lists.map((filter) => ({
      ...queries.timeline({ ...filter, period: "month", timeZone }),
      enabled: wanted,
    })),
  });
  const [gallery, uploads, trash, review] = counts.map((count) =>
    count.data?.reduce((sum, each) => sum + each.items, 0),
  );
  return { gallery, review, trash, uploads };
}

/**
 * The gallery's view menu: Gallery, Uploads and Trash; Comparisons, Review and Sets; saved views
 * and collections; with Save, Update, Rename and Delete for saved views, and Export Gallery….
 */
export function useGalleryViews({
  choice,
  listing,
  route,
  chipLabels,
  selecting,
  onChange,
  ref,
}: {
  choice: GalleryChoice;
  listing: GalleryListing;
  route: GalleryRouteView | undefined;
  chipLabels: string[];
  selecting: boolean;
  onChange: (view: GalleryView, saved?: ShownChoice) => void;
  ref: Ref<HTMLButtonElement>;
}) {
  const [wanted, setWanted] = useState(false);
  const counts = useCounts(choice.kind, wanted);
  const saved = useSavedViews(choice, chipLabels);
  const exporter = useGalleryExport(listing.filter, listing.timeline.total, choice.kind);
  const collections = useQuery(queries.collections()).data ?? [];
  const plugins = useAccount().data?.enabledPlugins;
  // Comparisons holds the Compare plugin's and Dream's.
  const comparing = Boolean(plugins?.includes("compare") || plugins?.includes("dream"));
  const { transient } = choice;
  // Trash and Uploads are routes too, but a saved view may show Uploads narrowed.
  const value: GalleryView =
    route === "comparisons" || route === "review" || route === "runs" || route === "trash"
      ? route
      : transient.collection
        ? `collection:${transient.collection}`
        : saved.current
          ? `saved:${saved.current}`
          : choice.uploads
            ? "uploads"
            : "gallery";
  const menu = (
    <ViewMenu<GalleryView>
      label="Gallery View"
      ref={ref}
      onOpen={() => setWanted(true)}
      value={value}
      groups={[
        [
          { value: "gallery", label: "Gallery", count: counts.gallery },
          { value: "uploads", label: "Uploads", count: counts.uploads },
          { value: "trash", label: "Trash", count: counts.trash },
        ],
        [
          ...(comparing ? [{ value: "comparisons" as const, label: "Comparisons" }] : []),
          { value: "review", label: "Review", disabled: selecting, count: counts.review },
          { value: "runs", label: "Runs" },
        ],
        ...(saved.choices.length ? [saved.choices] : []),
        ...(collections.length
          ? [
              collections.map((collection) => ({
                value: `collection:${collection.id}` as const,
                label: collection.name,
                count: collection.count,
              })),
            ]
          : []),
      ]}
      actions={[
        ...((route && route !== "uploads") || transient.collection ? [] : saved.actions),
        ...(route ? [] : [exporter.action]),
      ]}
      onChange={(next) => onChange(next, next.startsWith("saved:") ? saved.open(next) : undefined)}
    />
  );
  const dialogs = (
    <>
      {saved.dialogs}
      {exporter.dialog}
    </>
  );
  return { menu, dialogs, value };
}
