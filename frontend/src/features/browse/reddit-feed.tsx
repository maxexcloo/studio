import { Copy, FolderInput, Trash2 } from "lucide";
import { createMemo, createSignal, For, Show, untrack } from "solid-js";

import { redditQueries } from "../../data/plugins/reddit/queries";
import { copy } from "../../lib/clipboard";
import { count } from "../../lib/format";
import { desktop } from "../../lib/viewport";
import { queryClient } from "../../queries/client";
import { ActionButton } from "../../ui/action-bar";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Group, RecordRow } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { DialogFooter, Modal } from "../../ui/modal";
import { SelectionBar } from "../../ui/selection-bar";
import { SearchField, TextArea, TextField } from "../../ui/text-field";
import { toast } from "../../ui/toast";
import { asking, setAsking, type FeedAsked, type Reddit } from "./reddit-actions";
import { open, spot } from "./reddit-state";
import { exportFeeds, feedId, importFeeds, typed } from "./redlib";

const close = () => setAsking(undefined);

/** A dialog of fields, with Cancel beside its action; kept mounted, so it plays its exit. */
function Ask(props: {
  open: boolean;
  title: string;
  action: string;
  ready: boolean;
  onAct: () => void;
  /** What Enter does, when not the action. */
  onSubmit?: () => void;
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
          if (props.onSubmit) props.onSubmit();
          else if (props.ready) props.onAct();
        }}
      >
        {props.children as never}
        {/* Enter submits a form of several fields only through a submit button. */}
        <button type="submit" class="hidden" />
      </form>
    </Modal>
  );
}

/** Reddit lists at most this many subreddits as one. */
const MOST = 100;
const FLAGS: Record<string, string> = {
  banned: "Banned",
  private: "Private",
  restricted: "Restricted",
};
const merged = (...lists: string[][]) => [...new Set(lists.flat())].toSorted();

/**
 * New Feed or Edit Feed: its name and subreddits, which are searched, checked against Reddit and,
 * once ticked, copied or moved to another feed or removed. Save writes every feed it changed.
 */
