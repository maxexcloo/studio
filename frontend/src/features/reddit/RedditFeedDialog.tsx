import { Alert, Anchor, Badge, Button, Stack, Text, TextInput, Textarea } from "@mantine/core";
import type { UseMutationResult } from "@tanstack/react-query";
import { useQueries } from "@tanstack/react-query";
import { useState } from "react";
import { type RedditFeed, type RedditSubredditState, redditQueries } from "studio-web/reddit";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { DataTable } from "../../ui/DataTable";
import { PhoneModal } from "../../ui/PhoneModal";
import { TableRecord } from "../../ui/TableRecord";
import { isSubreddit, subredditsOf } from "./pages";

const flags: Partial<Record<RedditSubredditState, [label: string, colour: string]>> = {
  banned: ["Banned", "red"],
  missing: ["Missing", "red"],
  private: ["Private", "yellow"],
  quarantined: ["Quarantined", "yellow"],
  restricted: ["Restricted", "yellow"],
  unknown: ["Unknown", "gray"],
};

/** A feed's ID from its name, unique enough never to meet another of the account's. */
const feedId = (name: string) =>
  `${
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || "feed"
  }-${Date.now().toString(36)}`;

/**
 * New Feed or Edit Feed: its name and subreddits, written as names, r/ paths or links. Check
 * Availability flags subreddits that are banned, private or otherwise unreadable.
 */
export function RedditFeedDialog({
  feed,
  names,
  save,
  onSave,
  onClose,
}: {
  feed?: RedditFeed;
  /** The account's other feeds' names, which this one must not repeat. */
  names: string[];
  save: UseMutationResult<unknown, Error, RedditFeed[]>;
  onSave: (feed: RedditFeed) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(feed?.name ?? "");
  const [text, setText] = useState((feed?.subreddits ?? []).join("\n"));
  const [checking, setChecking] = useState(false);
  const subreddits = subredditsOf(text);
  const invalid = subreddits.find((entry) => !isSubreddit(entry));
  const clash = names.some((other) => other.toLowerCase() === name.trim().toLowerCase());
  const statuses = useQueries({
    queries: subreddits.map((entry) => ({
      ...redditQueries.status(entry),
      enabled: checking && isSubreddit(entry),
    })),
  });
  const close = () => {
    if (!save.isPending) onClose();
  };
  const ready = name.trim() && subreddits.length && !invalid && !clash;
  return (
    <PhoneModal opened onClose={close} title={feed ? "Edit Feed" : "New Feed"} size="md">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!ready) return;
          void onSave({ id: feed?.id ?? feedId(name), name: name.trim(), subreddits }).catch(
            () => {},
          );
        }}
      >
        <Stack>
          <TextInput
            label="Name"
            required
            maxLength={80}
            data-autofocus
            value={name}
            error={clash && "A feed already uses this name."}
            onChange={(event) => setName(event.currentTarget.value)}
          />
          <Textarea
            label="Subreddits"
            description="Names, r/ paths or links, one per line or separated by commas."
            autosize
            minRows={3}
            maxRows={10}
            value={text}
            error={
              invalid && `Invalid subreddit: ${invalid}. Use 2–21 letters, numbers or underscores.`
            }
            onChange={(event) => setText(event.currentTarget.value)}
          />
          {checking && subreddits.length > 0 && (
            <DataTable
              label="Subreddits"
              compact
              empty="No subreddits."
              rows={subreddits.map((entry, index) => ({ entry, status: statuses[index] }))}
              rowKey={({ entry }) => entry}
              rowName={({ entry }) => `r/${entry}`}
              columns={[
                {
                  key: "name",
                  header: "Name",
                  main: true,
                  cell: ({ entry, status }) => {
                    const flag = status?.data && flags[status.data.status];
                    return (
                      <TableRecord
                        name={`r/${entry}`}
                        flags={
                          flag ? (
                            <Badge color={flag[1]}>{flag[0]}</Badge>
                          ) : status?.error ? (
                            <Badge color="gray">Unknown</Badge>
                          ) : undefined
                        }
                        detail={
                          status?.data?.similar && (
                            <Anchor
                              size="xs"
                              href={status.data.similar}
                              target="_blank"
                              rel="noreferrer"
                            >
                              Similar Subreddits
                            </Anchor>
                          )
                        }
                      />
                    );
                  },
                },
              ]}
            />
          )}
          {!checking && subreddits.length > 0 && (
            <Text size="sm" c="dimmed">
              {subreddits.length === 1 ? "1 subreddit" : `${subreddits.length} subreddits`}
            </Text>
          )}
          {save.error && <Alert color="red">{save.error.message}</Alert>}
          <DialogFooter
            onCancel={close}
            pending={save.isPending}
            secondary={[
              {
                label: "Check Availability",
                disabled: checking || !subreddits.length || Boolean(invalid),
                onClick: () => setChecking(true),
              },
            ]}
          >
            <Button type="submit" disabled={!ready || save.isPending}>
              {feed ? "Save" : "Create"}
            </Button>
          </DialogFooter>
        </Stack>
      </form>
    </PhoneModal>
  );
}
