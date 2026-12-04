import { useHost, useRegistry } from "@/core";
import { type ActionId, type MenuAction, menuAction, toast } from "@/kit";
import type { MediaItem } from "@/media/catalogue";

import type { Library } from "./types";

type ViewerActionId = Extract<
  ActionId,
  | "animate"
  | "compare"
  | "delete"
  | "details"
  | "dislike"
  | "download"
  | "edit"
  | "iterate"
  | "like"
  | "share"
>;

/** The More menu every viewer shows, in order; plugin extras follow and Delete comes last. */
const MENU: ViewerActionId[] = [
  "details",
  "compare",
  "iterate",
  "animate",
  "edit",
  "share",
  "download",
  "dislike",
];

type Options = {
  /** Leaves the viewer, e.g. to move to another space. */
  close: () => void;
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

  const builtIn: Record<ViewerActionId, () => void> = {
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
      host.setPrompt(`Edit “${item.title}”: `, "imagine");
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

  const extras = itemActions.filter((action) => !(action.id in builtIn));

  const menu: MenuAction[] = [
    ...MENU.map((id) => menuAction(id)),
    ...extras.map((extra) => ({ icon: extra.icon, id: extra.id, label: extra.title })),
    menuAction("delete", { destructive: true, section: true }),
  ];

  const run = (id: string) => {
    if (id in builtIn) builtIn[id as ViewerActionId]();
    else void runPlugin(id);
  };

  return { menu, rating, run };
}
