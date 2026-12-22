import { useNavigate } from "@solidjs/router";
import {
  Check,
  Clapperboard,
  Compass,
  Download,
  Flag,
  FolderPlus,
  Maximize2,
  MessageSquare,
  Pencil,
  PenLine,
  RefreshCw,
  Share,
  Trash2,
} from "lucide";
// Item actions in one order with one label everywhere: tile context menus, the viewer and the
// selection bar all build their menus here, A–Z within each group. Unavailable actions show
// greyed rather than hidden.

import type { StoreMedia } from "../../api/types.gen";
import { keyHint, RATING_KEYS, SHORTCUTS } from "../../lib/shortcuts";
import { useDelete, useRating } from "../../queries/media";
import { hasPlugin, useMe } from "../../queries/settings";
import { Spinner } from "../../ui/empty";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { chatAbout } from "../chat/links";
import { openReport } from "../viewer/report";
import { useItemMenus } from "./action-menus";
import { confirmDelete, openRename } from "./dialogs";
import { noop, useItemJobs, writingLabel, type Options } from "./item-jobs";
import { useCollectionItems } from "./selection-menus";
import { copyActions, download, downloadGif, makingGif, shareOne } from "./share";

export { noop };

const icon = (of: Parameters<typeof Icon>[0]["of"]) => <Icon of={of} />;

/** An item action with a stable id; its group sets where menus draw dividers. */
type ItemAction = MenuItem & {
  id: string;
  group: "create" | "rate" | "discover" | "share" | "record" | "delete";
};
/** The actions with a divider where their group changes. */
// Copies keep each action's `items` getter, so a menu's rows are built only when it opens.
export const divide = (list: ItemAction[]): ItemAction[] =>
  list.map((a, i) =>
    Object.defineProperties({} as ItemAction, {
      ...Object.getOwnPropertyDescriptors(a),
      divider: { value: i > 0 && a.group !== list[i - 1]!.group, enumerable: true },
    }),
  );

// Audio has no picture to make from or ask about, only the waveform or cover standing in for one.
const PICTURE_ONLY = ["animate", "chat", "discover", "edit", "upscale"];

