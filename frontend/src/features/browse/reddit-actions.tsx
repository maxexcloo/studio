import { useNavigate } from "@solidjs/router";
import {
  Bookmark,
  Copy,
  Download,
  ExternalLink,
  Image as ImageIcon,
  ListPlus,
  Rss,
  User,
  WandSparkles,
  type IconNode,
} from "lucide";
import { createMemo, createSignal, flush } from "solid-js";

import type { MediaAIMetadata, StoreMedia } from "../../api/types.gen";
import type { RedditBookmark, RedditPost } from "../../data/plugins/reddit/queries";
import { copy } from "../../lib/clipboard";
import { count } from "../../lib/format";
import { undoable } from "../../lib/undo";
import {
  importRedditMedia,
  useRedditBookmarks,
  useRedditFeeds,
  useRedditSave,
  useRedditSite,
  useRedditUnsave,
  useSaveFeeds,
} from "../../queries/browse";
import { askText } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { group } from "../../ui/menu-items";
import { toast } from "../../ui/toast";
import { draft, switchKind, updateDraft } from "../composer/draft";
import { setBrowsing } from "./open";
import { imported, noteImported, open } from "./reddit-state";
import { memberPath, postPath, redditUrl, type Member } from "./redlib";
import { USES, useImported, type Use } from "./use";

const icon = (of: IconNode) => <Icon of={of} />;
export const SAVED_LIST = "Saved";

/** A dialog the menus open: a feed made or edited, or a collection named. */
/** The feed New Feed or Edit Feed asks about while open. */
export type FeedAsked = { id?: string; name?: string; subreddits: string[] };
export const [asking, setAsking] = createSignal<{ feed: FeedAsked }>();

/** Puts a shared prompt in the composer's image draft, with Undo for one it replaces. */
function writePrompt(m: MediaAIMetadata) {
  switchKind("image");
  flush();
  const before = { prompt: draft().prompt, negative: draft().negative, seed: draft().seed };
  updateDraft({ prompt: m.prompt ?? "", negative: m.negative ?? "", seed: m.seed ?? "" });
  if (before.prompt.trim() && before.prompt !== m.prompt)
    undoable("Prompt replaced", () => updateDraft(before));
  else toast.success("Prompt added to the composer");
}

type SavedPost = { post: RedditPost; lists: string[]; savedAt: number };
/** Saved posts by ID with the collections each is in, newest first. */
function byPost(items: RedditBookmark[]) {
  const found = new Map<string, SavedPost>();
  for (const b of items) {
    if (b.kind !== "post") continue;
    const at = found.get(b.id);
    if (at) at.lists.push(b.list);
    else
      found.set(b.id, {
        lists: [b.list],
        savedAt: b.savedAt,
        // A post saved without its details still opens by its ID.
        post: b.post ?? {
          id: b.id,
          title: `Reddit Post ${b.id}`,
          author: "",
          subreddit: "",
          created: Math.round(b.savedAt / 1000),
          comments: 0,
          media: [],
        },
      });
  }
  return found;
}

