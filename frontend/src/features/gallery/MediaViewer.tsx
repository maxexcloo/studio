import { ActionIcon, Group, Modal, Tooltip, VisuallyHidden, getDefaultZIndex } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import type { MediaItem } from "../../../../shared/media";
import type { QueueJob } from "../../types";
import {
  type Action,
  ActionBarSurface,
  type ActionGroups,
  findAction,
  usualAction,
} from "../../ui/ActionBar";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { closingPopup, layerAbove } from "../../ui/popupClicks";
import { ShortcutsPopover } from "../../ui/Shortcuts";
import { usePhone } from "../../ui/usePhone";
import { usePrefetchImages, usePrefetchVideos } from "../../ui/usePrefetch";
import { useRemembered } from "../auth/useRemembered";
import { queueQuery } from "../generation/Queue";
import { redesign } from "../shell/redesign";
import { DeleteMediaDialog } from "./DeleteMediaDialog";
import { MediaComparison, ZoomImage } from "./lazyMedia";
import { MediaJobStatus } from "./MediaJobStatus";
import { mediaSource, playbackUrl } from "./mediaSource";
import { MediaViewerActions, ViewerActionGroups, type ViewerActions } from "./MediaViewerActions";
import { MediaViewerDock, type QueuedRun, useRunFamily } from "./MediaViewerDock";
import { galleryRelatedQuery, useRecordGalleryView } from "./queries";
import { setMembers, setPosition } from "./resultSets";
import { sideShortcuts, viewerShortcuts as viewerKeys } from "./shortcuts";
import type { SwipeDirection } from "./swipe";
import type { ItemChange } from "./useItemChange";
import { type Iteration, useMediaIteration } from "./useMediaAction";
import { useMediaRating } from "./useMediaRating";
import { usePrefetchResultSuggestions } from "./usePrefetchResultSuggestions";
import { useVideoSound } from "./useVideoSound";
import { type PlaybackFailure, playVideo, useVideoFrame, videoLifecycle } from "./videoPlayback";
import { VideoControls, VideoPlayButton } from "./VideoPlayButton";
import { VideoProgress } from "./VideoProgress";
import { ViewerChrome } from "./ViewerChrome";
import { ViewerDetails, dismissViewer } from "./ViewerDetails";
import {
  Neighbour,
  useStageRecenter,
  useStrip,
  useTouchSwipe,
  useViewerWheel,
} from "./ViewerMediaStrip";
import { ViewerSides } from "./ViewerSides";

import classes from "./MediaViewer.module.css";

// Versions don't depend on progress, so the viewer skips the queue's progress polls; the strips
// read progress themselves.
const versionJobs = (queue: { jobs: QueueJob[] }) =>
  queue.jobs.map((job) => ({ ...job, progress: undefined, updatedAt: "" }));

// Clicks this close to a visible control are near-misses, not a request to close. The zoomable
// picture is not a control: a click just outside the image still closes.
const deadZone = 24;
function nearControl(event: React.MouseEvent<HTMLElement>) {
  return [
    ...event.currentTarget.querySelectorAll(
      `button, a[href], input, textarea, video, [role=slider], .${classes.dock} > *`,
    ),
  ].some((control) => {
    if (
      control.closest(".react-transform-wrapper, [inert]") ||
      !control.checkVisibility({ visibilityProperty: true })
    )
      return false;
    const box = control.getBoundingClientRect();
    return (
      event.clientX > box.left - deadZone &&
      event.clientX < box.right + deadZone &&
      event.clientY > box.top - deadZone &&
      event.clientY < box.bottom + deadZone
    );
  });
}

const textField = 'input:not([type="radio"]),textarea,[contenteditable="true"]';
// One key runs a viewer action, as its bar would (Settings › Studio lists them).
const viewerShortcuts: Record<string, string> = {
  e: "edit-image",
  p: "prompt-composer",
  r: "new-seed",
  u: "upscale",
};

/**
 * The opened video reveals its progress when the pointer moves over or taps it.
 * On phones a tap on the video also cycles the viewer chrome.
 */
