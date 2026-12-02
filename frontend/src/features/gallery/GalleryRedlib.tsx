import fontUrl from "@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?url";
import {
  ActionIcon,
  Alert,
  Box,
  Button,
  Group,
  Menu,
  Modal,
  Select,
  Stack,
  Text,
  TextInput,
  Tooltip,
  VisuallyHidden,
  useComputedColorScheme,
} from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";

import { plural } from "../../../../shared/plural";
import {
  type RedlibFeed,
  isRedlibFeedPath,
  maxRedlibFeeds,
  redlibFeedPath,
  redlibPagePath,
  redlibPostId,
  redlibSubreddit,
  redlibSubredditFeed,
  redlibSubreddits,
  redlibUser,
  redlibUserFeed,
} from "../../../../shared/redlib";
import { post } from "../../api";
import { menuWidth } from "../../theme";
import { ConfirmDialog, DialogFooter } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { PhoneModal } from "../../ui/PhoneModal";
import { closeWhenTop } from "../../ui/popupClicks";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { SearchInput } from "../../ui/SearchInput";
import { useFlash } from "../../ui/useFlash";
import { usePhone } from "../../ui/usePhone";
import { preferencesQuery, useSavePreferences } from "../settings/accountPreferences";
import type { useGalleryUpload } from "./GalleryImport";
import { GalleryRedlibFeed } from "./GalleryRedlibFeed";
import { type GalleryState, galleryPath } from "./viewerLink";

