import { Alert, Text } from "@mantine/core";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { api } from "studio-web";

import { ActionBarGroups } from "../../ui/ActionBar";
import type { Action } from "../../ui/actions";
import { icons } from "../../ui/icons";
import { plural } from "../../ui/plural";
import { usePhone } from "../../ui/usePhone";
import { galleryPath } from "../gallery/viewerLink";
import { useStageDraft } from "../generation/openComposer";
import { useWriteRecreation } from "../generation/writeRecreation";
import type { RedlibPost } from "./useRedlibFrame";

/** Saves one of the post's images or videos to the account's Uploads, as the frame shows it. */
const importMedia = ({ id, title, author, subreddit, media }: RedlibPost, index: number) =>
  api.request("POST /api/plugins/reddit/posts/{id}/import", {
    params: { id },
    body: { index, ...media[index]!, title, author, subreddit },
  });

/**
 * The shown post's actions: Import saves every image and video to Uploads as one run, which Open
 * Run then shows; Recreate with AI imports a single-image post's image and writes a prompt for it
 * in the composer.
 */
export function useRedditPostActions(post?: RedlibPost) {
  const navigate = useNavigate();
  const phone = usePhone();
  const ai = useWriteRecreation(useStageDraft());
  const [imported, setImported] = useState<string>();
  const upload = useMutation({
    meta: { inlineError: true },
    mutationFn: async (shown: RedlibPost) => {
      const results = await Promise.allSettled(
        shown.media.map((_, index) => importMedia(shown, index)),
      );
      const failed = results.flatMap((result, index) =>
        result.status === "rejected" ? [`${index + 1}: ${(result.reason as Error).message}`] : [],
      );
      if (failed.length === results.length) throw new Error(`Nothing was imported. ${failed[0]}`);
      if (failed.length)
        throw new Error(
          `${plural(results.length - failed.length, "item")} added to Uploads. Item ${failed[0]}`,
        );
    },
    onSuccess: (_, shown) => setImported(shown.id),
  });
  if (!post) return { busy: false };
  const { media } = post;
  const images = media.filter(({ kind }) => kind === "image").length;
  const videos = media.length - images;
  const counts = [images && plural(images, "Image"), videos && plural(videos, "Video")]
    .filter(Boolean)
    .join(" · ");
  const done = imported === post.id;
  const progress = upload.isPending ? "Importing…" : ai.write.isPending ? "Writing Prompt…" : "";
  const openRun = () =>
    navigate(galleryPath(media[0]!.kind === "video" ? "video" : "image"), {
      state: { set: `reddit:${post.id}` },
    });
  const groups: Action[][] = [
    [
      done && media.length > 1
        ? { id: "open-run", label: "Open Run", icon: icons.gallery, onClick: openRun }
        : {
            id: "import",
            label: done ? "Imported" : "Import",
            icon: icons.import,
            disabled: done || !media.length,
            loading: upload.isPending,
            onClick: () => upload.mutate(post),
          },
      ...(media.length === 1 && images === 1
        ? [
            {
              id: "recreate-ai",
              label: "Recreate with AI",
              icon: icons.assistant,
              emphasis: "filled" as const,
              disabled: !ai.profile,
              loading: ai.write.isPending,
              onClick: () =>
                ai.write.mutate({
                  image: false,
                  media: async () => (await importMedia(post, 0)).id,
                  model: ai.profile!.id,
                }),
            },
          ]
        : []),
    ],
  ];
  // The count, or the work in progress, which phones show only while it runs.
  const label = progress || (phone ? "" : counts || "No Importable Media");
  const actions = (
    <>
      {label && (
        <Text c="dimmed" size="xs" role="status" ps="xs" flex="none">
          {label}
        </Text>
      )}
      <ActionBarGroups groups={groups} labelled={["import", "open-run", "recreate-ai"]} fit />
    </>
  );
  const errors = upload.error && <Alert color="red">{upload.error.message}</Alert>;
  return { actions, busy: upload.isPending, errors };
}
