import { createSignal, Match, Show, Switch, untrack } from "solid-js";

import { copy } from "../../lib/clipboard";
import { count } from "../../lib/format";
import { useRenameCollection } from "../../queries/browse";
import { Button } from "../../ui/button";
import { DialogFooter, Modal } from "../../ui/modal";
import { TextArea, TextField } from "../../ui/text-field";
import { toast } from "../../ui/toast";
import { asking, setAsking, type Reddit } from "./reddit-actions";
import { open, spot } from "./reddit-state";
import { exportFeeds, feedId, importFeeds, names } from "./redlib";

const close = () => setAsking(undefined);

/** A dialog with one thing to fill in, and Cancel beside its action. */
function Ask(props: {
  title: string;
  action: string;
  ready: boolean;
  onAct: () => void;
  onClose?: () => void;
  children: unknown;
}) {
  const dismiss = () => (props.onClose ?? close)();
  return (
    <Modal
      open
      onOpenChange={(o) => !o && dismiss()}
      title={props.title}
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={dismiss}>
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
function FeedDialog(props: {
  reddit: Reddit;
  feed: { id?: string; name?: string; subreddits: string[] };
}) {
  const [name, setName] = createSignal(untrack(() => props.feed.name ?? ""));
  const [text, setText] = createSignal(untrack(() => props.feed.subreddits.join(", ")));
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
      title={props.feed.id ? "Edit Feed" : "New Feed"}
      action={props.feed.id ? "Save" : "Create"}
      ready={!!name().trim() && names(text()).length > 0}
      onAct={store}
    >
      <TextField label="Name" value={name()} onChange={setName} autofocus />
      <div>
        <p class="label pb-1">Subreddits</p>
        <TextArea
          label="Subreddits"
          value={text()}
          onChange={setText}
          rows={3}
          placeholder="pics, earthporn"
        />
        <p class="pt-1 text-xs text-muted">
          {count(names(text()).length, "subreddit")}, split by commas, spaces or +
        </p>
      </div>
    </Ask>
  );
}

/** Names a new collection for posts, or renames one. */
function CollectionDialog(props: {
  title: string;
  action: string;
  name?: string;
  onSave: (name: string) => void;
}) {
  const [name, setName] = createSignal(untrack(() => props.name ?? ""));
  return (
    <Ask
      title={props.title}
      action={props.action}
      ready={!!name().trim()}
      onAct={() => {
        props.onSave(name().trim());
        close();
      }}
    >
      <TextField label={props.title} hideLabel value={name()} onChange={setName} autofocus />
    </Ask>
  );
}

/** Feeds as text to copy, or to paste from elsewhere. */
export function ImportExport(props: { reddit: Reddit; onClose: () => void }) {
  const [text, setText] = createSignal(untrack(() => exportFeeds(props.reddit.feeds())));
  const read = () => importFeeds(text(), props.reddit.feeds());
  const store = () => {
    const { feeds, read: lines } = read();
    void props.reddit.saveFeeds(feeds);
    toast.success(`Imported ${count(lines, "feed")}`);
    props.onClose();
  };
  return (
    <Ask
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

/** Whichever dialog Reddit's menus asked for. */
export function Dialogs(props: { reddit: Reddit }) {
  const rename = useRenameCollection();
  const ask = <K extends string>(key: K) => {
    const a = asking();
    return a && key in a ? (a as unknown as Record<K, unknown>)[key] : undefined;
  };
  return (
    <Show when={asking()}>
      <Switch>
        <Match when={ask("feed") as { subreddits: string[] } | undefined}>
          {(feed) => <FeedDialog reddit={props.reddit} feed={feed()} />}
        </Match>
        <Match when={ask("collect") as Parameters<Reddit["toggleSaved"]>[0][] | undefined}>
          {(posts) => (
            <CollectionDialog
              title="New Collection"
              action="Create"
              onSave={(list) => {
                for (const post of posts())
                  void props.reddit.add({ kind: "post", id: post.id, list, post });
              }}
            />
          )}
        </Match>
        <Match when={ask("rename") as string | undefined}>
          {(from) => (
            <CollectionDialog
              title="Rename Collection"
              action="Save"
              name={from()}
              onSave={(name) => void rename.mutate({ from: from(), name })}
            />
          )}
        </Match>
      </Switch>
    </Show>
  );
}
