import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { api, type FeedEntry, queries, usePreviews } from "studio-web";
import type { StoreJob } from "studio-web/types";
import type { StoreMedia } from "studio-web/types";

import type { ActionGroups } from "../../ui/ActionBar";
import { useProfiles } from "../generation/composer/models";
import { namedItemActions } from "./itemActions";
import { useMediaActions } from "./MediaActions";
import { useItemDialogs } from "./MediaActionsDialogs";
import { MediaDetails } from "./MediaDetails";
import { metaLine } from "./MediaDetailsRows";
import { MediaJobStatus } from "./MediaJobStatus";
import { ViewerActionGroups } from "./MediaViewerActions";
import { MediaViewerDock } from "./MediaViewerDock";
import { MediaViewerPrompt } from "./MediaViewerPrompt";
import { ViewerFrame } from "./ViewerFrame";
import type { PageRetry } from "./ViewerMoveButton";
import { mediaPicture, mediaTitle } from "./ViewerPicture";

/** The keys that run the viewer's actions (Settings › Keyboard Shortcuts lists them). */
const actionKeys = {
  d: "dislike",
  Delete: "delete",
  e: "edit-image",
  f: "like",
  p: "prompt-composer",
  r: "new-seed",
};

/** Viewing marks an item viewed once it has stayed open a moment, so quick paging marks nothing. */
function useMarkViewed(item: StoreMedia) {
  const mark = useMutation({
    mutationFn: (id: number) =>
      api.request("PATCH /api/media/{id}/marks", {
        body: { viewed: true },
        params: { id: String(id) },
      }),
  });
  const unseen = item.viewedAt === undefined && item.deletedAt === undefined ? item.id : undefined;
  const send = useEffectEvent((id: number) => mark.mutate(id));
  useEffect(() => {
    if (unseen === undefined) return;
    const timer = setTimeout(() => send(unseen), 800);
    return () => clearTimeout(timer);
  }, [unseen]);
}

/** A run the strip picked, kept current by its job's events. */
function useRun(id: number | undefined): FeedEntry | undefined {
  const job = useQuery({
    ...queries.job(id ?? 0),
    enabled: id !== undefined,
  }).data;
  const previews = usePreviews();
  if (!job || id === undefined) return undefined;
  const phase = job.status as FeedEntry["phase"];
  return {
    error: phase === "failed" ? (job.error ?? "") : undefined,
    job,
    mediaIds: phase === "done" ? (job.resultIds ?? []) : [],
    phase,
    previews: phase === "running" ? (previews[id] ?? []) : [],
    progress: job.progress,
  };
}

/** The seconds into its video the viewer shows. */
const playback = (item: StoreMedia) =>
  document.querySelector<HTMLVideoElement>(`video[data-media-id="${item.id}"]`)?.currentTime;

/**
 * The gallery's viewer, the iteration hub for an item: its media with Details, its set and
 * version strips with runs still going, and its actions. A run picked in the strip shows its
 * progress in place of the media and gives way to its result once saved.
 */
export function MediaViewer({
  item,
  items = [item],
  total,
  navigate,
  pageRetry,
  follow,
  close,
  onReturnFocus,
  quiet = false,
}: {
  item: StoreMedia;
  /** The loaded list the viewer pages through. */
  items?: StoreMedia[];
  /** How many items match, where `items` are only those loaded so far. */
  total?: number;
  navigate?: (item: StoreMedia) => void;
  pageRetry?: PageRetry;
  /** Opens a result Details links to as a step of its own. */
  follow?: (item: StoreMedia) => void;
  close: () => void;
  onReturnFocus?: (item: StoreMedia) => void;
  /** On phones the gallery opens with its actions and leaves thumbnails collapsed. */
  quiet?: boolean;
}) {
  const client = useQueryClient();
  const { profiles } = useProfiles();
  const pictures = useMemo(() => items.map(mediaPicture), [items]);
  const picture = pictures.find(({ media }) => media.id === item.id) ?? mediaPicture(item);
  const [shownRun, setShownRun] = useState<{ from: number; job: number }>();
  const showingRun = useRun(shownRun?.from === item.id ? shownRun.job : undefined);
  // A finished run gives way to its first result.
  useEffect(() => {
    const result = showingRun?.mediaIds[0];
    if (result === undefined) return;
    setShownRun(undefined);
    void client.fetchQuery(queries.item(result)).then((made) => (navigate ?? follow)?.(made));
  }, [showingRun?.phase]);
  useMarkViewed(item);
  const restore = useRef(true);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const dialogs = useItemDialogs(item, close);
  const groups = useRef<ActionGroups>([]);
  groups.current = useMediaActions(item, {
    dialogs,
    onLeave: () => {
      restore.current = false;
    },
    playback: () => playback(item),
  });
  const choose = (next: StoreMedia) => {
    setShownRun(undefined);
    if (next.id !== item.id) (navigate ?? follow)?.(next);
  };
  const related = item.setId !== "" || item.parentId !== undefined;
  const index = items.findIndex(({ id }) => id === item.id);
  return (
    <>
      <ViewerFrame
        item={showingRun ? { ...picture, url: undefined } : picture}
        items={pictures}
        total={total}
        navigate={navigate && ((next) => choose(next.media))}
        pageRetry={pageRetry}
        close={close}
        onReturnFocus={onReturnFocus && ((shown) => onReturnFocus(shown.media))}
        restoreFocus={restore}
        quiet={quiet}
        heading={{
          title: mediaTitle(item),
          at: item.createdAt,
          meta: metaLine(item, profiles),
          duration: picture.duration,
        }}
        details={
          <MediaDetails
            item={item}
            open={follow && choose}
            editNotes={() => dialogs.open({ kind: "notes" })}
          />
        }
        detailsLayered={dialogs.opened}
        status={showingRun && <MediaJobStatus key={showingRun.job.id} entry={showingRun} />}
        keys={{ groups, actions: actionKeys }}
        blocked={dialogs.opened}
        dock={(thumbnails) => (
          <MediaViewerDock
            item={item}
            shownRun={showingRun ? showingRun.job.id : undefined}
            nearby={
              quiet && thumbnails && !related && index >= 0
                ? items.slice(Math.max(0, index - 4), index + 5)
                : undefined
            }
            showThumbnails={thumbnails}
            choose={choose}
            chooseRun={(job: StoreJob) => setShownRun({ from: item.id, job: job.id })}
            actions={
              <>
                <MediaViewerPrompt
                  item={item}
                  draft={drafts[item.id]}
                  setDraft={(prompt) => setDrafts((all) => ({ ...all, [item.id]: prompt }))}
                  dialogs={dialogs}
                />
                <ViewerActionGroups groups={groups.current} labelled={namedItemActions} />
              </>
            }
          />
        )}
      />
      {dialogs.dialogs}
    </>
  );
}
