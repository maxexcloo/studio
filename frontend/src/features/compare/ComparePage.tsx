import {
  ActionIcon,
  Alert,
  Anchor,
  Button,
  Group,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Text,
  Title,
  Tooltip,
  UnstyledButton,
  useMantineTheme,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Check } from "lucide-react";
import { type CSSProperties, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";

import type { MediaItem } from "../../../../shared/media";
import { plural } from "../../../../shared/plural";
import { modelKeyName } from "../../../../shared/profiles";
import { api } from "../../api";
import { darkScheme } from "../../theme";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { layerAbove } from "../../ui/popupClicks";
import { useFailureBanner } from "../../ui/useFailureBanner";
import { usePhone } from "../../ui/usePhone";
import { useRemembered } from "../auth/useRemembered";
import { inboxQuery } from "../dream/queries";
import { itemAction } from "../gallery/itemActions";
import { MediaComparison, MediaViewer } from "../gallery/lazyMedia";
import type { ComparisonImage } from "../gallery/MediaComparison";
import { videoDuration } from "../gallery/mediaLabels";
import { mediaSource } from "../gallery/mediaSource";
import { MediaTile } from "../gallery/MediaTile";
import { MediaTileActions } from "../gallery/MediaTileActions";
import { galleryKey } from "../gallery/queries";
import { useHoldToSelect } from "../gallery/useGalleryLayout";
import { useRate } from "../gallery/useMediaRating";
import { useTryAgain } from "../gallery/useTryAgain";
import { VideoDurationBadge } from "../gallery/VideoDurationBadge";
import { ViewerDetails } from "../gallery/ViewerDetails";
import { type GalleryState, galleryPath, galleryViewPath } from "../gallery/viewerLink";
import { backendLabel } from "../generation/payload";
import { ComparisonRatingButtons } from "./ComparisonRatingButtons";
import {
  type Comparison,
  type ComparisonLocationState,
  againItems,
  comparisonQuery,
  comparisonTitle,
  comparisonsQuery,
} from "./queries";
import { useStageComparison } from "./variants";

import viewerClasses from "../gallery/MediaViewer.module.css";
import classes from "./ComparePage.module.css";

type SplitImage = ComparisonImage & {
  value: string;
  width?: number;
  height?: number;
  index: number;
};

function variantRuns(variants: Comparison["variants"]) {
  const runs = variants.map(({ item }) => {
    const settings = item?.status === "done" ? item.settings : undefined;
    return {
      backend: typeof settings?.profileBackend === "string" ? settings.profileBackend : "",
      model: settings?.modelName ? modelKeyName(String(settings.modelName)) : "",
      profile: settings?.profileName,
    };
  });
  const backendVaries = new Set(runs.map(({ backend }) => backend).filter(Boolean)).size > 1;
  return runs.map(({ backend, model, profile }) =>
    [
      backendVaries && backend && `Backend: ${backendLabel(backend)}`,
      // The model's file, read as words, adds detail when two runs share a profile name, or when a
      // name is unavailable.
      model &&
        runs.some(
          (other) =>
            other.model &&
            other.model !== model &&
            (!profile || !other.profile || other.profile === profile),
        ) &&
        `Model: ${model}`,
    ]
      .filter(Boolean)
      .join(" · "),
  );
}

/**
 * A compare set side by side, labelled by what sets each variant apart: pick the winner (liking it), take one
 * into the composer (Recreate in Composer), or bring them all back to change one (Compare Again).
 */
export function ComparePage() {
  const { id } = useParams();
  const { key } = useLocation();
  return <ComparisonWorkspace key={key} id={id!} />;
}

function ComparisonWorkspace({ id }: { id: string }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { comparisonSearch, fromComparison, fromResult } =
    (location.state as ComparisonLocationState | null) || {};
  const backSource = fromResult?.path ?? fromComparison;
  const comparisonsPath = `${galleryViewPath("image", "comparisons")}${comparisonSearch || ""}`;
  const backInHistory = Boolean(backSource) || comparisonSearch !== undefined;
  const backLabel = fromResult
    ? "Back to Result"
    : fromComparison
      ? "Back to Comparison"
      : "Back to Comparisons";
  const leaveForSource = (event: React.MouseEvent) => {
    if (
      !backInHistory ||
      event.button ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    void navigate(-1);
  };
  const client = useQueryClient();
  const comparison = useQuery({
    ...comparisonQuery(id),
    placeholderData: () =>
      client.getQueryData(comparisonsQuery.queryKey)?.comparisons.find((item) => item.id === id),
  });
  useFailureBanner(comparison.isRefetchError ? comparison.error : null);
  const stage = useStageComparison();
  const phone = usePhone();
  const [savedLayout, setLayout] = useRemembered<Layout | null>("compare-layout", null);
  const theme = useMantineTheme();
  const [preview, setPreview] = useState<MediaItem>();
  const [details, setDetails] = useState(false);
  const [selected, setSelected] = useState<number>();
  const [pair, setPair] = useState<[string, string]>();
  const track = useRef<HTMLDivElement>(null);
  const open = useRef<HTMLButtonElement>(null);
  const openedFromDock = useRef(false);
  const detailsButton = useRef<HTMLButtonElement>(null);
  const scrollToVariant = (index: number) => {
    const row = track.current;
    if (row) row.scrollTo({ left: index * row.clientWidth, behavior: "instant" });
  };
  const select = (index: number) => {
    setSelected(index);
    scrollToVariant(index);
  };
  useLayoutEffect(() => {
    window.scrollTo({ top: 0, behavior: "instant" });
  }, []);

  const items = (comparison.data?.variants || []).flatMap((variant) =>
    variant.item ? [variant.item] : [],
  );
  const [menuItem, setMenuItem] = useState<string | null>(null);
  const hold = useHoldToSelect(items, undefined, setMenuItem);
  const rate = useRate();
  const tryAgain = useTryAgain(items);
  const choose = useMutation({
    mutationFn: (item: MediaItem) =>
      api<Comparison>(`/api/comparisons/${encodeURIComponent(id)}/vote`, {
        method: "PUT",
        body: JSON.stringify({
          itemId: comparison.data?.winnerItemId === item.id ? null : item.id,
        }),
      }),
    onSuccess: ({ proposal, ...result }, item) => {
      client.setQueryData(comparisonQuery(id).queryKey, result);
      if (result.winnerItemId === item.id && item.rating !== "liked") rate(item, "liked");
      if (!proposal) return;
      void client.invalidateQueries({ queryKey: inboxQuery.queryKey });
      notifications.show({ message: `Proposed for ${proposal.name}'s brief in Dream Suggestions` });
    },
    onSettled: () =>
      Promise.all(
        [
          comparisonQuery(id).queryKey,
          comparisonsQuery.queryKey,
          galleryKey,
          ["gallery-filters"],
        ].map((queryKey) => client.invalidateQueries({ queryKey })),
      ),
  });
  const use = useMutation({ mutationFn: (item: MediaItem) => stage.useThis(item) });
  const again = comparison.data ? againItems(comparison.data) : [];
  const compareAgain = useMutation({
    mutationFn: () => stage.again(again, id, { returnToSource: true }),
  });
  // 1–9 pick that variant as the winner and 0 the tenth (again to clear it), unless typing or a
  // layer is above.
  const pick = useRef<(index: number) => void>(undefined);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!/^\d$/.test(event.key) || event.defaultPrevented || event.isComposing) return;
      if (event.altKey || event.metaKey || event.ctrlKey) return;
      const target = event.target as HTMLElement;
      if (target.closest("input, textarea, select, [contenteditable='true'], [role=slider]"))
        return;
      if (layerAbove(null, event)) return;
      event.preventDefault();
      pick.current?.((Number(event.key) + 9) % 10);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const variants = comparison.data?.variants ?? [];
  const sourceId = fromResult?.id ?? comparison.data?.winnerItemId;
  const sourceIndex = sourceId ? variants.findIndex(({ item }) => item?.id === sourceId) : -1;
  const initial = sourceIndex >= 0 ? sourceIndex : variants.findIndex(({ item }) => item);
  const current = Math.min(selected ?? Math.max(initial, 0), Math.max(0, variants.length - 1));
  const splitImages: SplitImage[] = variants.flatMap(({ item, label }, index) => {
    if (item?.type !== "image" || item.status !== "done" || !item.url) return [];
    const source = mediaSource(item);
    return [
      { value: item.id, label, src: source.url, width: source.width, height: source.height, index },
    ];
  });
  const canSplit = splitImages.length >= 2;
  const layout: Layout =
    savedLayout && (savedLayout !== "split" || canSplit) ? savedLayout : phone ? "scroll" : "side";
  const [firstImage] = splitImages;
  const first = splitImages.find(({ value }) => value === pair?.[0]) ?? firstImage;
  const others = splitImages.filter(({ value }) => value !== first?.value);
  const second = others.find(({ value }) => value === pair?.[1]) ?? others[0];
  const active =
    layout === "split" && current !== first.index && current !== second.index
      ? first.index
      : current;
  const activeIndex = useRef(active);
  activeIndex.current = active;
  useLayoutEffect(() => {
    if (layout !== "scroll" || !variants.length) return;
    const row = track.current!;
    const align = () => scrollToVariant(activeIndex.current);
    align();
    const sizes = new ResizeObserver(align);
    sizes.observe(row);
    return () => sizes.disconnect();
  }, [layout, variants.length]);

  if (comparison.isPending) return <LoadingState fill label="Loading Comparison" />;
  if (!comparison.data)
    return (
      <Alert color="red" title="Couldn't Load the Comparison">
        <Stack gap="sm" align="flex-start">
          {comparison.error?.message}
          <Group gap="xs">
            <Button
              component={Link}
              to={backSource ?? comparisonsPath}
              size="compact-sm"
              variant="subtle"
              onClick={leaveForSource}
            >
              {backLabel}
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
  const { seed, set, dream, prompt, negative, sourceComparisonId, winnerItemId } = comparison.data;
  const kind = items[0]?.type ?? "image";
  const name = comparisonTitle(comparison.data);
  const runs = variantRuns(variants);
  const { item, label } = variants[active] ?? {};
  const won = Boolean(item && item.id === winnerItemId);
  const ready = item?.status === "done" && Boolean(item.url);
  const showDetails = () => setDetails(!details);
  const closeDetails = () => {
    setDetails(false);
    detailsButton.current?.focus({ preventScroll: true });
  };
  const pickSide = (index: number) => {
    const image = splitImages.find((candidate) => candidate.index === index);
    if (layout === "split" && image && image !== first && image !== second)
      setPair([first.value, image.value]);
    select(index);
  };
  pick.current = (index) => {
    const candidate = variants[index]?.item;
    if (candidate?.status !== "done" || !candidate.url || dream || choose.isPending) return;
    pickSide(index);
    choose.mutate(candidate);
  };
  const changePair = (first: SplitImage, second: SplitImage, selected: SplitImage) => {
    setPair([first.value, second.value]);
    select(selected.index);
  };
  const run = (index: number) =>
    runs[index] && (
      <Text size="xs" c="dimmed" className={classes.run}>
        {runs[index]}
      </Text>
    );
  const variantHeading = (index: number) => {
    const variant = variants[index];
    return (
      <Group gap={6} wrap="nowrap">
        {variant.item && variant.item.id === winnerItemId && (
          <Tooltip label="Winner">
            <span className={classes.winner} role="img" aria-label="Winner">
              <icons.winner size={15} fill="currentColor" />
            </span>
          </Tooltip>
        )}
        <Text span size="sm" fw={600} truncate title={variant.label}>
          {variant.label}
        </Text>
      </Group>
    );
  };
  const variant = ({ jobId, item, label }: Comparison["variants"][number], index: number) => (
    <div
      key={item?.id ?? jobId}
      className={classes.variant}
      data-active={active === index || undefined}
      inert={layout === "scroll" && active !== index}
    >
      {item ? (
        <MediaTile
          item={item}
          hold={hold}
          caption="none"
          large
          fit
          eager={active === index}
          label={layout === "side" ? `Show ${label}` : `Open ${label}`}
          className={classes.tile}
          pressed={layout === "side" ? active === index : undefined}
          onOpen={() => {
            if (layout === "side") select(index);
            else if (item.status === "done" && item.url) {
              openedFromDock.current = false;
              setPreview(item);
            }
          }}
          onTryAgain={(failed) => tryAgain([failed.jobId || ""]).then(() => undefined)}
          onMenu={() => {
            if (layout === "side") select(index);
            setMenuItem(item.id);
          }}
          actions={
            <MediaTileActions
              item={item}
              name={label}
              opened={menuItem === item.id}
              onOpenedChange={(opened) => {
                if (opened && layout === "side") select(index);
                setMenuItem(opened ? item.id : null);
              }}
              rate={rate}
            />
          }
        />
      ) : (
        <Text size="sm" c="dimmed" className={classes.missing}>
          Unavailable
        </Text>
      )}
      {layout === "side" && (
        <div className={classes.caption}>
          {variantHeading(index)}
          {run(index)}
        </div>
      )}
    </div>
  );
  const recreate = itemAction("prompt-composer");
  const pickLabel = label && (won ? `Clear Winner ${label}` : `Pick ${label} as Winner`);
  const trophy = <icons.winner size={16} fill={won ? "currentColor" : "none"} />;
  return (
    <div
      className={classes.page}
      onKeyDown={(event) => {
        if (details && !phone && event.key === "Escape" && !layerAbove(null, event)) {
          event.preventDefault();
          closeDetails();
        }
      }}
    >
      <div className={classes.header}>
        <Group gap="xs" wrap="nowrap" miw={0} className={classes.identity}>
          <Tooltip label={backLabel}>
            <ActionIcon
              component={Link}
              to={backSource ?? comparisonsPath}
              onClick={leaveForSource}
              variant="subtle"
              color="gray"
              aria-label={backLabel}
            >
              <ArrowLeft size={18} />
            </ActionIcon>
          </Tooltip>
          <Stack gap={0} miw={0}>
            <Title order={1} fz="md" fw={600} lh={1.3} lineClamp={1} title={name}>
              {name}
            </Title>
            <Text size="xs" c="dimmed" truncate>
              {plural(variants.length, "Variant")}
              {seed && ` · Seed ${seed}`}
            </Text>
          </Stack>
        </Group>
        <SegmentedControl
          className={classes.layoutSwitch}
          aria-label="Compare Layout"
          size="xs"
          value={layout}
          onChange={(value) => {
            if (value === "split" && active !== first.index && active !== second.index) {
              const image = splitImages.find(({ index }) => index === active);
              if (image) setPair([first.value, image.value]);
            }
            setLayout(value as Layout);
          }}
          data={[
            { value: "side", label: "Side by Side" },
            { value: "scroll", label: "Scroll" },
            ...(canSplit ? [{ value: "split", label: "Split" }] : []),
          ]}
        />
        <Group gap={4} justify="flex-end" wrap="nowrap" className={classes.actions}>
          <ComparisonRatingButtons comparison={comparison.data} />
          {again.length > 1 && (
            <Tooltip label="Compare Again">
              <ActionIcon
                variant="default"
                aria-label="Compare Again"
                disabled={compareAgain.isPending}
                onClick={() => compareAgain.mutate()}
              >
                <icons.compare size={18} />
              </ActionIcon>
            </Tooltip>
          )}
          {set && (
            <Tooltip label="Show in Gallery">
              <ActionIcon
                component={Link}
                to={galleryPath(kind)}
                state={{ set } satisfies GalleryState}
                variant="subtle"
                color="gray"
                aria-label="Show in Gallery"
              >
                <icons.gallery size={18} />
              </ActionIcon>
            </Tooltip>
          )}
        </Group>
      </div>
      <div className={classes.workspace} data-mantine-color-scheme="dark" style={darkScheme(theme)}>
        <div className={`${viewerClasses.layout} ${classes.board}`}>
          <div className={classes.stage}>
            {layout === "side" ? (
              <div
                className={classes.grid}
                style={{ "--columns": Math.min(variants.length || 1, 3) } as CSSProperties}
                {...hold.handlers}
              >
                {variants.map(variant)}
              </div>
            ) : layout === "scroll" ? (
              <div
                className={classes.track}
                ref={track}
                role="region"
                aria-label="Comparison Variants"
                {...hold.handlers}
                onScroll={({ currentTarget: row }) => {
                  const index = Math.round(row.scrollLeft / (row.clientWidth || 1));
                  setSelected(Math.max(0, Math.min(variants.length - 1, index)));
                }}
              >
                {variants.map(variant)}
              </div>
            ) : (
              <div className={classes.split}>
                <Suspense fallback={<LoadingState label="Loading Comparison" fill />}>
                  <MediaComparison
                    key={JSON.stringify([first.value, second.value])}
                    first={first}
                    second={second}
                    width={second.width}
                    height={second.height}
                    inPage
                    captions={false}
                  />
                </Suspense>
              </div>
            )}
            {layout === "split" && (
              <SimpleGrid cols={2} spacing="xs" className={classes.splitChoices}>
                {[first, second].map((image, index) => {
                  const side = index === 0 ? "First Variant" : "Second Variant";
                  const pressed = active === image.index;
                  const selectSide = {
                    "aria-pressed": pressed,
                    "aria-label": `Show ${image.label}`,
                    onClick: () => select(image.index),
                  };
                  return (
                    <Stack gap={4} key={side} miw={0}>
                      {splitImages.length > 2 ? (
                        <Group gap={4} wrap="nowrap">
                          <Select
                            aria-label={side}
                            flex={1}
                            miw={0}
                            data={
                              index === 0
                                ? splitImages.filter(({ value }) => value !== second.value)
                                : others
                            }
                            value={image.value}
                            allowDeselect={false}
                            onChange={(value) => {
                              const changed = splitImages.find((entry) => entry.value === value);
                              if (changed) {
                                if (index === 0) changePair(changed, second, changed);
                                else changePair(first, changed, changed);
                              }
                            }}
                          />
                          <Tooltip label={selectSide["aria-label"]}>
                            <ActionIcon
                              {...selectSide}
                              variant={pressed ? "light" : "subtle"}
                              color={pressed ? undefined : "gray"}
                            >
                              <Check size={18} />
                            </ActionIcon>
                          </Tooltip>
                        </Group>
                      ) : (
                        <UnstyledButton className={classes.splitSide} {...selectSide}>
                          {variantHeading(image.index)}
                        </UnstyledButton>
                      )}
                      {run(image.index)}
                    </Stack>
                  );
                })}
              </SimpleGrid>
            )}
            {(layout === "scroll" || sourceComparisonId) && (
              <div className={classes.captionBar}>
                {layout === "scroll" && (
                  <Group wrap="nowrap" gap={4}>
                    <Tooltip label="Previous Variant">
                      <ActionIcon
                        aria-label="Previous Variant"
                        variant="subtle"
                        color="gray"
                        disabled={active === 0}
                        onClick={() => select(active - 1)}
                      >
                        <icons.previous size={18} />
                      </ActionIcon>
                    </Tooltip>
                    <Text size="xs" c="dimmed" aria-live="polite" className={classes.count}>
                      {items.length > 0 && items.every(({ type }) => type === "video")
                        ? "Video"
                        : "Image"}{" "}
                      {active + 1} of {variants.length}
                    </Text>
                    <Tooltip label="Next Variant">
                      <ActionIcon
                        aria-label="Next Variant"
                        variant="subtle"
                        color="gray"
                        disabled={active >= variants.length - 1}
                        onClick={() => select(active + 1)}
                      >
                        <icons.next size={18} />
                      </ActionIcon>
                    </Tooltip>
                  </Group>
                )}
                {label && layout === "scroll" && (
                  <Stack gap={0} className={classes.activeLabel} aria-live="polite">
                    {variantHeading(active)}
                    {run(active)}
                  </Stack>
                )}
                {sourceComparisonId && (
                  <Anchor
                    component={Link}
                    to={`/compare/${encodeURIComponent(sourceComparisonId)}`}
                    state={
                      {
                        fromComparison: location.pathname + location.search,
                      } satisfies ComparisonLocationState
                    }
                    size="xs"
                    className={classes.sourceLink}
                  >
                    Source Comparison
                  </Anchor>
                )}
              </div>
            )}
          </div>
          {item && (!phone || details) && (
            <ViewerDetails
              item={{ ...item, prompt: item.prompt ?? prompt, negative: item.negative ?? negative }}
              phone={phone}
              opened={details}
              close={closeDetails}
            />
          )}
        </div>
        {layout === "scroll" && variants.length > 1 && (
          <div className={classes.filmstrip} role="group" aria-label="Choose Variant">
            {variants.map(({ item, jobId, label }, index) => {
              const source = item && mediaSource(item);
              const thumbnail =
                source?.thumbnailUrl || (item?.type === "image" && source?.displayUrl);
              return (
                <UnstyledButton
                  key={item?.id ?? jobId}
                  className={classes.filmstripItem}
                  pos="relative"
                  aria-label={`Show ${label}`}
                  aria-pressed={index === active}
                  title={label}
                  onClick={() => select(index)}
                >
                  {thumbnail ? (
                    <img src={thumbnail} alt="" loading="lazy" decoding="async" draggable={false} />
                  ) : (
                    index + 1
                  )}
                  <VideoDurationBadge
                    duration={item?.status === "done" ? videoDuration(item) : ""}
                    compact
                  />
                </UnstyledButton>
              );
            })}
          </div>
        )}
        <div className={classes.dock} role="group" aria-label="Variant Actions">
          <Tooltip label="Generation Details">
            <ActionIcon
              ref={detailsButton}
              variant={details ? "light" : "subtle"}
              color="gray"
              aria-label="Generation Details"
              aria-expanded={details && Boolean(item)}
              disabled={!item}
              onClick={showDetails}
            >
              <icons.details size={18} />
            </ActionIcon>
          </Tooltip>
          <Tooltip label="Open">
            <Button
              ref={open}
              variant="subtle"
              color="gray"
              size="sm"
              px={phone ? "xs" : undefined}
              aria-label="Open"
              aria-description={label}
              disabled={!ready}
              onClick={() => {
                if (!item) return;
                openedFromDock.current = true;
                setPreview(item);
              }}
            >
              {phone ? <icons.preview size={18} /> : "Open"}
            </Button>
          </Tooltip>
          <Button
            variant="default"
            size="sm"
            px={phone ? "xs" : undefined}
            aria-description={label}
            disabled={!ready || use.isPending}
            onClick={() => item && use.mutate(item)}
          >
            {recreate.label}
          </Button>
          {!dream && (
            <Tooltip label={pickLabel}>
              <Button
                size="sm"
                px={phone ? "xs" : undefined}
                radius="xl"
                leftSection={phone ? undefined : trophy}
                variant={won ? "light" : "filled"}
                aria-label={pickLabel ?? "Pick as Winner"}
                aria-pressed={won}
                disabled={!ready || choose.isPending}
                onClick={() => item && choose.mutate(item)}
              >
                {phone ? trophy : won ? "Winner" : "Pick"}
              </Button>
            </Tooltip>
          )}
        </div>
      </div>
      {preview && (
        <MediaViewer
          item={items.find(({ id }) => id === preview.id) ?? preview}
          items={items}
          sideBySide={items.length <= 3 && items.every(({ type }) => type === "image")}
          itemLabel={({ id }) => variants.find(({ item }) => item?.id === id)?.label ?? ""}
          navigate={setPreview}
          close={() => setPreview(undefined)}
          onReturnFocus={(item) => {
            const index = variants.findIndex((variant) => variant.item?.id === item.id);
            if (index < 0) return;
            pickSide(index);
            requestAnimationFrame(() => {
              const tile = track.current?.querySelector<HTMLElement>(
                `[data-media-id="${CSS.escape(item.id)}"]`,
              );
              (openedFromDock.current ? open.current : (tile ?? open.current))?.focus({
                preventScroll: true,
              });
            });
          }}
        />
      )}
    </div>
  );
}

type Layout = "side" | "scroll" | "split";