function FeedDialog(props: { reddit: Reddit; open: boolean; feed: FeedAsked }) {
  // Each opening starts from the feed asked about.
  const [name, setName] = createSignal(() => props.feed.name ?? "");
  const [subs, setSubs] = createSignal(() => merged(props.feed.subreddits));
  const [adding, setAdding] = createSignal(() => (props.feed, ""));
  const [query, setQuery] = createSignal(() => (props.feed, ""));
  const [selected, setSelected] = createSignal(() => (props.feed, new Set<string>()));
  /** The other feeds' subreddits, where a copy or move changed them. */
  const [moved, setMoved] = createSignal(() => (props.feed, new Map<string, string[]>()));
  const [statuses, setStatuses] = createSignal(() => (props.feed, new Map<string, string>()));
  const [checking, setChecking] = createSignal(false);

  const others = () => props.reddit.feeds().filter((f) => f.id !== props.feed.id);
  const clash = () => others().some((f) => f.name.toLowerCase() === name().trim().toLowerCase());
  const entered = () => typed(adding());
  const all = () => merged(subs(), entered().names);
  const problem = () =>
    entered().invalid
      ? `Not a subreddit: ${entered().invalid!.slice(0, 30)}`
      : all().length > MOST
        ? `A feed holds up to ${MOST}`
        : undefined;
  const ready = () => !!name().trim() && !clash() && !problem() && all().length > 0;
  const shown = () => subs().filter((s) => s.includes(query().trim().toLowerCase()));
  const chosen = () => subs().filter((s) => selected().has(s));
  const held = (f: { id: string; subreddits?: string[] | null }) =>
    moved().get(f.id) ?? f.subreddits ?? [];

  const add = () => {
    if (problem()) return;
    setSubs(all());
    setAdding("");
  };
  const toggle = (sub: string) =>
    setSelected((was) => {
      const next = new Set(was);
      if (!next.delete(sub)) next.add(sub);
      return next;
    });
  const drop = () => {
    setSubs((list) => list.filter((s) => !selected().has(s)));
    setSelected(new Set<string>());
  };
  const targets = (move: boolean): MenuItem[] =>
    others()
      .filter((f) => !f.user)
      .toSorted((a, b) => a.name.localeCompare(b.name))
      .map((f) => ({
        label: f.name,
        disabled: merged(held(f), chosen()).length > MOST,
        onSelect: () => {
          setMoved((was) => new Map(was).set(f.id, merged(held(f), chosen())));
          if (move) drop();
          else setSelected(new Set<string>());
        },
      }));
  // Two at a time, so a long feed doesn't flood Redlib; closing the dialog ends it.
  let run = 0;
  const check = async () => {
    const mine = ++run;
    const queue = subs().filter((s) => !statuses().has(s));
    setChecking(true);
    const worker = async () => {
      for (let sub = queue.shift(); sub && mine === run; sub = queue.shift()) {
        const found = await queryClient
          .fetchQuery(redditQueries.status(sub))
          .catch(() => undefined);
        if (found && mine === run) setStatuses((was) => new Map(was).set(sub!, found.status));
      }
    };
    await Promise.all([worker(), worker()]);
    if (mine === run) setChecking(false);
  };
  const shut = () => {
    run++;
    setChecking(false);
    close();
  };

  const store = () => {
    const feeds = props.reddit.feeds();
    const { id } = props.feed;
    const was = feeds.find((f) => f.id === id);
    const subreddits = all();
    const kept = feeds.map((f) =>
      f.id === id
        ? { ...f, name: name().trim(), subreddits }
        : moved().has(f.id)
          ? { ...f, subreddits: moved().get(f.id)! }
          : f,
    );
    void props.reddit.saveFeeds(
      was
        ? kept
        : [
            ...kept,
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
    const onScreen = was && spot().place === `/r/${(was.subreddits ?? []).join("+")}`;
    shut();
    if (!was || onScreen) open(`/r/${subreddits.join("+")}`);
  };
  return (
    <Ask
      open={props.open}
      title={props.feed.id ? "Edit Feed" : "New Feed"}
      action={props.feed.id ? "Save" : "Create"}
      ready={ready()}
      // Enter in Add Subreddits adds them; Save takes what is still typed there too.
      onSubmit={() => (adding().trim() ? add() : ready() && store())}
      onAct={store}
      onClose={shut}
    >
      {/* A phone keeps its keyboard down until a field is tapped. */}
      <TextField
        label="Name"
        value={name()}
        onChange={setName}
        autofocus={desktop()}
        error={clash() ? "A feed already uses this name" : undefined}
      />
      <TextField
        label="Add Subreddits"
        value={adding()}
        onChange={setAdding}
        placeholder="pics, earthporn"
        enterkeyhint="done"
        error={problem()}
      />
      <Show when={subs().length}>
        <Show
          when={selected().size}
          fallback={
            <div class="flex items-center gap-2">
              <SearchField label="Search Subreddits" value={query()} onChange={setQuery} />
              <Button
                variant="secondary"
                class="shrink-0"
                disabled={checking()}
                onClick={() => void check()}
              >
                Check Availability
              </Button>
            </div>
          }
        >
          <SelectionBar
            inline
            count={selected().size}
            onExit={() => setSelected(new Set<string>())}
          >
            <Show when={targets(false).length}>
              <Menu
                label="Copy To"
                items={() => targets(false)}
                trigger={(p) => (
                  <ActionButton {...p} label="Copy To">
                    <Icon of={Copy} />
                  </ActionButton>
                )}
              />
              <Menu
                label="Move To"
                items={() => targets(true)}
                trigger={(p) => (
                  <ActionButton {...p} label="Move To">
                    <Icon of={FolderInput} />
                  </ActionButton>
                )}
              />
            </Show>
            <ActionButton label="Remove" onClick={drop}>
              <Icon of={Trash2} />
            </ActionButton>
          </SelectionBar>
        </Show>
        <Group>
          <For each={shown()} keyed={(sub) => sub}>
            {(sub) => (
              <RecordRow
                name={`r/${sub()}`}
                flags={[FLAGS[statuses().get(sub()) ?? ""]]}
                onOpen={() => toggle(sub())}
                trailing={
                  <Checkbox
                    hideLabel
                    label={`Select r/${sub()}`}
                    checked={selected().has(sub())}
                    onChange={() => toggle(sub())}
                  />
                }
              />
            )}
          </For>
        </Group>
      </Show>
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
