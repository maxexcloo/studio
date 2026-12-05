import { Alert, Button, Group, Stack, useMantineTheme } from "@mantine/core";
import { type InfiniteData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation, useParams } from "react-router";
import { type ComparisonPage, compareKeys, compareQueries } from "studio-web/compare";
import type { StoreMedia } from "studio-web/types";

import { darkScheme } from "../../theme";
import { LoadingState } from "../../ui/LoadingState";
import { useFailureBanner } from "../../ui/useFailureBanner";
import { usePhone } from "../../ui/usePhone";
import { useSurfaceKeys } from "../../ui/useSurfaceKeys";
import { MediaViewer } from "../gallery/lazyMedia";
import { MediaDetails } from "../gallery/MediaDetails";
import { metaLine } from "../gallery/MediaDetailsRows";
import { ViewerDetails } from "../gallery/ViewerDetails";
import { galleryViewPath } from "../gallery/viewerLink";
import { mediaTitle } from "../gallery/ViewerPicture";
import { useProfiles } from "../generation/composer/models";
import { CompareDock } from "./CompareDock";
import { CompareHeader } from "./CompareHeader";
import { CompareSplit } from "./CompareSplit";
import { CompareFilmstrip, CompareStage } from "./CompareStage";
import { type Comparison, archived } from "./comparisons";
import { useComparisonMenu } from "./useComparisonMenu";
import { useComparisonSides } from "./useComparisonSides";

import viewerClasses from "../gallery/MediaViewer.module.css";
import classes from "./ComparePage.module.css";

/** One comparison, `/compare/:id`; each visit starts afresh at the top. */
export function ComparePage() {
  const id = Number(useParams().id);
  const { key } = useLocation();
  const client = useQueryClient();
  const comparison = useQuery({
    ...compareQueries.comparison(id),
    // The list's entry shows at once while the comparison loads.
    placeholderData: () =>
      client
        .getQueriesData<InfiniteData<ComparisonPage>>({ queryKey: [...compareKeys.all, "list"] })
        .flatMap(([, data]) => data?.pages.flatMap((page) => page.comparisons ?? []) ?? [])
        .find((each) => each.id === id),
  });
  useFailureBanner(comparison.isRefetchError ? comparison.error : null);
  useLayoutEffect(() => {
    window.scrollTo({ top: 0, behavior: "instant" });
  }, [key]);
  if (comparison.isPending) return <LoadingState fill label="Loading Comparison" />;
  if (!comparison.data)
    return (
      <Alert color="red" title="Couldn't Load the Comparison">
        <Stack gap="sm" align="flex-start">
          {comparison.error?.message}
          <Group gap="xs">
            <Button
              component={Link}
              to={galleryViewPath("image", "comparisons")}
              size="compact-sm"
              variant="subtle"
            >
              Back to Comparisons
            </Button>
            <Button
              size="compact-sm"
              variant="default"
              disabled={comparison.isFetching}
              onClick={() => void comparison.refetch()}
            >
              Retry
            </Button>
          </Group>
        </Stack>
      </Alert>
    );
  return <Workspace key={key} comparison={comparison.data} />;
}

/**
 * The comparison's sides in the chosen layout over a dark workspace, the selected side's Details
 * and actions in the dock, and the viewer over every side.
 */
function Workspace({ comparison }: { comparison: Comparison }) {
  const phone = usePhone();
  const theme = useMantineTheme();
  const { profiles } = useProfiles();
  const sides = useComparisonSides(comparison, phone);
  const menu = useComparisonMenu();
  const [details, setDetails] = useState(false);
  const [viewing, setViewing] = useState<number>();
  const page = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const detailsButton = useRef<HTMLButtonElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const openedFromDock = useRef(false);
  const side = sides.sides[sides.active];
  const item = side?.item && !side.item.deletedAt ? side.item : undefined;
  const won = Boolean(item && item.id === comparison.winnerId);
  const closeDetails = () => {
    setDetails(false);
    detailsButton.current?.focus({ preventScroll: true });
  };
  const choose = (index: number) => {
    sides.select(index);
    const row = track.current;
    row?.scrollTo({ left: index * row.clientWidth, behavior: "instant" });
  };
  useSurfaceKeys(page, {
    enabled: viewing === undefined,
    onEscape: (event) => {
      if (!details || phone) return;
      event.preventDefault();
      closeDetails();
    },
    onKey: (event) => {
      // 1–9 pick that side as the winner and 0 the tenth; again clears it. Split's zoom keeps 0.
      if (!/^\d$/.test(event.key) || (sides.layout === "split" && event.key === "0")) return;
      const index = (Number(event.key) + 9) % 10;
      if (archived(comparison) || !sides.sides[index]) return;
      event.preventDefault();
      choose(index);
      sides.pick(index);
    },
  });
  const open = (shown: StoreMedia, fromDock = false) => {
    openedFromDock.current = fromDock;
    setViewing(shown.id);
  };
  const viewed = sides.shown.find((each) => each.id === viewing);
  return (
    <div ref={page} className={classes.page}>
      <CompareHeader
        comparison={comparison}
        layout={sides.layout}
        canSplit={sides.canSplit}
        onLayout={sides.changeLayout}
        menu={menu}
      />
      <div className={classes.workspace} data-mantine-color-scheme="dark" style={darkScheme(theme)}>
        <div className={`${viewerClasses.layout} ${classes.board}`}>
          <div className={classes.stage}>
            {sides.layout === "split" ? (
              <CompareSplit sides={sides} winnerId={comparison.winnerId} />
            ) : (
              <CompareStage
                sides={sides}
                winnerId={comparison.winnerId}
                track={track}
                choose={choose}
                onOpen={open}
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
          picking={sides.picking}
          archived={archived(comparison)}
          detailsButton={detailsButton}
          openButton={openButton}
          onDetails={() => (details ? closeDetails() : setDetails(true))}
          onOpen={(shown) => open(shown, true)}
          onPick={() => sides.pick(sides.active)}
        />
      </div>
      {menu.dialogs}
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
