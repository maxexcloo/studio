import { Group, Loader, Stack, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { chatQueries } from "studio-web/chat";

import { icons } from "../../ui/icons";
import { Job, type OpenMedia, Thumb } from "./ChatResult";
import { toolOutcome, toolTitle } from "./toolResults";

import classes from "./Chat.module.css";

export type { OpenMedia };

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
