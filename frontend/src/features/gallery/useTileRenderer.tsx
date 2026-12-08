import { useQuery } from "@tanstack/react-query";
import { type MouseEvent, useCallback, useRef, useState } from "react";
import { queries } from "studio-web";
import type { StoreJob, StoreMedia } from "studio-web/types";

import { usePhone } from "../../ui/usePhone";
import { useModelName } from "../generation/composer/models";
import { useQueueControls } from "../shell/useQueueControls";
import type { GalleryEntry } from "./galleryData";
import { GalleryTile } from "./GalleryTile";
import { useItemDialogs } from "./MediaActionsDialogs";
import type { TileSlot } from "./MediaGrid";
import { MediaTileActions } from "./MediaTileActions";
import { type Rating, useRate } from "./rate";
import { useRunningUpscales } from "./upscale";
import type { GallerySelection } from "./useGallerySelection";
import { useHoldToSelect } from "./useHoldToSelect";
import { usePendingVersions } from "./versionPending";
import { WorkTile } from "./WorkTile";

/**
 * The grid's tiles: media with Like, Dislike and ⋯, or unfinished work. A click selects while
 * selecting (or with Ctrl, Cmd or Shift) and otherwise opens; a hold, right-click, the Menu key
 * or Shift+F10 opens the tile's menu, or the selection's menu while selecting. Work has no menu
 * of its own, so there they start selecting with it. The renderer keeps one identity while only
 * the selection or open menu changes, so placed tiles render alone.
 */
