import { Loader, Text, UnstyledButton } from "@mantine/core";
import { useQueries } from "@tanstack/react-query";
import { Suspense, useState } from "react";
import { queries, useJob } from "studio-web";
import type { StoreMedia } from "studio-web/types";

import { icons } from "../../ui/icons";
import { lazyLoaded } from "../../ui/lazyLoaded";
import { mediaThumb } from "../generation/composer/referenceMedia";

import classes from "./Chat.module.css";
import result from "./ChatResult.module.css";

export type OpenMedia = (item: StoreMedia, items: StoreMedia[]) => void;

const [ChatResultActions] = lazyLoaded(() =>
  import("./ChatResultActions").then((module) => module.ChatResultActions),
);

const kindLabel = (item: StoreMedia) => (item.kind === "video" ? "Video" : "Image");

export function Thumb({
  item,
  items,
  open,
}: {
  item: StoreMedia;
  items: StoreMedia[];
  open: OpenMedia;
}) {
  const label = `Open ${kindLabel(item)}: ${item.title || item.prompt || `#${item.id}`}`;
  return (
    <UnstyledButton className={classes.thumb} aria-label={label} onClick={() => open(item, items)}>
      <img
        src={mediaThumb(item.id)}
        alt=""
        loading="lazy"
        width={item.width || undefined}
        height={item.height || undefined}
      />
      {item.kind === "video" && (
        <icons.video size={16} className={classes.thumbBadge} aria-hidden />
      )}
    </UnstyledButton>
  );
}

/** A made result: its thumbnail, the viewer's actions on it and the runs they queue from here. */
function Result({ item, items, open }: { item: StoreMedia; items: StoreMedia[]; open: OpenMedia }) {
  const [queued, setQueued] = useState<number[]>([]);
  return (
    <div className={result.result} data-result>
      <Thumb item={item} items={items} open={open} />
      <Suspense fallback={null}>
        <ChatResultActions
          item={item}
          onQueued={(jobs) => setQueued((all) => [...all, ...jobs.map((job) => job.id)])}
        />
      </Suspense>
      {queued.length > 0 && (
        <div className={classes.thumbs}>
          {queued.map((job) => (
            <Job key={job} id={job} open={open} />
          ))}
        </div>
      )}
    </div>
  );
}

/** A queued job: its progress, then its results once saved; job and media events keep it current. */
export function Job({ id, open }: { id: number; open: OpenMedia }) {
  const { entry, isError } = useJob(id);
  const results = useQueries({
    queries: (entry?.mediaIds ?? []).map((media) => queries.item(media)),
  });
  const media = results.flatMap((result) => (result.data ? [result.data] : []));
  if (isError) return null;
  if (
    !entry ||
    entry.phase === "queued" ||
    entry.phase === "running" ||
    entry.phase === "placeholder"
  )
    return (
      <div className={classes.pending} role="status">
        <Loader size="xs" color="gray" aria-hidden />
        <Text size="xs" c="dimmed">
          {entry?.phase === "running" ? `${Math.round(entry.progress)}%` : "Queued"}
        </Text>
      </div>
    );
  if (entry.phase === "failed")
    return (
      <Text size="xs" c="red">
        {entry.error || "Failed"}
      </Text>
    );
  if (entry.phase !== "done")
    return (
      <Text size="xs" c="dimmed">
        Stopped
      </Text>
    );
  return (
    <>
      {media.map((item) => (
        <Result key={item.id} item={item} items={media} open={open} />
      ))}
    </>
  );
}
