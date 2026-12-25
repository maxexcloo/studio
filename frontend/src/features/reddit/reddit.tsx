import { Bookmark, BookmarkX, Download, FolderKanban, Plus } from "lucide";
import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";

import { redditKeys, type RedditPost } from "../../data/plugins/reddit/queries";
import { useBack } from "../../lib/back";
import { columnsOn, withColumns } from "../../lib/columns";
import { count } from "../../lib/format";
import { onScrollFrame } from "../../lib/scroll-frame";
import { collate } from "../../lib/sort";
import { undoable } from "../../lib/undo";
import { queryClient } from "../../queries/client";
import { useRedditListing, useRedditPost, useResolveShare } from "../../queries/reddit";
import { Button } from "../../ui/button";
import { ClampedText } from "../../ui/clamped-text";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { More } from "../../ui/load-more";
import { Menu } from "../../ui/menu";
import { toast } from "../../ui/toast";
import { useAddToProject } from "../browse/add-to-project";
import { BackButton } from "../browse/back-button";
import { Frame, scrollerOf, SelectingBar } from "../browse/frame";
import { asked, setAsked, setPlace } from "../browse/open";
import { Pending } from "../browse/pending";
import { useReddit } from "./reddit-actions";
import { SortControls, usePlaceActions, Where, type SavedSort } from "./reddit-bar";
import { UserComments } from "./reddit-comments";
import { Dialogs } from "./reddit-feed";
import { PostSheet } from "./reddit-post";
import { Posts } from "./reddit-posts";
import { SearchField } from "./reddit-search";
import {
  address,
  back,
  openAddress,
  openText,
  path,
  prefs,
  reading,
  remember,
  savePrefs,
  scrolled,
  setReading,
  setTrail,
  shows,
  spot,
  SHOWS,
  trail,
  type PostKind,
  visible,
  go,
  hiding,
} from "./reddit-state";
import { Chips, Filters, viewItems } from "./reddit-view";
import { PostsViewer } from "./reddit-viewer";
import { placeKind, placeLabel, SAVED } from "./redlib";

/** One place gone through, whose history entry Back takes before leaving Reddit. */
function Step() {
  useBack(() => true, back);
  return null;
}

/** How many pages in a row may hold nothing to show before the next waits to be asked for. */
const DRY_PAGES = 4;

