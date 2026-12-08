import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { api, type FeedEntry, queries, usePreviews } from "studio-web";
import type { StoreJob } from "studio-web/types";
import type { StoreMedia } from "studio-web/types";

import type { ActionGroups } from "../../ui/actions";
import { useProfiles } from "../generation/composer/models";
import { mediaFile } from "../generation/composer/referenceMedia";
import { namedItemActions } from "./itemActions";
import { useMediaActions } from "./MediaActions";
import { useItemDialogs } from "./MediaActionsDialogs";
import { MediaComparison } from "./MediaComparison";
import { MediaDetails } from "./MediaDetails";
import { metaLine } from "./MediaDetailsRows";
import { MediaJobStatus } from "./MediaJobStatus";
import { ViewerActionGroups } from "./MediaViewerActions";
import { MediaViewerDock, useViewerShow } from "./MediaViewerDock";
import { MediaViewerPrompt } from "./MediaViewerPrompt";
import { usePrefetchNextSteps } from "./nextSteps";
import { OriginChip } from "./OriginChip";
import { useUpscaleShown } from "./upscale";
import { ViewerFrame } from "./ViewerFrame";
import type { PageRetry } from "./ViewerMoveButton";
import { mediaPicture, mediaTitle } from "./ViewerPicture";
import { useProposals } from "./viewerReview";

/** The keys that run the viewer's actions (Settings › Keyboard Shortcuts lists them). */
const actionKeys = {
  d: "dislike",
  Delete: "delete",
  e: "edit-image",
  f: "like",
  p: "prompt-composer",
  r: "new-seed",
  // Upscale's usual action: Show Upscale once there is one, else Upscale.
  u: "upscale",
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
  sides,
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
  /** A comparison's sides: each one's name, and whether they show together on desktop. */
  sides?: { label: (item: StoreMedia) => string; together: boolean };
  /** On phones the gallery opens with its actions and leaves thumbnails collapsed. */
  quiet?: boolean;
}) {
  const client = useQueryClient();
  const { profiles } = useProfiles();
  const show = useViewerShow(item, items);
  // Compare Upscale lasts while the item shows.
  const [upscaleShown, setUpscaleShown] = useUpscaleShown();
  const [comparing, setComparing] = useState<number>();
  const pictures = useMemo(
    () => show.items.map((each) => mediaPicture(each, upscaleShown)),
    [show.items, upscaleShown],
  );
  const results = show.show === "results";
  const picture =
    pictures.find(({ media }) => media.id === item.id) ?? mediaPicture(item, upscaleShown);
  const upscale = item.upscaleId;
  const comparison = upscale !== undefined && comparing === item.id && (
    <MediaComparison
      first={{ src: mediaFile(item.id), label: "Original" }}
      second={{ src: mediaFile(upscale), label: "Upscale" }}
      width={item.width}
      height={item.height}
    />
  );
  const [shownRun, setShownRun] = useState<{ from: number; job: number }>();
  const showingRun = useRun(shownRun?.from === item.id ? shownRun.job : undefined);
  // A finished run gives way to its first result while the viewer still follows it: leaving,
  // closing or choosing another item lets it go.
  const following = useRef<number>(undefined);
  useEffect(() => () => (following.current = undefined), []);
  const leave = () => (following.current = undefined);
  const closeViewer = () => {
    leave();
    close();
  };
  const runFinished = useEffectEvent(() => {
    const result = showingRun?.mediaIds[0];
    if (result === undefined) return;
    const job = showingRun?.job.id;
    setShownRun(undefined);
    void client.fetchQuery(queries.item(result)).then((made) => {
      if (job !== undefined && following.current === job) (navigate ?? follow)?.(made);
    });
  });
  useEffect(() => runFinished(), [showingRun?.phase]);
  useMarkViewed(item);
  usePrefetchNextSteps(item);
  const restore = useRef(true);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const review = useProposals((shown, proposal) => {
    setDrafts((all) => ({ ...all, [shown.id]: proposal.prompt }));
    return drafts[shown.id];
  });
  const dialogs = useItemDialogs(item, closeViewer);
  const edited = drafts[item.id]?.trim();
  const groups = useRef<ActionGroups>([]);
  groups.current = useMediaActions(item, {
    dialogs,
    onLeave: () => {
      leave();
      restore.current = false;
    },
    // A new version shows its progress in the stage, under Versions, and opens once it saves.
    // A run that queues after the viewer has been left for the composer is not followed back.
    onQueued: (jobs) => {
      if (!restore.current) return;
      const run = jobs.find((job) => job.parentId === item.id);
      if (!run) return;
      show.setShow("versions");
      following.current = run.id;
      setShownRun({ from: item.id, job: run.id });
    },
    playback: () => playback(item),
    prompt: edited && edited !== item.prompt.trim() ? edited : undefined,
    propose: (ask) => review.ask(item, ask),
    viewing: true,
    upscale: {
      shown: upscaleShown,
      setShown: setUpscaleShown,
      comparing: Boolean(comparison),
      setComparing: (on) => setComparing(on ? item.id : undefined),
    },
  });
  const choose = (next: StoreMedia) => {
    leave();
    setShownRun(undefined);
    if (next.id !== item.id) (navigate ?? follow)?.(next);
  };
  return (
    <>
      <ViewerFrame
        item={showingRun || comparison ? { ...picture, url: undefined } : picture}
        items={pictures}
        total={results ? total : undefined}
        navigate={navigate && ((next) => choose(next.media))}
        pageRetry={results ? pageRetry : undefined}
        close={closeViewer}
        onReturnFocus={onReturnFocus && ((shown) => onReturnFocus(shown.media))}
        restoreFocus={restore}
        itemLabel={sides && ((shown) => sides.label(shown.media))}
        sideBySide={sides?.together}
        quiet={quiet}
        heading={{
          title: mediaTitle(item),
          at: item.createdAt,
          meta: metaLine(item, profiles),
          origin: item.origin !== "composer" && <OriginChip item={item} />,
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
        status={
          comparison ||
          (showingRun && <MediaJobStatus key={showingRun.job.id} entry={showingRun} />)
        }
        keys={{ groups, actions: actionKeys }}
        blocked={dialogs.opened}
        dock={(thumbnails) => (
          <MediaViewerDock
            item={item}
            show={show}
            shownRun={showingRun ? showingRun.job.id : undefined}
            showThumbnails={thumbnails}
            choose={choose}
            chooseRun={(job: StoreJob) => {
              following.current = job.id;
              setShownRun({ from: item.id, job: job.id });
            }}
            actions={
              <>
                <MediaViewerPrompt
                  item={item}
                  draft={drafts[item.id]}
                  setDraft={(prompt) => setDrafts((all) => ({ ...all, [item.id]: prompt }))}
                  dialogs={dialogs}
                  proposal={review.proposals[item.id]}
                  asking={review.asking === item.id}
                  propose={(ask) => review.ask(item, ask)}
                  settle={() => review.set(item.id, undefined)}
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
