import { useNavigate } from "@solidjs/router";
import { Download, ExternalLink, Images, Layers, Plus, Rss, User } from "lucide";
import { createMemo, createSignal, flush } from "solid-js";

import type { MediaAIMetadata, StoreMedia } from "../../api/types.gen";
import {
  isLora,
  leftText,
  matchInstalledLora,
  stripLoraTags,
} from "../../app/browse/browse-prompt";
import { setBrowsing } from "../../app/browse/browsing";
import { narrow, openNarrowed } from "../../app/gallery/gallery-state";
import { useOpenComposer } from "../../app/viewer/over";
import { queries } from "../../data/cache/queries";
import { collate } from "../../lib/lists/sort";
import { count } from "../../lib/values/format";
import { queryClient, ready, reportError } from "../../queries/client/client";
import { useLibraryItems } from "../../queries/library/library";
import { useModels } from "../../queries/models/models";
import { askText, taken } from "../../ui/dialogs/dialogs";
import { icon } from "../../ui/marks/icon";
import type { MenuItem } from "../../ui/menus/menu";
import { toast } from "../../ui/notices/toast";
import { undoable } from "../../ui/notices/undo";
import { importEach, importing } from "../browse/bulk-import";
import type { ExternalAction } from "../browse/external-viewer";
import { useHides } from "../browse/hides";
import { useMakeMenus } from "../browse/make-menus";
import {
  collectionRows,
  menuOf,
  removedFrom,
  type Hideable,
  type Offer,
  type Select,
} from "../browse/offer";
import { USES, useImported, type Use } from "../browse/use";
import { useCharacterRow } from "../composer/characters/character-row";
import {
  updateDraft,
  usePrompt as promptDraft,
  type Kind as DraftKind,
} from "../composer/draft/draft";
import { useAddToProject, type ToAdd } from "../items/send/add-to-project";
import { useIterateRow } from "../items/send/iterate-row";
import { redditQueries } from "./cache";
import {
  importRedditMedia,
  type RedditBookmark,
  type RedditFeed,
  type RedditPost,
  useRedditBookmarks,
  useRedditFeeds,
  useRedditSave,
  useRedditSite,
  useRedditUnsave,
  useSaveFeeds,
} from "./queries";
import { recipeFor } from "./recipe";
import { allImported, imported, noteImported, open } from "./reddit-state";
import { memberLabel, memberPath, postPath, redditUrl, type Member } from "./redlib";

/** The collection of the liked posts in no other, as the server names it. */
export const LIKED_LIST = "Liked";

/** What a post was made from, as it says, or else its title, which teaches Taste. */
export const promptOf = (p: RedditPost) =>
  p.metadata?.prompt ? stripLoraTags(p.metadata.prompt) : p.title;

/** The subreddit and the author a post can be followed by, named as the post writes them. */
const followable = (p: RedditPost): Member[] => [
  ...(p.subreddit && !p.subreddit.startsWith("u_")
    ? [{ kind: "subreddit" as const, name: p.subreddit }]
    : []),
  ...(p.author && p.author !== "[deleted]" ? [{ kind: "user" as const, name: p.author }] : []),
];

/** The feed New Feed or Edit Feed asks about while open. */
export type FeedAsked = { id?: string; name?: string; subreddits: string[] };
/** The dialog the menus open: a feed made or edited. */
export const [asking, setAsking] = createSignal<{ feed: FeedAsked }>();

