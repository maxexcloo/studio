import { useNavigate } from "@solidjs/router";
import {
  Clapperboard,
  Compass,
  Eye,
  EyeOff,
  Flag,
  Maximize2,
  MessageSquare,
  PenLine,
  RefreshCw,
  Share,
  Star,
  Trash2,
  WandSparkles,
} from "lucide";
// Item actions in one order with one label everywhere: tile context menus, the viewer and the
// selection bar all build their menus here. Unavailable actions show greyed rather than hidden.
import { toast } from "solid-sonner";
import type { StoreMedia } from "studio-web/types";

import { usePurge, useRating, useRestore, useTrash } from "../../queries/media";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { chatAbout } from "../chat/links";
import { openReport } from "../viewer/report";
import { useItemMenus } from "./action-menus";
import { confirmDelete, openRename } from "./dialogs";
import { noop, useItemJobs, type Options } from "./item-jobs";

export { noop };

const icon = (of: Parameters<typeof Icon>[0]["of"]) => <Icon of={of} />;

export function useItemActions(options: Options = {}) {
  const navigate = useNavigate();
  const jobs = useItemJobs(options);
  const { menus, change, download } = useItemMenus(options, jobs);
  const rating = useRating(),
    trash = useTrash(),
    restore = useRestore(),
    purge = usePurge();

  const star = (m: StoreMedia) => rating.star(m);
  const hide = (m: StoreMedia) => {
    const on = m.verdict !== "hide";
    rating.hide(m, on);
    if (on)
      toast("Hidden", {
        action: { label: "Undo", onClick: () => rating.hide({ ...m, verdict: "hide" }, false) },
      });
  };
  const remove = (m: StoreMedia) =>
    m.deletedAt
      ? confirmDelete(1, () => purge.mutate(m.id), true)
      : confirmDelete(1, () =>
          trash.mutate(m.id).then(
            () =>
              toast("Moved to Trash", {
                action: { label: "Undo", onClick: () => restore.mutate(m.id) },
              }),
            noop,
          ),
        );

  /** Every action for one item, as the context menu and the viewer's More menu show them. */
  const all = (m: StoreMedia): MenuItem[] => [
    {
      label: "Animate",
      icon: icon(Clapperboard),
      disabled: m.kind !== "image",
      items: menus.animate(m),
    },
    { label: "Edit", icon: icon(WandSparkles), items: menus.edit(m) },
    { label: "Recreate", icon: icon(RefreshCw), items: menus.recreate(m) },
    { label: "Upscale", icon: icon(Maximize2), items: menus.upscale(m) },
    { label: "Discover", icon: icon(Compass), items: menus.discover(m) },
    { label: "Share", icon: icon(Share), items: menus.share(m) },
    {
      divider: true,
      label: m.verdict === "star" ? "Unstar" : "Star",
      icon: icon(Star),
      hint: "F",
      onSelect: () => star(m),
    },
    {
      label: m.verdict === "hide" ? "Unhide" : "Hide",
      icon: icon(m.verdict === "hide" ? Eye : EyeOff),
      hint: "D",
      onSelect: () => hide(m),
    },
    { label: "Report…", icon: icon(Flag), onSelect: () => openReport(m) },
    { divider: true, label: "Title & Notes…", icon: icon(PenLine), onSelect: () => openRename(m) },
    {
      label: "Chat About This",
      icon: icon(MessageSquare),
      onSelect: () => {
        chatAbout(m);
        navigate("/chat");
      },
    },
    m.deletedAt
      ? {
          divider: true,
          label: "Restore",
          icon: icon(RefreshCw),
          onSelect: () => restore.mutate(m.id),
        }
      : {
          divider: true,
          label: "Delete",
          icon: icon(Trash2),
          danger: true,
          onSelect: () => remove(m),
        },
    ...(m.deletedAt
      ? [
          {
            label: "Delete Permanently",
            icon: icon(Trash2),
            danger: true,
            onSelect: () => remove(m),
          },
        ]
      : []),
  ];

  return {
    menus,
    all,
    star,
    hide,
    remove,
    again: jobs.again,
    change,
    motion: jobs.motion,
    upscale: jobs.upscale,
    download,
    report: openReport,
  };
}
