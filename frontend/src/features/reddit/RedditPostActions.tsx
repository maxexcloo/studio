import { Alert, Text } from "@mantine/core";
import { useMutation } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api } from "studio-web";
import type { RedditPost } from "studio-web/reddit";
import type { StoreMedia } from "studio-web/types";

import { ActionBarGroups } from "../../ui/ActionBar";
import type { Action } from "../../ui/actions";
import { icons } from "../../ui/icons";
import { plural } from "../../ui/plural";
import { useImportedActions } from "../gallery/useImportedActions";
import { galleryPath } from "../gallery/viewerLink";

/** A post as Import needs it: a listing's, or the one Redlib's comments page shows. */
type Importable = Pick<RedditPost, "author" | "id" | "subreddit" | "title"> & {
  media: { kind: string; path: string }[] | null;
};

/** Saves one of a post's images or videos to the account's Uploads, in the post's run. */
const importMedia = ({ id, title, author, subreddit, media }: Importable, index: number) =>
  api.request("POST /api/plugins/reddit/posts/{id}/import", {
    params: { id },
    body: { index, kind: media![index]!.kind, path: media![index]!.path, title, author, subreddit },
  });

/** Saves every image and video of a post, as one run; a partial import says what failed. */
export async function importPost(post: Importable) {
  const media = post.media ?? [];
  const results = await Promise.allSettled(media.map((_, index) => importMedia(post, index)));
  const failed = results.flatMap((result, index) =>
    result.status === "rejected" ? [`${index + 1}: ${(result.reason as Error).message}`] : [],
  );
  if (failed.length === results.length) throw new Error(`Nothing was imported. ${failed[0]}`);
  if (failed.length)
    throw new Error(
      `${plural(results.length - failed.length, "item")} added to Uploads. Item ${failed[0]}`,
    );
}

/**
 * The shown post's Import, which saves its every image and video to Uploads as one run that Open
 * Run then shows, and `media`, which imports the one shown once for the viewer's other actions.
 */
export function useRedditImport(post: Importable, index: number) {
  const navigate = useNavigate();
  const [imported, setImported] = useState<string>();
  const shown = useRef(new Map<string, Promise<StoreMedia>>());
  const upload = useMutation({
    meta: { inlineError: true },
    mutationFn: importPost,
    onSuccess: (_, done) => setImported(done.id),
  });
  const media = post.media ?? [];
  const done = imported === post.id;
  const openRun = () =>
    navigate(galleryPath(media[0]?.kind === "video" ? "video" : "image"), {
      state: { set: `reddit:${post.id}` },
    });
  const action: Action =
    done && media.length > 1
      ? { id: "open-run", label: "Open Run", icon: icons.gallery, onClick: openRun }
      : {
          id: "import",
          label: done ? "Imported" : "Import",
          icon: icons.import,
          disabled: done || !media.length,
          loading: upload.isPending,
          onClick: () => upload.mutate(post),
        };
  const key = `${post.id}:${index}`;
  return {
    action,
    busy: upload.isPending,
    /** Import's progress while it runs, for the bar. */
    progress: upload.isPending ? "Importing…" : "",
    errors: upload.error && <Alert color="red">{upload.error.message}</Alert>,
    /** The shown image or video in Uploads, imported on first use. */
    media: () => {
      const known = shown.current.get(key);
      if (known) return known;
      const pending = importMedia(post, index);
      shown.current.set(key, pending);
      pending.catch(() => shown.current.delete(key));
      return pending;
    },
  };
}

/**
 * A post's action bar, in the viewer and on its comments page: Import (the whole post), then the
 * shown image or video's Animate ▾, Recreate with AI and Reference in Composer. While Import runs
 * it says so.
 */
export function useRedditPostBar(post: Importable, index: number) {
  const imports = useRedditImport(post, index);
  const kind = post.media?.[index]?.kind === "video" ? "video" : "image";
  const more = useImportedActions({ kind, media: imports.media });
  return {
    actions: (
      <>
        {imports.progress && (
          <Text c="dimmed" size="xs" role="status" ps="xs" flex="none">
            {imports.progress}
          </Text>
        )}
        <ActionBarGroups
          groups={[[imports.action], more.actions]}
          labelled={["import", "open-run", "animate", "recreate-ai"]}
          fit
        />
      </>
    ),
    busy: imports.busy || more.busy,
    errors: imports.errors,
    dialogs: more.dialogs,
  };
}
