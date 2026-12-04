import fontUrl from "@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?url";
import {
  ActionIcon,
  Alert,
  Box,
  Button,
  Menu,
  Stack,
  Text,
  TextInput,
  Tooltip,
  useComputedColorScheme,
} from "@mantine/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";

import { plural } from "../../../../shared/plural";
import {
  type RedlibFeed,
  type RedlibPlace,
  type RedlibView,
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
  redlibSubreddits,
  redlibTimed,
  redlibUser,
  redlibUserFeed,
  redlibViewPath,
  redlibViewed,
} from "../../../../shared/redlib";
import { post } from "../../api";
import { isIosStandalone } from "../../singleEntry";
import { menuWidth } from "../../theme";
import { BrowserFrame } from "../../ui/BrowserFrame";
import { type BrowserList, BrowserLists } from "../../ui/BrowserLists";
import { BrowserViewMenu } from "../../ui/BrowserViewMenu";
import { ConfirmDialog, DialogFooter } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { PhoneModal } from "../../ui/PhoneModal";
import { closeWhenTop } from "../../ui/popupClicks";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { useFlash } from "../../ui/useFlash";
import { usePhone } from "../../ui/usePhone";
import { ViewMenu } from "../../ui/ViewMenu";
import { useRemembered } from "../auth/useRemembered";
import { assistantQuery } from "../generation/PromptAssistant";
import { useLoadInspiration } from "../library/InspirationPreset";
import { preferencesQuery, useSavePreferences } from "../settings/accountPreferences";
import type { useGalleryUpload } from "./GalleryImport";
import { GalleryRedlibFeed } from "./GalleryRedlibFeed";
import { type GalleryState, galleryPath } from "./viewerLink";

type PostInspection = {
  author?: string;
  images: number;
  videos: number;
  recreatable: boolean;
  metadata: "present" | "not-found" | "unavailable";
  checked: number;
};

