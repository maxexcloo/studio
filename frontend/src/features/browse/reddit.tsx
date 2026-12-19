import { Download, ExternalLink, Images, Search } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import type { RedditPost } from "../../data/plugins/reddit/queries";
import { desktop } from "../../lib/viewport";
import {
  useRedditListing,
  useRedditPost,
  useRedditSite,
  useResolveShare,
} from "../../queries/browse";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { SortMenu } from "../../ui/sort-menu";
import { TextField } from "../../ui/text-field";
import { toast } from "../../ui/toast";
import { Thumb, Tile } from "./civitai-tiles";
import { Frame, SelectButton, Selection } from "./frame";
import { More, Pending } from "./pending";
import { RedditLists } from "./reddit-lists";
import { importPost, PostsViewer } from "./reddit-viewer";
import { redditLink, redditUrl } from "./redlib";

const SORTS = ["hot", "new", "top"] as const;
const isSort = (s?: string): s is (typeof SORTS)[number] => SORTS.some((x) => x === s);
const PERIODS: Record<string, string> = {
  Today: "day",
  "This Week": "week",
  "This Month": "month",
  "This Year": "year",
  "All Time": "all",
};

export default function Reddit() {
  const [place, setPlace] = createSignal("");
  const [sort, setSort] = createSignal<(typeof SORTS)[number]>("hot");
  const [period, setPeriod] = createSignal("This Week");
  const [text, setText] = createSignal("");
  const [q, setQ] = createSignal("");
  const [open, setOpen] = createSignal<number>();
  const [linked, setLinked] = createSignal<{ id: string; subreddit?: string }>();
  const [selected, setSelected] = createSignal<Set<string>>();
  const [importing, setImporting] = createSignal(false);
  const site = useRedditSite();
  const user = () => place().startsWith("/user/");
  const path = createMemo(() => {
    if (user()) return place();
    if (q())
      return `${place()}/search?q=${encodeURIComponent(q())}${place() ? "&restrict_sr=on" : ""}`;
    return `${place()}/${sort()}${sort() === "top" ? `?t=${PERIODS[period()]}` : ""}`;
  });
  const listing = useRedditListing(path);
  const post = useRedditPost(linked);
  const share = useResolveShare();
  const posts = createMemo(() => [
    ...new Map(
      (listing.data?.pages.flatMap((p) => p.items ?? []) ?? []).map((p) => [p.id, p]),
    ).values(),
  ]);
  const go = (to: string) => {
    setPlace(to);
    setQ("");
    setOpen(undefined);
    setLinked(undefined);
  };
  const search = (e: SubmitEvent) => {
    e.preventDefault();
    const link = redditLink(text());
    if (!link) setQ(text().trim());
    else if ("post" in link) setLinked(link.post);
    else if ("share" in link)
      void share.mutate(link.share).then(
        (resolved) => setLinked(resolved),
        () => {},
      );
    else {
      go(link.place);
      if (isSort(link.sort)) setSort(link.sort);
      const named = Object.keys(PERIODS).find((k) => PERIODS[k] === link.period);
      if (named) setPeriod(named);
    }
    if (link) setText("");
  };
  const toggle = (p: RedditPost) =>
    setSelected((s) => {
      const next = new Set<string>(s);
      if (!next.delete(p.id)) next.add(p.id);
      return next;
    });
  const importSelected = async () => {
    const chosen = posts().filter((p) => selected()?.has(p.id));
    setImporting(true);
    try {
      for (const p of chosen) await importPost(p);
      toast.success(
        `Imported ${chosen.length} ${chosen.length === 1 ? "post" : "posts"} to Images`,
      );
      setSelected(undefined);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't import");
    } finally {
      setImporting(false);
    }
  };
  const viewing = () => (linked() ? post.data?.post : open() === undefined ? undefined : null);
  return (
    <Frame
      search={
        <form onSubmit={search} class="min-w-0 flex-1 md:w-64 md:min-w-40 md:flex-initial">
          <TextField
            label="Search Reddit or Paste a Link"
            hideLabel
            placeholder="Search or paste a Reddit link"
            value={text()}
            onChange={setText}
            icon={<Icon of={Search} />}
            inputmode="search"
          />
        </form>
      }
      filters={
        <>
          <RedditLists place={place()} onOpen={go} />
          <Show when={!user() && !q()}>
            <SortMenu
              groups={[
                [
                  { value: "hot", label: "Hot" },
                  { value: "new", label: "New" },
                ],
                Object.keys(PERIODS).map((p) => ({ value: `top:${p}`, label: `Top ${p}` })),
              ]}
              value={sort() === "top" ? `top:${period()}` : sort()}
              onChange={(v) => {
                const [s, p] = v.split(":") as [(typeof SORTS)[number], string?];
                setSort(s);
                if (p) setPeriod(p);
              }}
            />
          </Show>
          <a
            class="inline-flex items-center gap-1 px-2 text-xs text-muted hover:text-foreground"
            href={redditUrl(site.data?.redlibUrl, path())}
            target="_blank"
            rel="noreferrer"
          >
            Open on Reddit <Icon of={ExternalLink} class="size-3" />
          </a>
        </>
      }
      actions={
        <SelectButton
          on={!!selected()}
          onClick={() => setSelected(selected() ? undefined : new Set<string>())}
        />
      }
      foot={
        <Show when={selected()}>
          {(s) => (
            <Selection
              count={s().size}
              onAll={() => setSelected(new Set(posts().map((p) => p.id)))}
              onNone={() => setSelected(new Set<string>())}
              onExit={() => setSelected(undefined)}
              action="Import"
              icon={Download}
              busy={importing()}
              onAct={importSelected}
            />
          )}
        </Show>
      }
    >
      <Show
        when={!listing.isPending && !listing.isError}
        fallback={<Pending what="Reddit" query={listing} />}
      >
        <Show when={posts().length} fallback={<Empty>No posts match “{q()}”.</Empty>}>
          <div
            class={[
              "grid gap-2",
              desktop() ? "grid-cols-[repeat(auto-fill,minmax(12rem,1fr))]" : "grid-cols-2",
            ]}
          >
            <For each={posts()} keyed={(p) => p.id}>
              {(p, i) => (
                <Tile
                  selecting={!!selected()}
                  selected={selected()?.has(p().id)}
                  onClick={() => (selected() ? toggle(p()) : setOpen(i()))}
                >
                  <div class="relative aspect-square overflow-hidden bg-default">
                    <Thumb src={p().media?.[0]?.thumbnail} />
                    <Show when={(p().media?.length ?? 0) > 1}>
                      <span class="absolute top-(--tile-inset) right-(--tile-inset) flex items-center gap-1 rounded-full bg-scrim px-2 py-0.5 text-xs text-on-media tabular-nums">
                        <Icon of={Images} class="size-3" />
                        {p().media!.length}
                      </span>
                    </Show>
                  </div>
                  <div class="p-2">
                    <p class="line-clamp-2 text-sm">{p().title}</p>
                    <p class="truncate text-xs text-muted">
                      r/{p().subreddit} · u/{p().author}
                    </p>
                  </div>
                </Tile>
              )}
            </For>
          </div>
          <More query={listing} />
        </Show>
      </Show>
      <Show when={viewing() === null}>
        <PostsViewer
          posts={posts()}
          start={open()!}
          onMore={() =>
            listing.hasNextPage && !listing.isFetchingNextPage && listing.fetchNextPage()
          }
          onOpen={go}
          onClose={() => setOpen(undefined)}
        />
      </Show>
      <Show when={viewing()}>
        {(p) => (
          <PostsViewer
            posts={[p() as RedditPost]}
            start={0}
            onOpen={go}
            onClose={() => setLinked(undefined)}
          />
        )}
      </Show>
    </Frame>
  );
}
