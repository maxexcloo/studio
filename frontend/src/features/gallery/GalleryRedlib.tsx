import { ActionIcon, Alert, Button, Menu, Text, Tooltip } from "@mantine/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";

import { plural } from "../../../../shared/plural";
import {
  type RedlibFeed,
  type RedlibPlace,
  isRedlibFeedPath,
  maxRedlibFeeds,
  redlibDefaultViews,
  redlibFeedPath,
  redlibFeedSubreddits,
  redlibPagePath,
  redlibPeriods,
  redlibPlace,
  redlibPostId,
  redlibSorts,
  redlibSubreddit,
  redlibSubredditFeed,
  redlibTimed,
  redlibUser,
  redlibUserFeed,
  redlibViewPath,
  redlibViewed,
} from "../../../../shared/redlib";
import { post } from "../../api";
import { menuWidth } from "../../theme";
import { BrowserDocument, BrowserFrame } from "../../ui/BrowserFrame";
import { type BrowserList, BrowserLists } from "../../ui/BrowserLists";
import { BrowserViewMenu } from "../../ui/BrowserViewMenu";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { useFlash } from "../../ui/useFlash";
import { usePhone } from "../../ui/usePhone";
import { ViewMenu } from "../../ui/ViewMenu";
import { useRemembered } from "../auth/useRemembered";
import { assistantQuery } from "../generation/PromptAssistant";
import { useLoadInspiration } from "../library/InspirationPreset";
import { preferencesQuery, useSavePreferences } from "../settings/accountPreferences";
import type { useGalleryUpload } from "./GalleryImport";
import { GalleryRedlibFeed, GalleryRedlibNewFeed } from "./GalleryRedlibFeed";
import { type GalleryState, galleryPath } from "./viewerLink";

type RedlibVisit = { path: string; subredditFeed?: string; feedId?: string };

type PostInspection = {
  author?: string;
  images: number;
  videos: number;
  recreatable: boolean;
  metadata: "present" | "not-found" | "unavailable";
  checked: number;
};

function inspectPost(url: string, checkMetadata: boolean) {
  return {
    queryKey: ["redlib-post", url, checkMetadata],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      post<PostInspection>("/api/gallery/import/reddit/inspect", { url, checkMetadata }, signal),
    staleTime: 60_000,
    retry: false,
  };
}

const sortChoices = (kind: RedlibPlace["kind"]) =>
  redlibSorts[kind].map((sort) => ({ value: sort, label: sort[0].toUpperCase() + sort.slice(1) }));

/** What the page shown is, for the feed picker while it shows no saved feed. */
function placeName(place: RedlibPlace | undefined, post: boolean) {
  if (post) return "Post";
  if (!place) return "Reddit";
  if (place.kind === "front") return "Front Page";
  if (place.kind === "search") return "Search";
  if (place.kind === "user") return `u/${redlibUser(place.base)}`;
  return place.base.slice(1);
}

