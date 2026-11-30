import {
  ActionIcon,
  Badge,
  Box,
  Button,
  Group,
  Modal,
  SegmentedControl,
  Text,
  Tooltip,
  VisuallyHidden,
} from "@mantine/core";
import { useElementSize } from "@mantine/hooks";
import { useQuery } from "@tanstack/react-query";
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  type RefObject,
  Suspense,
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type { DreamPairSide, DreamPassReason } from "../../../../shared/dream";
import { loraName } from "../../../../shared/profiles";
import { promptDescription, promptWords } from "../../../../shared/titles";
import { likeColour } from "../../theme";
import type { MediaItem } from "../../types";
import { icons } from "../../ui/icons";
import { ChosenMark } from "../../ui/NameWithFlags";
import { closeWhenTop, layerAbove } from "../../ui/popupClicks";
import { usePhone } from "../../ui/usePhone";
import { enabledLoras } from "../gallery/editProfile";
import { mediaTitle } from "../gallery/mediaLabels";
import { mediaSource } from "../gallery/mediaSource";
import { galleryItemQuery } from "../gallery/queries";
import type { SwipeDirection, SwipeGesture } from "../gallery/swipe";
import { VideoPlayButton } from "../gallery/VideoPlayButton";
import { ViewerChrome, ViewerMetadata, ViewerTitle } from "../gallery/ViewerChrome";
import { ViewerDetails, dismissViewer } from "../gallery/ViewerDetails";
import { Neighbour, useStageRecenter, useStrip, useTouchSwipe } from "../gallery/ViewerMediaStrip";
import { ZoomImage } from "../gallery/zoomImage";
import { LoraRatings, loraInfoQuery } from "../generation/LoraPicker";
import type { Choice } from "./choices";
import type { DeckCard } from "./deck";
import { DeckButtons, DeckUndo } from "./DeckButtons";
import { DeckMedia } from "./DeckMedia";
import { DreamSuggestions } from "./DreamSuggestions";
import type { useDreamPlayback } from "./DreamVideo";
import { DreamWhy } from "./DreamWhy";
import { sideLabel } from "./PairCard";
import { type DreamItem, type SetOverride, type SetOverrides, comparisonVotes } from "./queries";
import { type Fly, SwipeCard } from "./SwipeCard";

import viewerClasses from "../gallery/MediaViewer.module.css";
import classes from "./DreamPage.module.css";

function dreamCaption(item: DreamItem, title?: string) {
  const video = item.type === "video";
  const label = (text?: string) => (video ? promptDescription(text) : text);
  const resultTitle = label(item.title) || (video ? promptWords(item.prompt) : "");
  const savedWhy = video
    ? item.dream?.why?.split(" · ").map(promptDescription).filter(Boolean).join(" · ")
    : item.dream?.why;
  // Clips written before Dream named them say how they were made, over their gallery title.
  const why =
    savedWhy ||
    (video
      ? [item.dream?.arm === "extend" ? "Extended" : "Animated", resultTitle]
          .filter(Boolean)
          .join(" · ")
      : "");
  const [direction, ...details] = why.split(" · ");
  // How a clip was made heads nothing when the subject can: it belongs in the reason.
  const made = /^(?:Extended|Animated) with /.test(direction);
  const customTitle = label(title);
  const heading =
    customTitle || (made ? "" : direction) || label(item.resultSet?.variation) || resultTitle;
  const reason = customTitle || made ? why : details.join(" · ");
  return { heading, reason };
}

/** Why Dream made a result and the LoRAs it tried, each rated here. */
function Caption({ item, full, title }: { item: DreamItem; full: boolean; title?: string }) {
  const info = useQuery(loraInfoQuery);
  const { heading, reason } = dreamCaption(item, title);
  // The LoRAs Dream tried, each rated here so a new one joins (or leaves) the account's Liked LoRAs.
  const loras = (enabledLoras(item.settings) ?? []).map((lora) => String(lora.name));
  const project = item.dream?.inputs?.project;
  return (
    <div className={classes.caption}>
      {project && (
        <Badge
          size="xs"
          variant="default"
          mb={4}
          w="fit-content"
          leftSection={<icons.project size={12} />}
        >
          {project}
        </Badge>
      )}
      {heading && (
        <Text fw={600} lineClamp={full ? undefined : 1}>
          {heading}
        </Text>
      )}
      {reason && (
        <Text size="sm" c="dimmed" lineClamp={full ? undefined : 2}>
          {reason}
        </Text>
      )}
      {loras.map((file) => {
        const title = loraName(file, info.data?.loras[file]);
        return (
          <Group key={file} gap="xs" wrap="nowrap" justify="space-between">
            <Text size="xs" truncate>
              LoRA: {title}
            </Text>
            <LoraRatings file={file} title={title} />
          </Group>
        );
      })}
    </div>
  );
}