type PostInspection = {
  author?: string;
  images: number;
  videos: number;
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

// Redlib's pages take Studio's colours and font (its bridge applies them), so the frame reads as
// part of the page.
let font: Promise<ArrayBuffer | undefined> | undefined;
function redlibLook() {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const token = (name: string) => style.getPropertyValue(name).trim();
  font ??= fetch(fontUrl)
    .then((response) => (response.ok ? response.arrayBuffer() : undefined))
    .catch(() => undefined);
  return font.then((data) => ({
    font: data,
    theme: {
      scheme: root.dataset.mantineColorScheme ?? "light",
      accent: token("--mantine-primary-color-filled"),
      body: token("--mantine-color-body"),
      border: token("--mantine-color-default-border"),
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
  const dialog = useId();
  const addDialog = useId();
  const phone = usePhone();
  const [feedId, setFeedId] = useState<string>();
  const [searchPath, setSearchPath] = useState<string>();
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [postId, setPost] = useState<string>();
  const [currentPath, setCurrentPath] = useState<string>();
  const [metadataFor, setMetadataFor] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [name, setName] = useState("");
  const [link, setLink] = useState("");
  const [imported, flash] = useFlash<string>();
  const [importedSet, setImportedSet] = useState<{ post: string; id: string }>();
  const preferences = useQuery(preferencesQuery);
  const feeds = preferences.data?.preferences.redlibFeeds ?? [];
  const save = useSavePreferences(undefined, true);
  const selected = feeds.find(({ id }) => id === feedId);
  const users = feeds
    .filter((feed) => redlibUser(feed.path))
    .sort((a, b) => a.name.localeCompare(b.name));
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
  const opened = feedId === undefined && initialPath !== "/";
  const feedPath = feedId === undefined ? initialPath : (selected?.path ?? "/");
  const framePath = searchPath ?? feedPath;
  const postUrl = postId ? `https://www.reddit.com/comments/${postId}` : "";
  const inspection = useQuery({ ...inspectPost(postUrl, false), enabled: Boolean(postUrl) });
  const metadata = useQuery({
    ...inspectPost(postUrl, true),
    enabled: Boolean(postUrl && metadataFor === postId),
  });
  const inspected = inspection.data;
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
  const pagePath = currentPath ?? (postId ? `/comments/${postId}` : framePath);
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
  // A bookmarked feed's listing shows that feed, however it was reached.
  const current =
    bookmark && !postId && bookmark.path.toLowerCase() !== selected?.path.toLowerCase()
      ? bookmark
      : selected;
  const editable = current && !redlibUser(current.path);
  const BookmarkIcon = user
    ? bookmark
      ? icons.bookmarkedUser
      : icons.bookmarkUser
    : bookmark
      ? icons.bookmarkedFeed
      : icons.bookmarkFeed;
  const scheme = useComputedColorScheme("light");
  const sendLook = () =>
    void redlibLook().then((look) =>
      frame.current?.contentWindow?.postMessage(
        { type: "studio:redlib:identify", site, ...look },
        origin,
      ),
    );
  const nameUsed = feeds.some((feed) => feed.name.toLowerCase() === feedName.toLowerCase());
  const browse = (id: string) => {
    setFeedId(id);
    setSearchPath(undefined);
    setPost(undefined);
    setCurrentPath(undefined);
  };

  // An open page follows Studio between light and dark.
  useEffect(sendLook, [scheme]);

  useEffect(() => {
    const identify = ({ origin: sender, source, data }: MessageEvent) => {
      if (
        sender !== origin ||
        source !== frame.current?.contentWindow ||
        data?.type !== "studio:redlib:post" ||
        (data.postId !== null && !redlibPostId(data.postId))
      )
        return;
      setPost(data.postId ?? undefined);
      setCurrentPath(redlibPagePath(data.path));
    };
    window.addEventListener("message", identify);
    return () => window.removeEventListener("message", identify);
  }, [origin]);

  const saveFeeds = (next: RedlibFeed[], onSuccess?: () => void, previous = feeds) =>
    save.mutate({ redlibFeeds: next, previousRedlibFeeds: previous }, { onSuccess });

  const search = (
    <Box
      component="form"
      role="search"
      flex={1}
      miw={0}
      maw={phone ? undefined : 320}
      onSubmit={(event) => {
        event.preventDefault();
        const q = query.trim();
        if (!q) return;
        setSearchPath(`/search?${new URLSearchParams({ q })}`);
        setSearching(false);
      }}
    >
      <SearchInput
        aria-label="Search Reddit"
        placeholder="Search Reddit"
        enterKeyHint="search"
        autoFocus={searching}
        value={query}
        onChange={(event) => setQuery(event.currentTarget.value)}
        onClear={() => setQuery("")}
        onClose={phone ? () => setSearching(false) : undefined}
      />
    </Box>
  );

  return (
    <>
      <Modal.Root
        id={dialog}
        opened
        fullScreen
        onClose={closeWhenTop(dialog, onClose)}
        closeOnEscape={!upload.link.isPending}
        styles={{
          header: { gap: "var(--mantine-spacing-xs)", flexShrink: 0, paddingBlock: 4 },
          body: {
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
            padding: 0,
            paddingBottom: "env(safe-area-inset-bottom)",
          },
        }}
      >
        <Modal.Overlay />
        <Modal.Content>
          {/* Studio's one bar over Redlib, whose own navbar and footer the bridge hides: the
              feed, search and what applies to the page shown. */}
          <Modal.Header>
            <Modal.Title>
              {phone ? <VisuallyHidden>Browse Reddit</VisuallyHidden> : "Browse Reddit"}
            </Modal.Title>
            {phone && searching ? (
              search
            ) : (
              <>
                {/* A phone's bar gives a post's actions the room; its listing brings the feeds
                    back. */}
                {(feeds.length > 0 || opened) && !(phone && postId) && (
                  <Select
                    aria-label="Redlib Feed"
                    data={[
                      ...(opened ? [{ value: "current", label: "Opened Link" }] : []),
                      { value: "", label: "Front Page" },
                      ...[
                        { group: "Feeds", items: feeds.filter((feed) => !users.includes(feed)) },
                        { group: "Users", items: users },
                      ]
                        .filter(({ items }) => items.length)
                        .map(({ group, items }) => ({
                          group,
                          items: items.map(({ id, name }) => ({ value: id, label: name })),
                        })),
                    ]}
                    allowDeselect={false}
                    value={current?.id ?? (opened ? "current" : "")}
                    onOptionSubmit={(id) => id !== "current" && browse(id)}
                    size="sm"
                    flex={1}
                    miw={0}
                    maw={phone ? undefined : 280}
                  />
                )}
                {!phone && search}
                <Group gap={phone ? 0 : "xs"} wrap="nowrap" ml="auto">
                  {phone && (
                    <ActionIcon
                      variant="subtle"
                      color="gray"
                      aria-label="Search Reddit"
                      onClick={() => setSearching(true)}
                    >
                      <Search size={16} />
                    </ActionIcon>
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
                            ? saveFeeds(
                                feeds.filter((feed) => feed !== bookmark),
                                () => bookmark === selected && browse(""),
                              )
                            : saveFeeds([...feeds, { id: crypto.randomUUID(), ...target }])
                        }
                      >
                        <BookmarkIcon size={16} />
                      </ActionIcon>
                    </Tooltip>
                  )}
                  {postId && !phone && (
                    <Text c="dimmed" size="xs" role="status" truncate>
                      {[media || (inspected ? "No Importable Media" : null), metadataLabel]
                        .filter(Boolean)
                        .join(" · ")}
                    </Text>
                  )}
                  {postId &&
                    (openSet ? (
                      <Button
                        size="sm"
                        component={Link}
                        to={galleryPath("image")}
                        state={{ set: openSet } satisfies GalleryState}
                        onClick={onClose}
                      >
                        Open Set
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        disabled={
                          (inspected && !media) || upload.link.isPending || imported === postId
                        }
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
                  <Menu position="bottom-end" width={menuWidth}>
                    <PopupTooltip label="Actions">
                      <Menu.Target>
                        <ActionIcon variant="subtle" color="gray" aria-label="Actions">
                          <icons.more size={16} />
                        </ActionIcon>
                      </Menu.Target>
                    </PopupTooltip>
                    <Menu.Dropdown>
                      {Boolean(postId && inspected?.images) && (
                        <>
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
                          <Menu.Divider />
                        </>
                      )}
                      <Menu.Item
                        leftSection={<icons.add size={16} />}
                        disabled={!preferences.data || feeds.length >= maxRedlibFeeds}
                        onClick={() => {
                          save.reset();
                          setName("");
                          setLink("");
                          setCreating(true);
                        }}
                      >
                        New Feed…
                      </Menu.Item>
                      {editable && (
                        <Menu.Item
                          leftSection={<icons.edit size={16} />}
                          disabled={!preferences.data}
                          onClick={() => {
                            save.reset();
                            setEditing(true);
                          }}
                        >
                          Edit Feed
                        </Menu.Item>
                      )}
                      {editable && (
                        <>
                          <Menu.Divider />
                          <Menu.Item
                            color="red"
                            leftSection={<icons.delete size={16} />}
                            onClick={() => {
                              save.reset();
                              setRemoving(true);
                            }}
                          >
                            Remove Feed
                          </Menu.Item>
                        </>
                      )}
                    </Menu.Dropdown>
                  </Menu>
                </Group>
              </>
            )}
            <Modal.CloseButton disabled={upload.link.isPending} aria-label="Close" ms={0} />
          </Modal.Header>
          <Modal.Body>
            {preferences.isError && <Alert color="red">{preferences.error.message}</Alert>}
            {save.error && !creating && !editing && !removing && (
              <Alert color="red">{save.error.message}</Alert>
            )}
            {upload.link.error && upload.link.variables === postUrl && (
              <Alert color="red">{upload.link.error.message}</Alert>
            )}
            <Box
              key={`${selected?.id ?? ""} ${searchPath ?? ""}`}
              component="iframe"
              ref={frame}
              title="Redlib"
              src={new URL(framePath, origin).href}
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
          </Modal.Body>
        </Modal.Content>
      </Modal.Root>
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
              browse(feed.id);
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
      {editing && current && (
        <GalleryRedlibFeed
          feed={current}
          feeds={feeds}
          pending={save.isPending}
          error={save.error?.message}
          onSave={(next, previous) => saveFeeds(next, () => setEditing(false), previous)}
          onClose={() => setEditing(false)}
        />
      )}
      <ConfirmDialog
        opened={removing}
        title="Remove Feed"
        action="Remove"
        pending={save.isPending}
        error={save.error?.message}
        onConfirm={() =>
          saveFeeds(
            feeds.filter((feed) => feed !== current),
            () => {
              if (current === selected) browse("");
              setRemoving(false);
            },
          )
        }
        onClose={() => setRemoving(false)}
      >
        Remove {current?.name} from your Redlib feeds.
      </ConfirmDialog>
    </>
  );
}
