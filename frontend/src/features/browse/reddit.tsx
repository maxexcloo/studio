import { Bookmark, BookmarkX, Download } from "lucide";
import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";

import { redditKeys, type RedditPost } from "../../data/plugins/reddit/queries";
import { useBack } from "../../lib/back";
import { count } from "../../lib/format";
import { onScrollFrame } from "../../lib/scroll-frame";
import { undoable } from "../../lib/undo";
import { useRedditListing, useRedditPost, useResolveShare } from "../../queries/browse";
import { queryClient } from "../../queries/client";
import { Button } from "../../ui/button";
import { Empty, Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { SelectionBar } from "../../ui/selection-bar";
import { toast } from "../../ui/toast";
import { Frame } from "./frame";
import { More, Pending } from "./pending";
import { setAsking, useReddit } from "./reddit-actions";
import { Bar, type SavedSort } from "./reddit-bar";
import { Dialogs } from "./reddit-feed";
import { Places } from "./reddit-places";
import { PostSheet } from "./reddit-post";
import { Posts } from "./reddit-posts";
import { SearchField } from "./reddit-search";
import {
  back,
  openText,
  path,
  prefs,
  remember,
  savePrefs,
  scrolled,
  setTrail,
  spot,
  trail,
  visible,
} from "./reddit-state";
import { PostsViewer } from "./reddit-viewer";
import { placeLabel, SAVED } from "./redlib";

/** One place gone through, whose history entry Back takes before leaving Reddit. */
function Step() {
  useBack(() => true, back);
  return null;
}

/** How many pages in a row may hold nothing to show before the next waits to be asked for. */
const DRY_PAGES = 4;

export default function Reddit() {
  const reddit = useReddit();
  const onSaved = () => spot().place === SAVED;
  const listing = useRedditListing(
    () => (onSaved() ? "/hot" : path()),
    () => !onSaved(),
  );
  const [collection, setCollection] = createSignal("");
  const [savedSort, setSavedSort] = createSignal<SavedSort>("saved");
  const [viewing, setViewing] = createSignal<{ id: string; at?: number }>();
  const [reading, setReading] = createSignal<RedditPost>();
  const [linked, setLinked] = createSignal<{ id: string; subreddit?: string }>();
  const [selected, setSelected] = createSignal<ReadonlySet<string>>();
  const [importing, setImporting] = createSignal(false);
  const post = useRedditPost(linked);
  const share = useResolveShare();
  setTrail([]);

  // A collection goes with its last post, and the choice returns to every saved post.
  const collected = () => (reddit.collections().includes(collection()) ? collection() : "");
  const pages = () => (!onSaved() && listing.data?.pages) || [];
  const saves = createMemo(() => {
    if (!onSaved()) return [];
    const words = spot().q.toLowerCase().split(/\s+/).filter(Boolean);
    const found = [...reddit.saved().values()].filter(
      ({ post: p, lists }) =>
        (!collected() || lists.includes(collected())) &&
        words.every((w) =>
          `${p.title} r/${p.subreddit} u/${p.author} ${p.flair ?? ""} ${p.metadata?.prompt ?? ""}`
            .toLowerCase()
            .includes(w),
        ),
    );
    const order: Record<SavedSort, (a: (typeof found)[0], b: (typeof found)[0]) => number> = {
      saved: (a, b) => b.savedAt - a.savedAt,
      new: (a, b) => b.post.created - a.post.created,
      top: (a, b) => (b.post.score ?? 0) - (a.post.score ?? 0),
      title: (a, b) => a.post.title.localeCompare(b.post.title),
    };
    return found.toSorted(order[savedSort()]).map((s) => s.post);
  });
  const all = createMemo(() =>
    onSaved()
      ? saves()
      : [
          ...new Map(
            pages().flatMap((p) => (p.items ?? []).map((x) => [x.id, x] as const)),
          ).values(),
        ],
  );
  // Saved posts all show, whatever the view leaves out elsewhere.
  const posts = createMemo(() => (onSaved() ? all() : all().filter(visible)));
  const dry = () => {
    const list = pages();
    const last = list.findLastIndex((p) => p.items?.some(visible));
    return list.length - 1 - last >= DRY_PAGES;
  };
  const more = () => {
    if (!onSaved() && listing.hasNextPage && !listing.isFetchingNextPage)
      void listing.fetchNextPage();
  };

  const openPost = (p: RedditPost, at?: number) =>
    p.media?.length ? setViewing({ id: p.id, at }) : setReading(p);
  const onText = (text: string, everywhere: boolean) => {
    const link = openText(text, reddit.redlib(), everywhere);
    if (!link) return;
    if ("post" in link) setLinked(link.post);
    else
      void share.mutate(link.share).then(
        (to) => setLinked(to),
        () => {},
      );
  };
  const failed = () => {
    toast.error("Couldn't open that post");
    setLinked(undefined);
  };
  // A pasted link's post opens once it answers.
  createEffect(
    () => (linked() && !post.isPending ? { found: post.data?.post } : undefined),
    (answer) => {
      if (answer && !answer.found) failed();
    },
  );

  createEffect(
    () => (pages().length ? spot().place : ""),
    (place) => remember(place),
  );

  const chosen = () => posts().filter((p) => selected()?.has(p.id));
  const importSelected = async () => {
    setImporting(true);
    const left = await reddit.importPosts(chosen());
    setImporting(false);
    setSelected(left.length ? new Set(left.map((p) => p.id)) : undefined);
  };
  const saveSelected = (list: string) => {
    for (const p of chosen()) void reddit.add({ kind: "post", id: p.id, list, post: p });
    toast.success(`Saved ${selected()!.size} to ${list}`);
    setSelected(undefined);
  };
  const removeSelected = () => {
    const list = collected() || undefined;
    const gone = chosen().map((p) => ({ post: p, lists: reddit.saved().get(p.id)?.lists ?? [] }));
    for (const { post: p } of gone) void reddit.remove({ kind: "post", id: p.id, list });
    setSelected(undefined);
    undoable(`Removed ${count(gone.length, "post")} from ${list ?? "Saved"}`, () => {
      for (const { post: p, lists } of gone)
        for (const l of list ? [list] : lists)
          void reddit.add({ kind: "post", id: p.id, list: l, post: p });
    });
  };

  // Each listing keeps its scroll, across places and while Studio's own pages are open.
  let top: HTMLDivElement | undefined;
  const scroller = () => top?.closest<HTMLElement>("[data-browse-scroller]") ?? undefined;
  onSettled(() => {
    const el = scroller();
    return el && onScrollFrame(el, (y) => void scrolled.set(untrack(path), y));
  });
  createEffect(
    () => [path(), posts().length > 0] as const,
    ([at, ready], before) => {
      if (before && before[0] === at && before[1] === ready) return;
      const el = scroller();
      if (el && ready) requestAnimationFrame(() => el.scrollTo({ top: scrolled.get(at) ?? 0 }));
      if (before && before[0] !== at) setSelected(undefined);
    },
  );
  const refresh = () => {
    scrolled.delete(path());
    scroller()?.scrollTo({ top: 0 });
    void queryClient.resetQueries({
      queryKey: onSaved() ? redditKeys.bookmarks : redditKeys.listing(path()),
    });
  };
  const empty = () => {
    if (onSaved())
      return spot().q || collected() ? "No saved posts match." : "Save a post and it keeps here.";
    if (spot().q) return `No posts match “${spot().q}”.`;
    return all().length ? "Your view leaves out every post here." : "No posts here.";
  };
  return (
    <Frame
      search={<SearchField reddit={reddit} onOpen={onText} />}
      rail={<Places reddit={reddit} />}
      foot={
        <Show when={selected()}>
          {(s) => (
            <div class="pointer-events-none absolute inset-x-0 bottom-(--dock-bottom) flex justify-center px-(--dock-inset)">
              <div class="pointer-events-auto">
                <SelectionBar
                  inline
                  count={s().size}
                  onExit={() => setSelected(undefined)}
                  select={[
                    {
                      label: "All",
                      onSelect: () => setSelected(new Set(posts().map((p) => p.id))),
                    },
                    { label: "None", onSelect: () => setSelected(new Set<string>()) },
                  ]}
                >
                  <Button
                    variant="ghost"
                    size="sm"
                    class="shrink-0"
                    disabled={importing() || !chosen().some((p) => p.media?.length)}
                    onClick={() => void importSelected()}
                  >
                    {importing() ? <Spinner /> : <Icon of={Download} />}
                    Import
                  </Button>
                  <Menu
                    label="Save"
                    placement="top-end"
                    items={[
                      ...reddit.collections().map((list) => ({
                        label: list,
                        onSelect: () => saveSelected(list),
                      })),
                      {
                        label: "New Collection…",
                        divider: true,
                        onSelect: () => setAsking({ collect: chosen() }),
                      },
                    ]}
                    trigger={(p) => (
                      <Button
                        {...p}
                        variant="ghost"
                        size="sm"
                        class="shrink-0"
                        disabled={!s().size}
                      >
                        <Icon of={Bookmark} />
                        Save
                      </Button>
                    )}
                  />
                  <Show when={onSaved()}>
                    <Button
                      variant="ghost"
                      size="sm"
                      class="shrink-0"
                      disabled={!s().size}
                      onClick={removeSelected}
                    >
                      <Icon of={BookmarkX} />
                      Remove
                    </Button>
                  </Show>
                </SelectionBar>
              </div>
            </div>
          )}
        </Show>
      }
    >
      <div ref={top} />
      <Bar
        reddit={reddit}
        about={pages()[0]?.about}
        selecting={!!selected()}
        onSelecting={() => setSelected(selected() ? undefined : new Set<string>())}
        onRefresh={refresh}
        collection={collected()}
        onCollection={setCollection}
        savedSort={savedSort()}
        onSavedSort={setSavedSort}
      />
      <Show
        when={onSaved() || (!listing.isPending && !listing.isError) || all().length > 0}
        fallback={<Pending what={placeLabel(spot().place, reddit.feeds())} query={listing} />}
      >
        <Show
          when={posts().length}
          fallback={
            <Show when={onSaved() || !listing.hasNextPage || dry()}>
              <Empty
                action={
                  !onSaved() && all().length ? (
                    <Button
                      variant="secondary"
                      onClick={() =>
                        savePrefs({
                          mediaOnly: false,
                          hideImported: false,
                          ...(prefs.nsfw === "hide" && { nsfw: "blur" }),
                          ...(prefs.spoilers === "hide" && { spoilers: "blur" }),
                        })
                      }
                    >
                      Show All Posts
                    </Button>
                  ) : undefined
                }
              >
                {empty()}
              </Empty>
            </Show>
          }
        >
          <Posts
            posts={posts()}
            reddit={reddit}
            selected={selected()}
            onSelect={setSelected}
            onOpen={openPost}
          />
        </Show>
        <Show when={!onSaved()}>
          <More query={listing} paused={dry()} />
        </Show>
      </Show>
      <For each={trail()} keyed={false}>
        {() => <Step />}
      </For>
      <Show when={viewing()} keyed>
        {(at) => (
          <PostsViewer
            posts={posts()}
            reddit={reddit}
            start={at.id}
            at={at.at}
            onMore={more}
            onClose={() => setViewing(undefined)}
          />
        )}
      </Show>
      <Show when={linked() && post.data?.post} keyed>
        {(p) => (
          <Show
            when={p.media?.length}
            fallback={<PostSheet post={p} reddit={reddit} onClose={() => setLinked(undefined)} />}
          >
            <PostsViewer
              posts={[p]}
              reddit={reddit}
              start={p.id}
              onClose={() => setLinked(undefined)}
            />
          </Show>
        )}
      </Show>
      <Show when={reading()} keyed>
        {(p) => <PostSheet post={p} reddit={reddit} onClose={() => setReading(undefined)} />}
      </Show>
      <Dialogs reddit={reddit} />
    </Frame>
  );
}
