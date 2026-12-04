import { useHost, useRegistry } from "@/core";
import { type IconName, type MenuAction, toast } from "@/kit";
import type { MediaItem } from "@/media/catalogue";

import type { Library } from "./types";

export type ActionId =
  | "animate"
  | "compare"
  | "delete"
  | "details"
  | "dislike"
  | "download"
  | "edit"
  | "iterate"
  | "like"
  | "share";

const icons: Record<ActionId, IconName> = {
  animate: "play",
  compare: "compare",
  delete: "trash",
  details: "info",
  dislike: "dislike",
  download: "download",
  edit: "edit",
  iterate: "imagine",
  like: "like",
  share: "share",
};

type Options = {
  /** Leaves the viewer, e.g. to move to another space. */
  close: () => void;
  comparing: boolean;
  library: Library;
  /** Viewer-owned modes. */
  onCompare: () => void;
  onDetails: () => void;
};

/** Every item action, Studio's own and any plugin's, in one place for each concept to arrange. */
export function useItemActions(item: MediaItem, options: Options) {
  const { itemActions } = useRegistry();
  const host = useHost();
  const { close, library } = options;
  const rating = library.rating(item);

  const runPlugin = async (id: string) => {
    const action = itemActions.find((candidate) => candidate.id === id);
    if (!action) return;
    const { default: run } = await action.run();
    run(item, {
      ...host,
      go: (space) => {
        close();
        host.go(space);
      },
    });
  };

  const builtIn: Record<ActionId, () => void> = {
    animate: () =>
      toast({ title: `Animating “${item.title}”. The video joins this set when it is ready.` }),
    compare: options.onCompare,
    delete: () => library.remove(item),
    details: options.onDetails,
    dislike: () => {
      library.rate(item, -1);
      if (rating !== -1) toast({ title: "Disliked. Dream will steer away from this." });
    },
    download: () => void runPlugin("download"),
    edit: () => {
      host.setPrompt(`Edit “${item.title}”: `);
      close();
      host.go("imagine");
    },
    iterate: () => void runPlugin("iterate"),
    like: () => library.rate(item, 1),
    share: () => {
      const url = `${location.origin}/m/${item.id}`;
      if (navigator.share) void navigator.share({ title: item.title, url }).catch(() => undefined);
      else
        void navigator.clipboard
          .writeText(url)
          .then(() => toast({ kind: "success", title: "Link copied" }));
    },
  };

  const labels: Record<ActionId, string> = {
    animate: item.kind === "video" ? "Extend Video" : "Animate",
    compare: options.comparing ? "Stop Comparing" : "Compare",
    delete: "Delete",
    details: "Details",
    dislike: rating === -1 ? "Remove Dislike" : "Dislike",
    download: "Download",
    edit: "Edit",
    iterate: "Iterate in Imagine",
    like: rating === 1 ? "Unlike" : "Like",
    share: "Share",
  };

  const extras = itemActions.filter((action) => !["download", "iterate"].includes(action.id));

  /** One built-in as a Menu or RadialMenu action. */
  const action = (id: ActionId): MenuAction => ({
    destructive: id === "delete",
    icon: icons[id],
    id,
    label: labels[id],
  });

  /** A Menu of the given built-ins (in order) plus plugin extras, with Delete last. */
  const menu = (ids: ActionId[]): MenuAction[] => [
    ...ids.filter((id) => id !== "delete").map(action),
    ...extras.map((extra) => ({ icon: extra.icon, id: extra.id, label: extra.title })),
    ...(ids.includes("delete") ? [{ ...action("delete"), section: true }] : []),
  ];

  const run = (id: string) => {
    if (id in builtIn) builtIn[id as ActionId]();
    else void runPlugin(id);
  };

  return { action, menu, rating, run };
}
