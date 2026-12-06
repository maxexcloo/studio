import { Group, Loader, Stack, Text, UnstyledButton } from "@mantine/core";
import { useQueries, useQuery } from "@tanstack/react-query";
import { api, queries, useJob } from "studio-web";
import { chatQueries } from "studio-web/chat";
import type { StoreMedia } from "studio-web/types";

import { icons } from "../../ui/icons";
import { toolOutcome, toolTitle } from "./toolResults";

import classes from "./Chat.module.css";

export type OpenMedia = (item: StoreMedia, items: StoreMedia[]) => void;

const kindLabel = (item: StoreMedia) => (item.kind === "video" ? "Video" : "Image");

function Thumb({ item, items, open }: { item: StoreMedia; items: StoreMedia[]; open: OpenMedia }) {
  const label = `Open ${kindLabel(item)}: ${item.title || item.prompt || `#${item.id}`}`;
  return (
    <UnstyledButton className={classes.thumb} aria-label={label} onClick={() => open(item, items)}>
      <img
        src={api.url("GET /api/media/{id}/thumb", { params: { id: String(item.id) } })}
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

/** A queued job: its progress, then its results once saved; job and media events keep it current. */
function Job({ id, open }: { id: number; open: OpenMedia }) {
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
        <Thumb key={item.id} item={item} items={media} open={open} />
      ))}
    </>
  );
}

/** One tool call in a reply: its name, then its outcome once its reply arrives. */
export function ChatTool({
  name,
  result,
  open,
}: {
  name: string;
  /** The tool message's content, or undefined while the tool runs. */
  result: string | undefined;
  open: OpenMedia;
}) {
  const outcome = toolOutcome(result);
  // A tool chat no longer offers keeps its name, title-cased.
  const title = useQuery(chatQueries.tools()).data?.[name]?.title ?? toolTitle(name);
  const shown = outcome.media.length > 0 || outcome.jobs.length > 0;
  return (
    <Stack gap={6} className={classes.tool}>
      <Group gap={6} wrap="nowrap">
        {result === undefined ? (
          <Loader size={14} color="gray" aria-hidden />
        ) : outcome.error ? (
          <icons.failed size={14} color="var(--mantine-color-red-text)" aria-hidden />
        ) : (
          <icons.studio size={14} aria-hidden />
        )}
        <Text size="sm" fw={500}>
          {title}
        </Text>
        {outcome.error && (
          <Text size="sm" c="red" truncate>
            {outcome.error}
          </Text>
        )}
      </Group>
      {shown && (
        <div className={classes.thumbs}>
          {outcome.media.map((item) => (
            <Thumb key={item.id} item={item} items={outcome.media} open={open} />
          ))}
          {outcome.jobs.map((job) => (
            <Job key={job} id={job} open={open} />
          ))}
        </div>
      )}
    </Stack>
  );
}
