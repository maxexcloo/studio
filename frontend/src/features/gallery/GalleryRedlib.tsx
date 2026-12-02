import {
  ActionIcon,
  Alert,
  Box,
  Button,
  Group,
  Modal,
  Select,
  Stack,
  Text,
  TextInput,
  Tooltip,
  VisuallyHidden,
} from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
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
  redlibSubreddits,
  redlibUser,
  redlibUserFeed,
} from "../../../../shared/redlib";
import { post } from "../../api";
import { ConfirmDialog, DialogFooter } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { PhoneModal } from "../../ui/PhoneModal";
import { closeWhenTop } from "../../ui/popupClicks";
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
  const [postId, setPost] = useState<string>();
  const [currentPath, setCurrentPath] = useState<string>();
  const [metadataFor, setMetadataFor] = useState<string>();
  const [connected, setConnected] = useState(false);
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
  const feedPath = feedId === undefined ? initialPath : (selected?.path ?? "/");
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
  const openPath = currentPath ?? (postId ? `/comments/${postId}` : feedPath);
  const user = redlibUser(openPath) ?? inspected?.author;
  const userFeed = user && redlibUserFeed(user);
  const bookmark =
    userFeed && users.find((feed) => feed.path.toLowerCase() === userFeed.path.toLowerCase());
  const openUrl = `/images?${new URLSearchParams({ redlib: openPath })}`;
  const nameUsed = feeds.some((feed) => feed.name.toLowerCase() === feedName.toLowerCase());
  const browse = (id: string) => {
    setFeedId(id);
    setPost(undefined);
    setCurrentPath(undefined);
    setConnected(false);
  };

  useEffect(() => {
    const identify = ({ origin: sender, source, data }: MessageEvent) => {
      if (
        sender !== origin ||
        source !== frame.current?.contentWindow ||
        data?.type !== "studio:redlib:post" ||
        (data.postId !== null && !redlibPostId(data.postId))
      )
        return;
      setConnected(true);
      setPost(data.postId ?? undefined);
      setCurrentPath(redlibPagePath(data.path));
    };
    window.addEventListener("message", identify);
    return () => window.removeEventListener("message", identify);
  }, [origin]);

  const saveFeeds = (next: RedlibFeed[], onSuccess?: () => void, previous = feeds) =>
    save.mutate({ redlibFeeds: next, previousRedlibFeeds: previous }, { onSuccess });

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
          body: { display: "flex", flexDirection: "column", overflow: "hidden", padding: 0 },
        }}
      >
        <Modal.Overlay />
        <Modal.Content>
          <Modal.Header>
            <Modal.Title>
              {phone ? <VisuallyHidden>Browse Redlib</VisuallyHidden> : "Browse Redlib"}
            </Modal.Title>
            <Select
              aria-label="Redlib Feed"
              data={[
                ...(feedId === undefined && initialPath !== "/"
                  ? [{ value: "current", label: "Opened Link" }]
                  : []),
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
              value={selected?.id ?? (feedId === undefined && initialPath !== "/" ? "current" : "")}
              onChange={(id) => id !== null && id !== "current" && id !== feedId && browse(id)}
              size="sm"
              flex={1}
              miw={0}
              maw={360}
            />
            <Tooltip label="Add Feed">
              <ActionIcon
                variant="subtle"
                color="gray"
                aria-label="Add Feed…"
                disabled={!preferences.data || feeds.length >= maxRedlibFeeds}
                onClick={() => {
                  save.reset();
                  setName("");
                  setLink("");
                  setCreating(true);
                }}
              >
                <icons.add size={16} />
              </ActionIcon>
            </Tooltip>
            {selected && !users.includes(selected) && (
              <Tooltip label="Edit Feed">
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  aria-label="Edit Feed"
                  disabled={!preferences.data}
                  onClick={() => {
                    save.reset();
                    setEditing(true);
                  }}
                >
                  <icons.edit size={16} />
                </ActionIcon>
              </Tooltip>
            )}
            {selected && !users.includes(selected) && (
              <Tooltip label="Remove Feed">
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  aria-label="Remove Feed"
                  onClick={() => {
                    save.reset();
                    setRemoving(true);
                  }}
                >
                  <icons.delete size={16} />
                </ActionIcon>
              </Tooltip>
            )}
            {userFeed && (
              <Tooltip label={bookmark ? `Remove u/${user}` : `Bookmark u/${user}`}>
                <ActionIcon
                  variant={bookmark ? "light" : "subtle"}
                  color={bookmark ? undefined : "gray"}
                  aria-label={`Bookmark u/${user}`}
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
                      : saveFeeds([...feeds, { id: crypto.randomUUID(), ...userFeed }])
                  }
                >
                  {bookmark ? <icons.bookmarkedUser size={16} /> : <icons.bookmarkUser size={16} />}
                </ActionIcon>
              </Tooltip>
            )}
            <Tooltip label="Open Redlib in New Tab">
              <ActionIcon
                component="a"
                href={openUrl}
                target="_blank"
                rel="noopener noreferrer"
                variant="subtle"
                color="gray"
                aria-label="Open Redlib in New Tab"
              >
                <icons.external size={16} />
              </ActionIcon>
            </Tooltip>
            <Modal.CloseButton disabled={upload.link.isPending} aria-label="Close" />
          </Modal.Header>
          <Modal.Body>
            {preferences.isError && <Alert color="red">{preferences.error.message}</Alert>}
            {save.error && !creating && !editing && !removing && (
              <Alert color="red">{save.error.message}</Alert>
            )}
            <Box
              key={selected?.id ?? ""}
              component="iframe"
              ref={frame}
              title="Redlib"
              src={new URL(feedPath, origin).href}
              sandbox="allow-forms allow-same-origin allow-scripts allow-popups allow-popups-to-escape-sandbox"
              referrerPolicy="no-referrer"
              onLoad={() => {
                setConnected(false);
                setPost(undefined);
                setCurrentPath(undefined);
                frame.current?.contentWindow?.postMessage(
                  { type: "studio:redlib:identify", site },
                  origin,
                );
              }}
              flex={1}
              mih={0}
              w="100%"
              bd={0}
            />
            {upload.link.error && upload.link.variables === postUrl && (
              <Alert color="red">{upload.link.error.message}</Alert>
            )}
            <Box px="sm" flex="none">
              <DialogFooter>
                <Group gap="xs" mr="auto" wrap="wrap">
                  <Text c="dimmed" size="xs" role="status">
                    {postId
                      ? media || (inspected ? "No Importable Media" : "Reddit Post")
                      : connected
                        ? "Open a post to import its media."
                        : "Connecting to Private Redlib…"}
                  </Text>
                  {Boolean(inspected?.images) &&
                    (metadataLabel ? (
                      <Text size="xs" c="dimmed" role="status">
                        {metadataLabel}
                      </Text>
                    ) : (
                      <Button
                        variant="subtle"
                        size="compact-xs"
                        disabled={metadata.isFetching}
                        onClick={() =>
                          metadata.isError ? void metadata.refetch() : setMetadataFor(postId)
                        }
                      >
                        {metadata.isError ? "Retry AI Metadata Check" : "Check AI Metadata"}
                      </Button>
                    ))}
                </Group>
                {openSet ? (
                  <Button
                    component={Link}
                    to={galleryPath("image")}
                    state={{ set: openSet } satisfies GalleryState}
                    onClick={onClose}
                  >
                    Open Set
                  </Button>
                ) : (
                  <Button
                    disabled={
                      !postId ||
                      (inspected && !media) ||
                      upload.link.isPending ||
                      imported === postId
                    }
                    onClick={() => {
                      if (!postId) return;
                      upload.link.mutate(postUrl, {
                        onSuccess: (result) => {
                          if (result.setId) setImportedSet({ post: postId, id: result.setId });
                          else if (result.imported) flash(postId);
                        },
                      });
                    }}
                  >
                    {postId && imported === postId ? "Imported" : "Import"}
                  </Button>
                )}
              </DialogFooter>
            </Box>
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
      {editing && selected && (
        <GalleryRedlibFeed
          feed={selected}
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
            feeds.filter(({ id }) => id !== feedId),
            () => {
              browse("");
              setRemoving(false);
            },
          )
        }
        onClose={() => setRemoving(false)}
      >
        Remove {selected?.name} from your Redlib feeds.
      </ConfirmDialog>
    </>
  );
}
