import { Button, Checkbox, Loader, Paper, Stack, Text, UnstyledButton } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type { MediaItem } from "../../../shared/media";
import { finishedItemStatuses, terminalStatuses } from "../../../shared/queue";
import { icons } from "../../ui/icons";
import { useTouch } from "../../ui/usePhone";
import {
  JobProgressBar,
  explainedFailure,
  jobReason,
  jobStatus,
  statusLabels,
} from "../generation/JobProgress";
import { queueQuery, useQueueAction, withQueuePosition } from "../generation/Queue";
import { galleryReferenceType } from "../generation/references";
import { comparisonVariant, mediaTimestamp, mediaTitle, videoDuration } from "./mediaLabels";
import { mediaOriginBadge } from "./mediaOriginBadge";
import { mediaSource } from "./mediaSource";
import { upscaling, useStopUpscale } from "./UpscaleControls";
import type { useHoldToSelect } from "./useHoldToSelect";
import { useMediaAction } from "./useMediaAction";
import { VideoDurationBadge } from "./VideoDurationBadge";

import classes from "./MediaTile.module.css";

/** Saved, failed or cancelled; anything else is still generating. */
export const finished = (item: { status?: unknown }) =>
  finishedItemStatuses.has(String(item.status));

function useQueueJob(jobId: string | undefined, enabled: boolean) {
  return useQuery({
    ...queueQuery,
    select: (data) => {
      const job = data.jobs.find((job) => job.id === jobId);
      return job && withQueuePosition(job, data.queuePositions);
    },
    enabled: Boolean(jobId) && enabled,
  }).data;
}

/** Progress, phase and Stop while generating; the reason and Retry once failed. */
function TileStatus({
  item,
  onTryAgain,
}: {
  item: MediaItem;
  onTryAgain?: (item: MediaItem) => void;
}) {
  const job = useQueueJob(item.jobId, item.status !== "done");
  const action = useQueueAction(job?.id);
  const edit = useMediaAction(item);
  const [retrying, setRetrying] = useState(false);
  const active = !finished(item);
  // Studio runs it again once its worker recovers, so it reads as pending, without Retry.
  const recovering = item.status === "failed" && Boolean(job?.retrying);
  const failed = item.status === "failed" && !recovering;
  const label =
    active || recovering
      ? jobStatus(job ?? { status: "queued" })
      : statusLabels[failed ? "failed" : "cancelled"];
  const reason =
    item.status === "failed"
      ? job?.reason || ("error" in item && typeof item.error === "string" ? item.error : "")
      : active
        ? jobReason(job ?? { status: "queued" })
        : "";
  // A multi-output run shows one Cancel, on its first unfinished placeholder.
  const owner = job?.items.find((entry) => !finished(entry));
  const cancellable =
    active &&
    job &&
    !job.cancelling &&
    !terminalStatuses.has(job.status) &&
    (!owner || owner.id === item.id);
  const permanent = failed && job?.status === "failed" && job.permanent;
  const retryable = failed && job?.status === "failed" && !job.permanent && onTryAgain;
  const editable = permanent;
  return (
    <>
      <div className={classes.status} data-failed={failed || undefined}>
        {active || recovering ? (
          <Loader size="sm" color="gray" />
        ) : (
          <icons.failed size={20} color={failed ? "var(--mantine-color-red-6)" : undefined} />
        )}
        <Text size="sm" fw={600} c={failed ? "red" : undefined} lineClamp={3} title={label}>
          {label}
        </Text>
        <Text size="xs" c="dimmed" lineClamp={2} title={reason || undefined}>
          {(failed && explainedFailure([item])?.title) || reason || mediaTitle(item)}
        </Text>
      </div>
      {active && job && (
        <div className={classes.progress}>
          <JobProgressBar job={job} />
        </div>
      )}
      {(cancellable || retryable || editable) && (
        <div className={classes.statusAction}>
          {cancellable ? (
            <Button
              size="compact-sm"
              variant="default"
              radius="xl"
              leftSection={<icons.stop size={14} />}
              aria-label={`Stop ${mediaTitle(item)}`}
              disabled={action.isPending}
              onClick={() => action.mutate({ id: job.id, action: "cancel" })}
            >
              Stop
            </Button>
          ) : editable ? (
            <Button
              size="compact-sm"
              variant="default"
              radius="xl"
              leftSection={<icons.edit size={14} />}
              aria-label={`Edit ${mediaTitle(item)}`}
              loading={edit.isPending}
              onClick={() => edit.mutate({ operation: "image" })}
            >
              Edit
            </Button>
          ) : (
            <Button
              size="compact-sm"
              variant="default"
              radius="xl"
              leftSection={<icons.retry size={14} />}
              aria-label={`Retry ${mediaTitle(item)}`}
              disabled={retrying}
              onClick={async () => {
                setRetrying(true);
                try {
                  await onTryAgain!(item);
                } finally {
                  setRetrying(false);
                }
              }}
            >
              Retry
            </Button>
          )}
        </div>
      )}
    </>
  );
}

