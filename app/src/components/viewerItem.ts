// The viewer's item actions, in legacy's order: Share ▾ (link, Copy Prompt, Copy Details,
// Download), Like, Dislike, the ⋯ menu (Title & Notes, Report, frames, video edits) and Delete.
import { router } from "expo-router";

import { useMediaActions } from "@/actions";
import { copyText, saveMedia } from "@/data/device";
import { filePath, type MediaItem, titleOf } from "@/data/media";
import { useViewerWrites } from "@/data/viewer";
import { notify, prompt } from "@/ui/feedback";
import type { Action } from "@/ui/types";

import { detailText } from "./viewerDetails";

const EDITS: [string, string][] = [
  ["loop", "Loop"],
  ["reverse", "Reverse"],
  ["slow", "Slow Motion"],
  ["smooth", "Smooth"],
];

const extension = (item: MediaItem) => item.mime.split("/")[1]?.replace("jpeg", "jpg") ?? "bin";

const copy = (text: string, what: string) =>
  void copyText(text).then(
    () => notify(`${what} copied`),
    () => notify(`Could not copy the ${what.toLowerCase()}`, "warning"),
  );

export function useViewerItem(close: () => void) {
  const { deleteAction, rateAction, restoreAction, shareAction } = useMediaActions();
  const writes = useViewerWrites();
  /** A new item from this one (a kept frame or an edited video) opens in its place. */
  const open = (made: MediaItem) => router.setParams({ id: String(made.id) });

  const share = (item: MediaItem): Action => ({
    icon: "share",
    key: "share",
    menu: [
      { ...shareAction(item), title: "Share Link" },
      {
        icon: "copy",
        key: "copy-prompt",
        onPress: () => copy(item.prompt, "Prompt"),
        title: "Copy Prompt",
      },
      {
        key: "copy-details",
        onPress: () => copy(detailText(item), "Details"),
        title: "Copy Details",
      },
      {
        icon: "download",
        key: "download",
        onPress: () =>
          void saveMedia(filePath(item), `studio-${item.id}.${extension(item)}`).catch(
            (error: Error) => notify(error.message, "warning"),
          ),
        title: "Download",
      },
    ],
    onPress: () => undefined,
    title: "Share",
  });

  const describe = async (item: MediaItem) => {
    const title = await prompt({ confirm: "Next", title: "Title", value: titleOf(item) });
    if (title === null) return;
    const notes = await prompt({
      confirm: "Save",
      placeholder: "Notes",
      title: "Notes",
      value: item.notes,
    });
    if (notes !== null) writes.describe.mutate({ item, notes, title });
  };

  const report = async (item: MediaItem) => {
    const issue = await prompt({
      confirm: "Report",
      placeholder: "What is wrong with it",
      title: "Report Problem",
    });
    if (issue) writes.report.mutate({ issue, item }, { onSuccess: () => notify("Reported") });
  };

  const more = (item: MediaItem): Action => ({
    icon: "more",
    key: "more",
    menu: [
      {
        icon: "edit",
        key: "describe",
        onPress: () => void describe(item),
        title: "Title & Notes…",
      },
      { icon: "flag", key: "report", onPress: () => void report(item), title: "Report…" },
      ...(item.kind === "video"
        ? [
            {
              key: "first-frame",
              onPress: () => writes.keepFrame.mutate({ at: 0, item }, { onSuccess: open }),
              title: "Keep First Frame",
            },
            {
              key: "last-frame",
              onPress: () =>
                writes.keepFrame.mutate(
                  { at: Math.max(0, item.duration - 0.05), item },
                  { onSuccess: open },
                ),
              title: "Keep Last Frame",
            },
            {
              inline: true,
              key: "edits",
              menu: EDITS.map(([edit, title]) => ({
                key: edit,
                onPress: () => writes.videoEdit.mutate({ edit, item }, { onSuccess: open }),
                title,
              })),
              onPress: () => undefined,
              title: "New Video",
            },
          ]
        : []),
    ],
    onPress: () => undefined,
    title: "More",
  });

  /** The icon actions after the iterate menus. */
  const actions = (item: MediaItem): Action[] =>
    item.deletedAt
      ? [restoreAction(item), deleteAction(item, close)]
      : [
          share(item),
          rateAction(item, "like"),
          rateAction(item, "dislike"),
          more(item),
          deleteAction(item, close),
        ];

  return { actions };
}
