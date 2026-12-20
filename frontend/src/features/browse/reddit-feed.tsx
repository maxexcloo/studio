import { createMemo, createSignal, Show, untrack } from "solid-js";

import { copy } from "../../lib/clipboard";
import { count } from "../../lib/format";
import { desktop } from "../../lib/viewport";
import { Button } from "../../ui/button";
import { Labelled } from "../../ui/group";
import { DialogFooter, Modal } from "../../ui/modal";
import { TextArea, TextField } from "../../ui/text-field";
import { toast } from "../../ui/toast";
import { asking, setAsking, type FeedAsked, type Reddit } from "./reddit-actions";
import { open, spot } from "./reddit-state";
import { exportFeeds, feedId, importFeeds, names } from "./redlib";

const close = () => setAsking(undefined);

/** A dialog of fields, with Cancel beside its action; kept mounted, so it plays its exit. */
function Ask(props: {
  open: boolean;
  title: string;
  action: string;
  ready: boolean;
  onAct: () => void;
  onClose: () => void;
  children: unknown;
}) {
  return (
    <Modal
      open={props.open}
      onOpenChange={(o) => !o && props.onClose()}
      title={props.title}
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button disabled={!props.ready} onClick={() => props.onAct()}>
            {props.action}
          </Button>
        </DialogFooter>
      }
    >
      <form
        class="flex flex-col gap-4"
        onSubmit={(e: SubmitEvent) => {
          e.preventDefault();
          if (props.ready) props.onAct();
        }}
      >
        {props.children as never}
        {/* Enter submits a form of several fields only through a submit button. */}
        <button type="submit" class="hidden" />
      </form>
    </Modal>
  );
}

/** New Feed or Edit Feed: its name and subreddits. */
function FeedDialog(props: { reddit: Reddit; open: boolean; feed: FeedAsked }) {
  // Each opening starts from the feed asked about.
  const [name, setName] = createSignal(() => props.feed.name ?? "");
  const [text, setText] = createSignal(() => props.feed.subreddits.join(", "));
  const store = () => {
    const feeds = props.reddit.feeds();
    const subreddits = names(text());
    const { id } = props.feed;
    const was = feeds.find((f) => f.id === id);
    void props.reddit.saveFeeds(
      was
        ? feeds.map((f) => (f.id === id ? { ...f, name: name().trim(), subreddits } : f))
        : [
            ...feeds,
            {
              id: feedId(
                name(),
                feeds.map((f) => f.id),
              ),
              name: name().trim(),
              subreddits,
            },
          ],
    );
    // A new feed opens, as does the one on screen with its new subreddits.
    const shown = was && spot().place === `/r/${(was.subreddits ?? []).join("+")}`;
    close();
    if (!was || shown) open(`/r/${subreddits.toSorted().join("+")}`);
  };
  return (
    <Ask
      open={props.open}
      title={props.feed.id ? "Edit Feed" : "New Feed"}
      action={props.feed.id ? "Save" : "Create"}
      ready={!!name().trim() && names(text()).length > 0}
      onAct={store}
      onClose={close}
    >
      {/* A phone keeps its keyboard down until a field is tapped. */}
      <TextField label="Name" value={name()} onChange={setName} autofocus={desktop()} />
      <Labelled label="Subreddits">
        <TextArea
          label="Subreddits"
          value={text()}
          onChange={setText}
          rows={3}
          placeholder="pics, earthporn"
        />
        <p class="text-xs text-muted">
          {count(names(text()).length, "subreddit")}, split by commas, spaces or +
        </p>
      </Labelled>
    </Ask>
  );
}

/** Feeds as text to copy, or to paste from elsewhere. */
export function ImportExport(props: { reddit: Reddit; open: boolean; onClose: () => void }) {
  // Each opening starts from the feeds as they are then.
  const [text, setText] = createSignal(
    () => (props.open, untrack(() => exportFeeds(props.reddit.feeds()))),
  );
  const read = () => importFeeds(text(), props.reddit.feeds());
  const store = () => {
    const { feeds, read: lines } = read();
    void props.reddit.saveFeeds(feeds);
    toast.success(`Imported ${count(lines, "feed")}`);
    props.onClose();
  };
  return (
    <Ask
      open={props.open}
      title="Import & Export"
      action="Import"
      ready={read().read > 0}
      onAct={store}
      onClose={() => props.onClose()}
    >
      <div>
        <TextArea
          label="Feeds"
          value={text()}
          onChange={setText}
          rows={8}
          placeholder={"Landscapes: earthporn+skyporn\nhttps://www.reddit.com/r/pics+art"}
          class="font-mono text-xs"
        />
        <div class="flex items-center justify-between gap-2 pt-1">
          <p class="text-xs text-muted">
            One feed per line. Existing feeds gain any new subreddits.
          </p>
          <Button variant="ghost" size="sm" onClick={() => void copy(text())}>
            Copy
          </Button>
        </div>
      </div>
    </Ask>
  );
}

/** New Feed or Edit Feed, as Reddit's menus asked; it keeps the last feed while closing. */
export function Dialogs(props: { reddit: Reddit }) {
  const feed = createMemo((prev?: FeedAsked) => asking()?.feed ?? prev);
  return (
    <Show when={feed()}>
      {(f) => <FeedDialog reddit={props.reddit} open={!!asking()} feed={f()} />}
    </Show>
  );
}
