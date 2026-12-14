import { useNavigate } from "@solidjs/router";
import {
  Clapperboard,
  Compass,
  Download,
  Flag,
  Maximize2,
  MessageSquare,
  PenLine,
  RefreshCw,
  Share,
  Trash2,
  WandSparkles,
} from "lucide";
// Item actions in one order with one label everywhere: tile context menus, the viewer and the
// selection bar all build their menus here, A–Z within each group. Unavailable actions show
// greyed rather than hidden.

import type { StoreMedia } from "../../api/types.gen";
import { RATING_KEYS } from "../../lib/shortcuts";
import { useDelete, useRating } from "../../queries/media";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { chatAbout } from "../chat/links";
import { openReport } from "../viewer/report";
import { useItemMenus } from "./action-menus";
import { confirmDelete, openRename } from "./dialogs";
import { noop, useItemJobs, type Options } from "./item-jobs";

export { noop };

const icon = (of: Parameters<typeof Icon>[0]["of"]) => <Icon of={of} />;

/** An item action with a stable id; its group sets where menus draw dividers. */
export type ItemAction = MenuItem & {
  id: string;
  group: "create" | "rate" | "share" | "record" | "delete";
};
const divide = (list: ItemAction[]) =>
  list.map((a, i) => ({
    ...a,
    divider: i > 0 && a.group !== list[i - 1]!.group,
  }));
/** The actions with these ids, in the shared order. */
export const pickActions = (list: ItemAction[], ids: string[]) =>
  divide(list.filter((a) => ids.includes(a.id)));

export function useItemActions(options: Options = {}) {
  const navigate = useNavigate();
  const jobs = useItemJobs(options);
  const { menus, want, download } = useItemMenus(options, jobs);
  const rating = useRating(),
    del = useDelete();

  const star = (m: StoreMedia) => rating.star(m);
  const hide = (m: StoreMedia) => rating.hide(m);
  const remove = (m: StoreMedia) => confirmDelete(1, () => void del.mutate(m.id).catch(noop));

  /** Every action for one item, as the context menu and the viewer's bar and More menu show them. */
  const all = (m: StoreMedia): ItemAction[] =>
    divide([
      {
        id: "animate",
        group: "create",
        label: "Animate",
        icon: icon(Clapperboard),
        items: menus.animate(m),
        onOpen: () => want("motion", m),
      },
      {
        id: "edit",
        group: "create",
        label: "Edit",
        icon: icon(WandSparkles),
        items: menus.edit(m),
        onOpen: () => want("edit", m),
      },
      {
        id: "recreate",
        group: "create",
        label: "Recreate",
        icon: icon(RefreshCw),
        items: menus.recreate(m),
        onOpen: () => want("recreate", m),
      },
      {
        id: "upscale",
        group: "create",
        label: "Upscale",
        icon: icon(Maximize2),
        items: menus.upscale(m),
      },
      // Like then Dislike stay a pair, out of A–Z.
      {
        id: "like",
        group: "rate",
        label: m.verdict === "star" ? "Unlike" : "Like",
        icon: icon(LIKE),
        hint: RATING_KEYS.like.toUpperCase(),
        onSelect: () => star(m),
      },
      {
        id: "dislike",
        group: "rate",
        label: m.verdict === "hide" ? "Undo Dislike" : "Dislike",
        icon: icon(DISLIKE),
        hint: RATING_KEYS.dislike.toUpperCase(),
        onSelect: () => hide(m),
      },
      {
        id: "report",
        group: "rate",
        label: "Report…",
        icon: icon(Flag),
        onSelect: () => openReport(m),
      },
      {
        id: "download",
        group: "share",
        label: "Download",
        icon: icon(Download),
        onSelect: () => download(m),
      },
      // Discover's one row, as a plain action, disabled until the rows load.
      ((more = menus.discover(m)[0]) => ({
        id: "discover",
        group: "share" as const,
        label: "More Like This",
        icon: icon(Compass),
        disabled: !more?.onSelect || more.disabled,
        onSelect: () => more?.onSelect?.(),
      }))(),
      {
        id: "share",
        group: "share",
        label: "Share",
        icon: icon(Share),
        items: menus.share(m),
      },
      {
        id: "chat",
        group: "record",
        label: "Chat About This",
        icon: icon(MessageSquare),
        onSelect: () => {
          chatAbout(m);
          navigate("/chat");
        },
      },
      {
        id: "rename",
        group: "record",
        label: "Title & Notes…",
        icon: icon(PenLine),
        onSelect: () => openRename(m),
      },
      {
        id: "delete",
        group: "delete",
        label: "Delete",
        icon: icon(Trash2),
        danger: true,
        onSelect: () => remove(m),
      },
    ]);

  return {
    menus,
    all,
    star,
    hide,
    remove,
    again: jobs.again,
    want,
    motion: jobs.motion,
    upscale: jobs.upscale,
    download,
    report: openReport,
  };
}