export function useItemActions(options: Options = {}) {
  const navigate = useNavigate();
  const me = useMe();
  const jobs = useItemJobs(options);
  const { menus, prepare, want } = useItemMenus(options, jobs);
  const rating = useRating(),
    del = useDelete(),
    collections = useCollectionItems(),
    copy = copyActions();

  const star = (m: StoreMedia) => rating.star(m);
  const hide = (m: StoreMedia) => rating.hide(m);
  const remove = (m: StoreMedia) => confirmDelete(1, () => void del.mutate(m.id).catch(noop));

  const every = (m: StoreMedia): ItemAction[] => {
    const share = shareOne(m);
    // Revoke Links is destructive, so it leaves the copies for Delete's group.
    const { copies, revoke } = copy(m);
    const accept = options.accept?.(m);
    return divide([
      {
        id: "animate",
        group: "create",
        // Writing the motion takes a while before its job shows, so Animate names it meanwhile.
        label: writingLabel("animate", m.id) ?? "Animate",
        icon: writingLabel("animate", m.id) ? <Spinner /> : icon(Clapperboard),
        get items() {
          return menus.animate(m);
        },
        onOpen: () => want("motion", m),
      },
      {
        id: "edit",
        group: "create",
        label: writingLabel("edit", m.id) ?? "Edit",
        icon: writingLabel("edit", m.id) ? <Spinner /> : icon(Pencil),
        get items() {
          return menus.edit(m);
        },
        onOpen: () => want("edit", m),
      },
      {
        id: "recreate",
        group: "create",
        label: writingLabel("recreate", m.id) ?? "Recreate",
        icon: writingLabel("recreate", m.id) ? <Spinner /> : icon(RefreshCw),
        get items() {
          return menus.recreate(m);
        },
        onOpen: () => want("recreate", m),
      },
      {
        id: "upscale",
        group: "create",
        label: "Upscale",
        icon: icon(Maximize2),
        get items() {
          return menus.upscale(m);
        },
      },
      // Like then Dislike stay a pair, out of A–Z.
      {
        id: "like",
        group: "rate",
        label: m.verdict === "star" ? "Undo Like" : "Like",
        icon: icon(LIKE),
        hint: options.keys ? keyHint(RATING_KEYS.like) : undefined,
        disabled: rating.held(m),
        onSelect: () => star(m),
      },
      {
        id: "dislike",
        group: "rate",
        label: m.verdict === "hide" ? "Undo Dislike" : "Dislike",
        icon: icon(DISLIKE),
        hint: options.keys ? keyHint(RATING_KEYS.dislike) : undefined,
        disabled: rating.held(m),
        onSelect: () => hide(m),
      },
      ...(accept
        ? [
            {
              id: "accept",
              group: "rate" as const,
              label: "Accept",
              icon: icon(Check),
              hint: options.keys === "viewer" ? keyHint(SHORTCUTS.Viewer.accept.keys) : undefined,
              onSelect: accept,
            },
          ]
        : []),
      {
        id: "collection",
        group: "discover",
        label: "Add to Collection",
        icon: icon(FolderPlus),
        get items() {
          return collections({ ids: [m.id] });
        },
      },
      ...(hasPlugin(me, "chat")
        ? [
            {
              id: "chat",
              group: "discover" as const,
              label: "Chat About This",
              icon: icon(MessageSquare),
              onSelect: () => {
                chatAbout(m);
                navigate("/chat");
              },
            },
          ]
        : []),
      {
        id: "discover",
        group: "discover",
        label: "Discover",
        icon: icon(Compass),
        get items() {
          return menus.discover(m);
        },
      },
      ...copies.map((c) => ({ ...c, group: "share" as const })),
      {
        id: "download",
        group: "share",
        // Making a GIF takes seconds, so Download names it with a spinner meanwhile.
        label: makingGif() === m.id ? "Making GIF…" : "Download",
        icon: makingGif() === m.id ? <Spinner /> : icon(Download),
        ...(m.kind === "video"
          ? {
              items: [
                { label: "GIF", disabled: !!makingGif(), onSelect: () => void downloadGif(m) },
                { label: "Video", onSelect: () => void download(m) },
              ],
            }
          : { onSelect: () => void download(m) }),
      },
      ...(share
        ? [
            {
              id: "share",
              group: "share" as const,
              label: "Share…",
              icon: icon(Share),
              onSelect: share,
            },
          ]
        : []),
      {
        id: "report",
        group: "record",
        label: "Report…",
        icon: icon(Flag),
        onSelect: () => openReport(m),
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
        hint: options.keys === "viewer" ? keyHint("Delete") : undefined,
        onSelect: () => remove(m),
      },
      ...(revoke ? [{ ...revoke, group: "delete" as const }] : []),
    ]);
  };

  /** Every action for one item, as the context menu and the viewer's bar and More menu show them. */
  // Audio keeps Recreate; a clip already at the largest size every upscaler makes has no Upscale.
  const all = (m: StoreMedia) =>
    m.kind === "audio"
      ? divide(every(m).filter((a) => !PICTURE_ONLY.includes(a.id)))
      : menus.upscale.available(m)
        ? every(m)
        : divide(every(m).filter((a) => a.id !== "upscale"));

  /** The context menu's rows: every action, with Discover's options in its place. */
  const context = (m: StoreMedia): MenuItem[] =>
    all(m).flatMap((a): MenuItem[] => (a.id === "discover" ? menus.discover(m, false) : [a]));

  return {
    menus,
    all,
    context,
    star,
    hide,
    held: rating.held,
    remove,
    again: jobs.again,
    rerun: jobs.rerun,
    prepare,
    want,
    motion: jobs.motion,
    upscale: jobs.upscale,
    report: openReport,
  };
}