function LibraryCaption({ item, full }: { item: MediaItem; full: boolean }) {
  const title = mediaTitle(item);
  const prompt = item.type === "video" ? promptDescription(item.prompt) : item.prompt?.trim();
  return (
    <div className={classes.caption}>
      <ViewerTitle item={item} title={title} lineClamp={full ? undefined : 2} />
      <ViewerMetadata item={item} />
      {prompt && prompt.toLowerCase() !== title.toLowerCase() && (
        <Text size="sm" c="dimmed" lineClamp={full ? undefined : 2}>
          {prompt}
        </Text>
      )}
    </div>
  );
}

/** The deck's short caption over the media, or alongside it when held sideways. */
export function CardText({
  item,
  dreamt,
  title,
  full = false,
  hideText,
  leading,
  controls,
  progress,
  ref,
}: {
  item: MediaItem;
  dreamt: boolean;
  title?: string;
  full?: boolean;
  hideText?: boolean;
  leading?: ReactNode;
  /** A video's play/pause and sound, at the text's right end. */
  controls?: ReactNode;
  progress?: ReactNode;
  ref?: Ref<HTMLDivElement>;
}) {
  const caption = hideText ? null : dreamt ? (
    <Caption item={item as DreamItem} full={full} title={title} />
  ) : (
    <LibraryCaption item={item} full={full} />
  );
  return (
    <div
      className={classes.overlay}
      data-video={Boolean(controls) || undefined}
      role={ref && !hideText ? "group" : undefined}
      aria-label={ref && !hideText ? "Result Caption" : undefined}
    >
      {leading}
      <div ref={ref}>
        {controls ? (
          <Group wrap="nowrap" align="flex-end" gap={0}>
            <Box flex={1} miw={0}>
              {caption}
            </Box>
            <Box pr="md" pb="sm">
              {controls}
            </Box>
          </Group>
        ) : (
          caption
        )}
        {progress && <div className={classes.progressRow}>{progress}</div>}
      </div>
    </div>
  );
}

interface FaceProps {
  item: MediaItem;
  swipe: SwipeGesture;
  /** A tap or click on the media, which shows or hides all the chrome. */
  onTap: () => void;
  bare: boolean;
}

function PreviewImage({ item, swipe, onTap, bare }: FaceProps) {
  const source = mediaSource(item);
  return (
    <div className={classes.fit}>
      <Suspense fallback={<DeckMedia item={item} />}>
        <ZoomImage
          mediaId={item.id}
          src={source.displayUrl}
          original={source.url}
          alt={item.prompt || "Dream image"}
          placeholder={source.thumbnailUrl}
          width={source.width}
          height={source.height}
          swipe={swipe}
          onTap={onTap}
          hideControls={bare}
        />
      </Suspense>
    </div>
  );
}

function PreviewFace({ item, swipe, onTap, bare }: FaceProps) {
  const videoSwipe = useTouchSwipe(swipe);
  const dragged = useRef(false);
  return (
    <div
      className={classes.media}
      {...(item.type === "video" && {
        ...videoSwipe,
        onPointerDown(event: React.PointerEvent) {
          dragged.current = false;
          videoSwipe.onPointerDown(event);
        },
        onPointerUp(event: React.PointerEvent) {
          dragged.current = event.pointerType === "touch" && !videoSwipe.onPointerUp(event);
        },
        onClick(event: React.MouseEvent) {
          if (dragged.current) event.stopPropagation();
          else if (!isPreviewBackdrop(event.target as HTMLElement, event.clientX, event.clientY))
            onTap();
        },
      })}
    >
      {item.type === "image" ? (
        <PreviewImage item={item} swipe={swipe} onTap={onTap} bare={bare} />
      ) : (
        <DeckMedia key={item.id} item={item} videoSlot="preview" />
      )}
    </div>
  );
}

