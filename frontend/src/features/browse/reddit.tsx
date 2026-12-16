import { Check, ExternalLink, Images, Search, SquareCheck } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";
import { toast } from "solid-sonner";

import type { RedditPost } from "../../data/plugins/reddit/queries";
import {
  useRedditListing,
  useRedditPost,
  useRedditSite,
  useResolveShare,
} from "../../queries/browse";
import { Button } from "../../ui/button";
import { Empty, Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Segmented } from "../../ui/segmented";
import { Select } from "../../ui/select";
import { TextField } from "../../ui/text-field";
import { Pending } from "./pending";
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
  const posts = () => listing.data?.pages.flatMap((p) => p.items ?? []) ?? [];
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
    <div class="flex min-h-0 flex-1 flex-col">
      <div class="flex flex-wrap items-center gap-2 px-4 pb-3 md:px-6">
        <form onSubmit={search} class="min-w-0 flex-1 basis-56">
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
        <RedditLists place={place()} onOpen={go} />
        <Show when={!user() && !q()}>
          <Segmented
            label="Sort"
            value={sort()}
            onChange={setSort}
            options={SORTS.map((s) => ({ value: s, label: s[0].toUpperCase() + s.slice(1) }))}
          />
          <Show when={sort() === "top"}>
            <Select
              label="Period"
              class="w-36"
              value={period()}
              options={Object.keys(PERIODS)}
              onChange={setPeriod}
            />
          </Show>
        </Show>
        <Show
          when={selected()}
          fallback={
            <Button
              variant="tertiary"
              label="Select"
              onClick={() => setSelected(new Set<string>())}
            >
              <Icon of={SquareCheck} />
            </Button>
          }
        >
          <Button disabled={!selected()!.size || importing()} onClick={importSelected}>
            {importing() ? <Spinner /> : `Import ${selected()!.size}`}
          </Button>
          <Button variant="tertiary" onClick={() => setSelected(undefined)}>
            Cancel
          </Button>
        </Show>
      </div>
      <div class="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-6 md:px-6">
        <Show
          when={!listing.isPending && !listing.isError}
          fallback={<Pending what="Reddit" query={listing} />}
        >
          <Show when={posts().length} fallback={<Empty>No posts match “{q()}”.</Empty>}>
            <div class="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
              <For each={posts()}>
                {(p, i) => (
                  <button
                    type="button"
                    aria-pressed={
                      selected() ? (String(selected()!.has(p.id)) as "true" | "false") : undefined
                    }
                    onClick={() => (selected() ? toggle(p) : setOpen(i()))}
                    class="group overflow-hidden rounded-md bg-surface text-left outline-none focus-visible:ring-2 focus-visible:ring-focus"
                  >
                    <div class="relative aspect-square overflow-hidden bg-default">
                      <img
                        src={p.media?.[0]?.thumbnail}
                        alt=""
                        loading="lazy"
                        class="size-full object-cover transition-transform duration-(--duration-base) group-hover:scale-[1.03]"
                      />
                      <Show when={(p.media?.length ?? 0) > 1}>
                        <span class="absolute top-2 right-2 flex items-center gap-1 rounded-full bg-scrim px-2 py-0.5 text-xs text-white">
                          <Icon of={Images} class="size-3" />
                          {p.media!.length}
                        </span>
                      </Show>
                      <Show when={selected()?.has(p.id)}>
                        <span class="absolute inset-0 flex items-start justify-start bg-accent/25 p-2 ring-2 ring-accent ring-inset">
                          <span class="rounded-full bg-accent p-1 text-white">
                            <Icon of={Check} class="size-3.5" />
                          </span>
                        </span>
                      </Show>
                    </div>
                    <div class="p-2">
                      <p class="line-clamp-2 text-sm">{p.title}</p>
                      <p class="truncate text-xs text-muted">
                        r/{p.subreddit} · u/{p.author}
                      </p>
                    </div>
                  </button>
                )}
              </For>
            </div>
            <Show when={listing.hasNextPage}>
              <div class="flex justify-center pt-4">
                <Button
                  variant="tertiary"
                  disabled={listing.isFetchingNextPage}
                  onClick={() => listing.fetchNextPage()}
                >
                  Show More
                </Button>
              </div>
            </Show>
          </Show>
        </Show>
        <p class="pt-6 text-center text-xs text-muted">
          <a
            class="inline-flex items-center gap-1 hover:text-foreground"
            href={redditUrl(site.data?.redlibUrl, path())}
            target="_blank"
            rel="noreferrer"
          >
            Open on Reddit <Icon of={ExternalLink} class="size-3" />
          </a>
        </p>
      </div>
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
    </div>
  );
}