/** What Reddit's tiles, cards, viewer, lists and menus do, in one place. */
export function useReddit() {
  const navigate = useNavigate();
  const used = useImported();
  const site = useRedditSite();
  const bookmarks = useRedditBookmarks();
  const feedList = useRedditFeeds();
  const saveFeeds = useSaveFeeds();
  const add = useRedditSave();
  const remove = useRedditUnsave();

  const marks = createMemo(() => bookmarks.data ?? []);
  const feeds = createMemo(() => feedList.data ?? []);
  const saved = createMemo(() => byPost(marks()));
  /** Saved first, then the collections A–Z. */
  const collections = createMemo(() => {
    const names = new Set(marks().flatMap((b) => (b.kind === "post" ? [b.list] : [])));
    names.delete(SAVED_LIST);
    return [SAVED_LIST, ...[...names].toSorted((a, b) => a.localeCompare(b))];
  });
  const members = (kind: Member["kind"]) =>
    marks()
      .filter((b) => b.kind === kind)
      .map((b): Member => ({ kind, name: b.id }))
      .toSorted((a, b) => a.name.localeCompare(b.name));
  const follows = (m: Member) => marks().some((b) => b.kind === m.kind && b.id === m.name);
  const follow = (m: Member) =>
    void (follows(m) ? remove({ kind: m.kind, id: m.name }) : add({ kind: m.kind, id: m.name }));

  /** Saves a post, or takes it out of every collection with Undo. */
  const toggleSaved = (p: RedditPost) => {
    const at = saved().get(p.id);
    if (!at) return void add({ kind: "post", id: p.id, post: p });
    void remove({ kind: "post", id: p.id });
    undoable("Removed from Saved", () => {
      for (const list of at.lists) void add({ kind: "post", id: p.id, list, post: at.post });
    });
  };
  const collect = (p: RedditPost, list: string) =>
    void (saved().get(p.id)?.lists.includes(list)
      ? remove({ kind: "post", id: p.id, list })
      : add({ kind: "post", id: p.id, list, post: p }));

  const view = (id: number, kind?: string) => {
    setBrowsing(undefined);
    navigate(`/${kind === "video" ? "videos" : "images"}/${id}`);
  };
  /** One image or video of a post in the gallery, importing it only once. */
  const take = async (p: RedditPost, index: number) => {
    const item = await importRedditMedia(p, index);
    noteImported(p, index, item.id);
    return item;
  };
  const failed = (e: unknown) => toast.error(e instanceof Error ? e.message : "Couldn't import");
  const done = (what: string, items: StoreMedia[]) => {
    const last = items.at(-1);
    const videos = items.length > 0 && items.every((m) => m.kind === "video");
    toast.success(`Imported ${what} to ${videos ? "Videos" : "Images"}`, {
      action: last && { label: "View", onClick: () => view(last.id, last.kind) },
    });
  };
  const importOne = (p: RedditPost, index: number) =>
    take(p, index).then((item) => done("1", [item]), failed);
  const takeAll = (p: RedditPost) => Promise.all((p.media ?? []).map((_, i) => take(p, i)));
  const importAll = (p: RedditPost) =>
    takeAll(p).then((items) => done(`${items.length}`, items), failed);
  /** Imports several posts, a few at a time, and returns those that failed. */
  const importPosts = async (posts: RedditPost[]) => {
    const left: RedditPost[] = [];
    const items: StoreMedia[] = [];
    const queue = posts.filter((p) => p.media?.length);
    const total = queue.length;
    const id = toast.loading(`Importing ${count(total, "post")}…`);
    let finished = 0;
    let why: unknown;
    const work = async () => {
      for (let p = queue.shift(); p; p = queue.shift()) {
        try {
          items.push(...(await takeAll(p)));
        } catch (e) {
          left.push(p);
          why = e;
        }
        finished++;
        if (finished < total) toast.loading(`Imported ${finished} of ${total} posts…`, { id });
      }
    };
    await Promise.all([work(), work(), work()]);
    if (left.length)
      toast.error(
        `${count(left.length, "post")} didn't import: ${why instanceof Error ? why.message : "try again"}`,
        { id },
      );
    else {
      toast.dismiss(id);
      done(count(total, "post"), items);
    }
    return left;
  };
  /** Imports an image or video and carries it into the composer. */
  const use = (p: RedditPost, index: number, how: Use) =>
    take(p, index).then((item) => used(item, how), failed);
  const usePrompt = (m: MediaAIMetadata) => {
    writePrompt(m);
    setBrowsing(undefined);
    navigate("/create");
  };

  /** The menu's rows that put a subreddit in a feed. */
  const feedItems = (name: string): MenuItem[] => {
    const sub = name.toLowerCase();
    return [
      ...feeds()
        .filter((f) => !f.user)
        .toSorted((a, b) => a.name.localeCompare(b.name))
        .map((f) => {
          const on = !!f.subreddits?.includes(sub);
          return {
            label: f.name,
            checked: on,
            keepOpen: true,
            // A feed keeps at least one subreddit; Delete Feed removes it.
            disabled: on && f.subreddits!.length === 1,
            onSelect: () =>
              void saveFeeds(
                feeds().map((x) =>
                  x.id === f.id
                    ? {
                        ...x,
                        subreddits: on
                          ? x.subreddits!.filter((s) => s !== sub)
                          : [...(x.subreddits ?? []), sub],
                      }
                    : x,
                ),
              ),
          };
        }),
      {
        label: "New Feed…",
        divider: true,
        onSelect: () => setAsking({ feed: { subreddits: [sub] } }),
      },
    ];
  };
  /** Asks a new collection's name, then saves the posts in it. */
  const newCollection = (posts: RedditPost[]) =>
    askText({
      title: "New Collection",
      label: "Name",
      action: "Create",
      run: (list) => {
        for (const post of posts) void add({ kind: "post", id: post.id, list, post });
      },
    });
  const collectionItems = (p: RedditPost): MenuItem[] => [
    ...collections().map((list) => ({
      label: list,
      checked: !!saved().get(p.id)?.lists.includes(list),
      keepOpen: true,
      onSelect: () => collect(p, list),
    })),
    {
      label: "New Collection…",
      divider: true,
      onSelect: () => newCollection([p]),
    },
  ];
  const link = (p: RedditPost) => redditUrl(site.data?.redlibUrl, postPath(p));

  /** A post's menu, its media actions on the image or video at `index`; `select` joins a listing's. */
  const menu = (p: RedditPost, index = 0, select?: MenuItem): MenuItem[] => {
    const media = p.media ?? [];
    const item = imported(p, index);
    const image = media[index]?.kind === "image";
    const community = !!p.subreddit && !p.subreddit.startsWith("u_");
    const uses = media.length
      ? USES.filter((u) => u.use !== "import" && (image || u.use === "reference"))
      : [];
    return [
      ...uses.map((u) => ({
        label: u.label,
        icon: icon(u.icon),
        onSelect: () => void use(p, index, u.use),
      })),
      ...(p.metadata?.prompt
        ? [
            {
              label: "Use Prompt",
              icon: icon(WandSparkles),
              onSelect: () => usePrompt(p.metadata!),
            },
          ]
        : []),
      ...group([
        {
          label: "Open on Reddit",
          icon: icon(ExternalLink),
          onSelect: () => void window.open(link(p), "_blank", "noopener,noreferrer"),
        },
        ...(p.subreddit
          ? [
              {
                label: community ? `r/${p.subreddit}` : "Profile",
                icon: icon(Rss),
                onSelect: () => open(`/r/${p.subreddit}`),
              },
            ]
          : []),
        ...(p.author && p.author !== "[deleted]"
          ? [
              {
                label: `u/${p.author}`,
                icon: icon(User),
                onSelect: () => open(memberPath({ kind: "user", name: p.author })),
              },
            ]
          : []),
        ...(item
          ? [
              {
                label: "View in Gallery",
                icon: icon(ImageIcon),
                onSelect: () => view(item, media[index]?.kind),
              },
            ]
          : []),
      ]),
      ...group([
        ...(community
          ? [
              {
                label: "Add Subreddit to Feed",
                icon: icon(ListPlus),
                items: feedItems(p.subreddit),
              },
            ]
          : []),
        ...(media.length && !item
          ? [
              {
                label: media.length > 1 ? `Import All ${media.length}` : "Import",
                icon: icon(Download),
                onSelect: () => void importAll(p),
              },
            ]
          : []),
        { label: "Save to Collection", icon: icon(Bookmark), items: collectionItems(p) },
        ...(select ? [select] : []),
      ]),
      ...group([
        {
          label: "Copy Link",
          icon: icon(Copy),
          onSelect: () => void copy(`https://www.reddit.com${postPath(p)}`),
        },
      ]),
    ];
  };

  return {
    add,
    collections,
    feedItems,
    feeds,
    follow,
    follows,
    importAll,
    importOne,
    importPosts,
    link,
    members,
    menu,
    newCollection,
    redlib: () => site.data?.redlibUrl,
    remove,
    saved,
    saveFeeds,
    toggleSaved,
    use,
    usePrompt,
    view,
  };
}
export type Reddit = ReturnType<typeof useReddit>;