function ViewerVideo({
  id,
  src,
  poster,
  width,
  height,
  swipe,
  onTap,
  hideControls,
  onDisplayed,
}: {
  /** The item's id, so Reference in Composer finds the frame showing. */
  id: string;
  src: string;
  /** Its still, shown until the first frame plays (iOS shows nothing before then). */
  poster?: string;
  width?: number;
  height?: number;
  swipe: ReturnType<typeof useTouchSwipe>;
  onTap?: () => void;
  hideControls?: boolean;
  onDisplayed?: () => void;
}) {
  const { muted, setMuted, onVolumeChange } = useVideoSound(hideControls);
  const player = useRef<HTMLVideoElement>(null);
  const [video, setVideo] = useState<HTMLVideoElement>();
  const [playback, setPlayback] = useState<HTMLDivElement | null>(null);
  useVideoFrame(video, playback);
  const [showProgress, setShowProgress] = useState(false);
  const [playbackFailure, setPlaybackFailure] = useState<PlaybackFailure>();
  const [silent, setSilent] = useState(false);
  const silentFallback = useRef(false);
  const [paused, setPaused] = useState(false);
  const [waiting, setWaiting] = useState(true);
  const stopPlayback = useRef<() => void>(undefined);
  const preferredMute = useRef(muted);
  preferredMute.current = muted;
  const attach = useCallback((media: HTMLVideoElement | null) => {
    if (!media) return;
    player.current = media;
    setVideo(media);
    const release = videoLifecycle(media);
    return () => {
      player.current = null;
      release();
    };
  }, []);
  const play = useCallback((soundOff = preferredMute.current) => {
    const media = player.current;
    if (!media) return;
    stopPlayback.current?.();
    silentFallback.current = false;
    setSilent(false);
    media.muted = soundOff;
    stopPlayback.current = playVideo(media, setPlaybackFailure, (value) => {
      silentFallback.current = value;
      setSilent(value);
    });
  }, []);
  // WebKit grants audible playback to the element, so reuse the player when changing clips.
  useLayoutEffect(() => {
    setPlaybackFailure(undefined);
    setWaiting(true);
    setPaused(false);
    play();
    return () => stopPlayback.current?.();
  }, [id, src, play]);
  // Media alone opens on a tap or key, which lets the sound autoplay withheld start.
  useEffect(() => {
    if (
      hideControls &&
      !muted &&
      playbackFailure !== "media" &&
      (silentFallback.current || playbackFailure === "autoplay")
    )
      play(false);
  }, [hideControls, muted, playbackFailure, play]);
  const hide = useRef(0);
  useEffect(() => () => clearTimeout(hide.current), []);
  const reveal = () => {
    setShowProgress(true);
    clearTimeout(hide.current);
    hide.current = window.setTimeout(() => setShowProgress(false), 2500);
  };
  const tap = () => {
    if (!playbackFailure && !closingPopup()) onTap?.();
    reveal();
  };
  return (
    <>
      <video
        ref={attach}
        muted={muted}
        onVolumeChange={(event) => {
          if (silentFallback.current) {
            if (event.currentTarget.muted) return;
            silentFallback.current = false;
            setSilent(false);
          }
          onVolumeChange(event);
        }}
        onLoadedData={() => {
          setWaiting(false);
          onDisplayed?.();
        }}
        onWaiting={(event) => {
          if (!event.currentTarget.paused) setWaiting(true);
        }}
        onPlaying={() => {
          setWaiting(false);
          setPlaybackFailure(undefined);
        }}
        onError={(event) => {
          if (event.currentTarget.error) setPlaybackFailure("media");
        }}
        onPlay={() => setPaused(false)}
        onPause={() => {
          setPaused(true);
          setWaiting(false);
        }}
        data-media-id={id}
        src={src}
        poster={poster}
        width={width}
        height={height}
        // Generated clips are short, so they repeat like a live photo.
        loop
        playsInline
        className={classes.video}
        style={
          width && height
            ? {
                width: `min(${width}px, 100cqw, calc(100cqh * ${width / height}))`,
                aspectRatio: width / height,
              }
            : undefined
        }
        onPointerMove={(event) => {
          if (event.pointerType !== "touch") reveal();
          swipe.onPointerMove(event);
        }}
        onPointerCancel={swipe.onPointerCancel}
        onPointerDown={swipe.onPointerDown}
        onPointerUp={(event) => {
          if (
            swipe.onPointerUp(event) ||
            (onTap && event.pointerType === "mouse" && event.button === 0)
          )
            tap();
        }}
        onFocus={reveal}
        onClick={(event) => event.stopPropagation()}
      />
      {waiting && !playbackFailure && (
        <div className={classes.videoLoading}>
          <LoadingState label="Loading Video" fill />
        </div>
      )}
      {(playbackFailure === "media" || (hideControls && playbackFailure === "autoplay")) && (
        <VideoPlayButton
          {...swipe}
          retry={playbackFailure === "media"}
          play={() => {
            if (playbackFailure === "media") {
              player.current?.load();
              setPlaybackFailure(undefined);
            }
            play();
          }}
        />
      )}
      {!hideControls && (
        <div
          ref={setPlayback}
          className={classes.playback}
          data-progress-hidden={(!showProgress && !playbackFailure) || undefined}
          onFocus={reveal}
          onPointerMove={(event) => {
            if (event.pointerType !== "touch") reveal();
          }}
        >
          <VideoProgress video={video} className={classes.playbackProgress} />
          <VideoControls
            paused={paused || Boolean(playbackFailure)}
            onPlayPause={() => {
              const media = player.current;
              if (media?.paused || playbackFailure) play();
              else media?.pause();
            }}
            muted={muted || silent}
            onSound={() => {
              const soundOff = !(muted || silent);
              setMuted(soundOff);
              if (!soundOff) play(false);
              else if (player.current) player.current.muted = true;
            }}
          />
        </div>
      )}
    </>
  );
}