export function useTileRenderer({
  entries,
  selection,
  onOpen,
  onSelectionMenu,
}: {
  entries: GalleryEntry[];
  selection: GallerySelection;
  onOpen: (item: StoreMedia) => void;
  onSelectionMenu: (x: number, y: number) => void;
}) {
  const phone = usePhone();
  const captions = useQuery(queries.preferences()).data?.tileCaptions ?? false;
  const caption = phone ? (captions ? "pinned" : "none") : "hover";
  const [menuKey, setMenuKey] = useState<string | null>(null);
  // The item whose menu opened last keeps its dialogs, which outlive the closing menu.
  const [menuItem, setMenuItem] = useState<StoreMedia>();
  const dialogs = useItemDialogs(menuItem);
  const rate = useRate();
  const retry = useQueueControls().retry;
  const upscales = useRunningUpscales();
  const pending = usePendingVersions();
  const modelName = useModelName();
  const latest = useRef({ entries, selection, onOpen, onSelectionMenu, rate, dialogs });
  latest.current = { entries, selection, onOpen, onSelectionMenu, rate, dialogs };
  /** Opens a tile's menu, or closes it with null. */
  const showMenu = useCallback((key: string | null) => {
    setMenuKey(key);
    const entry = latest.current.entries.find((each) => each.key === key);
    if (entry?.type === "media") setMenuItem(entry.item);
  }, []);
  const rateItem = useCallback(
    (item: StoreMedia, rating: Rating) => latest.current.rate(item, rating),
    [],
  );
  const isWork = (key: string) =>
    latest.current.entries.find((entry) => entry.key === key)?.type === "work";
  const hold = useHoldToSelect((key) => {
    const { selection } = latest.current;
    if (!selection.selecting && !isWork(key)) return showMenu(key);
    selection.start();
    selection.toggle([key]);
  });
  const activate = useCallback(
    (key: string, event: MouseEvent, open?: () => void) => {
      if (hold.consumeHold(key)) return event.preventDefault();
      if (latest.current.selection.click(key, event)) return;
      (event.currentTarget as HTMLElement).focus({ preventScroll: true });
      open?.();
    },
    [hold],
  );
  const onActivate = useCallback(
    (item: StoreMedia, event: MouseEvent) =>
      activate(`m${item.id}`, event, () => latest.current.onOpen(item)),
    [activate],
  );
  const onWork = useCallback((key: string, event: MouseEvent) => activate(key, event), [activate]);
  const onWorkMenu = useCallback(
    (key: string, x: number, y: number) => {
      const { selection, onSelectionMenu } = latest.current;
      if (hold.held.current === key) return;
      if (!selection.selected.has(key)) {
        selection.start();
        selection.toggle([key]);
      }
      if (selection.selecting) onSelectionMenu(x, y);
    },
    [hold],
  );
  const onMenu = useCallback(
    (item: StoreMedia, x: number, y: number) => {
      const key = `m${item.id}`;
      const { selection, onSelectionMenu } = latest.current;
      if (hold.held.current === key) return true;
      if (!selection.selecting) {
        showMenu(key);
        return true;
      }
      if (!selection.selected.has(key)) selection.toggle([key]);
      onSelectionMenu(x, y);
      return true;
    },
    [hold, showMenu],
  );
  const onToggle = useCallback(
    (item: StoreMedia) => latest.current.selection.toggle([`m${item.id}`]),
    [],
  );
  const onToggleWork = useCallback((key: string) => latest.current.selection.toggle([key]), []);
  const retryJob = retry.mutate;
  const onRetry = useCallback((job: StoreJob) => retryJob(job.id), [retryJob]);
  const selecting = selection.selecting;
  const selected = selection.selected;
  const retrying = retry.isPending ? retry.variables : undefined;
  /** What each tile shows of the selection, open menu, upscales and retries. */
  const state = useCallback(
    (entry: GalleryEntry) =>
      entry.type === "work"
        ? [selected.has(entry.key), retrying === entry.job.id]
        : [
            selected.has(entry.key),
            menuKey === entry.key,
            upscales.get(entry.item.id),
            pending.has(entry.item.id),
          ],
    [selected, menuKey, upscales, pending, retrying],
  );
  const shown = useRef({ selected, menuKey, upscales, pending, retrying });
  shown.current = { selected, menuKey, upscales, pending, retrying };
  // Reads the state `state` names from `shown`, so it keeps one identity while that state changes.
  const render = useCallback(
    (entry: GalleryEntry, slot: TileSlot) => {
      const { selected, menuKey, upscales, pending, retrying } = shown.current;
      return entry.type === "work" ? (
        <WorkTile
          entryKey={entry.key}
          job={entry.job}
          output={entry.output}
          preview={entry.preview}
          slot={slot}
          selecting={selecting}
          selected={selected.has(entry.key)}
          retrying={retrying === entry.job.id}
          onActivate={onWork}
          onMenu={onWorkMenu}
          onRetry={onRetry}
          onToggle={onToggleWork}
        />
      ) : (
        <GalleryTile
          item={entry.item}
          slot={slot}
          caption={caption}
          detail={modelName(entry.item.model)}
          upscale={upscales.get(entry.item.id)}
          selecting={selecting}
          selected={selected.has(entry.key)}
          onActivate={onActivate}
          onMenu={onMenu}
          onToggle={onToggle}
          actions={(hovered) => (
            <MediaTileActions
              item={entry.item}
              opened={menuKey === entry.key}
              onOpenedChange={(opened) => showMenu(opened ? entry.key : null)}
              dialogs={latest.current.dialogs}
              onSelect={() => {
                latest.current.selection.start();
                latest.current.selection.toggle([entry.key]);
              }}
              rate={rateItem}
              hideMore={phone && caption === "none"}
              held={pending.has(entry.item.id)}
              tips={hovered}
            />
          )}
        />
      );
    },
    [
      selecting,
      caption,
      modelName,
      phone,
      onActivate,
      onMenu,
      onRetry,
      onToggle,
      onToggleWork,
      onWork,
      onWorkMenu,
      rateItem,
      showMenu,
    ],
  );
  return {
    /** The grid's renderer, tile state and pointer handlers. */
    grid: { renderTile: render, tileState: state, handlers: hold.handlers },
    dialogs: dialogs.dialogs,
  };
}