export function GalleryRedlib({
  initialPath,
  origin,
  site,
  upload,
  onClose,
}: {
  initialPath: string;
  origin: string;
  site: string;
  upload: ReturnType<typeof useGalleryUpload>;
  onClose: () => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const phone = usePhone();
  const [views, setViews] = useRemembered("redlibViews", redlibDefaultViews);
  const [start] = useState(() => redlibViewed(initialPath, views));
  const [load, setLoad] = useState<RedlibVisit>({ path: start });
  const [history, setHistory] = useState({ entries: [load], index: 0 });
  const shellNavigation = useRef(true);
  const [clearance, setClearance] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [feedId, setFeedId] = useState<string>();
  const [query, setQuery] = useState("");
  const [postId, setPost] = useState<string>();
  const [currentPath, setCurrentPath] = useState<string>();
  const [metadataFor, setMetadataFor] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<RedlibFeed>();
  const [removing, setRemoving] = useState<RedlibFeed>();
  const [imported, flash] = useFlash<string>();
  const [importedSet, setImportedSet] = useState<{ post: string; id: string }>();
  const preferences = useQuery(preferencesQuery);
  const feeds = preferences.data?.preferences.redlibFeeds ?? [];
  const save = useSavePreferences(true);
  const selected = feeds.find(({ id }) => id === feedId);
  const postUrl = postId ? `https://www.reddit.com/comments/${postId}` : "";
  const inspection = useQuery({ ...inspectPost(postUrl, false), enabled: Boolean(postUrl) });
  const metadata = useQuery({
    ...inspectPost(postUrl, true),
    enabled: Boolean(postUrl && metadataFor === postId),
  });
  const inspected = inspection.data;
  const inspiration = useLoadInspiration();
  const assistant = useQuery({ ...assistantQuery, enabled: Boolean(inspected?.recreatable) });
  const mayRecreate = inspected?.recreatable && assistant.data?.vision;
  const recreateRequest = useRef<AbortController>(null);
  useEffect(() => () => recreateRequest.current?.abort(), [postUrl]);
  const recreate = useMutation({
    mutationFn: ({ url, signal }: { url: string; signal: AbortSignal }) =>
      post<{ prompt: string }>("/api/gallery/import/reddit/recreate", { url }, signal),
    onSuccess: ({ prompt }, { url, signal }) => {
      if (signal.aborted) return;
      inspiration.load(
        {
          id: url,
          name: "the Reddit image prompt",
          type: "image",
          prompt,
          negative: "",
          settings: {},
        },
        undefined,
        true,
      );
    },
  });
  const openSet = postId && importedSet?.post === postId ? importedSet.id : undefined;
  const media =
    inspected &&
    [
      inspected.images > 0 && plural(inspected.images, "Image"),
      inspected.videos > 0 && plural(inspected.videos, "Video"),
    ]
      .filter(Boolean)
      .join(" · ");
  const metadataLabel =
    metadata.data?.metadata === "present"
      ? "AI Metadata Found"
      : metadata.data?.metadata === "not-found"
        ? "No Embedded AI Metadata Found"
        : metadata.data
          ? "AI Metadata Could not Be Verified"
          : null;
  const pagePath = currentPath ?? (postId ? `/comments/${postId}` : load.path);
  const place = postId ? undefined : redlibPlace(pagePath);
  const user = redlibUser(pagePath) ?? inspected?.author;
  const subreddit = user ? undefined : redlibSubreddit(pagePath);
  // The page's user, or else its subreddit, can be bookmarked as a feed.
  const target = user
    ? redlibUserFeed(user)
    : subreddit
      ? redlibSubredditFeed(subreddit)
      : undefined;
  const bookmark =
    target && feeds.find((feed) => feed.path.toLowerCase() === target.path.toLowerCase());
  // The page shows a saved feed, however it was reached; a post stays within the feed it came from.
  const shownFeed =
    place &&
    (feeds.find((feed) => feed.path.toLowerCase() === place.base.toLowerCase()) ?? bookmark);
  const current = shownFeed ?? (postId ? selected : undefined);
  const combined =
    place?.kind === "subreddit" && isRedlibFeedPath(place.base) && place.base.includes("+")
      ? place.base
      : undefined;
  const subredditFeed =
    combined ??
    (place?.kind === "subreddit" &&
    subreddit &&
    load.subredditFeed &&
    redlibFeedSubreddits(load.subredditFeed).includes(subreddit)
      ? load.subredditFeed
      : undefined);
  const BookmarkIcon = user
    ? bookmark
      ? icons.bookmarkedUser
      : icons.bookmarkUser
    : bookmark
      ? icons.bookmarkedFeed
      : icons.bookmarkFeed;
  const loadVisit = (visit: RedlibVisit) => {
    shellNavigation.current = true;
    setLoad(visit);
    setFeedId(visit.feedId);
    setLoading(true);
    frame.current?.contentWindow?.location.replace(new URL(visit.path, origin).href);
    setPost(undefined);
    setCurrentPath(undefined);
  };
  const navigate = (
    path: string,
    subredditFeed?: string,
    selectedFeed: string | null | undefined = feedId,
  ) => {
    const visit = { path, subredditFeed, feedId: selectedFeed ?? undefined };
    setHistory(({ entries, index }) =>
      path === entries[index].path
        ? { entries: entries.map((entry, at) => (at === index ? visit : entry)), index }
        : { entries: [...entries.slice(0, index + 1), visit], index: index + 1 },
    );
    loadVisit(visit);
  };
  const visitAt = (index: number) => {
    setHistory({ ...history, index });
    loadVisit(history.entries[index]);
  };
  const browse = (id: string) =>
    navigate(redlibViewed(feeds.find((feed) => feed.id === id)?.path ?? "/", views), undefined, id);
  const home = () => navigate(redlibViewed("/", views), undefined, null);
  // Feeds of several subreddits are lists of their own; single subreddits and users list together.
  const byName = (a: RedlibFeed, b: RedlibFeed) => a.name.localeCompare(b.name);
  const subredditsOf = (feed: RedlibFeed) =>
    redlibUser(feed.path) ? [] : redlibFeedSubreddits(feed.path);
  const without = (feed: RedlibFeed, name: string) => {
    const rest = subredditsOf(feed).filter((other) => other !== name);
    saveFeeds(
      rest.length
        ? feeds.map((other) => (other === feed ? { ...feed, path: redlibFeedPath(rest) } : other))
        : feeds.filter((other) => other !== feed),
    );
  };
  const bookmarks = (name: string, items: RedlibFeed[]): BrowserList[] =>
    items.length
      ? [
          {
            id: name,
            name,
            current: items.includes(shownFeed!),
            entries: items.sort(byName).map((feed) => ({
              id: feed.id,
              name: feed.name,
              current: feed === shownFeed,
              onOpen: () => browse(feed.id),
              onRemove: () => saveFeeds(feeds.filter((other) => other !== feed)),
            })),
          },
        ]
      : [];
  const lists: BrowserList[] = [
    {
      id: "front",
      name: "Front Page",
      current: place?.kind === "front",
      onOpen: home,
    },
    ...feeds
      .filter((feed) => subredditsOf(feed).length > 1)
      .sort(byName)
      .map((feed) => ({
        id: feed.id,
        name: feed.name,
        current: feed === shownFeed,
        entries: subredditsOf(feed).map((name) => ({
          id: name,
          name: `r/${name}`,
          current: subreddit === name,
          onOpen: () => navigate(redlibViewed(`/r/${name}`, views), feed.path),
          onRemove: () => without(feed, name),
        })),
        onOpen: () => browse(feed.id),
        actions: [
          {
            label: "Edit",
            onClick: () => {
              save.reset();
              setEditing(feed);
            },
          },
          {
            label: "Remove",
            color: "red" as const,
            onClick: () => {
              save.reset();
              setRemoving(feed);
            },
          },
        ],
      })),
    ...bookmarks(
      "Subreddits",
      feeds.filter((feed) => subredditsOf(feed).length === 1),
    ),
    ...bookmarks(
      "Users",
      feeds.filter((feed) => redlibUser(feed.path)),
    ),
  ];
  useEffect(() => {
    const identify = ({ origin: sender, source, data }: MessageEvent) => {
      if (
        sender !== origin ||
        source !== frame.current?.contentWindow ||
        data?.type !== "studio:redlib:post" ||
        (data.postId !== null && !redlibPostId(data.postId))
      )
        return;
      const path = redlibPagePath(data.path);
      if (!path) return;
      const shell = shellNavigation.current;
      shellNavigation.current = false;
      setPost(data.postId ?? undefined);
      setCurrentPath(path);
      setHistory(({ entries, index }) => {
        const current = entries[index];
        if (current.path === path) return { entries, index };
        const visit = { ...current, path };
        return shell
          ? { entries: entries.map((entry, at) => (at === index ? visit : entry)), index }
          : { entries: [...entries.slice(0, index + 1), visit], index: index + 1 };
      });
    };
    window.addEventListener("message", identify);
    return () => window.removeEventListener("message", identify);
  }, [origin]);

  useEffect(() => {
    if (!loading)
      frame.current?.contentWindow?.postMessage(
        { type: "studio:redlib:identify", theme: { "browser-room": `${clearance}px` } },
        origin,
      );
  }, [clearance, loading, origin]);

  const saveFeeds = (next: RedlibFeed[], onSuccess?: () => void, previous = feeds) =>
    save.mutate({ redlibFeeds: next, previousRedlibFeeds: previous }, { onSuccess });

  const status =
    postId &&
    !phone &&
    [media || (inspected ? "No Importable Media" : null), metadataLabel]
      .filter(Boolean)
      .join(" · ");

  return (
    <>
      <BrowserFrame
        title="Reddit"
        history
        onBack={history.index > 0 ? () => visitAt(history.index - 1) : undefined}
        onForward={
          history.index < history.entries.length - 1 ? () => visitAt(history.index + 1) : undefined
        }
        onHome={place?.kind === "front" ? undefined : home}
        onClearanceChange={setClearance}
        where={
          subredditFeed ? (
            <ViewMenu
              label="Subreddits"
              value={subreddit ? redlibSubredditFeed(subreddit).path : subredditFeed}
              groups={[
                [
                  {
                    value: subredditFeed,
                    label:
                      feeds.find((feed) => feed.path.toLowerCase() === subredditFeed.toLowerCase())
                        ?.name ?? "All Subreddits",
                  },
                  ...redlibFeedSubreddits(subredditFeed)
                    .sort()
                    .map(redlibSubredditFeed)
                    .map(({ name, path }) => ({ label: name, value: path })),
                ],
              ]}
              onChange={(next) => navigate(redlibViewed(next, views), subredditFeed)}
            />
          ) : (
            <Text c="dimmed" size="sm" truncate>
              {current?.name ?? placeName(place, Boolean(postId))}
            </Text>
          )
        }
        search={{
          label: "Search Reddit",
          value: query,
          onChange: setQuery,
          provider: {
            label: "Search Reddit",
            submitOnEnter: true,
            onSearch: () =>
              navigate(
                redlibViewPath(
                  { kind: "search", base: `/search?${new URLSearchParams({ q: query.trim() })}` },
                  views.search,
                ),
              ),
          },
        }}
        headerActions={
          <>
            <BrowserLists
              lists={lists}
              pending={!preferences.data || save.isPending}
              leading={
                feeds.length < maxRedlibFeeds
                  ? {
                      label: "New Feed",
                      onClick: () => {
                        save.reset();
                        setCreating(true);
                      },
                    }
                  : undefined
              }
            />
            {place && (
              <BrowserViewMenu
                label="View"
                sorts={sortChoices(place.kind)}
                periods={redlibPeriods}
                timed={(sort) => redlibTimed(place.kind, sort)}
                value={
                  redlibTimed(place.kind, place.view.sort)
                    ? place.view
                    : { ...place.view, period: views[place.kind].period }
                }
                onChange={(next) => {
                  setViews({ ...views, [place.kind]: next });
                  navigate(redlibViewPath(place, next), subredditFeed);
                }}
              />
            )}
          </>
        }
        actions={
          (target || postId) && (
            <>
              {target && (
                <Tooltip label={bookmark ? `Remove ${target.name}` : `Bookmark ${target.name}`}>
                  <ActionIcon
                    variant={bookmark ? "light" : "subtle"}
                    color={bookmark ? undefined : "gray"}
                    aria-label={`Bookmark ${target.name}`}
                    aria-pressed={Boolean(bookmark)}
                    disabled={
                      !preferences.data ||
                      save.isPending ||
                      (!bookmark && feeds.length >= maxRedlibFeeds)
                    }
                    onClick={() =>
                      bookmark
                        ? saveFeeds(feeds.filter((feed) => feed !== bookmark))
                        : saveFeeds([...feeds, { id: crypto.randomUUID(), ...target }])
                    }
                  >
                    <BookmarkIcon size={18} />
                  </ActionIcon>
                </Tooltip>
              )}
              {status && (
                <Text c="dimmed" size="xs" role="status" px="xs" truncate>
                  {status}
                </Text>
              )}
              {postId &&
                (openSet ? (
                  <Button
                    size="compact-sm"
                    component={Link}
                    to={galleryPath("image")}
                    state={{ set: openSet } satisfies GalleryState}
                    onClick={onClose}
                  >
                    Open Set
                  </Button>
                ) : (
                  <Button
                    size="compact-sm"
                    disabled={(inspected && !media) || upload.link.isPending || imported === postId}
                    onClick={() =>
                      upload.link.mutate(postUrl, {
                        onSuccess: (result) => {
                          if (result.setId) setImportedSet({ post: postId, id: result.setId });
                          else if (result.imported) flash(postId);
                        },
                      })
                    }
                  >
                    {imported === postId ? "Imported" : "Import"}
                  </Button>
                ))}
              {Boolean(postId && inspected?.images) && (
                <Menu position="top-end" width={menuWidth}>
                  <PopupTooltip label="Actions">
                    <Menu.Target>
                      <ActionIcon variant="subtle" color="gray" aria-label="Actions">
                        <icons.more size={18} />
                      </ActionIcon>
                    </Menu.Target>
                  </PopupTooltip>
                  <Menu.Dropdown>
                    <Menu.Item
                      leftSection={<icons.details size={16} />}
                      disabled={metadata.isFetching || Boolean(metadataLabel)}
                      onClick={() =>
                        metadata.isError ? void metadata.refetch() : setMetadataFor(postId)
                      }
                    >
                      {metadataLabel ??
                        (metadata.isError ? "Retry AI Metadata Check" : "Check AI Metadata")}
                    </Menu.Item>
                    {mayRecreate && (
                      <Menu.Item
                        leftSection={<icons.recreate size={16} />}
                        disabled={recreate.isPending && recreate.variables.url === postUrl}
                        onClick={() => {
                          const controller = new AbortController();
                          recreateRequest.current = controller;
                          recreate.mutate({ url: postUrl, signal: controller.signal });
                        }}
                      >
                        Recreate
                      </Menu.Item>
                    )}
                  </Menu.Dropdown>
                </Menu>
              )}
            </>
          )
        }
        onRefresh={() => navigate(pagePath, subredditFeed)}
        refreshing={loading}
        busy={upload.link.isPending}
        onClose={onClose}
      >
        {preferences.isError && <Alert color="red">{preferences.error.message}</Alert>}
        {save.error && !creating && !editing && !removing && (
          <Alert color="red">{save.error.message}</Alert>
        )}
        {upload.link.error && upload.link.variables === postUrl && (
          <Alert color="red">{upload.link.error.message}</Alert>
        )}
        <BrowserDocument
          ref={frame}
          title="Redlib"
          label="Reddit"
          pending={!loaded}
          src={new URL(start, origin).href}
          sandbox="allow-forms allow-same-origin allow-scripts allow-popups allow-popups-to-escape-sandbox"
          referrerPolicy="no-referrer"
          onLoad={() => {
            setLoaded(true);
            setLoading(false);
            setPost(undefined);
            setCurrentPath(undefined);
            frame.current?.contentWindow?.postMessage(
              {
                type: "studio:redlib:identify",
                theme: { "browser-room": `${clearance}px` },
                site,
                views: {
                  front: redlibViewPath({ kind: "front", base: "/" }, views.front),
                  subreddit: redlibViewPath({ kind: "subreddit", base: "" }, views.subreddit),
                  user: redlibViewPath({ kind: "user", base: "" }, views.user),
                },
              },
              origin,
            );
          }}
        />
      </BrowserFrame>
      {inspiration.confirm}
      {creating && (
        <GalleryRedlibNewFeed
          feeds={feeds}
          pending={save.isPending}
          error={save.error?.message}
          onCreate={(feed) =>
            saveFeeds([...feeds, feed], () => {
              navigate(redlibViewed(feed.path, views), undefined, feed.id);
              setCreating(false);
            })
          }
          onClose={() => setCreating(false)}
        />
      )}
      {editing && (
        <GalleryRedlibFeed
          feed={editing}
          feeds={feeds}
          pending={save.isPending}
          error={save.error?.message}
          onSave={(next, previous) =>
            saveFeeds(
              next,
              () => {
                // The edited feed's page follows its new subreddits.
                const edited = next.find(({ id }) => id === editing.id);
                if (edited && shownFeed === editing) navigate(redlibViewed(edited.path, views));
                setEditing(undefined);
              },
              previous,
            )
          }
          onClose={() => setEditing(undefined)}
        />
      )}
      <ConfirmDialog
        opened={Boolean(removing)}
        title="Remove Feed"
        action="Remove"
        pending={save.isPending}
        error={save.error?.message}
        onConfirm={() =>
          saveFeeds(
            feeds.filter((feed) => feed !== removing),
            () => {
              if (removing === shownFeed) navigate(redlibViewed("/", views));
              setRemoving(undefined);
            },
          )
        }
        onClose={() => setRemoving(undefined)}
      >
        Remove {removing?.name} from your Redlib feeds.
      </ConfirmDialog>
    </>
  );
}
