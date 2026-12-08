import { Group, Image, Loader, ScrollArea, UnstyledButton } from "@mantine/core";
import { Play } from "lucide-react";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import type { StoreJob, StoreMedia } from "studio-web/types";

import { useMotionDuration } from "../../ui/Appearance";
import { icons } from "../../ui/icons";
import { useModelName } from "../generation/composer/models";
import { mediaThumb } from "../generation/composer/referenceMedia";
import { jobReason, jobStatus } from "../shell/queueModel";
import { JobProgressBar } from "../shell/QueueParts";
import { shownId } from "./mediaSource";
import { useUpscaleShown } from "./upscale";
import { VideoDurationBadge } from "./VideoDurationBadge";
import { durationLabel } from "./ViewerPicture";

import viewerClasses from "./MediaViewer.module.css";
import classes from "./ViewerStrip.module.css";

export type StripEntry = {
  key: string;
  label: string;
  media?: StoreMedia;
  /** A run still waiting, running or failed. */
  job?: StoreJob;
  /** Generations from the original, where versions branch. */
  depth?: number;
  onClick: () => void;
};

/**
 * A row of thumbnails to jump between, the shown one centred; it scrolls sideways when wider
 * than the dock. Entries that arrive while it shows slide in.
 */
export function ViewerStrip({
  label,
  entries,
  current,
}: {
  label: string;
  entries: StripEntry[];
  current: string;
}) {
  const motion = useMotionDuration();
  const viewport = useRef<HTMLDivElement>(null);
  const placed = useRef(false);
  const [present] = useState(() => new Set(entries.map(({ key }) => key)));
  useEffect(() => {
    const element = viewport.current;
    const shown = element?.querySelector<HTMLElement>("[data-current]");
    if (!element || !shown) return;
    const still = !placed.current || !motion;
    placed.current = true;
    element.scrollTo({
      left: shown.offsetLeft - (element.clientWidth - shown.offsetWidth) / 2,
      behavior: still ? "instant" : "smooth",
    });
  }, [current, motion]);
  return (
    <ScrollArea
      className={viewerClasses.strip}
      viewportRef={viewport}
      onClick={(event) => event.stopPropagation()}
    >
      {/* Centred while it fits; wider, it starts at the edge so every thumbnail scrolls into reach. */}
      <Group
        gap={6}
        wrap="nowrap"
        role="list"
        aria-label={label}
        w="max-content"
        mx="auto"
        px={2}
        py={2}
      >
        {entries.map((entry) => (
          <div key={entry.key} role="listitem">
            <Thumbnail
              entry={entry}
              shown={entry.key === current}
              entering={!present.has(entry.key)}
            />
          </div>
        ))}
      </Group>
    </ScrollArea>
  );
}

function Thumbnail({
  entry: { media, job, depth, label, onClick },
  shown,
  entering,
}: {
  entry: StripEntry;
  shown: boolean;
  entering: boolean;
}) {
  const modelName = useModelName();
  const status = job && [jobStatus(job, modelName), jobReason(job)].filter(Boolean).join(" · ");
  const [upscaleShown] = useUpscaleShown();
  return (
    <UnstyledButton
      className={classes.variation}
      data-current={shown || undefined}
      data-entering={entering || undefined}
      aria-current={shown || undefined}
      aria-label={label}
      aria-description={status}
      title={status}
      onClick={() => !shown && onClick()}
    >
      {media ? (
        <Image
          src={mediaThumb(shownId(media, upscaleShown))}
          alt=""
          fallbackSrc=""
          w="100%"
          h="100%"
        />
      ) : job?.status === "failed" ? (
        <icons.failed size={16} color="var(--mantine-color-red-6)" />
      ) : (
        <Loader size="xs" color="gray" />
      )}
      {job && (
        <div className={classes.variationProgress}>
          <JobProgressBar job={job} />
        </div>
      )}
      {!!depth && (
        <span
          className={classes.variationDepth}
          style={{ "--depth": Math.min(depth, 3) } as CSSProperties}
          aria-hidden
        />
      )}
      {media?.kind === "video" && (
        <>
          <VideoDurationBadge
            duration={media.duration ? durationLabel(media.duration) : ""}
            compact
          />
          <Play size={14} className={classes.variationBadge} fill="currentColor" />
        </>
      )}
    </UnstyledButton>
  );
}
