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
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";

import {
  type RedlibFeed,
  maxRedlibFeeds,
  redlibFeedPath,
  redlibMultiListName,
  redlibPagePath,
  redlibPostId,
} from "../../../../shared/redlib";
import { post } from "../../api";
import { ConfirmDialog, DialogFooter } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { PhoneModal } from "../../ui/PhoneModal";
import { plural } from "../../ui/plural";
import { closeWhenTop } from "../../ui/popupClicks";
import { useFlash } from "../../ui/useFlash";
import { usePhone } from "../../ui/usePhone";
import { preferencesQuery, useSavePreferences } from "../settings/accountPreferences";
import type { useGalleryUpload } from "./GalleryImport";
import { type GalleryState, galleryPath } from "./viewerLink";

type PostInspection = {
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
  multiOrigin,
  origin,
  site,
  upload,
  onClose,
}: {
  initialPath: string;
  multiOrigin?: string;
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
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [name, setName] = useState("");
  const [link, setLink] = useState("");
  const [imported, flash] = useFlash<string>();
  const [importedSet, setImportedSet] = useState<{ post: string; id: string }>();
  const preferences = useQuery(preferencesQuery);
  const feeds = preferences.data?.preferences.redlibFeeds ?? [];
  const save = useSavePreferences(undefined, true);
  const resolveFeed = useMutation({
    meta: { inlineError: true },
    mutationFn: (url: string) => post<{ path: string }>("/api/gallery/import/reddit/feed", { url }),
  });
  const selected = feeds.find(({ id }) => id === feedId);
  const path = redlibFeedPath(link.trim());
  const listName = redlibMultiListName(link.trim(), multiOrigin);
  const suggestedName = listName?.slice(0, 80);
  const feedName = name.trim() || suggestedName;
  const adding = resolveFeed.isPending || save.isPending;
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
  const openUrl = `/images?${new URLSearchParams({ redlib: openPath })}`;
  const nameUsed = feeds.some((feed) => feed.name.toLowerCase() === feedName?.toLowerCase());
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

  const saveFeeds = (next: RedlibFeed[], onSuccess: () => void) =>
    save.mutate({ redlibFeeds: next, previousRedlibFeeds: feeds }, { onSuccess });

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
                ...feeds.map(({ id, name }) => ({ value: id, label: name })),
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
                  resolveFeed.reset();
                  setName("");
                  setLink("");
                  setEditing(true);
                }}
              >
                <icons.add size={16} />
              </ActionIcon>
            </Tooltip>
            {selected && (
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
        opened={editing}
        title="New Redlib Feed"
        onClose={closeWhenTop(addDialog, () => !adding && setEditing(false))}
        closeButtonProps={{ "aria-label": "Close", disabled: adding }}
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if ((!path && !listName) || !feedName || nameUsed || adding) return;
            const add = (path: string) => {
              const feed = { id: crypto.randomUUID(), name: feedName, path };
              saveFeeds([...feeds, feed], () => {
                browse(feed.id);
                setEditing(false);
              });
            };
            if (path) add(path);
            else resolveFeed.mutate(link.trim(), { onSuccess: ({ path }) => add(path) });
          }}
        >
          <Stack>
            <TextInput
              label="Name"
              value={name}
              maxLength={80}
              placeholder={suggestedName}
              disabled={adding}
              required={!listName}
              error={nameUsed ? "A feed already uses this name." : undefined}
              onChange={(event) => setName(event.currentTarget.value)}
            />
            <TextInput
              label="Redlib Feed Link"
              description={
                multiOrigin ? "Paste a Redlib feed or Redlib Multi list link." : undefined
              }
              type="url"
              disabled={adding}
              required
              value={link}
              error={
                link.trim() && !path && !listName
                  ? multiOrigin
                    ? "Enter a Redlib feed or Redlib Multi list link."
                    : "Enter a Redlib subreddit or multi-subreddit link."
                  : undefined
              }
              onChange={(event) => {
                resolveFeed.reset();
                setLink(event.currentTarget.value);
              }}
            />
            {(resolveFeed.error || save.error) && (
              <Alert color="red">{(resolveFeed.error || save.error)?.message}</Alert>
            )}
            <DialogFooter pending={adding} onCancel={() => setEditing(false)}>
              <Button
                type="submit"
                disabled={(!path && !listName) || !feedName || nameUsed || adding}
              >
                Create
              </Button>
            </DialogFooter>
          </Stack>
        </form>
      </PhoneModal>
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
