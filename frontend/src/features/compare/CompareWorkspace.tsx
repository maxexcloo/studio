import { useMantineTheme } from "@mantine/core";
import { type ReactNode, useRef, useState } from "react";
import type { StoreMedia } from "studio-web/types";

import { darkScheme } from "../../theme";
import { ShortcutsPopover } from "../../ui/Shortcuts";
import { usePhone } from "../../ui/usePhone";
import { useSurfaceKeys } from "../../ui/useSurfaceKeys";
import { MediaViewer } from "../gallery/lazyMedia";
import { MediaDetails } from "../gallery/MediaDetails";
import { metaLine } from "../gallery/MediaDetailsRows";
import { compareShortcuts } from "../gallery/shortcuts";
import { ViewerDetails } from "../gallery/ViewerDetails";
import { mediaTitle } from "../gallery/ViewerPicture";
import { useProfiles } from "../generation/composer/models";
import { CompareDock } from "./CompareDock";
import { CompareSplit } from "./CompareSplit";
import { CompareFilmstrip, CompareStage } from "./CompareStage";
import type { Sides } from "./useComparisonSides";

import viewerClasses from "../gallery/MediaViewer.module.css";
import classes from "./ComparePage.module.css";

/**
 * A comparison's sides in the chosen layout over a dark workspace, the selected side's Details
 * and actions in the dock, and the viewer over every side. Saved comparisons and Dream's share it;
 * each brings its header, which places the desktop Shortcuts popover, its verdicts and what Pick does.
 */
export function CompareWorkspace({
  sides,
  winnerId,
  header,
  pick,
  picking = false,
  verdicts,
  saved = false,
  retry,
}: {
  sides: Sides;
  winnerId?: number;
  header: (shortcuts: ReactNode) => ReactNode;
  /** Picks a side, from Pick or 1–9; without it nothing can be picked. */
  pick?: (index: number) => void;
  picking?: boolean;
  /** The selected side's verdicts, before Pick. */
  verdicts?: ReactNode;
  /** A saved comparison's sides keep the gallery's tile actions and Recreate in Composer. */
  saved?: boolean;
  /** Runs a saved comparison's stopped variant again. */
  retry?: { pending: boolean; run: (position: number) => void };
}) {
  const phone = usePhone();
  const theme = useMantineTheme();
  const { profiles } = useProfiles();
  const [details, setDetails] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);
  const [viewing, setViewing] = useState<number>();
  const page = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const detailsButton = useRef<HTMLButtonElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const openedFromDock = useRef(false);
  const side = sides.sides[sides.active];
  const item = side?.item && !side.item.deletedAt ? side.item : undefined;
  const won = Boolean(item && item.id === winnerId);
  const closeDetails = () => {
    setDetails(false);
    detailsButton.current?.focus({ preventScroll: true });
  };
  const choose = (index: number) => {
    sides.select(index);
    const row = track.current;
    row?.scrollTo({ left: index * row.clientWidth, behavior: "instant" });
  };
  const shortcutsId = useSurfaceKeys(page, {
    enabled: viewing === undefined,
    shortcuts: pick && !phone ? { opened: shortcuts, setOpened: setShortcuts } : undefined,
    onEscape: (event) => {
      if (!details || phone) return;
      event.preventDefault();
      closeDetails();
    },
    onKey: (event) => {
      // 1–9 pick that side and 0 the tenth; again clears a winner. Split's zoom keeps 0.
      if (!/^\d$/.test(event.key) || (sides.layout === "split" && event.key === "0")) return;
      const index = (Number(event.key) + 9) % 10;
      if (!pick || !sides.sides[index]) return;
      event.preventDefault();
      choose(index);
      pick(index);
    },
  });
  const open = (shown: StoreMedia, fromDock = false) => {
    openedFromDock.current = fromDock;
    setViewing(shown.id);
  };
  const viewed = sides.shown.find((each) => each.id === viewing);
  return (
    <div ref={page} className={classes.page}>
      {header(
        pick && !phone && (
          <ShortcutsPopover
            id={shortcutsId}
            shortcuts={compareShortcuts}
            opened={shortcuts}
            setOpened={setShortcuts}
            position="bottom-end"
          />
        ),
      )}
      <div className={classes.workspace} data-mantine-color-scheme="dark" style={darkScheme(theme)}>
        <div className={`${viewerClasses.layout} ${classes.board}`}>
          <div className={classes.stage}>
            {sides.layout === "split" ? (
              <CompareSplit sides={sides} winnerId={winnerId} />
            ) : (
              <CompareStage
                sides={sides}
                winnerId={winnerId}
                track={track}
                choose={choose}
                onOpen={open}
                tileActions={saved}
                retry={retry}
              />
            )}
          </div>
          {item && (!phone || details) && (
            <ViewerDetails
              heading={{
                title: mediaTitle(item),
                at: item.createdAt,
                meta: [side.label, metaLine(item, profiles)].filter(Boolean).join(" · "),
              }}
              phone={phone}
              opened={details}
              close={closeDetails}
            >
              <MediaDetails item={item} />
            </ViewerDetails>
          )}
        </div>
        {sides.layout === "scroll" && sides.sides.length > 1 && (
          <CompareFilmstrip sides={sides} choose={choose} />
        )}
        <CompareDock
          side={side}
          won={won}
          phone={phone}
          details={details}
          picking={picking}
          recreate={saved}
          verdicts={verdicts}
          detailsButton={detailsButton}
          openButton={openButton}
          onDetails={() => (details ? closeDetails() : setDetails(true))}
          onOpen={(shown) => open(shown, true)}
          onPick={pick && (() => pick(sides.active))}
        />
      </div>
      {viewed && (
        <MediaViewer
          item={viewed}
          items={sides.shown}
          navigate={(next) => setViewing(next.id)}
          close={() => setViewing(undefined)}
          sides={{
            label: (shown) => sides.sides.find((each) => each.item?.id === shown.id)?.label ?? "",
            together: sides.shown.length <= 3 && sides.shown.every((each) => each.kind === "image"),
          }}
          onReturnFocus={(shown) => {
            const index = sides.sides.findIndex((each) => each.item?.id === shown.id);
            if (index < 0) return;
            choose(index);
            requestAnimationFrame(() => {
              const tile = page.current?.querySelector<HTMLElement>(
                `[data-media-id="m${shown.id}"]`,
              );
              (openedFromDock.current ? openButton.current : (tile ?? openButton.current))?.focus({
                preventScroll: true,
              });
            });
          }}
        />
      )}
    </div>
  );
}
