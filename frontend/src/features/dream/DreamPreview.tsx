import {
  ActionIcon,
  Box,
  Group,
  type MantineColor,
  Menu,
  Modal,
  SegmentedControl,
  Text,
  Tooltip,
  VisuallyHidden,
  useMantineTheme,
} from "@mantine/core";
import { useElementSize } from "@mantine/hooks";
import type { LucideIcon } from "lucide-react";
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

import { letter } from "../../../../shared/compare";
import type { DreamPairSide, DreamPassReason } from "../../../../shared/dream";
import { darkScheme, likeColour, menuWidth } from "../../theme";
import type { MediaItem } from "../../types";
import { useActionMenuBounds } from "../../ui/ActionBar";
import { icons } from "../../ui/icons";
import { ChosenMark } from "../../ui/NameWithFlags";
import { closeWhenTop, layerAbove } from "../../ui/popupClicks";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { usePhone } from "../../ui/usePhone";
import { ZoomImage } from "../gallery/lazyZoomImage";
import { mediaSource } from "../gallery/mediaSource";
import { useRecordGalleryView } from "../gallery/queries";
import type { SwipeDirection, SwipeGesture } from "../gallery/swipe";
import { VideoPlayButton } from "../gallery/VideoPlayButton";
import { ViewerChrome, ViewerMetadata, ViewerTitle } from "../gallery/ViewerChrome";
import { ViewerDetails, dismissViewer } from "../gallery/ViewerDetails";
import { Neighbour, useStageRecenter, useStrip, useTouchSwipe } from "../gallery/ViewerMediaStrip";
import { type Choice, dreamChoices } from "./choices";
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

/** A card member's caption text, with its comparison variant where it has one. */
interface CaptionMember {
  item: MediaItem;
  variant?: string;
}

/**
 * The text `render` gives the shown member, stacked in one cell with every other member's hidden
 * copy, so the caption keeps the tallest one's height whichever member is shown. A shorter text
 * sits at the cell's `end` or start.
 */
function steady(
  shown: CaptionMember,
  members: CaptionMember[] | undefined,
  render: (member: CaptionMember) => ReactNode,
  end = false,
) {
  const others = members?.filter(({ item }) => item.id !== shown.item.id);
  if (!others?.length) return render(shown);
  return (
    <div className={classes.steady} data-end={end || undefined}>
      {render(shown)}
      {others.map((member) => (
        <div key={member.item.id} aria-hidden inert>
          {render(member)}
        </div>
      ))}
    </div>
  );
}

/** The deck's short caption over the media, or alongside it when held sideways. */
export function CardText({
  item,
  members,
  full = false,
  hideText,
  variant,
  wrapMetadata,
  leading,
  controls,
  ref,
}: {
  item: MediaItem;
  /** Every member of the card, whose captions the shown one keeps room for. */
  members?: CaptionMember[];
  full?: boolean;
  hideText?: boolean;
  variant?: string;
  wrapMetadata?: boolean;
  leading?: ReactNode;
  /** A video's play/pause and sound, after its metadata. */
  controls?: ReactNode;
  ref?: Ref<HTMLDivElement>;
}) {
  const shown = { item, variant };
  const metadata =
    !hideText &&
    steady(shown, members, (member) => (
      <ViewerMetadata item={member.item} variant={member.variant} full={wrapMetadata} />
    ));
  return (
    <div
      className={classes.overlay}
      data-video={Boolean(controls) || undefined}
      role={hideText ? undefined : "group"}
      aria-label={hideText ? undefined : "Result Caption"}
    >
      {leading}
      <div className={classes.caption} data-video={Boolean(controls) || undefined} ref={ref}>
        {!hideText &&
          steady(
            shown,
            members,
            (member) => <ViewerTitle item={member.item} lineClamp={full ? undefined : 2} />,
            // The title sits on its metadata, leaving any spare room above it.
            true,
          )}
        {controls ? (
          <Group wrap="nowrap" gap="xs">
            <Box flex={1} miw={0}>
              {metadata}
            </Box>
            {controls}
          </Group>
        ) : (
          metadata
        )}
      </div>
    </div>
  );
}

interface FaceProps {
  item: MediaItem;
  onDisplayed: (item: MediaItem) => void;
  swipe: SwipeGesture;
  /** A tap or click on the media, which shows or hides all the chrome. */
  onTap: () => void;
  bare: boolean;
  alignTop: boolean;
}

function PreviewImage({ item, onDisplayed, swipe, onTap, bare, alignTop }: FaceProps) {
  const source = mediaSource(item);
  return (
    <div className={classes.fit}>
      <Suspense fallback={<DeckMedia item={item} alignTop={alignTop} onDisplayed={onDisplayed} />}>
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
          fitAtTop={alignTop}
          onDisplayed={() => onDisplayed(item)}
        />
      </Suspense>
    </div>
  );
}