export default function Reddit() {
  const reddit = useReddit();
  const placeActions = usePlaceActions(reddit);
  const onSaved = () => spot().place === SAVED;
  const listing = useRedditListing(
    () => (onSaved() ? "/hot" : path()),
    () => !onSaved(),
  );
  const loading = () => (onSaved() ? reddit.bookmarks : listing);
  const [viewing, setViewing] = createSignal<{ id: string; at?: number }>();
  /** The post the viewer has stepped to. */
  const [seen, setSeen] = createSignal<string>();
  const [linked, setLinked] = createSignal<{ id: string; subreddit?: string }>();
  const [selected, setSelected] = createSignal<ReadonlySet<string>>();
  const [importing, setImporting] = createSignal(false);
  const post = useRedditPost(linked);
  // A post without pictures reads in a sheet, which keeps the last one while it slides away.
  const readPost = () =>
    reading()?.post ?? (linked() && !post.data?.post?.media?.length ? post.data?.post : undefined);
  const shownPost = createMemo((prev?: RedditPost) => readPost() ?? prev);
  const share = useResolveShare();
  setTrail([]);
  setReading(undefined);

  // A collection goes with its last post, and the choice returns to every saved post.
  const collected = () => (reddit.collections().includes(spot().list) ? spot().list : "");
  const pages = () => (!onSaved() && listing.data?.pages) || [];
  const saves = createMemo(() => {
    if (!onSaved()) return [];
    const words = spot().q.toLowerCase().split(/\s+/).filter(Boolean);
    const found = [...reddit.saved().values()].filter(
      ({ post: p, lists }) =>
        (!collected() || lists.includes(collected())) &&
        shows(p, spot().show) &&
        words.every((w) =>
          `${p.title} r/${p.subreddit} u/${p.author} ${p.flair ?? ""} ${p.metadata?.prompt ?? ""}`
            .toLowerCase()
            .includes(w),
        ),
    );
    const byTitle = (a: (typeof found)[0], b: (typeof found)[0]) =>
      collate(a.post.title, b.post.title);
    const order: Record<SavedSort, (a: (typeof found)[0], b: (typeof found)[0]) => number> = {
      saved: (a, b) => b.savedAt - a.savedAt || byTitle(a, b),
      savedReverse: (a, b) => a.savedAt - b.savedAt || byTitle(a, b),
      new: (a, b) => b.post.created - a.post.created || byTitle(a, b),
      newReverse: (a, b) => a.post.created - b.post.created || byTitle(a, b),
      top: (a, b) => (b.post.score ?? 0) - (a.post.score ?? 0) || byTitle(a, b),
      topReverse: (a, b) => (a.post.score ?? 0) - (b.post.score ?? 0) || byTitle(a, b),
      title: byTitle,
      titleReverse: (a, b) => byTitle(b, a),
    };
    return found.toSorted(order[prefs.savedSort]).map((s) => s.post);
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
  // Saved posts of the kind shown all show, whatever the view or the account's hides leave out elsewhere.
  const listed = (p: RedditPost) =>
    visible(p) &&
    !reddit.hides.hides(
      { kind: "post", key: p.id },
      { kind: "user", key: p.author },
      { kind: "subreddit", key: p.subreddit },
    );
  const posts = createMemo(() => (onSaved() ? all() : all().filter(listed)));
  const dry = () => {
    const list = pages();
    const last = list.findLastIndex((p) => p.items?.some(visible));
    // Short of a screenful it reads further by itself before it asks.
    return list.length - 1 - last >= (posts().length < 12 ? 10 : DRY_PAGES);
  };
  const more = () => {
    if (!onSaved() && listing.hasNextPage && !listing.isFetchingNextPage)
      void listing.fetchNextPage();
  };

  const openPost = (p: RedditPost, at?: number) => {
    setSeen(undefined);
    if (p.media?.length) setViewing({ id: p.id, at });
    else setReading({ post: p });
  };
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
  onSettled(() => {
    // Opened from its address, such as a post's subreddit in a new tab, or from a pasted link.
    const link = untrack(asked);
    setAsked(undefined);
    if (!link) return;
    if (URL.canParse(link)) return onText(link, false);
    const id = openAddress(link);
    if (id) setLinked({ id });
  });
  // The address names the place, its sort or search and the post open, so a reload or a link opens them again.
  createEffect(
    () =>
      address(
        ((viewing() || linked()) && seen()) || viewing()?.id || reading()?.post.id || linked()?.id,
      ),
    (at) => void setPlace("reddit", at),
  );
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
  const toProject = useAddToProject();
  /** Add to Project's rows for the posts chosen with pictures or videos, none while Dream is off. */
  const projectRows = () =>
    toProject(reddit.postsToAdd(chosen().filter((p) => p.media?.length)))[0]?.items;
  const importSelected = async () => {
    setImporting(true);
    const left = await reddit.importPosts(chosen());
    setImporting(false);
    setSelected(left.length ? new Set(left.map((p) => p.id)) : undefined);
  };
  const saveSelected = (list: string) => {
    for (const p of chosen()) void reddit.add({ kind: "post", id: p.id, list, post: p });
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
  const scroller = () => scrollerOf(top);
  onSettled(() => {
    const el = scroller();
    return el && onScrollFrame(el, (y) => void scrolled.set(untrack(path), y));
  });
  createEffect(
    () => [path(), posts().length > 0] as const,
    ([at, ready], before) => {
      if (before && before[0] === at && before[1] === ready) return;
      const el = scroller();
      if (el && ready) el.scrollTo({ top: scrolled.get(at) ?? 0 });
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
    if (onSaved()) return spot().q || collected() ? "No Matches" : "No Saved Posts";
    if (spot().q || all().length) return "No Matches";
    // Reddit leaves a hidden profile's posts out of its listing and of author searches alike.
    return placeKind(spot().place) === "user" ? "This profile hides its posts" : "No Posts";
  };
  return (
    <Frame
      back={<BackButton steps={trail().length} onBack={back} />}
      pages={{
        label: "Reddit",
        value: spot().show,
        options: SHOWS,
        onChange: (show) => go({ ...spot(), show: show as PostKind }),
      }}
      start={
        <Where
          reddit={reddit}
          about={pages()[0]?.about}
          count={onSaved() ? posts().length : undefined}
        />
      }
      noun="Reddit"
      field={(phone, done) => (
        <SearchField reddit={reddit} autofocus={phone} onDone={done} onOpen={onText} />
      )}
      onClear={() => spot().q && go({ place: spot().place, show: spot().show, list: spot().list })}
      filters={<Filters />}
      chips={<Chips />}
      sort={
        <SortControls
          savedSort={prefs.savedSort}
          onSavedSort={(savedSort: SavedSort) => savePrefs({ savedSort })}
        />
      }
      columns={prefs.display === "feed" ? undefined : columnsOn(prefs.columns)}
      onColumns={(n) => savePrefs({ columns: withColumns(prefs.columns, n) })}
      display={viewItems}
      hiding={hiding()}
      place={placeActions}
      selecting={!!selected()}
      onSelecting={() => setSelected(selected() ? undefined : new Set<string>())}
      onRefresh={refresh}
      refreshing={loading().isFetching && !listing.isFetchingNextPage}
      selection={
        <SelectingBar
          count={selected()?.size ?? 0}
          total={posts().length}
          onAll={() => setSelected(new Set(posts().map((p) => p.id)))}
          onDone={() => setSelected(undefined)}
        >
          <Show when={chosen().some((p) => p.media?.length)}>
            <Button
              variant="ghost"
              label="Import"
              pending={importing()}
              onClick={() => void importSelected()}
            >
              <Icon of={Download} />
            </Button>
          </Show>
          <Show when={chosen().some((p) => p.media?.length) && projectRows()}>
            <Menu
              label="Add to Project"
              placement="top-end"
              items={() =>
                (projectRows() ?? []).map((row) => ({
                  ...row,
                  onSelect: () => {
                    row.onSelect?.();
                    setSelected(undefined);
                  },
                }))
              }
              trigger={(p) => (
                <Button {...p} variant="ghost" label="Add to Project">
                  <Icon of={FolderKanban} />
                </Button>
              )}
            />
          </Show>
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
                icon: <Icon of={Plus} />,
                divider: true,
                onSelect: () => reddit.newCollection(chosen()),
              },
            ]}
            trigger={(p) => (
              <Button variant="ghost" {...p} label="Save">
                <Icon of={Bookmark} />
              </Button>
            )}
          />
          <Show when={onSaved() || chosen().every((p) => reddit.saved().has(p.id))}>
            <Button variant="ghost" label="Remove" onClick={removeSelected}>
              <Icon of={BookmarkX} />
            </Button>
          </Show>
        </SelectingBar>
      }
    >
      <div ref={top} />
      <Show
        when={(!loading().isPending && !loading().isError) || all().length > 0}
        fallback={<Pending what={placeLabel(spot().place, reddit.places())} query={loading()} />}
      >
        <Show when={!onSaved() && !spot().q && pages()[0]?.about?.description}>
          {(text) => (
            <ClampedText
              text={text()}
              class={`w-full shrink-0 pb-3 text-sm text-muted max-md:px-4 ${prefs.display === "feed" ? "mx-auto max-w-2xl" : ""}`}
            />
          )}
        </Show>
        <Show when={!onSaved() && pages()[0]?.searched}>
          <p
            class={`w-full shrink-0 pb-3 text-sm text-muted max-md:px-4 ${prefs.display === "feed" ? "mx-auto max-w-2xl" : ""}`}
          >
            Found by search, as this profile lists no posts.
          </p>
        </Show>
        <Show
          when={posts().length}
          fallback={
            <Show when={onSaved() || !listing.hasNextPage || dry()}>
              <Empty>{empty()}</Empty>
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
          <More query={listing} paused={dry()} searching={posts().length < all().length} />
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
            onShow={setSeen}
            onClose={() => setViewing(undefined)}
          />
        )}
      </Show>
      <Show when={linked() && post.data?.post?.media?.length ? post.data.post : undefined} keyed>
        {(p) => (
          // The listing follows it, so the viewer steps on from an address as from a tile.
          <PostsViewer
            posts={[p, ...posts().filter((x) => x.id !== p.id)]}
            reddit={reddit}
            start={p.id}
            onMore={more}
            onShow={setSeen}
            onClose={() => {
              setLinked(undefined);
              setSeen(undefined);
            }}
          />
        )}
      </Show>
      <Show when={shownPost()}>
        {(p) => (
          <PostSheet
            open={!!readPost()}
            post={p()}
            reddit={reddit}
            comments={reading()?.comments}
            onClose={() => (reading() ? setReading(undefined) : setLinked(undefined))}
          />
        )}
      </Show>
      <UserComments onOpen={setLinked} />
      <Dialogs reddit={reddit} />
    </Frame>
  );
}
