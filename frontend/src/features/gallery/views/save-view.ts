// Save View, offered by the gallery's Show menu and its Filters panel.
import type { StoreGalleryFilterInput } from "../../../api/types.gen";
import {
  choices,
  choose,
  galleryOf,
  transient,
  type Kind,
} from "../../../app/gallery/gallery-state";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { noop, ready } from "../../../queries/client/client";
import { useCollections } from "../../../queries/media/collections";
import { useFamilyName, useModelName } from "../../../queries/models/models";
import { askText, taken } from "../../../ui/dialogs/dialogs";
import { RATINGS } from "../../../ui/filters/filter-popup";
import { filtersChanged, viewIsRating } from "../filters/defaults";
import { isImportedView } from "../filters/facets";
import { RANGES, ratingOf, viewFilters } from "../filters/filters";
import { galleryName } from "./outputs";
import { useSaveView, useViews } from "./queries";

/** The views saved in a gallery, but for those that list what a plugin that is off made. */
export function useGalleryViews(kind: () => Kind) {
  const me = useMe(),
    views = useViews();
  return () =>
    ready(views)?.filter((v) => {
      const f = v.filters as StoreGalleryFilterInput;
      return (
        // One naming several kinds is of Videos, which lists them together.
        (!f.kind || galleryOf(f.kind) === kind()) &&
        (!f.chats || hasPlugin(me, "chat")) &&
        (!f.comparisons || hasPlugin(me, "compare"))
      );
    });
}

export function useSaveViewAs(kind: () => Kind) {
  const c = () => choices(kind());
  const collections = useCollections(),
    familyName = useFamilyName(),
    mine = useGalleryViews(kind),
    modelName = useModelName(),
    saveView = useSaveView();
  const name = () =>
    [
      ready(collections)?.find((x) => `collection:${x.id}` === c().view)?.name,
      ...c().family.map(familyName),
      ...c().model.map(modelName),
      ratingOf(c()) ? RATINGS[ratingOf(c()) as keyof typeof RATINGS] : "",
      c().date ? RANGES[c().date as keyof typeof RANGES].label : "",
      c().q,
    ]
      .filter(Boolean)
      .join(" · ") || galleryName(kind());
  /** Whether a view can hold what shows: not Review's deck, nor one run's, chat's or link's items. */
  const offered = () => {
    const { set, ids, thread, similar } = transient(kind());
    return c().view !== "review" && !(set || ids || thread || similar);
  };
  return {
    offered,
    /** Whether anything is filtered, searched or sorted to save. */
    ready: () =>
      offered() &&
      (!!filtersChanged(kind()) ||
        !!c().q ||
        c().sort !== "newest" ||
        isImportedView(c().view) ||
        viewIsRating(c())),
    ask: () => {
      const of = kind();
      askText({
        title: "Save View",
        label: "Name",
        action: "Save",
        initial: name(),
        refuse: taken(mine()),
        run: (name) =>
          void saveView
            .mutate({ name, filters: viewFilters(of, choices(of)) })
            .then((v) => choose(of, { saved: v.id, edited: undefined }), noop),
      });
    },
  };
}