/** A finished item's upscale while it is queued or running: its progress and Stop. */
function TileUpscale({ item }: { item: MediaItem }) {
  const stop = useStopUpscale(item);
  const job = useQueueJob(item.upscale?.jobId, true);
  if (!stop) return null;
  const reason = job && jobReason(job);
  return (
    <>
      {job && (
        <div className={classes.progress}>
          <JobProgressBar job={job} />
        </div>
      )}
      <div className={classes.statusAction}>
        <Stack align="center" gap={4} miw={0} px="xs">
          {job && (
            <Paper className={classes.upscaleStatus} px="xs" py={4} withBorder>
              <Text size="xs" lineClamp={2}>
                {jobStatus(job)}
              </Text>
              {reason && (
                <Text size="xs" c="dimmed" lineClamp={2} title={reason}>
                  {reason}
                </Text>
              )}
            </Paper>
          )}
          <Button
            size="compact-sm"
            variant="default"
            radius="xl"
            leftSection={<icons.stop size={14} />}
            aria-label={`Stop Upscale of ${mediaTitle(item)}`}
            disabled={stop.isPending}
            onClick={stop.stop}
          >
            Stop Upscale
          </Button>
        </Stack>
      </div>
    </>
  );
}

/** One result tile, with media, status and actions. */
export function MediaTile({
  item,
  label,
  selecting = false,
  selected = false,
  pressed,
  select,
  hold,
  holdId,
  caption,
  galleryTile,
  inComparison = false,
  detail,
  actions,
  className,
  style,
  onOpen,
  onMenu,
  onSelectionMenu,
  onTryAgain,
  onKeyDown,
  eager,
  large,
  fit,
}: {
  item: MediaItem;
  label?: string;
  selecting?: boolean;
  selected?: boolean;
  pressed?: boolean;
  /** The gallery selection's actions. */
  select?: {
    toggle: (items: MediaItem[]) => void;
    click: (
      items: MediaItem[],
      event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
    ) => boolean;
  };
  hold: ReturnType<typeof useHoldToSelect>;
  /** Collection tiles can share a cover; their hold belongs to the collection. */
  holdId?: string;
  /** Hover captions, captions always shown, or none (phones without Tile Captions). */
  caption: "hover" | "pinned" | "none";
  galleryTile?: boolean;
  inComparison?: boolean;
  detail?: string;
  actions?: ReactNode;
  className?: string;
  style?: CSSProperties;
  onOpen: () => void;
  onMenu?: () => void;
  onSelectionMenu?: (x: number, y: number) => void;
  onTryAgain?: (item: MediaItem) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLButtonElement>) => void;
  /** In view now: its thumbnail loads ahead of those placed just outside the view. */
  eager?: boolean;
  /** Wider than the thumbnail covers: a picture shows its display copy. */
  large?: boolean;
  /** Shows the whole picture over a dimmed copy of its thumbnail. */
  fit?: boolean;
}) {
  // Touch holds use Studio's menu or selection instead of a native drag lift.
  const touch = useTouch();
  const pressId = holdId ?? item.id;
  // Its Stop takes the caption's place at the foot of the tile.
  const upscaleShown = item.status === "done" && upscaling(item) && !selecting;
  const media = mediaSource(item);
  const video = item.type === "video";
  const source =
    (large && !video && media.displayUrl !== media.url ? media.displayUrl : media.thumbnailUrl) ||
    item.preview ||
    (video ? undefined : media.url);
  // The smaller thumbnail can be cached when the larger rendition is unavailable.
  const renditions = [source, ...(video ? [] : [media.thumbnailUrl, media.url])].filter(
    (url, index, all): url is string => Boolean(url) && all.indexOf(url) === index,
  );
  const [retry, setRetry] = useState({ source, count: 0 });
  const attempt = retry.source === source ? retry.count : 0;
  const lastRendition = renditions.length - 1;
  const preview = renditions[Math.min(attempt, lastRendition)];
  const retries = Math.max(0, attempt - lastRendition);
  const previewFailed = retries > 5;
  const retryTimer = useRef(0);
  useLayoutEffect(() => () => window.clearTimeout(retryTimer.current), [source, preview, attempt]);
  // Keep the previous image in the tile until the replacement is ready to paint.
  const [shown, setShown] = useState<{ key: string; url: string }>();
  const loading =
    preview && !previewFailed ? { key: `${preview}#${attempt}`, url: preview } : undefined;
  const pictures = [shown, loading?.key === shown?.key ? undefined : loading].filter(
    (picture) => picture !== undefined,
  );
  const retryPreview = () => {
    const next = { source, count: attempt + 1 };
    if (attempt < lastRendition || retries >= 5) setRetry(next);
    else retryTimer.current = window.setTimeout(() => setRetry(next), 1000 * 2 ** retries);
  };
  const title = mediaTitle(item);
  const markOrigin = galleryTile && item.status === "done";
  const timestamp = markOrigin ? mediaTimestamp(item) : undefined;
  const duration = item.status === "done" ? videoDuration(item) : "";
  const badge = markOrigin ? mediaOriginBadge(item, inComparison) : undefined;
  const subtitle = item.resultSet?.caption || detail || comparisonVariant(item);
  const [entering] = useState(
    () => !finished(item) && Date.now() - Date.parse(item.createdAt || "") < 10_000,
  );
  // The rating sits small at the right of the caption's line, where the caption is.
  const rated =
    !galleryTile && item.status === "done" && !upscaleShown && !selecting && Boolean(item.rating);
  const RatingIcon = item.rating === "disliked" ? icons.dislike : icons.like;
  function openMenu(x: number, y: number) {
    if (selecting) {
      if (!onSelectionMenu) return false;
      if (!selected) select!.toggle([item]);
      onSelectionMenu(x, y);
      return true;
    }
    if (!onMenu) return false;
    onMenu();
    return true;
  }
  return (
    <div
      className={`${classes.tile} ${className || ""}`}
      style={style}
      data-entering={entering || undefined}
      data-selected={selected || undefined}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse")
          void event.currentTarget
            .querySelector("video")
            ?.play()
            .catch(() => {});
      }}
      onPointerLeave={(event) => {
        const preview = event.currentTarget.querySelector("video");
        if (!preview) return;
        preview.pause();
        delete preview.dataset.previewing;
      }}
      onContextMenu={(event) => {
        if (hold.held.current === pressId || openMenu(event.clientX, event.clientY))
          event.preventDefault();
      }}
    >
      <UnstyledButton
        className={classes.button}
        data-fit={fit || undefined}
        data-media-id={item.id}
        data-hold-id={holdId}
        aria-label={label || `${selecting ? "Select" : "Open"} ${item.type}: ${title}`}
        aria-description={badge?.label}
        aria-pressed={selecting ? selected : pressed}
        draggable={item.status === "done" && !touch}
        onKeyDown={(event) => {
          if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
            const rect = event.currentTarget.getBoundingClientRect();
            if (openMenu(rect.left + 16, rect.top + 16)) event.preventDefault();
            return;
          }
          onKeyDown?.(event);
        }}
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = "copy";
          event.dataTransfer.setData(
            galleryReferenceType,
            JSON.stringify({ id: item.id, type: item.type }),
          );
        }}
        onClick={(event) => {
          if (hold.consumeHold(pressId)) {
            event.preventDefault();
            return;
          }
          if (select?.click([item], event)) return;
          event.currentTarget.focus({ preventScroll: true });
          onOpen();
        }}
      >
        {fit && shown && (
          <img
            className={classes.backdrop}
            src={media.thumbnailUrl || shown.url}
            alt=""
            aria-hidden
            draggable={false}
          />
        )}
        {video && media.url && (
          <video
            className={`${classes.media} ${classes.videoPreview}`}
            data-loaded
            // A mouse over the tile plays Studio's short preview; leaving returns to the poster.
            src={media.url.replace("/comfy/view?", "/comfy/video-preview?")}
            preload="none"
            muted
            loop
            playsInline
            aria-hidden
            onPlaying={(event) => {
              event.currentTarget.dataset.previewing = "";
            }}
          />
        )}
        {pictures.map((picture) => (
          <img
            key={picture.key}
            className={classes.media}
            data-loaded={picture.key === shown?.key || undefined}
            data-replacement={Boolean(shown && picture.key !== shown.key) || undefined}
            src={picture.url}
            alt=""
            width={media.width || 1024}
            height={media.height || 1024}
            loading={eager ? "eager" : "lazy"}
            fetchPriority={eager ? "high" : undefined}
            decoding="async"
            draggable={false}
            onLoad={(event) => {
              if (picture.key === shown?.key) return;
              const img = event.currentTarget;
              void img.decode().then(
                () => {
                  if (img.isConnected) setShown(picture);
                },
                () => {
                  if (img.isConnected) retryPreview();
                },
              );
            }}
            onError={picture.key === loading?.key ? retryPreview : undefined}
          />
        ))}
        {item.status === "done" && !upscaleShown
          ? caption !== "none" && (
              <div className={classes.caption} data-pinned={caption === "pinned" || undefined}>
                {/* A pinned (phone) caption keeps to two lines in all. */}
                <Text size="sm" fw={500} lineClamp={caption === "pinned" && subtitle ? 1 : 2}>
                  {title}
                </Text>
                {subtitle && (
                  <Text size="xs" opacity={0.8} lineClamp={1}>
                    {subtitle}
                  </Text>
                )}
              </div>
            )
          : null}
        {(duration || timestamp || badge) && (
          <span className={classes.metadata}>
            <VideoDurationBadge duration={duration} inline />
            {badge && (
              <span className={classes.sourceBadge} title={badge.label} aria-hidden>
                <badge.icon size={12} />
              </span>
            )}
            {timestamp && (
              <time className={classes.timestamp} dateTime={timestamp.value}>
                {timestamp.time}
                <span className={classes.timestampDate}>, {timestamp.day}</span>
              </time>
            )}
          </span>
        )}
      </UnstyledButton>
      {previewFailed && item.status === "done" && !selecting && (
        <Button
          className={classes.previewRetry}
          size="compact-xs"
          variant="default"
          aria-label={`Retry Preview: ${title}`}
          onClick={() => setRetry({ source, count: 0 })}
        >
          Retry
        </Button>
      )}
      {item.status !== "done" && <TileStatus item={item} onTryAgain={onTryAgain} />}
      {upscaleShown && <TileUpscale item={item} />}
      {rated && (
        <div
          className={classes.rating}
          role="img"
          aria-label={item.rating === "liked" ? "Liked" : "Disliked"}
        >
          <RatingIcon size={14} fill="currentColor" />
        </div>
      )}
      {!selecting && actions}
      {selecting && (
        <Checkbox
          className={classes.check}
          checked={selected}
          aria-label={`Select ${title}`}
          onChange={() => select!.toggle([item])}
        />
      )}
    </div>
  );
}