type RedlibPage = {
  path: string;
  feedId?: string;
  subredditFeed?: string;
  scroll?: number;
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

// Redlib's pages take Studio's colours and font (its bridge applies them), so the frame reads as
// part of the page, keep the room the frame's floating actions need at their end, and link
// listings in the account's views.
let font: Promise<ArrayBuffer | undefined> | undefined;
function redlibLook(frame: HTMLElement, views: Record<RedlibPlace["kind"], RedlibView>) {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const token = (name: string) => style.getPropertyValue(name).trim();
  font ??= fetch(fontUrl)
    .then((response) => (response.ok ? response.arrayBuffer() : undefined))
    .catch(() => undefined);
  return font.then((data) => ({
    font: data,
    // What follows a bare path to open it in its view.
    views: {
      front: redlibViewPath({ kind: "front", base: "/" }, views.front),
      subreddit: redlibViewPath({ kind: "subreddit", base: "" }, views.subreddit),
      user: redlibViewPath({ kind: "user", base: "" }, views.user),
    },
    theme: {
      scheme: root.dataset.mantineColorScheme ?? "light",
      accent: token("--mantine-primary-color-filled"),
      body: token("--mantine-color-body"),
      border: token("--mantine-color-default-border"),
      "browser-room": getComputedStyle(frame).getPropertyValue("--studio-browser-room").trim(),
      control: token("--mantine-color-default"),
      "control-hover": token("--mantine-color-default-hover"),
      dimmed: token("--mantine-color-dimmed"),
      surface: token("--studio-glass-solid"),
      text: token("--mantine-color-text"),
    },
  }));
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
  const addDialog = useId();
  const phone = usePhone();
  const singleEntry = isIosStandalone();
  const [views, setViews] = useRemembered("redlibViews", redlibDefaultViews);
  // The page the frame loads; each load is a new frame, so Refresh reloads the page shown.
  const [load, setLoad] = useState<RedlibPage & { key: number; trail: RedlibPage[] }>(() => ({
    path: redlibViewed(initialPath, views),
    key: 0,
    trail: [],
  }));
  const [query, setQuery] = useState("");
  const [postId, setPost] = useState<string>();
  const [currentPath, setCurrentPath] = useState<string>();
  const [metadataFor, setMetadataFor] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<RedlibFeed>();
  const [removing, setRemoving] = useState<RedlibFeed>();
  const [name, setName] = useState("");
  const [link, setLink] = useState("");
  const [imported, flash] = useFlash<string>();
  const [importedSet, setImportedSet] = useState<{ post: string; id: string }>();
  const preferences = useQuery(preferencesQuery);
  const feeds = preferences.data?.preferences.redlibFeeds ?? [];
  const save = useSavePreferences(undefined, true);
  const selected = feeds.find(({ id }) => id === load.feedId);
  let path: string | undefined;
  let linkError: string | undefined;
  try {
    const names = link.trim() ? redlibSubreddits(link) : [];
    if (names.length) path = redlibFeedPath(names);
    if (path && !isRedlibFeedPath(path))
      linkError = "That's too many subreddits for one feed. Split them into another feed.";
  } catch (failure) {
    linkError = (failure as Error).message;
  }
  const feedName = name.trim();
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
  const scheme = useComputedColorScheme("light");
  const sendLook = () => {
    const element = frame.current;
    if (!element) return;
    if (singleEntry)
      element.contentWindow?.postMessage(
        { type: "studio:redlib:single-entry", scroll: load.scroll },
        origin,
      );
    void redlibLook(element, views).then((look) =>
      element.contentWindow?.postMessage({ type: "studio:redlib:identify", site, ...look }, origin),
    );
  };
  const nameUsed = feeds.some((feed) => feed.name.toLowerCase() === feedName.toLowerCase());
  const navigate = (next: string, subredditFeed?: string, feedId = load.feedId) => {
    setLoad((last) => ({
      path: next,
      key: last.key + 1,
      feedId,
      subredditFeed,
      trail:
        singleEntry && next !== pagePath
          ? [
              ...last.trail,
              { path: pagePath, feedId: last.feedId, subredditFeed: last.subredditFeed },
            ]
          : last.trail,
    }));
    setPost(undefined);
    setCurrentPath(undefined);
  };
  const back = () => {
    setLoad((last) => {
      const previous = last.trail.at(-1);
      return previous ? { ...previous, key: last.key + 1, trail: last.trail.slice(0, -1) } : last;
    });
    setPost(undefined);
    setCurrentPath(undefined);
  };
  const browse = (id: string) => {
    navigate(redlibViewed(feeds.find((feed) => feed.id === id)?.path ?? "/", views), undefined, id);
  };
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
      onOpen: () => navigate(redlibViewed("/", views)),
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
  const view = (kind: RedlibPlace["kind"], next: RedlibView) =>
    setViews({ ...views, [kind]: next });

  // An open page follows Studio between light and dark.
  useEffect(sendLook, [scheme, views]);

  useEffect(() => {
    const identify = ({ origin: sender, source, data }: MessageEvent) => {
      if (sender !== origin || source !== frame.current?.contentWindow) return;
      if (singleEntry && data?.type === "studio:redlib:navigate") {
        const path = redlibPagePath(data.path);
        const from = redlibPagePath(data.from);
        if (!path || !from || path === from) return;
        const scroll = Number.isFinite(data.scroll) ? Math.max(0, data.scroll) : undefined;
        setLoad((last) => ({
          path,
          key: last.key + 1,
          feedId: last.feedId,
          subredditFeed: last.subredditFeed,
          trail: [
            ...last.trail,
            { path: from, feedId: last.feedId, subredditFeed: last.subredditFeed, scroll },
          ],
        }));
        setPost(undefined);
        setCurrentPath(undefined);
        return;
      }
      if (
        data?.type !== "studio:redlib:post" ||
        (data.postId !== null && !redlibPostId(data.postId))
      )
        return;
      setPost(data.postId ?? undefined);
      setCurrentPath(redlibPagePath(data.path));
    };
    window.addEventListener("message", identify);
    return () => window.removeEventListener("message", identify);
  }, [origin, singleEntry]);

  const saveFeeds = (next: RedlibFeed[], onSuccess?: () => void, previous = feeds) =>
    save.mutate({ redlibFeeds: next, previousRedlibFeeds: previous }, { onSuccess });

  const viewMenu = (
    label: string,
    shown: Pick<RedlibPlace, "kind" | "base"> & { view: RedlibView },
    onChange: (next: RedlibView) => void,
    searchBar = false,
  ) => (
    <BrowserViewMenu
      label={label}
      iconOnly={searchBar}
      position={searchBar ? "bottom-end" : "top-end"}
      sorts={sortChoices(shown.kind)}
      periods={redlibPeriods}
      timed={(sort) => redlibTimed(shown.kind, sort)}
      value={shown.view}
      onChange={onChange}
    />
  );
  const status =
    postId &&
    !phone &&
    [media || (inspected ? "No Importable Media" : null), metadataLabel]
      .filter(Boolean)
      .join(" · ");

  return (
    <>
      <BrowserFrame
        title="Browse Reddit"
        where={
          <>
            {load.trail.length > 0 && (
              <Tooltip label="Back">
                <ActionIcon variant="subtle" color="gray" aria-label="Back" onClick={back}>
                  <ChevronLeft size={18} />
                </ActionIcon>
              </Tooltip>
            )}
            {subredditFeed ? (
              <ViewMenu
                label="Subreddits"
                value={subreddit ? redlibSubredditFeed(subreddit).path : subredditFeed}
                groups={[
                  [
                    {
                      value: subredditFeed,
                      label:
                        feeds.find(
                          (feed) => feed.path.toLowerCase() === subredditFeed.toLowerCase(),
                        )?.name ?? "All Subreddits",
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
              <Text fw={500} truncate>
                {current?.name ?? placeName(place, Boolean(postId))}
              </Text>
            )}
          </>
        }
        search={{
          label: "Search Reddit",
          value: query,
          onChange: setQuery,
          onSubmit: () => {
            const q = query.trim();
            if (q)
              navigate(
                redlibViewPath(
                  { kind: "search", base: `/search?${new URLSearchParams({ q })}` },
                  views.search,
                ),
              );
          },
          view: viewMenu(
            "Search View",
            { kind: "search", base: "/search", view: views.search },
            (next) => {
              view("search", next);
              if (place?.kind === "search") navigate(redlibViewPath(place, next));
            },
            true,
          ),
        }}
        actions={
          <>
            {place &&
              viewMenu(
                "View",
                // A sort over no period takes up the remembered one when it changes to one that has.
                redlibTimed(place.kind, place.view.sort)
                  ? place
                  : { ...place, view: { ...place.view, period: views[place.kind].period } },
                (next) => {
                  view(place.kind, next);
                  navigate(redlibViewPath(place, next), subredditFeed);
                },
              )}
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
            <BrowserLists
              lists={lists}
              pending={!preferences.data || save.isPending}
              leading={
                feeds.length < maxRedlibFeeds
                  ? {
                      label: "New Feed",
                      onClick: () => {
                        save.reset();
                        setName("");
                        setLink("");
                        setCreating(true);
                      },
                    }
                  : undefined
              }
            />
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
        }
        onRefresh={() => navigate(pagePath, subredditFeed)}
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
        <Box
          key={load.key}
          component="iframe"
          ref={frame}
          title="Redlib"
          name={singleEntry ? "studio-redlib-single-entry" : undefined}
          src={new URL(load.path, origin).href}
          sandbox="allow-forms allow-same-origin allow-scripts allow-popups allow-popups-to-escape-sandbox"
          referrerPolicy="no-referrer"
          onLoad={() => {
            setPost(undefined);
            setCurrentPath(undefined);
            sendLook();
          }}
          flex={1}
          mih={0}
          w="100%"
          bd={0}
          bg="var(--mantine-color-body)"
        />
      </BrowserFrame>
      {inspiration.confirm}
      <PhoneModal
        id={addDialog}
        opened={creating}
        title="New Redlib Feed"
        onClose={closeWhenTop(addDialog, () => !save.isPending && setCreating(false))}
        closeButtonProps={{ "aria-label": "Close", disabled: save.isPending }}
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!path || linkError || !feedName || nameUsed || save.isPending) return;
            const feed = { id: crypto.randomUUID(), name: feedName, path };
            saveFeeds([...feeds, feed], () => {
              navigate(redlibViewed(feed.path, views), undefined, feed.id);
              setCreating(false);
            });
          }}
        >
          <Stack>
            <TextInput
              label="Name"
              value={name}
              maxLength={80}
              disabled={save.isPending}
              required
              error={nameUsed ? "A feed already uses this name." : undefined}
              onChange={(event) => setName(event.currentTarget.value)}
            />
            <TextInput
              label="Subreddits"
              description="Names, r/ links or Redlib feed links."
              autoComplete="off"
              autoCapitalize="none"
              disabled={save.isPending}
              required
              value={link}
              error={link.trim() ? linkError : undefined}
              onChange={(event) => setLink(event.currentTarget.value)}
            />
            {save.error && <Alert color="red">{save.error.message}</Alert>}
            <DialogFooter pending={save.isPending} onCancel={() => setCreating(false)}>
              <Button
                type="submit"
                disabled={!path || Boolean(linkError) || !feedName || nameUsed || save.isPending}
              >
                Create
              </Button>
            </DialogFooter>
          </Stack>
        </form>
      </PhoneModal>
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
