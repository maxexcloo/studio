import { type KeyboardEvent, useCallback, useRef, useState } from "react";

import type { MediaItem } from "../../../../shared/media";
import { GallerySelectionBar } from "./GallerySelectionBar";
import { MediaTileActions } from "./MediaTileActions";
import { galleryPage } from "./queries";
import type { useGalleryListing } from "./useGalleryListing";
import type { useGalleryRoute } from "./useGalleryRoute";
import { useGallerySelection } from "./useGallerySelection";
import { useRate } from "./useMediaRating";
import { useTryAgain } from "./useTryAgain";

export function useGallerySelectionController(
  { captions, query, search }: ReturnType<typeof useGalleryRoute>,
  { gallery, listing, loaded, scope }: ReturnType<typeof useGalleryListing>,
  phone: boolean,
) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const selection = useGallerySelection(loaded, scope, {
    complete: !gallery.hasNextPage && !gallery.hasPreviousPage,
    ready: Boolean(gallery.data) && !gallery.isPlaceholderData && query === search,
    load: async (match, signal) =>
      (await galleryPage(listing, "", signal, { selection: match })).items,
  });
  // Uploads alone already has its own control in the toolbar.
  const tryAgain = useTryAgain(loaded);
  // Phones without captions hold a tile for its menu instead of showing More.
  const hideMore = phone && !captions;
  const { toggle } = selection;
  const rate = useRate();
  const renderTileActions = useCallback(
    (item: MediaItem, opened: boolean, onOpenedChange: (opened: boolean) => void) => (
      <MediaTileActions
        item={item}
        opened={opened}
        onOpenedChange={onOpenedChange}
        onSelect={() => toggle([item])}
        rate={rate}
        hideMore={hideMore}
        compactItem
      />
    ),
    [hideMore, toggle, rate],
  );
  const openSelectionMenu = useCallback((x: number, y: number) => setMenu({ x, y }), []);
  const tryAgainItem = useCallback(
    (item: MediaItem) => tryAgain([item.jobId || ""]).then(() => undefined),
    [tryAgain],
  );
  const selectionButton = useRef<HTMLButtonElement>(null);
  function doneSelecting() {
    selection.end();
    setMenu(null);
    requestAnimationFrame(() => selectionButton.current?.focus());
  }
  const selectionBar = selection.selecting && (
    <GallerySelectionBar
      selection={{ ...selection, end: doneSelecting }}
      tryAgain={tryAgain}
      menu={menu}
      onMenuClose={() => setMenu(null)}
    />
  );

  function onSelectionKey(event: KeyboardEvent<HTMLDivElement>) {
    if (
      !event.defaultPrevented &&
      !(event.target as Element).closest('[role="dialog"]') &&
      (event.metaKey || event.ctrlKey) &&
      event.key.toLowerCase() === "a" &&
      !(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
    ) {
      event.preventDefault();
      void selection.selectMatching("all");
    }
  }
  return {
    selection,
    selectionBar,
    selectionButton,
    doneSelecting,
    onSelectionKey,
    openSelectionMenu,
    tryAgainItem,
    renderTileActions,
  };
}