/** Whether the press was on the stage's letterbox, outside the picture or video. */
function isPreviewBackdrop(target: HTMLElement, x: number, y: number) {
  if (target.closest("button, a, [data-zoomed], [data-zoom-controls]")) return false;
  const fit = target.closest<HTMLElement>(`.${classes.fit}`);
  if (!fit) return false;
  const media = fit.querySelector<HTMLVideoElement | HTMLImageElement>(
    ":scope > video, :scope > img:not([aria-hidden])",
  );
  // ZoomImage's picture has its own footprint. An unzoomable video or still fills a contain box.
  if (!media) return true;
  if (fit.dataset.cover) return false;
  const width = media instanceof HTMLVideoElement ? media.videoWidth : media.naturalWidth;
  const height = media instanceof HTMLVideoElement ? media.videoHeight : media.naturalHeight;
  if (!width || !height) return false;
  const rect = media.getBoundingClientRect();
  const scale = Math.min(rect.width / width, rect.height / height);
  return (
    Math.abs(x - (rect.x + rect.width / 2)) > (width * scale) / 2 ||
    Math.abs(y - (rect.y + rect.height / 2)) > (height * scale) / 2
  );
}

const previewKeys: Partial<Record<string, SwipeDirection>> = {
  ArrowLeft: "right",
  ArrowRight: "left",
  ArrowUp: "up",
  ArrowDown: "down",
};

