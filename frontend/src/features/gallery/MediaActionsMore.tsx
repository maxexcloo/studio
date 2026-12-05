// Discover, Report, Share, Like and Dislike for one item.
import { Button, Group, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { api, keys, origin, queries, useFavourite, useVerdict } from "studio-web";
import type { StoreMedia } from "studio-web/types";

import type { Action } from "../../ui/ActionBar";
import { copyText } from "../../ui/clipboard";
import { icons } from "../../ui/icons";
import { failure } from "../../ui/notify";
import { useChatAbout } from "../chat/links";
import { itemAction } from "./itemActions";
import type { ItemContext } from "./MediaActionsContext";
import { detailText } from "./MediaDetailsRows";
import { useShownId } from "./upscale";
import type { GalleryState } from "./viewerLink";

/** Report's preset issues: its menu's choices. */
const issues = ["Anatomy", "Artefacts", "Face", "Hands", "Text", "Wrong Subject"];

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

/** Like and Dislike toggle; a dislike offers Undo, which takes back the latest verdict. */
export function useRating(item: StoreMedia) {
  const verdict = useVerdict();
  const favourite = useFavourite();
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
  return {
    favourite: itemAction("favourite", {
      pressed: item.favourite,
      onClick: () => favourite.toggle(item),
    }),
    like: itemAction("like", { pressed: item.verdict === "like", onClick: () => rate("like") }),
    dislike: itemAction("dislike", {
      pressed: item.verdict === "dislike",
      onClick: () => rate("dislike"),
    }),
  };
}

/** Report: dislikes the item for an issue, then has the assistant fix the prompt and run it. */
export function useReportAction(item: StoreMedia, context: ItemContext): Action {
  const { dialogs, queued, writer, writes, writing } = context;
  const verdict = useVerdict();
  const report = (issue: string) =>
    writes.report.mutate(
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
  const busy = writes.report.isPending || writes.fix.isPending;
  return itemAction("report", {
    loading: busy,
    menu: [
      issues.map((issue) => ({
        id: `report:${issue}`,
        label: issue,
        disabled: busy,
        onClick: () => report(issue),
      })),
      [
        {
          id: "report-custom",
          label: "Other Issue…",
          icon: icons.custom,
          disabled: busy,
          onClick: () =>
            dialogs.open({
              kind: "text",
              request: {
                title: "Report",
                action: "Report",
                label: "Issue",
                placeholder: "What is wrong with it",
                send: report,
              },
            }),
        },
      ],
    ],
  });
}

/** Discover: variations written from the item or its set, Taste's Similar, and Save Person. */
export function useDiscoverAction(item: StoreMedia, context: ItemContext): Action | null {
  const { access, dialogs, queued, writer, writes, writing } = context;
  const navigate = useNavigate();
  const taste = useQuery(queries.me()).data?.enabledPlugins?.includes("taste");
  const more = (scope: "image" | "set") =>
    writes.more.mutate({ count: 2, id: item.id, model: writer!, scope }, { onSuccess: queued });
  const savePerson = (name: string) => {
    const id = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${Date.now().toString(36)}`;
    void api
      .request("PUT /api/plugins/library/items/{kind}/{id...}", {
        body: {
          data: { referenceIds: [item.id] },
          description: "",
          id,
          kind: "people",
          name,
          uncensored: false,
          version: 0,
        },
        params: { id, kind: "people" },
      })
      .catch(failure);
  };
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
            label: "More Like This Set",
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
            onClick: () =>
              dialogs.open({
                kind: "text",
                request: {
                  title: "Save Person",
                  action: "Save",
                  label: "Name",
                  placeholder: "Name",
                  send: savePerson,
                },
              }),
          }),
        ]
      : []),
  ].sort((a, b) => a.label.localeCompare(b.label));
  return choices.length ? itemAction("discover", { menu: [choices] }) : null;
}

/**
 * Share: copy the details or prompt, download the file, or copy a public link to it. The link and
 * download are of the upscale while Show Upscale is on.
 */
export function useShareAction(item: StoreMedia, context: ItemContext): Action {
  const client = useQueryClient();
  const chatAbout = useChatAbout();
  const shown = useShownId(item);
  // An upscale is always a PNG (internal/queue/upscale.go).
  const extension =
    shown === item.id ? (item.mime.split("/")[1]?.replace("jpeg", "jpg") ?? "bin") : "png";
  const link = async () => {
    const existing = await client.fetchQuery(queries.shares(shown));
    const share =
      existing?.find((each) => each.url) ??
      (await api.request("POST /api/media/{id}/shares", { params: { id: String(shown) } }));
    void client.invalidateQueries({ queryKey: keys.shares(shown) });
    return share.url!.startsWith("/") ? origin + share.url : share.url!;
  };
  return itemAction("share", {
    menu: [
      [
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
            href: api.url("GET /api/media/{id}/file", { params: { id: String(shown) } }),
            download: `studio-${item.id}.${extension}`,
          },
        },
      ],
    ],
  });
}
