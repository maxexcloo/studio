import { ExternalLink, Images, Plus, Search } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";
import type { RedditPost } from "studio-web/types";

import { useRedditFeeds, useRedditListing, useSaveFeeds } from "../../queries/browse";
import { Button } from "../../ui/button";
import { Empty, Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Segmented } from "../../ui/segmented";
import { Select } from "../../ui/select";
import { TextField } from "../../ui/text-field";
import { Post } from "./reddit-post";

const SORTS = ["hot", "new", "top"] as const;
const PERIODS: Record<string, string> = {
  Today: "day",
  "This Week": "week",
  "This Month": "month",
  "This Year": "year",
  "All Time": "all",
};

/** A pasted Reddit or share link becomes the subreddit it points at. */
const subOf = (text: string) => text.match(/reddit\.com\/r\/([\w]+)/)?.[1];

export default function Reddit() {
  const feeds = useRedditFeeds(),
    saveFeeds = useSaveFeeds();
  const [source, setSource] = createSignal("Front Page");
  const [sort, setSort] = createSignal<(typeof SORTS)[number]>("hot");
  const [period, setPeriod] = createSignal("This Week");
  const [text, setText] = createSignal("");
  const [q, setQ] = createSignal("");
  const [open, setOpen] = createSignal<RedditPost>();
  const path = createMemo(() => {
    const base = source() === "Front Page" ? "" : `/r/${source().replace(/^r\//, "")}`;
    return `${base}/${sort()}${sort() === "top" ? `?t=${PERIODS[period()]}` : ""}${q() ? `${sort() === "top" ? "&" : "?"}q=${encodeURIComponent(q())}` : ""}`;
  });
  const listing = useRedditListing(path);
  const posts = () => listing.data?.pages.flatMap((p) => p.items ?? []) ?? [];
  const sources = () => [
    "Front Page",
    ...(feeds.data ?? []).flatMap((f) => (f.subreddits ?? []).map((s) => `r/${s}`)),
    ...(source().startsWith("r/") &&
    !(feeds.data ?? []).some((f) => f.subreddits?.includes(source().slice(2)))
      ? [source()]
      : []),
  ];
  const search = (e: SubmitEvent) => {
    e.preventDefault();
    const sub = subOf(text());
    if (sub) {
      setSource(`r/${sub}`);
      setText("");
      setQ("");
    } else setQ(text());
  };
  const addToList = (sub: string) => {
    const list = feeds.data?.[0] ?? { id: "saved", name: "Saved", subreddits: [] };
    saveFeeds.mutate([
      { ...list, subreddits: [...new Set([...(list.subreddits ?? []), sub])] },
      ...(feeds.data ?? []).slice(1).map((f) => ({ ...f, subreddits: f.subreddits ?? [] })),
    ]);
  };
  return (
    <div class="flex min-h-0 flex-1 flex-col">
      <div class="flex flex-wrap items-end gap-2 px-4 pb-3 md:px-6">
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
        <Select
          label="Subreddit"
          class="w-44"
          value={source()}
          options={sources()}
          onChange={setSource}
        />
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
        <Show when={source().startsWith("r/")}>
          <Menu
            label="Lists"
            items={[
              {
                label: "Add to List",
                icon: <Icon of={Plus} />,
                onSelect: () => addToList(source().slice(2)),
              },
            ]}
            trigger={(p) => (
              <Button {...p} variant="tertiary" label="Lists">
                <Icon of={Plus} />
              </Button>
            )}
          />
        </Show>
      </div>
      <div class="min-h-0 flex-1 overflow-y-auto px-4 pb-6 md:px-6">
        <Show
          when={!listing.isPending}
          fallback={
            <div class="flex justify-center py-16">
              <Spinner />
            </div>
          }
        >
          <Show when={posts().length} fallback={<Empty>No posts match “{q()}”.</Empty>}>
            <div class="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
              <For each={posts()}>
                {(p) => (
                  <button
                    type="button"
                    onClick={() => setOpen(p)}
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
                        <span class="absolute top-2 right-2 flex items-center gap-1 rounded-full bg-black/60 px-2 py-0.5 text-xs text-white">
                          <Icon of={Images} class="size-3" />
                          {p.media!.length}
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
            href={`https://www.reddit.com${path()}`}
            target="_blank"
            rel="noreferrer"
          >
            Open on Reddit <Icon of={ExternalLink} class="size-3" />
          </a>
        </p>
      </div>
      <Post post={open()} onClose={() => setOpen(undefined)} />
    </div>
  );
}
