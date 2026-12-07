// Discover, Share, Favourite, Like and Dislike for one item.
import { Button, Group, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { api, keys, queries, useFavourite, useVerdict } from "studio-web";
import type { StoreMedia } from "studio-web/types";

import type { Action } from "../../ui/actions";
import { copyText } from "../../ui/clipboard";
import { icons } from "../../ui/icons";
import { failure } from "../../ui/notify";
import { useChatAbout } from "../chat/links";
import { issues } from "./IssueDialog";
import { itemAction } from "./itemActions";
import type { ItemContext } from "./MediaActionsContext";
import { detailText } from "./MediaDetailsRows";
import { useShareFile } from "./shareFile";
import { useShownId } from "./upscale";
import { useVersionPending, versionPendingReason } from "./versionPending";
import type { GalleryState } from "./viewerLink";

/** A dislike hides the item, so it leaves a brief Undo; the gallery's Disliked view keeps it. */
function showDisliked(undo: () => void) {
  const owner = document.activeElement?.closest<HTMLElement>('[role="dialog"]');
  const id = notifications.show({
    autoClose: 8000,
    position: "top-right",
    role: "status",
    withCloseButton: false,
    message: (
      <Group gap="xs" wrap="nowrap">
        <Text size="sm">Disliked</Text>
        <Button
          size="compact-sm"
          variant="subtle"
          onClick={() => {
            notifications.hide(id);
            undo();
            if (owner?.isConnected) owner.focus({ preventScroll: true });
          }}
        >
          Undo
        </Button>
      </Group>
    ),
  });
}

/**
 * Favourite, Like and Dislike ▾. Like and Dislike toggle; Dislike's menu also gives a reason, which
 * dislikes the item for that issue and has the assistant fix the prompt and run it. A dislike
 * offers Undo, which takes back the latest verdict.
 */
export function useRating(item: StoreMedia, context: ItemContext) {
  const verdict = useVerdict();
  const held = useVersionPending(item.id) && { disabled: true, description: versionPendingReason };
  const favourite = useFavourite();
  const issues = useDislikeIssues(item, context);
  const rate = (value: "like" | "dislike") => {
    const next = item.verdict === value ? "neutral" : value;
    // The viewer opened from the gallery remounts its actions once the dislike hides the item,
    // which would drop a callback given to `mutate`; the promise still settles.
    verdict.mutateAsync({ id: item.id, verdict: next }).then(
      () =>
        next === "dislike" && showDisliked(() => verdict.mutate({ id: item.id, verdict: null })),
      () => {},
    );
  };
  const disliked = item.verdict === "dislike";
  return {
    favourite: itemAction("favourite", {
      pressed: item.favourite,
      onClick: () => favourite.toggle(item),
    }),
    like: itemAction("like", {
      pressed: item.verdict === "like",
      onClick: () => rate("like"),
      ...held,
    }),
    dislike: itemAction("dislike", {
      pressed: disliked,
      loading: issues.busy,
      working: issues.working,
      menu: [
        [
          {
            id: "dislike-plain",
            label: "Dislike",
            checked: disliked,
            onClick: () => rate("dislike"),
          },
        ],
        ...issues.groups,
      ],
      ...held,
    }),
  };
}

/**
 * Dislike's reasons for the item: the preset issues, then Other Issue… for the person's own words.
 * Without an item (a deck between cards) they do nothing.
 */
export function useDislikeIssues(item: StoreMedia | undefined, context: ItemContext) {
  const { dialogs, queued, writer, writes, writing } = context;
  const verdict = useVerdict();
  const dislike = (issue: string) =>
    item &&
    writes.dislike.mutate(
      { issue, item },
      {
        onSuccess: () => {
          showDisliked(() => verdict.mutate({ id: item.id, verdict: null }));
          if (writing)
            writes.fix.mutate(
              { issue, model: writer!, prompt: item.prompt },
              {
                onSuccess: ({ text }) =>
                  text &&
                  writes.recreate.mutate(
                    { ids: [item.id], prompt: text, sameSeed: true },
                    { onSuccess: queued },
                  ),
              },
            );
        },
      },
    );
  const busy = writes.dislike.isPending || writes.fix.isPending;
  const working = writes.fix.isPending ? "Writing Fix…" : "Disliking…";
  const groups: Action[][] = [
    issues.map((issue) => ({
      id: `dislike:${issue}`,
      label: issue,
      disabled: busy,
      onClick: () => dislike(issue),
    })),
    [
      {
        id: "dislike-custom",
        label: "Other Issue…",
        icon: icons.custom,
        disabled: busy,
        onClick: () => dialogs.open({ kind: "dislike", send: dislike }),
      },
    ],
  ];
  return { busy, working, groups };
}

/** Discover: variations written from the item or its set, Taste's Similar, and Save Person. */
export function useDiscoverAction(item: StoreMedia, context: ItemContext): Action | null {
  const { access, dialogs, queued, writer, writes, writing } = context;
  const navigate = useNavigate();
  const taste = useQuery(queries.me()).data?.enabledPlugins?.includes("taste");
  const more = (scope: "image" | "set") =>
    writes.more.mutate({ count: 2, id: item.id, model: writer!, scope }, { onSuccess: queued });
  const image = item.kind === "image";
  const choices: Action[] = [
    ...(writing && image
      ? [
          {
            id: "more-like-image",
            label: "More Like This",
            icon: icons.moreLikeThis,
            onClick: () => more("image"),
          },
        ]
      : []),
    ...(writing && item.setId
      ? [
          {
            id: "more-like-set",
            label: "More Like This Run",
            icon: icons.moreLikeThis,
            onClick: () => more("set"),
          },
        ]
      : []),
    ...(taste && image
      ? [
          {
            id: "similar",
            label: "Similar",
            icon: icons.similar,
            onClick: () => {
              context.leave();
              navigate("/images", { state: { similar: String(item.id) } satisfies GalleryState });
            },
          },
        ]
      : []),
    ...(access.characters && image
      ? [
          itemAction("savePerson", {
            label: "Save Person…",
            onClick: () => dialogs.open({ kind: "person" }),
          }),
        ]
      : []),
  ].sort((a, b) => a.label.localeCompare(b.label));
  return choices.length ? itemAction("discover", { menu: [choices] }) : null;
}

/**
 * Share: copy the details or prompt, download the file (a video also as a GIF), or copy a public
 * link to it. The link and download are of the upscale while Show Upscale is on. A download keeps
 * the name the original came with, read as the menu opens. Phones that share files lead with
 * Share (shareFile.ts).
 */
export function useShareAction(item: StoreMedia, context: ItemContext): Action {
  const client = useQueryClient();
  const chatAbout = useChatAbout();
  const shown = useShownId(item);
  const original = useQuery({ ...queries.detail(item.id), enabled: false }).data?.fileName;
  const stem = original?.replace(/\.[^.]+$/, "") ?? `studio-${item.id}`;
  const extension = item.mime.split("/")[1]?.replace("jpeg", "jpg") ?? "bin";
  // An upscale is always a PNG (internal/queue/upscale.go).
  const name = shown === item.id ? (original ?? `${stem}.${extension}`) : `${stem}.png`;
  const file = api.url("GET /api/media/{id}/file", { params: { id: String(shown) } });
  const native = useShareFile(file, name, shown === item.id ? item.mime : "image/png");
  const link = async () => {
    const existing = await client.fetchQuery(queries.shares(shown));
    const share =
      existing?.find((each) => each.url) ??
      (await api.request("POST /api/media/{id}/shares", { params: { id: String(shown) } }));
    void client.invalidateQueries({ queryKey: keys.shares(shown) });
    return share.url!;
  };
  return itemAction("share", {
    onOpen: () => {
      void client.prefetchQuery(queries.detail(item.id));
      native.prepare?.();
    },
    menu: [
      [
        ...(native.action ? [native.action] : []),
        ...(chatAbout
          ? [
              {
                id: "chat-about",
                label: "Chat About This",
                icon: icons.chat,
                onClick: () => chatAbout(item),
              },
            ]
          : []),
        {
          id: "copy-details",
          label: "Copy Details",
          icon: icons.copyDetails,
          onClick: () => void copyText(detailText(item, context.profiles), "Details"),
        },
        {
          id: "copy-link",
          label: "Copy Link",
          icon: icons.link,
          onClick: () => void link().then((url) => copyText(url, "Link"), failure),
        },
        {
          id: "copy-prompt",
          label: "Copy Prompt",
          icon: icons.copyPrompt,
          disabled: !item.prompt,
          onClick: () => void copyText(item.prompt, "Prompt"),
        },
        {
          id: "download",
          label: "Download",
          icon: icons.download,
          link: {
            href: file,
            download: name,
          },
        },
        // Studio names the GIF after the video.
        ...(item.kind === "video"
          ? [
              {
                id: "download-gif",
                label: "Download GIF",
                icon: icons.download,
                link: {
                  href: api.url("GET /api/media/{id}/gif", { params: { id: String(item.id) } }),
                  download: true,
                },
              },
            ]
          : []),
      ],
    ],
  });
}