type SavedPost = { post: RedditPost; lists: string[]; savedAt: number };
/** Liked posts by ID with the collections each is in, newest first. */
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
        // A post liked without its details still opens by its ID.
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
  const openComposer = useOpenComposer();
  const used = useImported();
  const make = useMakeMenus();
  const site = useRedditSite();
  const bookmarks = useRedditBookmarks();
  const feedList = useRedditFeeds();
  const saveFeeds = useSaveFeeds();
  const hides = useHides("reddit");
  const add = useRedditSave();
  const remove = useRedditUnsave();
  const loras = useLibraryItems(() => "loras");
  const models = useModels();

  const marks = createMemo(() => bookmarks.data ?? []);
  const feeds = createMemo(() => feedList.data ?? []);
  const saved = createMemo(() => byPost(marks()));
  /** Liked first, then the collections A–Z. */
  const collections = createMemo(() => {
    const names = new Set(marks().flatMap((b) => (b.kind === "post" ? [b.list] : [])));
    names.delete(LIKED_LIST);
    return [LIKED_LIST, ...[...names].toSorted(collate)];
  });
  const members = (kind: Member["kind"]) =>
    marks()
      .filter((b) => b.kind === kind)
      .map((b): Member => ({ kind, name: b.id }))
      .toSorted((a, b) => collate(a.name, b.name));
  // A place is followed by its lowercased name, however a post writes it.
  const mark = (m: Member) => ({ kind: m.kind, id: m.name.toLowerCase() });
  const follows = (m: Member) => marks().some((b) => b.kind === m.kind && b.id === mark(m).id);
  const follow = (m: Member) => void (follows(m) ? remove(mark(m)) : add(mark(m)));

  /** The feeds, and one of every subreddit followed; a lone one is its own page. */
  const places = createMemo((): RedditFeed[] => {
    const subreddits = members("subreddit").map((m) => m.name);
    return subreddits.length > 1
      ? [...feeds(), { id: "following", name: "Following", subreddits }]
      : feeds();
  });

  const liked = (posts: RedditPost[]) => posts.every((p) => saved().has(p.id));
  const save = (posts: RedditPost[], list?: string) => {
    for (const p of posts)
      void add({ kind: "post", id: p.id, list, post: p, prompt: promptOf(p) }).catch(() => {});
  };
  const likePost = (p: RedditPost) => save([p]);
  const unlikePost = (p: RedditPost) => void remove({ kind: "post", id: p.id }).catch(() => {});
  /** Likes posts, or once all are liked takes them out of every collection with Undo. */
  const toggleLike = (posts: RedditPost[]) => {
    if (!liked(posts)) return save(posts.filter((p) => !saved().has(p.id)));
    const had = posts.map((p) => saved().get(p.id)!);
    for (const { post } of had) void remove({ kind: "post", id: post.id }).catch(() => {});
    undoable(removedFrom(LIKED_LIST, had.length), () => {
      for (const { post, lists } of had) for (const list of lists) save([post], list);
    });
  };
  const within = (posts: RedditPost[], list: string) =>
    posts.every((p) => saved().get(p.id)?.lists.includes(list));
  /** Puts posts in a collection, or once all are in it takes them out with Undo; they stay liked. */
  const collect = (posts: RedditPost[], list: string) => {
    if (!within(posts, list)) return save(posts, list);
    for (const p of posts) void remove({ kind: "post", id: p.id, list }).catch(() => {});
    undoable(removedFrom(list, posts.length), () => save(posts, list));
  };
  /** Asks a new collection's name, then puts the posts in it. */
  const newCollection = (posts: RedditPost[]) =>
    askText({
      title: "New Collection",
      label: "Name",
      action: "Create",
      refuse: taken(collections().map((name) => ({ name }))),
      run: (list) => save(posts, list),
    });
  /** Add to Collection's rows for one post or several. */
  const collectionItems = (posts: RedditPost[]) =>
    collectionRows({
      collections: collections()
        .slice(1)
        .map((name) => ({
          name,
          on: within(posts, name),
          toggle: () => collect(posts, name),
        })),
      create: () => newCollection(posts),
    });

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
  /** A post's images and videos in the gallery, as the run its import made. */
  const showRun = (item: StoreMedia, title: string) => {
    if (!item.setId) return view(item.id, item.kind);
    const kind = item.kind === "video" ? "video" : "image";
    setBrowsing(undefined);
    // Reddit's history entry goes first, so the run's takes the gallery's address, not Reddit's.
    flush();
    const run = item.setId;
    openNarrowed(navigate, kind, () => narrow(kind, { set: { id: run, title } }));
  };
  const openRun = (p: RedditPost) => {
    const id = imported(p, 0);
    if (id)
      void queryClient
        .fetchQuery(queries.item(id))
        .then((item) => showRun(item, p.title), reportError);
  };
  const failed = (e: unknown, id?: string | number) =>
    toast.error(e instanceof Error ? e.message : "Couldn't import", id ? { id } : undefined);
  /** Says what arrived; a post of several, named by `run`, opens as its run. */
  const done = (what: string, items: StoreMedia[], run?: string, id?: string | number) => {
    const last = items.at(-1);
    const videos = items.length > 0 && items.every((m) => m.kind === "video");
    toast.success(`Imported ${what} to ${videos ? "Videos" : "Images"}`, {
      ...(id && { id }),
      action:
        last &&
        (run !== undefined && items.length > 1
          ? { label: "Show Run", onClick: () => showRun(last, run) }
          : { label: "View", onClick: () => view(last.id, last.kind) }),
    });
  };
  const importOne = (p: RedditPost, index: number) => {
    const id = toast.loading("Importing…");
    return take(p, index).then(
      (item) => done("1", [item], undefined, id),
      (e: unknown) => failed(e, id),
    );
  };
  const takeAll = (p: RedditPost) => Promise.all((p.media ?? []).map((_, i) => take(p, i)));
  /** A whole post, each picture on its own, so one that fails doesn't hide those that arrived. */
  const importAll = async (p: RedditPost) => {
    const indexes = (p.media ?? []).map((_, i) => i);
    // A lone picture reports its own error.
    if (indexes.length === 1) return importOne(p, 0);
    const { failed: left, items } = await importEach(indexes, "item", (i) => take(p, i));
    if (!left.length) done(`${items.length}`, items, p.title);
  };
  /** Imports several posts and returns those that failed. */
  const importPosts = async (posts: RedditPost[]) => {
    const chosen = posts.filter((p) => p.media?.length);
    if (!chosen.length) return [];
    const { failed: left, items } = await importEach(chosen, "post", takeAll);
    if (!left.length) done(count(chosen.length, "post"), items);
    return left;
  };
  const toProject = useAddToProject();
  const toCharacter = useCharacterRow();
  const toIterate = useIterateRow();
  /** The LoRAs and models a post says it used: its shown image's own, else what its text says. */
  const usedBy = async (p: RedditPost) => {
    const first = p.media?.[0];
    const file =
      first?.kind === "image"
        ? await queryClient.fetchQuery(redditQueries.metadata(first.path)).then(
            (r) => r.metadata,
            () => null,
          )
        : null;
    return (file ?? p.metadata)?.resources ?? [];
  };
  /** Posts to add to a project, each with its images and videos imported as it is added. */
  const postsToAdd = (posts: RedditPost[]): ToAdd => ({
    used: () => Promise.all(posts.map(usedBy)),
    title: posts[0]?.title ?? "",
    prompts: posts.map((p) => p.metadata?.prompt || p.title),
    sources: () =>
      Promise.all(
        posts.map(async (p) => ({
          kind: "post",
          site: "reddit",
          title: p.title,
          link: `https://www.reddit.com${postPath(p)}`,
          media: (await takeAll(p)).map((m) => m.id),
        })),
      ),
  });
  /** A post's recipe for an item of `kind`, on this Studio's models and LoRAs. */
  const recipeOf = (m: MediaAIMetadata | undefined, kind: string) =>
    recipeFor(m, kind, ready(loras), ready(models));
  /** Says which of its LoRAs recreating a post goes without; a post names no version to install. */
  const tell = (m: MediaAIMetadata | undefined, unfit: number) => {
    const have = ready(loras);
    const left =
      have &&
      leftText(
        (m?.resources ?? []).filter((r) => isLora(r.type) && !matchInstalledLora(r.name, have))
          .length,
        unfit,
      );
    if (left) toast(left);
  };
  /** Imports an image or video and carries it into the composer. */
  const use = (p: RedditPost, index: number, how: Use) =>
    take(p, index).then((item) => {
      const prompt = stripLoraTags(item.prompt || (p.metadata?.prompt ?? ""));
      used({ ...item, prompt }, how);
      if (how === "recreate") {
        const { made, unfit } = recipeOf(p.metadata, item.kind);
        // One without a prompt has its recreation written, which brings its own model and LoRAs.
        if (prompt) {
          if (made) updateDraft(made);
          tell(p.metadata, unfit);
        }
      }
    }, failed);
  const usePrompt = (
    m: MediaAIMetadata,
    kind: DraftKind = "image",
    source?: { post: RedditPost; index: number },
  ) => {
    if (source && source.post.media?.[source.index] && !imported(source.post, source.index))
      void take(source.post, source.index).catch(() => {});
    promptDraft(kind, stripLoraTags(m.prompt ?? ""), m.negative ?? "", m.seed ?? "");
    const { made, unfit } = recipeOf(m, kind);
    if (made) updateDraft(made);
    openComposer();
    tell(m, unfit);
  };

  /** The menu's rows that put a subreddit in a feed. */
  const feedItems = (name: string): MenuItem[] => {
    const sub = name.toLowerCase();
    return [
      ...feeds()
        .filter((f) => !f.user)
        .toSorted((a, b) => collate(a.name, b.name))
        .map((f) => {
          const on = !!f.subreddits?.includes(sub);
          return {
            label: f.name,
            checked: on,
            toggle: true,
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
        icon: icon(Plus),
        divider: true,
        onSelect: () => setAsking({ feed: { subreddits: [sub] } }),
      },
    ];
  };
  /** Asks a feed's new name. */
  const renameFeed = (feed: RedditFeed) =>
    askText({
      title: "Rename Feed",
      label: "Name",
      action: "Rename",
      initial: feed.name,
      refuse: taken(feeds(), feed.name),
      run: (name) => void saveFeeds(feeds().map((f) => (f.id === feed.id ? { ...f, name } : f))),
    });
  const link = (p: RedditPost) => redditUrl(site.data?.redlibUrl, postPath(p));

  const [busy, setBusy] = createSignal(false);
  const guard = (run: () => Promise<unknown>) => async () => {
    setBusy(true);
    try {
      await run();
    } finally {
      setBusy(false);
    }
  };
  const hideable = (h: Omit<Hideable, "hidden">): Hideable => ({ ...h, hidden: hides.hides(h) });
  /** A post as Dislike hides it. */
  const hideOf = (p: RedditPost) =>
    hideable({
      kind: "post",
      key: p.id,
      role: "item",
      name: p.title,
      thumbnail: p.media?.[0]?.thumbnail,
      prompt: promptOf(p),
    });
  /**
   * What a post offers for its image or video at `index`, for its viewer's bar, its tile and its menu
   * alike: importing it and making from it, then liking, hiding and where it leads. `onLeave`
   * closes what shows it as a place it names opens.
   */
  const offer = (p: RedditPost, index = 0, onLeave?: () => void): Offer => {
    const media = p.media ?? [];
    const item = imported(p, index);
    const image = media[index]?.kind === "image";
    const taken = () => item ?? importing(take(p, index).then((m) => m.id));
    const community = !!p.subreddit && !p.subreddit.startsWith("u_");
    const author = p.author && p.author !== "[deleted]" ? p.author : undefined;
    const kind = media[index]?.kind;
    // Animate takes a picture; Edit and Recreate take a picture or a clip.
    const uses = (...wanted: Use[]) =>
      wanted
        .filter((w) => (w === "animate" ? image : !!kind))
        .map((wanted): ExternalAction => {
          const u = USES.find((x) => x.use === wanted)!;
          return {
            label: u.label,
            icon: u.icon,
            busy: busy(),
            run: guard(() => use(p, index, wanted)),
            // Animate, Edit and Recreate open the gallery's own choices; a post that shares its picture's prompt recreates from it.
            ...((wanted === "animate" || wanted === "edit" || wanted === "recreate") && {
              items: () => {
                const own = kind === "video" ? "video" : "image";
                const recipe = wanted === "recreate" ? recipeOf(p.metadata, own) : undefined;
                const made = recipe?.made;
                return make(
                  wanted,
                  {
                    kind: own,
                    prompt: stripLoraTags(p.metadata?.prompt ?? ""),
                    width: media[index]?.width,
                    height: media[index]?.height,
                    model: made?.model,
                    loras: made?.loras.map(({ name, strength }) => ({ name, strength })),
                  },
                  () => take(p, index),
                  recipe && (() => tell(p.metadata, recipe.unfit)),
                );
              },
            }),
          };
        });
    const leave = (place: string) => {
      onLeave?.();
      open(place);
    };
    return {
      source: "reddit",
      href: `/browse/reddit${postPath(p)}`,
      first: uses("edit", "recreate", "animate"),
      imports: [
        ...(item
          ? [
              {
                label: "Show in Gallery",
                slot: "Import",
                icon: Images,
                run: () => view(item, media[index]?.kind),
              },
            ]
          : media.length
            ? [
                {
                  label: "Import",
                  icon: Download,
                  busy: busy(),
                  run: guard(() => importOne(p, index)),
                },
              ]
            : []),
        ...(media.length > 1
          ? [
              allImported(p)
                ? { label: "Show Run", icon: Layers, run: () => openRun(p) }
                : {
                    label: "Import All",
                    icon: Images,
                    busy: busy(),
                    run: guard(() => importAll(p)),
                  },
            ]
          : []),
      ],
      liked: saved().has(p.id),
      like: () => toggleLike([p]),
      collections: collectionItems([p]),
      follows: followable(p).map((m) => ({
        name: memberLabel(m),
        following: follows(m),
        toggle: () => follow(m),
      })),
      feeds: community ? feedItems(p.subreddit) : undefined,
      hides: [
        hideOf(p),
        ...(author
          ? [hideable({ kind: "user", key: author, role: "creator", name: `u/${author}` })]
          : []),
        ...(community
          ? [
              hideable({
                kind: "subreddit",
                key: p.subreddit,
                role: "place",
                name: `r/${p.subreddit}`,
              }),
            ]
          : []),
      ],
      usePrompt: p.metadata?.prompt
        ? () => usePrompt(p.metadata!, kind === "video" ? "video" : "image", { post: p, index })
        : undefined,
      project: media.length ? toProject(postsToAdd([p])) : undefined,
      character: image ? toCharacter(taken) : undefined,
      iterate: image ? toIterate(taken) : undefined,
      goTo: [
        ...(p.subreddit && (community || !author)
          ? [
              {
                label: community ? `More from r/${p.subreddit}` : "Profile",
                icon: icon(community ? Rss : User),
                onSelect: () => leave(`/r/${p.subreddit}`),
              },
            ]
          : []),
        ...(author
          ? [
              {
                label: `More from u/${author}`,
                icon: icon(User),
                onSelect: () => leave(memberPath({ kind: "user", name: author })),
              },
            ]
          : []),
        {
          label: "Open on Reddit",
          icon: icon(ExternalLink),
          onSelect: () => void window.open(link(p), "_blank", "noopener,noreferrer"),
        },
      ],
    };
  };
  /** A post's menu, as its viewer's bar; `select` joins a listing's. */
  const menu = (p: RedditPost, index = 0, select?: Select): MenuItem[] =>
    menuOf(offer(p, index), select);

  return {
    offer,
    hideOf,
    hides,
    bookmarks,
    collectionItems,
    collections,
    feedItems,
    feeds,
    follow,
    follows,
    places,
    importAll,
    importOne,
    importPosts,
    liked,
    likePost,
    unlikePost,
    link,
    members,
    menu,
    openRun,
    postsToAdd,
    redlib: () => site.data?.redlibUrl,
    renameFeed,
    saved,
    saveFeeds,
    take,
    toggleLike,
    use,
    usePrompt,
    view,
  };
}
export type Reddit = ReturnType<typeof useReddit>;