/**
 * Decodes the display copies (a video's still) two either side of the current one, so navigation
 * lands on a picture, and warms the video metadata on either side.
 */
function useNeighbourPrefetch(items: MediaItem[], index: number) {
  const neighbours =
    index < 0 || items.length < 2
      ? []
      : [1, -1, 2, -2]
          .map((offset) => items[index + offset])
          .filter((item) => item?.url && item.status === "done");
  usePrefetchImages(
    neighbours
      .map((item) =>
        item.type === "video" ? mediaSource(item).thumbnailUrl : mediaSource(item).displayUrl,
      )
      .filter((url) => url !== undefined),
    4,
  );
  usePrefetchVideos(
    neighbours
      .slice(0, 2)
      .filter((item) => item.type === "video")
      .map((item) => playbackUrl(mediaSource(item).url)),
    3,
  );
}

export function MediaViewer({
  item,
  close,
  items = [item],
  related = items,
  total,
  navigate,
  pageRetry,
  follow,
  onReturnFocus,
  actions,
  itemLabel,
  sideBySide = false,
  bare = false,
  quiet = false,
  routeBacked = false,
}: {
  item: MediaItem;
  close: () => void;
  items?: MediaItem[];
  /** The loaded items the version strip and Details › From and Derived look among; `items` by default. */
  related?: MediaItem[];
  /** How many items match, where `items` are only those loaded so far. */
  total?: number;
  navigate?: (item: MediaItem) => void;
  pageRetry?: { loading: boolean; previous?: () => void; next?: () => void };
  /** Opens a result Details links to as a step of its own; elsewhere the link leaves for the gallery. */
  follow?: (item: MediaItem) => void;
  onReturnFocus?: (item: MediaItem) => void;
  /** The opening surface's own actions, in place of the item's prompt field and actions. */
  actions?: ViewerActions;
  /** Names each item: the shown one's name takes the position badge's place. */
  itemLabel?: (item: MediaItem) => string;
  /** A comparison: on desktop its sides show together, picked as in Dream, behind Side by Side. */
  sideBySide?: boolean;
  /** Only the media and its navigation, over any dialog: no details, actions or item keys. */
  bare?: boolean;
  routeBacked?: boolean;
  /** On phones the gallery opens with its actions and leaves thumbnails collapsed. */
  quiet?: boolean;
}) {
  const phone = usePhone();
  const noun = bare ? "Image" : "Generation";
  const [together, setTogether] = useState(false);
  const [version, setVersion] = useState<{ id: string; active: boolean } | null>(null);
  // An accepted retry follows its replacement only while the failed item is still shown.
  const [replacement, setReplacement] = useState<{ from: string; job: string } | null>(null);
  const recordView = useRecordGalleryView();
  const displayed = version?.id === item.id ? { ...item, upscaleActive: version.active } : item;
  const source = mediaSource(displayed);
  const rating = useMediaRating(displayed);
  // Work still running is viewable while it is the current item, so it navigates like a result.
  const viewable = items.filter((candidate) => candidate.url || candidate.id === item.id);
  const currentIndex = viewable.findIndex((candidate) => candidate.id === item.id);
  const canNavigate = !!navigate && currentIndex >= 0 && viewable.length > 1;
  const sides = sideBySide && canNavigate && !phone;
  const showTogether = together && sides;
  // A side shown alone from the sides steps back to them on Escape.
  const [soloFromSides, setSoloFromSides] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);
  useNeighbourPrefetch(viewable, currentIndex);
  usePrefetchResultSuggestions(!bare && !actions ? item : undefined);
  const gestureClick = useRef(false);
  const [compare, setCompare] = useState(false);
  const [localDetails, setLocalDetails] = useState(false);
  const [rememberedDetails, setRememberedDetails] = useRemembered("viewer-details", true);
  const [details, setDetails] =
    quiet || bare ? [localDetails, setLocalDetails] : [rememberedDetails, setRememberedDetails];
  const [sheet, setSheet] = useState(false);
  const detailsOpen = phone ? sheet : details;
  const [chrome, setChrome] = useState<"standard" | "full" | "image">("standard");
  // Phones cycle actions, thumbnails and media alone; desktop C shows the media alone or not.
  const cycling = phone && quiet;
  const immersive = quiet && chrome === "image";
  const actionsOpen = !immersive && !sheet;
  const thumbnailsOpen = !cycling || chrome === "full";
  // Navigation replaces the media, and focus on it would fall out of the viewer beyond its keys.
  const stage = useRef<HTMLDivElement>(null);
  // The dialog mounts its content after the viewer, so effects on the stage wait for it.
  const [stageNode, setStageNode] = useState<HTMLDivElement | null>(null);
  function cycleChrome() {
    stage.current?.focus({ preventScroll: true });
    setChrome((shown) => (shown === "standard" ? "full" : shown === "full" ? "image" : "standard"));
  }
  const containStage = useCallback((view: HTMLDivElement | null) => {
    stage.current = view;
    setStageNode(view);
    // Keys reach the viewer from the start, before the dialog's own focus lands on its control.
    view?.focus({ preventScroll: true });
  }, []);
  // An action that turns busy disables its button, so focus falls to the page (a menu's return to
  // it too); the stage takes focus back and the key that landed on the page.
  useEffect(() => {
    const regain = (event: KeyboardEvent) => {
      const view = stage.current;
      if (event.target !== document.body || !view || layerAbove(view)) return;
      view.focus();
      const { key, code, altKey, ctrlKey, metaKey, shiftKey, repeat } = event;
      const again = new KeyboardEvent("keydown", {
        key,
        code,
        altKey,
        ctrlKey,
        metaKey,
        shiftKey,
        repeat,
        bubbles: true,
        cancelable: true,
      });
      if (!view.dispatchEvent(again)) event.preventDefault();
    };
    document.addEventListener("keydown", regain);
    return () => document.removeEventListener("keydown", regain);
  }, []);
  const shownId = useRef(item.id);
  useLayoutEffect(() => {
    if (shownId.current !== item.id) {
      setReplacement(null);
      setSheet(false);
      setVersion(null);
      if (document.activeElement === document.body && !layerAbove(stage.current))
        stage.current?.focus({ preventScroll: true });
    }
    shownId.current = item.id;
  }, [item.id]);
  const [deleting, setDeleting] = useState(false);
  const shortcutActions = useRef<ActionGroups>([]);
  // Runs this viewer queued outside the item's session still join their source's strip.
  const [queued, setQueued] = useState<QueuedRun[]>([]);
  const jobs = useQuery({ ...queueQuery, select: versionJobs }).data;
  const savedRelated = useQuery({
    ...galleryRelatedQuery(item.id),
    enabled: routeBacked && item.status === "done",
    placeholderData: (previous) =>
      previous?.items.some((result) => result.id === item.id) ? previous : undefined,
  }).data?.items;
  const relatives = useMemo(() => {
    if (!savedRelated?.length) return related;
    return [
      ...new Map([...savedRelated, ...related].map((result) => [result.id, result])).values(),
    ];
  }, [related, savedRelated]);
  const family = useRunFamily(item, queued, relatives, jobs);
  const members = useMemo(() => {
    const set = setMembers(relatives, item);
    if (!sideBySide) return set;
    // A comparison's set follows its sides (A, B, C).
    const side = (member: MediaItem) => {
      const at = items.findIndex(({ id }) => id === member.id);
      return at < 0 ? items.length : at;
    };
    return set.sort((a, b) => side(a) - side(b));
  }, [relatives, item, sideBySide, items]);
  const hasRelatedThumbnails = family.length > 1 || members.length > 1;
  const nearby =
    quiet && thumbnailsOpen && !hasRelatedThumbnails
      ? currentIndex < 0
        ? [displayed]
        : viewable.slice(Math.max(0, currentIndex - 4), currentIndex + 5)
      : undefined;
  function showDetails() {
    if (phone) setSheet(true);
    else setDetails(true);
  }
  const position =
    canNavigate && itemLabel
      ? itemLabel(item)
      : item.resultSet && (!canNavigate || members.length > 1)
        ? setPosition(item, members)
        : canNavigate
          ? `${currentIndex + 1} / ${Math.max(total ?? 0, viewable.length)}`
          : undefined;
  const promptDrafts = useRef(new Map<string, string>());
  const proposals = useRef(new Map<string, ItemChange<string>>());
  const iteration = useMediaIteration(item);
  const rememberQueued = (job: string) => setQueued((runs) => [...runs, { job, from: item.id }]);
  // The run belongs to the item it started on, even once the viewer has moved on.
  function iterate(next: Iteration, onQueued?: () => void, onRejected?: () => void) {
    void iteration.mutateAsync(next).then(
      (job) => {
        rememberQueued(job);
        onQueued?.();
      },
      () => onRejected?.(),
    );
  }
  const pending = iteration.variables;
  function move(direction: -1 | 1) {
    if (deleting || layerAbove(stage.current)) return;
    // Navigation stops at either end rather than wrapping round.
    const next = canNavigate && viewable[currentIndex + direction];
    if (!next) {
      if (!pageRetry?.loading) pageRetry?.[direction === -1 ? "previous" : "next"]?.();
      return;
    }
    setCompare(false);
    navigate!(next);
    return next;
  }
  const returnTarget = useRef(document.activeElement as HTMLElement | null);
  const restoreFocus = useRef(true);
  const currentReturn = useRef({ item, onReturnFocus });
  currentReturn.current = { item, onReturnFocus };
  useEffect(
    () => () => {
      const target = returnTarget.current;
      requestAnimationFrame(() => {
        if (!restoreFocus.current) return;
        const current = currentReturn.current;
        if (current.onReturnFocus) current.onReturnFocus(current.item);
        else if (document.activeElement === document.body && target?.isConnected)
          target.focus({ preventScroll: true });
      });
    },
    [],
  );
  const detailsSurface = (
    <ViewerDetails
      item={displayed}
      related={related}
      follow={
        follow &&
        ((next) => {
          setCompare(false);
          follow(next);
        })
      }
      opened={detailsOpen}
      hidden={immersive}
      phone={phone}
      editMetadata={!bare && !actions}
      zIndex={bare ? getDefaultZIndex("max") : undefined}
      close={() => setSheet(false)}
    />
  );
  // Escape closes the docked Details first, as the layer over the media, then returns a side shown
  // alone to the sides, then closes the viewer.
  function dismiss() {
    if (immersive && !phone) return setChrome("standard");
    dismissViewer(
      !phone && details,
      stage.current,
      () => setDetails(false),
      () => (sides && soloFromSides ? showSides(true) : close()),
    );
  }
  function showSides(shown: boolean) {
    setTogether(shown);
    setSoloFromSides(false);
  }
  /** Shows one side alone, from the sides. */
  function showSide(side: MediaItem) {
    setTogether(false);
    setSoloFromSides(true);
    if (side.id !== item.id) navigate!(side);
    stage.current?.focus({ preventScroll: true });
  }
  /** A comparison's keys: ←/→ move between the sides, 1–3 pick one, Z shows one alone or all. */
  function sideKey(key: string) {
    if (!sides) return false;
    if (/^[1-9]$/.test(key) && Number(key) <= viewable.length) {
      const side = viewable[Number(key) - 1];
      if (side.id !== item.id) navigate!(side);
      return true;
    }
    const buttons = showTogether
      ? [...(stage.current?.querySelectorAll<HTMLElement>("[data-side]") ?? [])]
      : [];
    const focused = buttons.indexOf(document.activeElement as HTMLElement);
    if (key === "z") {
      if (showTogether) showSide(viewable[focused < 0 ? currentIndex : focused]);
      else showSides(true);
      return true;
    }
    if (showTogether && (key === "arrowleft" || key === "arrowright")) {
      const from = focused < 0 ? currentIndex : focused;
      const to = Math.max(0, Math.min(buttons.length - 1, from + (key === "arrowright" ? 1 : -1)));
      buttons[to]?.focus();
      return true;
    }
    return false;
  }
  const toggleDetails = () => {
    if (phone) setSheet(true);
    else setDetails((open) => !open);
  };
  function swipe(direction: SwipeDirection) {
    if (deleting || layerAbove(stage.current)) return false;
    if (direction === "down") close();
    else if (direction === "up") showDetails();
    else return Boolean(move(direction === "left" ? 1 : -1));
    return false;
  }
  const previous = canNavigate ? viewable[currentIndex - 1] : undefined;
  const next = canNavigate ? viewable[currentIndex + 1] : undefined;
  const strip = useStrip({ previous: Boolean(previous), next: Boolean(next) }, swipe, () => {
    // Safari can click on release even when the finger dragged or the picture changed.
    gestureClick.current = true;
  });
  const retryPrevious = !previous && Boolean(pageRetry?.previous);
  const retryNext = !next && Boolean(pageRetry?.next);
  const showNavigation = canNavigate || retryPrevious || retryNext;
  useViewerWheel(stageNode, showNavigation && !compare && !sheet && !deleting, move);
  const moveButton = (direction: -1 | 1) => {
    const backwards = direction === -1;
    const available = backwards ? previous : next;
    const retry = !available && pageRetry?.[backwards ? "previous" : "next"];
    const label = `${retry ? "Retry Loading " : ""}${backwards ? "Previous" : "Next"} ${noun}`;
    const disabled = !available && (!retry || pageRetry?.loading);
    const Icon = retry ? icons.retry : backwards ? icons.previous : icons.next;
    return (
      <Tooltip label={phone ? label : `${label} (${backwards ? "←" : "→"})`}>
        <ActionIcon
          aria-label={label}
          variant="default"
          data-disabled={disabled || undefined}
          aria-disabled={disabled || undefined}
          onClick={(event) => {
            event.stopPropagation();
            if (retry && document.activeElement === event.currentTarget)
              stage.current?.focus({ preventScroll: true });
            move(direction);
          }}
        >
          <Icon size={phone ? 16 : 20} />
        </ActionIcon>
      </Tooltip>
    );
  };
  useLayoutEffect(() => strip.arrived(), [item.id, showTogether]);
  useStageRecenter(stageNode, strip.ref);
  const onRetried = (job: string) => {
    if (shownId.current === item.id && !strip.settling.current)
      setReplacement({ from: item.id, job });
  };
  useEffect(() => {
    if (replacement?.from !== item.id || deleting) return;
    const retried = related.find((candidate) => candidate.jobId === replacement.job);
    if (!retried) return;
    setReplacement(null);
    if (!strip.settling.current) navigate?.(retried);
  }, [replacement, item.id, related, navigate, deleting, strip.settling]);
  const sideBySideAction: Action = {
    id: "side-by-side",
    label: "Side by Side",
    icon: icons.compareSideBySide,
    pressed: together,
    onClick: () => showSides(!together),
  };
  // A surface's own actions answer E and F alone of the item keys; C works where media goes alone.
  const ownActionKeys = ["D", "Delete", "P", "R", "U"];
  const shortcutList = [
    ...viewerKeys.filter(
      ({ keys: [[key]] }) => (key !== "C" || quiet) && !(actions && ownActionKeys.includes(key)),
    ),
    ...(sides ? sideShortcuts : []),
  ];
  // Running, failed and cancelled work and videos take the same touch swipes as a picture at Fit.
  const touchSwipe = useTouchSwipe(strip.gesture);
  const stageSwipe = useTouchSwipe(strip.gesture);
  return (
    <>
      <Modal
        opened
        onClose={close}
        // Escape is handled below so nested menus, popovers and sheets close only themselves.
        closeOnEscape={false}
        withCloseButton={false}
        title={<VisuallyHidden>{bare ? "Preview" : "Generation"}</VisuallyHidden>}
        // Over the popover or dialog a bare viewer opens from.
        zIndex={bare ? getDefaultZIndex("max") : undefined}
        returnFocus={false}
        removeScrollProps={{ allowPinchZoom: true }}
        fullScreen
        variant="viewer"
        classNames={{
          content: redesign ? `${classes.content} ${classes.redesignContent}` : classes.content,
          body: classes.body,
          header: classes.header,
          overlay: redesign ? `${classes.overlay} ${classes.redesignOverlay}` : classes.overlay,
        }}
        onKeyDownCapture={(event) => {
          // A hovered control's open tooltip would otherwise take the first Escape for itself.
          const target = event.target as Element;
          if (
            event.key === "Escape" &&
            !event.nativeEvent.isComposing &&
            !deleting &&
            !layerAbove(stage.current, event) &&
            event.currentTarget.contains(target) &&
            !target.closest(`${textField},select,[aria-haspopup][aria-expanded="true"]`)
          ) {
            event.preventDefault();
            dismiss();
          }
        }}
        onKeyDown={(event) => {
          // Portalled layers (menus, popovers, the details sheet) bubble here through React.
          if (
            deleting ||
            layerAbove(stage.current, event) ||
            event.defaultPrevented ||
            !event.currentTarget.contains(event.target as Node)
          )
            return;
          if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            // The first Escape leaves a text box, keeping its edit; the next one dismisses.
            if ((event.target as Element).closest(textField))
              stage.current?.focus({ preventScroll: true });
            else dismiss();
            return;
          }
          if (
            event.key === "?" &&
            !phone &&
            !bare &&
            !event.nativeEvent.isComposing &&
            !(event.target as Element).closest(textField)
          ) {
            event.preventDefault();
            setShortcuts(!shortcuts);
            return;
          }
          if (
            event.nativeEvent.isComposing ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            (event.target as Element).closest(
              'input,textarea,select,video,[contenteditable="true"],[role="slider"],[role="menu"],[role="listbox"]',
            )
          )
            return;
          if (sideKey(event.key.toLowerCase())) {
            event.preventDefault();
            return;
          }
          // A surface's own actions take E for their Edit and F for their Like, and leave Delete alone.
          const shortcut =
            !bare &&
            (actions ? { ...viewerShortcuts, e: "edit", f: "like" } : viewerShortcuts)[
              event.key.toLowerCase()
            ];
          const found =
            shortcut && findAction(actions?.groups ?? shortcutActions.current, shortcut);
          if (found) {
            event.preventDefault();
            // A control with options runs its first, as a click on it would.
            const action = usualAction(found);
            if (
              action?.onClick &&
              !found.disabled &&
              !action.disabled &&
              !action.loading &&
              !event.repeat
            ) {
              if (immersive) flushSync(() => setChrome("standard"));
              action.onClick();
            }
          } else if (
            !actions &&
            !bare &&
            ["d", "f"].includes(event.key.toLowerCase()) &&
            item.status === "done" &&
            item.url
          ) {
            event.preventDefault();
            if (!event.repeat) (event.key.toLowerCase() === "f" ? rating.like : rating.dislike)();
          } else if (!actions && !bare && event.key === "Delete") {
            event.preventDefault();
            setDeleting(true);
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            showDetails();
          } else if (quiet && event.key.toLowerCase() === "c") {
            event.preventDefault();
            if (event.repeat) return;
            if (cycling) cycleChrome();
            else setChrome(immersive ? "standard" : "image");
          } else if (showNavigation && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
            event.preventDefault();
            move(event.key === "ArrowLeft" ? -1 : 1);
          }
        }}
      >
        <div
          className={classes.layout}
          // A press anywhere but the prompt leaves it, keeping its edit: the zoom library cancels
          // mouse down to pan, and touch and WebKit presses on a button leave focus in the text.
          onPointerDownCapture={() => {
            gestureClick.current = false;
          }}
          onPointerDown={(event) => {
            const target = event.target as Element;
            if (
              event.button === 0 &&
              document.activeElement?.closest(`.${classes.promptRow}`) &&
              event.currentTarget.contains(target) &&
              !target.closest(`.${classes.promptRow}`) &&
              !layerAbove(event.currentTarget)
            )
              stage.current?.focus({ preventScroll: true });
          }}
          onClickCapture={(event) => {
            if (!gestureClick.current || event.detail === 0) return;
            event.preventDefault();
            event.stopPropagation();
            gestureClick.current = false;
          }}
          onClick={(event) => {
            if (!nearControl(event)) close();
          }}
        >
          <div
            className={classes.main}
            data-docked={!bare || undefined}
            data-viewer-chrome={quiet ? (cycling || immersive ? chrome : "full") : undefined}
          >
            <ViewerChrome
              item={displayed}
              actions={
                phone
                  ? (retryPrevious || retryNext) &&
                    !showTogether && (
                      <Group gap={2} wrap="nowrap">
                        {retryPrevious && moveButton(-1)}
                        {retryNext && moveButton(1)}
                      </Group>
                    )
                  : !bare && (
                      <ShortcutsPopover
                        shortcuts={shortcutList}
                        opened={shortcuts}
                        setOpened={setShortcuts}
                        position="bottom-end"
                        variant="default"
                      />
                    )
              }
              label={
                position && (
                  <VisuallyHidden role="status" aria-label="Current Result">
                    {position}
                  </VisuallyHidden>
                )
              }
              hidden={immersive}
              details={{ opened: detailsOpen, phone, toggle: toggleDetails }}
              focusClose={bare}
              closeLabel={bare ? "Close Preview" : "Close Generation"}
              close={close}
            />
            <div
              ref={containStage}
              className={`${classes.stage} ${classes.viewerStage}`}
              data-viewer-stage
              tabIndex={-1}
              onPointerDown={(event) => {
                if (compare || showTogether) return;
                const target = event.target as HTMLElement;
                // When the strip moves away under a second touch, the stationary stage owns it.
                if (
                  target === event.currentTarget ||
                  target === strip.ref.current ||
                  target.classList.contains(classes.viewerPlaceholder)
                )
                  stageSwipe.onPointerDown(event);
              }}
              onPointerMove={stageSwipe.onPointerMove}
              onPointerUp={stageSwipe.onPointerUp}
              onPointerCancel={stageSwipe.onPointerCancel}
            >
              {showTogether ? (
                <ViewerSides
                  items={viewable}
                  current={item}
                  label={(side) => itemLabel?.(side) ?? ""}
                  pick={navigate!}
                  solo={showSide}
                  onDisplayed={bare ? undefined : recordView}
                />
              ) : (
                <>
                  {showNavigation && !phone && !immersive && (
                    <Group
                      className={classes.navigation}
                      data-chrome
                      justify="space-between"
                      wrap="nowrap"
                    >
                      {moveButton(-1)}
                      {moveButton(1)}
                    </Group>
                  )}
                  <div ref={strip.ref} className={classes.mediaStrip}>
                    <Neighbour item={previous} side="previous" />
                    {!item.url ? (
                      <div className={classes.status} {...touchSwipe}>
                        <MediaJobStatus key={item.id} item={item} onRetried={onRetried} />
                      </div>
                    ) : item.type === "video" ? (
                      <ViewerVideo
                        id={item.id}
                        src={playbackUrl(source.url)}
                        poster={source.thumbnailUrl}
                        width={source.width}
                        height={source.height}
                        swipe={touchSwipe}
                        onTap={cycling ? cycleChrome : undefined}
                        hideControls={immersive}
                        onDisplayed={bare ? undefined : () => recordView(item)}
                      />
                    ) : compare && item.upscale?.url ? (
                      <div className={classes.comparison}>
                        <Suspense fallback={<LoadingState label="Loading Comparison" fill />}>
                          <MediaComparison
                            first={{ src: item.url, label: "Original", alt: "Original Result" }}
                            second={{
                              src: item.upscale.url,
                              label: "Upscale",
                              alt: "Upscaled Result",
                            }}
                            width={item.width}
                            height={item.height}
                          />
                        </Suspense>
                      </div>
                    ) : (
                      <Suspense
                        fallback={
                          source.thumbnailUrl ? (
                            <img
                              src={source.thumbnailUrl}
                              alt=""
                              aria-hidden
                              className={classes.viewerPlaceholder}
                              width={source.width}
                              height={source.height}
                              draggable={false}
                              onClick={(event) => event.stopPropagation()}
                            />
                          ) : (
                            <LoadingState label="Loading Image" fill />
                          )
                        }
                      >
                        <ZoomImage
                          mediaId={item.id}
                          src={source.displayUrl}
                          original={source.url}
                          alt={item.prompt || "Generated Image"}
                          placeholder={source.thumbnailUrl}
                          width={source.width}
                          height={source.height}
                          swipe={strip.gesture}
                          onTap={cycling ? cycleChrome : undefined}
                          doubleClickZoom={!phone}
                          hideControls={immersive}
                          onDisplayed={bare ? undefined : () => recordView(item)}
                        />
                      </Suspense>
                    )}
                    <Neighbour item={next} side="next" />
                  </div>
                </>
              )}
            </div>
            {!bare && (
              <div
                className={classes.dockedControls}
                hidden={immersive}
                data-actions-hidden={sheet || undefined}
                inert={!actionsOpen}
                onClick={(event) => event.stopPropagation()}
              >
                <MediaViewerDock
                  item={displayed}
                  family={family}
                  set={sideBySide && phone && members.length < 2 ? viewable : members}
                  nearby={nearby}
                  showThumbnails={thumbnailsOpen}
                  choose={(next) => {
                    setCompare(false);
                    navigate?.(next);
                  }}
                  actions={
                    actions ? (
                      <ActionBarSurface
                        aria-label={actions.label}
                        radius="lg"
                        className={classes.actions}
                        onClick={(event) => event.stopPropagation()}
                      >
                        <ViewerActionGroups
                          groups={sides ? [[sideBySideAction], ...actions.groups] : actions.groups}
                          labelled={[...actions.labelled, "side-by-side"]}
                          equal={actions.equal}
                        />
                      </ActionBarSurface>
                    ) : (
                      <MediaViewerActions
                        item={displayed}
                        compare={compare}
                        iterate={iterate}
                        promptDrafts={promptDrafts.current}
                        proposals={proposals.current}
                        pending={pending}
                        onCompare={() => {
                          if (!compare && phone && quiet && hasRelatedThumbnails) setChrome("full");
                          setCompare(!compare);
                        }}
                        onDelete={() => setDeleting(true)}
                        onQueued={rememberQueued}
                        onRetried={onRetried}
                        onVersionChange={(id, active) => {
                          if (shownId.current === id) setVersion({ id, active });
                        }}
                        shortcuts={shortcutActions}
                        lead={sides ? sideBySideAction : undefined}
                        onApplied={(destination) => {
                          restoreFocus.current = false;
                          if (!destination || (destination === "route" && !routeBacked)) close();
                        }}
                      />
                    )
                  }
                />
              </div>
            )}
          </div>
          {!phone && detailsSurface}
        </div>
        {phone && detailsSurface}
      </Modal>
      <DeleteMediaDialog
        opened={deleting}
        ids={[item.id]}
        close={() => setDeleting(false)}
        onDeleted={(deleted) => {
          if (deleted.includes(item.id)) close();
        }}
      />
    </>
  );
}
