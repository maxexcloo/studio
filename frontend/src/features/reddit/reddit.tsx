import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onSettled,
  Show,
  untrack,
} from "solid-js";

import { redditKeys, type RedditPost } from "../../data/plugins/reddit/queries";
import { columnsOn, withColumns } from "../../lib/columns";
import { onScrollFrame } from "../../lib/scroll-frame";
import { collate } from "../../lib/sort";
import { queryClient } from "../../queries/client";
import { useRedditListing, useRedditPost, useResolveShare } from "../../queries/reddit";
import { ClampedText } from "../../ui/clamped-text";
import { Empty } from "../../ui/empty";
import { More } from "../../ui/load-more";
import { toast } from "../../ui/toast";
import { useAddToProject } from "../browse/add-to-project";
import { BackButton, Step } from "../browse/back-button";
import { Frame, scrollerOf, SelectingBar } from "../browse/frame";
import { asked, setAsked, setPlace } from "../browse/open";
import { Pending } from "../browse/pending";
import { SelectedActions } from "../browse/selected-actions";
import { useReddit } from "./reddit-actions";
import { SortControls, Where, type SavedSort } from "./reddit-bar";
import { UserComments } from "./reddit-comments";
import { Dialogs } from "./reddit-feed";
import { PostSheet } from "./reddit-post";
import { Posts } from "./reddit-posts";
import { RedditReview } from "./reddit-review";
import { SearchField } from "./reddit-search";
import {
  address,
  allImported,
  back,
  openAddress,
  openText,
  path,
  prefs,
  reading,
  remember,
  savePrefs,
  scrolled,
  scrollKey,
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

/** How many pages in a row may hold nothing to show before the next waits to be asked for. */
const DRY_PAGES = 4;

export default function Reddit() {
  const reddit = useReddit();
  const onSaved = () => spot().place === SAVED;
  const listing = useRedditListing(
    () => (onSaved() ? "/hot" : path()),
    () => !onSaved(),
  );
  const loading = () => (onSaved() ? reddit.bookmarks : listing);
  const [viewing, setViewing] = createSignal<{ id: string; at?: number }>();
  /** The post the viewer has stepped to. */
  const [seen, setSeen] = createSignal<string | undefined>(undefined, { ownedWrite: true });
  const [linked, setLinked] = createSignal<{ id: string; subreddit?: string }>();
  const [selected, setSelected] = createSignal<ReadonlySet<string>>();
  const [importing, setImporting] = createSignal(false);
  const [reviewing, setReviewing] = createSignal(false);
  const [reviewUndo, setReviewUndo] = createSignal<(() => void) | undefined>();
  const canReview = () => !onSaved() && spot().show !== "posts";
  createEffect(
    () => !canReview() && reviewing(),
    (off) => void (off && setReviewing(false)),
  );
  const post = useRedditPost(linked);
  // A post without pictures reads in a sheet, which keeps the last one while it slides away.
  const readPost = () =>
    reading()?.post ?? (linked() && !post.data?.post?.media?.length ? post.data?.post : undefined);
  const shownPost = createMemo((prev?: RedditPost) => readPost() ?? prev);
  const share = useResolveShare();
  onCleanup(() => {
    setTrail([]);
    setReading(undefined);
  });

  // A collection goes with its last post, and the choice returns to every liked post.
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
  // Liked posts of the kind shown all show, whatever the view or the account's hides leave out elsewhere.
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
    if (!list.length) return false;
    // Count only pages that added at least one newly seen, unhidden visible post so hidden feeds
    // and overlapping search slices stop cleanly instead of auto-fetching in a loop.
    const seenIds = new Set<string>();
    let last = -1;
    for (let i = 0; i < list.length; i++) {
      let added = false;
      for (const item of list[i]!.items ?? []) {
        if (seenIds.has(item.id)) continue;
        seenIds.add(item.id);
        if (listed(item)) added = true;
      }
      if (added) last = i;
    }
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
  const goBack = () => {
    const id = back();
    setViewing(undefined);
    setReading(undefined);
    setLinked(undefined);
    setSelected(undefined);
    setSeen(undefined);
    if (!id) return;
    const existing = posts().find((p) => p.id === id);
    if (existing) openPost(existing);
    else setLinked({ id });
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
    toast.error("Couldn't open that post.");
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
  const pictured = () => chosen().filter((p) => p.media?.length);
  const toProject = useAddToProject();
  const importSelected = async () => {
    setImporting(true);
    const left = await reddit.importPosts(chosen());
    setImporting(false);
    setSelected(left.length ? new Set(left.map((p) => p.id)) : undefined);
  };

  // Each listing keeps its scroll, across places, tabs and while Studio's own pages are open.
  let top: HTMLDivElement | undefined;
  const scroller = () => scrollerOf(top);
  onSettled(() => {
    const el = scroller();
    return el && onScrollFrame(el, (y) => void scrolled.set(untrack(scrollKey), y));
  });
  createEffect(
    () => [scrollKey(), posts().length > 0] as const,
    ([at, ready], before) => {
      if (before && before[0] === at && before[1] === ready) return;
      const el = scroller();
      if (el && ready) el.scrollTo({ top: scrolled.get(at) ?? 0 });
      if (before && before[0] !== at) setSelected(undefined);
    },
  );
  const refresh = () => {
    scrolled.delete(scrollKey());
    scroller()?.scrollTo({ top: 0 });
    void queryClient.resetQueries({
      queryKey: onSaved() ? redditKeys.bookmarks : redditKeys.listing(path()),
    });
  };
  const empty = () => {
    if (onSaved()) return spot().q || collected() ? "No Matches" : "No Liked Posts";
    if (listing.hasNextPage && dry()) return "No Matches So Far";
    if (spot().q || all().length) return "No Matches";
    // Reddit leaves a hidden profile's posts out of its listing and of author searches alike.
    return placeKind(spot().place) === "user" ? "Hidden Profile" : "No Posts";
  };
  return (
    <Frame
      back={<BackButton steps={trail().length} onBack={goBack} />}
      pages={{
        label: "Reddit",
        value: spot().show,
        options: SHOWS,
        onChange: (show) => go({ ...spot(), show: show as PostKind }, { replace: true }),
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
      filters={!onSaved() ? <Filters /> : undefined}
      chips={!onSaved() ? <Chips /> : undefined}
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
      selecting={!!selected()}
      onSelecting={() => setSelected(selected() ? undefined : new Set<string>())}
      reviewing={reviewing()}
      onReview={
        canReview()
          ? () => {
              setSelected(undefined);
              setReviewing((r) => !r);
            }
          : undefined
      }
      onUndo={reviewUndo()}
      onRefresh={refresh}
      refreshing={loading().isFetching && !listing.isFetchingNextPage}
      selection={
        <SelectingBar
          count={chosen().length}
          total={posts().length}
          onAll={() => setSelected(new Set(posts().map((p) => p.id)))}
          onDone={() => setSelected(undefined)}
        >
          <SelectedActions
            source="reddit"
            onImport={pictured().some((p) => !allImported(p)) ? importSelected : undefined}
            importing={importing()}
            liked={reddit.liked(chosen())}
            collections={() => reddit.likeItems(chosen())}
            hides={() => chosen().map(reddit.hideOf)}
            project={pictured().length ? toProject(reddit.postsToAdd(pictured())) : []}
            onDone={() => setSelected(undefined)}
          />
        </SelectingBar>
      }
    >
      <div ref={top} />
      <Show
        when={(!loading().isPending && !loading().isError) || all().length > 0}
        fallback={<Pending what={placeLabel(spot().place, reddit.places())} query={loading()} />}
      >
        <Show
          when={!reviewing()}
          fallback={
            <RedditReview
              posts={posts()}
              scope={`${path()} ${spot().show}`}
              active={!viewing() && !linked() && !reading()}
              hasMore={!!listing.hasNextPage && !dry()}
              reddit={reddit}
              onLow={more}
              onUndoReady={(run) => setReviewUndo(() => run)}
              onZoom={(p) => openPost(p)}
              onLeave={() => setReviewing(false)}
            />
          }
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
      </Show>
      <For each={trail()} keyed={false}>
        {() => <Step back={goBack} />}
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