function PreviewFace({ item, onDisplayed, swipe, onTap, bare, alignTop }: FaceProps) {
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
        <PreviewImage
          item={item}
          onDisplayed={onDisplayed}
          swipe={swipe}
          onTap={onTap}
          bare={bare}
          alignTop={alignTop}
        />
      ) : (
        <DeckMedia
          key={item.id}
          item={item}
          videoSlot="preview"
          alignTop={alignTop}
          onDisplayed={onDisplayed}
        />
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
  const width = media instanceof HTMLVideoElement ? media.videoWidth : media.naturalWidth;
  const height = media instanceof HTMLVideoElement ? media.videoHeight : media.naturalHeight;
  if (!width || !height) return false;
  const rect = media.getBoundingClientRect();
  const scale = Math.min(rect.width / width, rect.height / height);
  const fittedHeight = height * scale;
  const top = fit.dataset.alignTop ? rect.top : rect.top + (rect.height - fittedHeight) / 2;
  return (
    Math.abs(x - (rect.x + rect.width / 2)) > (width * scale) / 2 ||
    y < top ||
    y > top + fittedHeight
  );
}

const likeAll: Choice = {
  choice: "like-all",
  id: "like-all",
  label: "Like All",
  icon: icons.superLike,
};

const previewKeys: Partial<Record<string, SwipeDirection>> = {
  ArrowLeft: "right",
  ArrowRight: "left",
  ArrowUp: "up",
  ArrowDown: "down",
};

