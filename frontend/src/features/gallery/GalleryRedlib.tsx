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
} from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import {
  type RedlibFeed,
  maxRedlibFeeds,
  redlibFeedPath,
  redlibPostId,
} from "../../../../shared/redlib";
import { ConfirmDialog, DialogFooter } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { closeWhenTop } from "../../ui/popupClicks";
import { useFlash } from "../../ui/useFlash";
import { usePhone } from "../../ui/usePhone";
import { preferencesQuery, useSavePreferences } from "../settings/accountPreferences";
import type { useGalleryUpload } from "./GalleryImport";

export function GalleryRedlib({
  origin,
  upload,
  onClose,
}: {
  origin: string;
  upload: ReturnType<typeof useGalleryUpload>;
  onClose: () => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const dialog = useId();
  const addDialog = useId();
  const phone = usePhone();
  const [feedId, setFeedId] = useState("");
  const [post, setPost] = useState<string>();
  const [connected, setConnected] = useState(false);
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [name, setName] = useState("");
  const [link, setLink] = useState("");
  const [imported, flash] = useFlash<string>();
  const preferences = useQuery(preferencesQuery);
  const feeds = preferences.data?.preferences.redlibFeeds ?? [];
  const save = useSavePreferences(undefined, true);
  const selected = feeds.find(({ id }) => id === feedId);
  const path = redlibFeedPath(link.trim());
  const postUrl = post ? `https://www.reddit.com/comments/${post}` : "";
  const nameUsed = feeds.some((feed) => feed.name.toLowerCase() === name.trim().toLowerCase());
  const browse = (id: string) => {
    setFeedId(id);
    setPost(undefined);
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
    };
    window.addEventListener("message", identify);
    return () => window.removeEventListener("message", identify);
  }, [origin]);

  const saveFeeds = (next: RedlibFeed[], onSuccess: () => void) =>
    save.mutate({ redlibFeeds: next, previousRedlibFeeds: feeds }, { onSuccess });

  return (
    <>
      <Modal
        id={dialog}
        opened
        fullScreen
        title="Browse Redlib"
        onClose={closeWhenTop(dialog, onClose)}
        closeOnEscape={!upload.link.isPending}
        closeButtonProps={{ "aria-label": "Close", disabled: upload.link.isPending }}
        styles={{ body: { display: "flex", flexDirection: "column", overflow: "hidden" } }}
      >
        <Stack flex={1} mih={0}>
          <Group wrap="nowrap" gap="xs">
            <Select
              aria-label="Redlib Feed"
              data={[
                { value: "", label: "Front Page" },
                ...feeds.map(({ id, name }) => ({ value: id, label: name })),
              ]}
              allowDeselect={false}
              value={selected?.id ?? ""}
              onChange={(id) => id !== null && id !== feedId && browse(id)}
              flex={1}
              maw={360}
            />
            <Button
              variant="default"
              disabled={!preferences.data || feeds.length >= maxRedlibFeeds}
              onClick={() => {
                save.reset();
                setName("");
                setLink("");
                setEditing(true);
              }}
            >
              Add Feed…
            </Button>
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
          </Group>
          {preferences.isError && <Alert color="red">{preferences.error.message}</Alert>}
          <Box
            key={selected?.id ?? ""}
            component="iframe"
            ref={frame}
            title="Redlib"
            src={new URL(selected?.path ?? "/", origin).href}
            sandbox="allow-forms allow-same-origin allow-scripts"
            referrerPolicy="no-referrer"
            onLoad={() => {
              setConnected(false);
              setPost(undefined);
              frame.current?.contentWindow?.postMessage({ type: "studio:redlib:identify" }, origin);
            }}
            flex={1}
            mih={0}
            w="100%"
            bd={0}
          />
          {upload.link.error && upload.link.variables === postUrl && (
            <Alert color="red">{upload.link.error.message}</Alert>
          )}
          <DialogFooter>
            <Text c="dimmed" size="xs" mr="auto">
              {connected
                ? "Open a post to import its images."
                : "Redlib uses your private network connection."}
            </Text>
            <Button
              disabled={!post || upload.link.isPending || imported === post}
              onClick={() => {
                if (!post) return;
                upload.link.mutate(postUrl, {
                  onSuccess: (result) => {
                    if (result.imported) flash(post);
                  },
                });
              }}
            >
              {post && imported === post ? "Imported" : "Import"}
            </Button>
          </DialogFooter>
        </Stack>
      </Modal>
      <Modal
        id={addDialog}
        opened={editing}
        fullScreen={phone}
        title="New Redlib Feed"
        onClose={closeWhenTop(addDialog, () => !save.isPending && setEditing(false))}
        closeButtonProps={{ "aria-label": "Close", disabled: save.isPending }}
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!path || !name.trim() || nameUsed || save.isPending) return;
            const feed = { id: crypto.randomUUID(), name: name.trim(), path };
            saveFeeds([...feeds, feed], () => {
              browse(feed.id);
              setEditing(false);
            });
          }}
        >
          <Stack>
            <TextInput
              label="Name"
              value={name}
              maxLength={80}
              required
              error={nameUsed ? "A feed already uses this name." : undefined}
              onChange={(event) => setName(event.currentTarget.value)}
            />
            <TextInput
              label="Redlib Feed Link"
              description="Paste the browsing link from Redlib Multi."
              type="url"
              required
              value={link}
              error={
                link.trim() && !path
                  ? "Enter a Redlib subreddit or multi-subreddit link."
                  : undefined
              }
              onChange={(event) => setLink(event.currentTarget.value)}
            />
            {save.error && <Alert color="red">{save.error.message}</Alert>}
            <DialogFooter pending={save.isPending} onCancel={() => setEditing(false)}>
              <Button type="submit" disabled={!path || !name.trim() || nameUsed || save.isPending}>
                Create
              </Button>
            </DialogFooter>
          </Stack>
        </form>
      </Modal>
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