/** The deck's cards in the shared viewer chrome, with Dream's own verdicts and Undo. */
export function DreamPreview({
  card,
  side,
  setSide,
  marked,
  toggleMarked,
  overrides,
  toggleOverride,
  canUndo,
  label,
  fly,
  close,
  act,
  undo,
  quickRating,
  playback,
}: {
  card: DeckCard;
  side: number;
  setSide: (side: number) => void;
  marked?: DreamPairSide[];
  toggleMarked: (side: DreamPairSide) => void;
  overrides?: SetOverrides;
  toggleOverride: (id: string, value: SetOverride) => void;
  canUndo: boolean;
  label: string;
  fly: RefObject<Fly | null>;
  close: () => void;
  act: (choice: Choice["choice"], reason?: DreamPassReason) => void;
  undo: () => void;
  quickRating?: boolean;
  playback: ReturnType<typeof useDreamPlayback>;
}) {
  const id = useId();
  const closeIfTop = closeWhenTop(id, close);
  const phone = usePhone();
  const [details, setDetails] = useState(false);
  const [originalFor, setOriginalFor] = useState<string>();
  // A tap shows or hides all the chrome at once: the top bar, the card's text and the verdicts.
  const [bare, setBare] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const previousCard = useRef(card.key);
  const choices = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (previousCard.current === card.key) return;
    previousCard.current = card.key;
    if (!layerAbove(stage.current)) stage.current?.focus({ preventScroll: true });
  }, [card.key]);
  const cycleChrome = () => {
    // Hiding the chrome removes any focused control in it; the stage keeps the shortcuts working.
    if (!bare) stage.current?.focus({ preventScroll: true });
    setBare(!bare);
  };
  // The media centres above the card's text, which may still cover it where the text runs long.
  const overlay = useElementSize();
  const [playbackRoot, setPlaybackRoot] = useState<HTMLDivElement | null>(null);
  const [fittedArea, setFittedArea] = useState<HTMLElement | null>(null);
  const stageRef = useCallback((view: HTMLDivElement | null) => {
    stage.current = view;
    setPlaybackRoot(view);
    // Keyboard navigation works as soon as the preview opens, before the dialog focuses Close.
    view?.focus({ preventScroll: true });
  }, []);
  const items = card.kind === "pair" || card.kind === "set" ? card.items : undefined;
  const current = (
    card.kind === "pair" || card.kind === "set" ? card.items[side] : card.item
  ) as DreamItem;
  const sourceId = !items && current.type === "image" ? current.parentItemId : undefined;
  const original = useQuery({
    ...galleryItemQuery(sourceId ?? ""),
    enabled: Boolean(sourceId),
    select: ({ item }) =>
      item.id !== current.id && item.type === "image" && item.status === "done" && item.url
        ? item
        : undefined,
  }).data;
  const originalShown = originalFor === current.id ? original : undefined;
  const showingOriginal = Boolean(originalShown);
  const item = (originalShown ?? current) as DreamItem;
  const captionTitle =
    card.kind === "set" ? card.title : card.kind === "pair" ? card.question : undefined;
  const showCaption = card.kind !== "library";
  const dreamt = showCaption && !showingOriginal;
  const caption = dreamCaption(item, captionTitle);
  const { play, controls, progress } = playback;
  const showOverlay = !bare && (showCaption || controls);
  const previous = showingOriginal ? undefined : (items?.[side - 1] ?? original);
  const next = showingOriginal ? current : items?.[side + 1];
  function swipe(direction: SwipeDirection) {
    if (layerAbove(stage.current) || (phone && details)) return false;
    if (direction === "down") closeIfTop();
    else if (direction === "up") setDetails(true);
    else if (direction === "left" ? next : previous) {
      if (items) setSide(side + (direction === "left" ? 1 : -1));
      else setOriginalFor(direction === "right" ? current.id : undefined);
      return true;
    }
    return false;
  }
  const strip = useStrip({ previous: Boolean(previous), next: Boolean(next) }, swipe);
  useLayoutEffect(() => strip.arrived(), [item.id]);
  const isMarked = (index: number) => marked?.includes(comparisonVotes[index]) ?? false;
  const selectorCount = items?.length;
  useLayoutEffect(() => {
    const row = choices.current;
    const label = row?.querySelector<HTMLInputElement>("input:checked")?.labels?.[0];
    if (!row || !label) return;
    const outer = row.getBoundingClientRect();
    const inner = label.getBoundingClientRect();
    if (inner.left < outer.left) row.scrollLeft += inner.left - outer.left;
    else if (inner.right > outer.right) row.scrollLeft += inner.right - outer.right;
  }, [bare, side, selectorCount]);
  useStageRecenter(playbackRoot, strip.ref, fittedArea);
  const comparisonChoices = card.kind === "pair" && (
    <Group
      gap="xs"
      wrap="nowrap"
      justify="center"
      className={classes.previewComparison}
      data-actions-hidden={(phone && details) || undefined}
      inert={phone && details}
    >
      <Group ref={choices} wrap="nowrap" miw={0} className={classes.previewChoices}>
        <SegmentedControl
          aria-label="Comparison Results"
          flex="none"
          styles={{ label: { paddingInline: "var(--mantine-spacing-xs)" } }}
          value={String(side)}
          onChange={(value) => setSide(Number(value))}
          data={card.items.map((_, index) => ({
            value: String(index),
            label: (
              <Group component="span" gap={4} wrap="nowrap" className={classes.previewChoiceLabel}>
                <Text span size="sm" truncate title={sideLabel(card, index)}>
                  {sideLabel(card, index)}
                </Text>
                <ChosenMark chosen={isMarked(index)} />
                {isMarked(index) && <VisuallyHidden> Marked</VisuallyHidden>}
              </Group>
            ),
          }))}
        />
      </Group>
      <Button
        flex="none"
        size="xs"
        variant={isMarked(side) ? "light" : "default"}
        aria-label="Mark This Variant"
        aria-pressed={isMarked(side)}
        leftSection={<icons.select size={16} />}
        onClick={() => toggleMarked(comparisonVotes[side])}
      >
        Mark
      </Button>
    </Group>
  );
  function onKeyDown(event: KeyboardEvent) {
    const target = event.target as HTMLElement;
    if (
      !event.currentTarget.contains(target) ||
      target.closest("aside, input, textarea, select, [contenteditable='true'], [role='slider']") ||
      event.defaultPrevented ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      layerAbove(stage.current, event)
    )
      return;
    if ((event.key === "u" || event.key === "z") && !showingOriginal) return undo();
    if (event.key === "c") return cycleChrome();
    const direction = previewKeys[event.key];
    if (!direction) return;
    event.preventDefault();
    swipe(direction);
  }
  return (
    <Modal
      id={id}
      opened
      onClose={closeWhenTop(id, () =>
        dismissViewer(!phone && details, stage.current, () => setDetails(false), close),
      )}
      fullScreen
      variant="viewer"
      withCloseButton={false}
      padding={0}
      title={<VisuallyHidden>Preview</VisuallyHidden>}
      removeScrollProps={{ allowPinchZoom: true }}
      classNames={{
        content: classes.previewContent,
        header: viewerClasses.header,
        body: viewerClasses.body,
      }}
      styles={{ content: { overflow: "clip" }, body: { overflow: "clip" } }}
      onKeyDown={onKeyDown}
    >
      <div className={viewerClasses.layout}>
        <div className={`${viewerClasses.main} ${classes.previewMain}`}>
          <div
            ref={stageRef}
            tabIndex={-1}
            data-comparison={card.kind === "pair" || undefined}
            className={`${classes.previewStage} ${viewerClasses.viewerStage}`}
            style={
              showOverlay
                ? ({
                    "--overlay-space":
                      showCaption && (items || sourceId)
                        ? "calc(1lh + var(--mantine-spacing-sm) + var(--preview-comparison-inset, 0px))"
                        : `${overlay.height}px`,
                  } as CSSProperties)
                : undefined
            }
            onClick={(event) => {
              if (
                event.detail &&
                isPreviewBackdrop(event.target as HTMLElement, event.clientX, event.clientY)
              )
                closeIfTop();
            }}
          >
            <SwipeCard key={card.key} depth={0} full fly={fly} label={label} hints={{}}>
              <div
                ref={strip.ref}
                className={`${viewerClasses.mediaStrip} ${classes.previewStrip}`}
              >
                <Neighbour item={previous} side="previous" />
                <section
                  ref={setFittedArea}
                  className={classes.previewSide}
                  aria-label={
                    card.kind === "pair"
                      ? sideLabel(card, side)
                      : card.kind === "set"
                        ? `Result ${side + 1}`
                        : original
                          ? showingOriginal
                            ? "Original Image"
                            : "Current Image"
                          : undefined
                  }
                >
                  <PreviewFace item={item} swipe={strip.gesture} onTap={cycleChrome} bare={bare} />
                </section>
                <Neighbour item={next} side="next" />
              </div>
            </SwipeCard>
            {showOverlay && (
              <CardText
                ref={overlay.ref}
                hideText={!showCaption}
                leading={comparisonChoices}
                controls={controls}
                progress={progress}
                item={item}
                dreamt={dreamt}
                title={captionTitle}
              />
            )}
            {play && <VideoPlayButton play={play} />}
          </div>
          <ViewerChrome
            item={item}
            hidden={bare}
            hideInfo={showCaption && (!dreamt || Boolean(caption.heading || caption.reason))}
            details={{ phone, opened: details, toggle: () => setDetails((open) => !open) }}
            close={close}
            closeLabel="Close Preview"
            focusClose
          />
          <div
            className={classes.previewButtons}
            hidden={bare}
            data-actions-hidden={(phone && details) || undefined}
            data-source-image={showingOriginal || undefined}
            inert={phone && details}
          >
            {original && (
              <Group gap="xs" justify="center" mb="xs">
                <SegmentedControl
                  aria-label="Image Versions"
                  value={showingOriginal ? "original" : "current"}
                  onChange={(value) =>
                    setOriginalFor(value === "original" ? current.id : undefined)
                  }
                  data={[
                    { value: "original", label: "Original" },
                    { value: "current", label: "Current" },
                  ]}
                />
              </Group>
            )}
            {card.kind === "set" && (
              <Group
                ref={choices}
                gap="xs"
                wrap="nowrap"
                mb="xs"
                className={classes.previewChoices}
              >
                <SegmentedControl
                  aria-label="Set Results"
                  flex="none"
                  value={String(side)}
                  onChange={(value) => setSide(Number(value))}
                  data={card.items.map((_, index) => ({
                    value: String(index),
                    label: String(index + 1),
                  }))}
                />
                {(
                  [
                    {
                      value: "like",
                      label: "Like This Image",
                      icon: icons.like,
                      colour: likeColour,
                    },
                    {
                      value: "discard",
                      label: "Deny This Image",
                      icon: icons.dislike,
                      colour: "red",
                    },
                  ] as const
                ).map(({ value, label, icon: Icon, colour }) => (
                  <Tooltip key={value} label={label}>
                    <ActionIcon
                      size="md"
                      color={colour}
                      variant={overrides?.[item.id] === value ? "light" : "default"}
                      aria-label={label}
                      aria-pressed={overrides?.[item.id] === value}
                      onClick={() => toggleOverride(item.id, value)}
                    >
                      <Icon size={16} />
                    </ActionIcon>
                  </Tooltip>
                ))}
              </Group>
            )}
            <DeckButtons
              card={card}
              quickRating={quickRating}
              act={act}
              hidden={showingOriginal}
              expanded
              singleImageComparison={card.kind === "pair" && item.type === "image"}
              marked={Boolean(marked?.length)}
              trailing={
                <DreamSuggestions
                  card={card}
                  side={side}
                  onMore={() => act("more")}
                  onKeep={() => act("keep")}
                  onApplied={close}
                />
              }
              leading={<DeckUndo disabled={!canUndo} onClick={undo} />}
              item={item}
            />
          </div>
        </div>
        <ViewerDetails item={item} opened={details} phone={phone} close={() => setDetails(false)}>
          {!showingOriginal && (
            <DreamWhy item={item} question={card.kind === "pair" ? card.question : undefined} />
          )}
        </ViewerDetails>
      </div>
    </Modal>
  );
}