/** The deck's cards in the shared viewer chrome, with Dream's own verdicts and Undo. */
export function DreamPreview({
  card,
  original,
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
  /** Null reserves the selector while an available source is being resolved. */
  original: MediaItem | null | undefined;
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
  const theme = useMantineTheme();
  const recordView = useRecordGalleryView();
  const [details, setDetails] = useState(false);
  const [comparisonMenu, setComparisonMenu] = useState(false);
  const menuBounds = useActionMenuBounds(comparisonMenu);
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
  const originalShown = originalFor === current.id ? original : undefined;
  const showingOriginal = Boolean(originalShown);
  const item = (originalShown ?? current) as DreamItem;
  const showCaption = card.kind !== "library";
  const captionOverlay = showCaption && !bare;
  const { play, controls, progress } = playback;
  const comparison = card.kind === "pair" ? card : undefined;
  const hasSelector = Boolean(comparison) || card.kind === "set" || original !== undefined;
  const showOverlay = !bare && (showCaption || controls || hasSelector);
  const previous = showingOriginal ? undefined : (items?.[side - 1] ?? original ?? undefined);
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
  // A fullscreen image comparison judges the image shown; answers for every side sit in its menu.
  const every = (id: string) =>
    dreamChoices(comparison!, true)[0].find((choice) => choice.id === id)!;
  const comparisonActions =
    comparison && item.type === "image" && !marked?.length
      ? [every("both"), likeAll, every("neither")]
      : [likeAll];
  // A set's member verdicts and a comparison's mark apply to the media shown.
  const toggles: {
    label: string;
    pressed: boolean;
    colour?: MantineColor;
    icon: LucideIcon;
    toggle: () => void;
  }[] =
    card.kind === "set"
      ? [
          {
            label: "Like This Image",
            pressed: overrides?.[item.id] === "like",
            colour: likeColour,
            icon: icons.like,
            toggle: () => toggleOverride(item.id, "like"),
          },
          {
            label: "Deny This Image",
            pressed: overrides?.[item.id] === "discard",
            colour: "red",
            icon: icons.dislike,
            toggle: () => toggleOverride(item.id, "discard"),
          },
        ]
      : comparison
        ? [
            {
              label: "Mark This Variant",
              pressed: isMarked(side),
              icon: icons.select,
              toggle: () => toggleMarked(comparisonVotes[side]),
            },
          ]
        : [];
  const selector = hasSelector && (
    <div
      className={classes.previewSelector}
      data-actions-hidden={original === null || (phone && details) || undefined}
      inert={original === null || (phone && details)}
    >
      <Group ref={choices} wrap="nowrap" miw={0} className={classes.previewChoices}>
        {card.kind === "set" ? (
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
        ) : comparison ? (
          <SegmentedControl
            aria-label="Comparison Results"
            flex="none"
            styles={{ label: { paddingInline: "var(--mantine-spacing-xs)" } }}
            value={String(side)}
            onChange={(value) => setSide(Number(value))}
            data={comparison.items.map((_, index) => {
              const label = sideLabel(comparison, index);
              return {
                value: String(index),
                label: (
                  <Group
                    component="span"
                    gap={4}
                    wrap="nowrap"
                    className={classes.previewChoiceLabel}
                  >
                    {phone ? (
                      <>
                        <Text span size="sm">
                          {letter(index)}
                        </Text>
                        <VisuallyHidden>{label.slice(letter(index).length)}</VisuallyHidden>
                      </>
                    ) : (
                      <Text span size="sm" truncate title={label}>
                        {label}
                      </Text>
                    )}
                    <ChosenMark chosen={isMarked(index)} />
                    {isMarked(index) && <VisuallyHidden> Marked</VisuallyHidden>}
                  </Group>
                ),
              };
            })}
          />
        ) : (
          <SegmentedControl
            aria-label="Image Versions"
            value={showingOriginal ? "original" : "current"}
            onChange={(value) => setOriginalFor(value === "original" ? current.id : undefined)}
            data={[
              { value: "original", label: "Original" },
              { value: "current", label: "Current" },
            ]}
          />
        )}
      </Group>
      {toggles.length > 0 && (
        <Group gap="xs" wrap="nowrap" className={classes.previewSelectorActions}>
          {toggles.map(({ label, pressed, colour, icon: Icon, toggle }) => (
            <Tooltip key={label} label={label}>
              <ActionIcon
                data-touch-target
                color={colour}
                variant={pressed ? "light" : "default"}
                aria-label={label}
                aria-pressed={pressed}
                onClick={toggle}
              >
                <Icon size={16} />
              </ActionIcon>
            </Tooltip>
          ))}
          {comparison && (
            <Menu {...menuBounds} position="top-end" width={menuWidth} onChange={setComparisonMenu}>
              <PopupTooltip label="Comparison Actions">
                <Menu.Target>
                  <ActionIcon data-touch-target variant="default" aria-label="Comparison Actions">
                    <icons.more size={16} />
                  </ActionIcon>
                </Menu.Target>
              </PopupTooltip>
              <Menu.Dropdown>
                {comparisonActions.map(({ id, label, icon: Icon, choice }) => (
                  <Menu.Item key={id} leftSection={<Icon size={16} />} onClick={() => act(choice)}>
                    {label}
                  </Menu.Item>
                ))}
              </Menu.Dropdown>
            </Menu>
          )}
        </Group>
      )}
    </div>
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
      title={<VisuallyHidden>Generation</VisuallyHidden>}
      removeScrollProps={{ allowPinchZoom: true }}
      classNames={{
        content: `${viewerClasses.content} ${classes.previewContent}`,
        header: viewerClasses.header,
        body: viewerClasses.body,
        overlay: viewerClasses.overlay,
      }}
      styles={{ content: { overflow: "clip" }, body: { overflow: "clip" } }}
      onKeyDown={onKeyDown}
    >
      <div
        className={`${viewerClasses.layout} ${classes.previewLayout}`}
        data-mantine-color-scheme="dark"
        style={darkScheme(theme)}
      >
        <div className={`${viewerClasses.main} ${classes.previewMain}`}>
          <div
            ref={stageRef}
            tabIndex={-1}
            data-preview-selector={hasSelector || undefined}
            data-caption-overlay={captionOverlay || undefined}
            className={`${classes.previewStage} ${viewerClasses.viewerStage}`}
            style={
              showOverlay
                ? ({
                    "--overlay-space":
                      showCaption && (items || hasSelector)
                        ? "calc(1lh + var(--mantine-spacing-sm) + var(--preview-selector-inset, 0px))"
                        : hasSelector
                          ? "var(--preview-selector-inset)"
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
                  <PreviewFace
                    item={item}
                    onDisplayed={recordView}
                    swipe={strip.gesture}
                    onTap={cycleChrome}
                    bare={bare}
                    alignTop={captionOverlay}
                  />
                </section>
                <Neighbour item={next} side="next" />
              </div>
            </SwipeCard>
            {showOverlay && (
              <CardText
                ref={overlay.ref}
                hideText={!showCaption}
                members={items?.map((member, index) => ({
                  item: member,
                  variant: comparison?.labels?.[index],
                }))}
                leading={selector}
                variant={comparison?.labels?.[side]}
                wrapMetadata={Boolean(phone && comparison)}
                controls={controls}
                item={item}
              />
            )}
            {showOverlay && progress}
            {play && <VideoPlayButton play={play} />}
          </div>
          <ViewerChrome
            item={item}
            hidden={bare}
            hideInfo={showCaption}
            details={{ phone, opened: details, toggle: () => setDetails((open) => !open) }}
            close={close}
            closeLabel="Close Generation"
            focusClose
          />
          <div
            className={classes.previewButtons}
            hidden={bare}
            data-actions-hidden={(phone && details) || undefined}
            data-source-image={showingOriginal || undefined}
            inert={(phone && details) || showingOriginal}
          >
            <DeckButtons
              card={card}
              quickRating={quickRating}
              act={act}
              hidden={false}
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
              item={current}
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
