import { Alert, Button, Stack, Text, TextInput, Textarea } from "@mantine/core";
import type { UseMutationResult } from "@tanstack/react-query";
import { useState } from "react";
import type { RedditFeed } from "studio-web/reddit";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { PhoneModal } from "../../ui/PhoneModal";
import { isSubreddit, subredditsOf } from "./redlib";

/** A feed's ID from its name, unique enough never to meet another of the account's. */
const feedId = (name: string) =>
  `${
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || "feed"
  }-${Date.now().toString(36)}`;

/** New Feed or Edit Feed: its name and subreddits, written as names, r/ paths or links. */
export function RedditFeedDialog({
  feed,
  subreddits: initial,
  names,
  save,
  onSave,
  onClose,
}: {
  feed?: RedditFeed;
  /** A new feed's first subreddits. */
  subreddits?: string[];
  /** The account's other feeds' names, which this one must not repeat. */
  names: string[];
  save: UseMutationResult<unknown, Error, RedditFeed[]>;
  onSave: (feed: RedditFeed) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(feed?.name ?? "");
  const [text, setText] = useState((feed?.subreddits ?? initial ?? []).join("\n"));
  const subreddits = subredditsOf(text);
  const invalid = subreddits.find((entry) => !isSubreddit(entry));
  const clash = names.some((other) => other.toLowerCase() === name.trim().toLowerCase());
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
          {subreddits.length > 0 && (
            <Text size="sm" c="dimmed">
              {subreddits.length === 1 ? "1 subreddit" : `${subreddits.length} subreddits`}
            </Text>
          )}
          {save.error && <Alert color="red">{save.error.message}</Alert>}
          <DialogFooter onCancel={close} pending={save.isPending}>
            <Button type="submit" disabled={!ready || save.isPending}>
              {feed ? "Save" : "Create"}
            </Button>
          </DialogFooter>
        </Stack>
      </form>
    </PhoneModal>
  );
}
