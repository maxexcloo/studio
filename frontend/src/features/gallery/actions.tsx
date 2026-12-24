import { useNavigate } from "@solidjs/router";
import {
  Check,
  Clapperboard,
  Download,
  Flag,
  FolderPlus,
  IterationCw,
  Maximize2,
  MessageSquare,
  Pencil,
  PenLine,
  RefreshCw,
  Share,
  Trash2,
} from "lucide";

import type { StoreMedia } from "../../api/types.gen";
import { chatAbout } from "../../lib/handover";
// Item actions in one order with one label everywhere: tile context menus, the viewer and the
// selection bar all build their menus here, A–Z within each group. Unavailable actions show
// greyed rather than hidden.
import { keyHint, RATING_KEYS, SHORTCUTS } from "../../lib/shortcuts";
import { noop } from "../../queries/client";
import { useDelete, useRating } from "../../queries/media";
import { hasPlugin, useMe } from "../../queries/settings";
import { Spinner } from "../../ui/empty";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { galleryToAdd, useAddToProject } from "../browse/add-to-project";
import { newTrail } from "../iterate/trail";
import { openReport } from "../viewer/report";
import { ABOUT } from "./about";
import { useItemMenus } from "./action-menus";
import { confirmDelete, openRename } from "./dialogs";
import { useItemJobs, writingLabel, type Options } from "./item-jobs";
import { useCollectionItems } from "./selection-menus";
import { copyActions, download, downloadGif, makingGif, shareOne } from "./share";

const icon = (of: Parameters<typeof Icon>[0]["of"]) => <Icon of={of} />;

const CREATE = {
  animate: ["Animate", Clapperboard],
  edit: ["Edit", Pencil],
  recreate: ["Recreate", RefreshCw],
  upscale: ["Upscale", Maximize2],
} as const;
/**
 * A create menu's name and icon, wherever it is listed. With an item it names what Studio writes
 * for it meanwhile, which takes a while before its job shows.
 */
export const createAction = (id: keyof typeof CREATE, item?: number) => {
  const writing = item === undefined ? undefined : writingLabel(id, item);
  return { label: writing ?? CREATE[id][0], icon: writing ? <Spinner /> : icon(CREATE[id][1]) };
};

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
const PICTURE_ONLY = ["animate", "chat", "edit", "project", "upscale"];

export function useItemActions(options: Options = {}) {
  const navigate = useNavigate();
  const me = useMe();
  const jobs = useItemJobs(options);
  const { menus, prepare, want } = useItemMenus(options, jobs);
  const rating = useRating(),
    del = useDelete(),
    collections = useCollectionItems(),
    toProject = useAddToProject(),
    copy = copyActions();

  const star = (m: StoreMedia) => rating.star(m);
  const hide = (m: StoreMedia) => rating.hide(m);
  const remove = (m: StoreMedia) => confirmDelete(1, () => void del.mutate(m.id).catch(noop));

  const every = (m: StoreMedia): ItemAction[] => {
    const share = shareOne(m);
    const { copies, revoke } = copy(m);
    const accept = options.accept?.(m);
    return divide([
      {
        id: "animate",
        group: "create",
        ...createAction("animate", m.id),
        get items() {
          return menus.animate(m);
        },
        onOpen: () => want("motion", m),
      },
      {
        id: "edit",
        group: "create",
        ...createAction("edit", m.id),
        get items() {
          return menus.edit(m);
        },
        onOpen: () => want("edit", m),
      },
      {
        id: "recreate",
        group: "create",
        ...createAction("recreate", m.id),
        get items() {
          return menus.recreate(m);
        },
        onOpen: () => want("recreate", m),
      },
      {
        id: "upscale",
        group: "create",
        ...createAction("upscale"),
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
      ...toProject(galleryToAdd([m])).map((row) => ({
        ...row,
        id: "project",
        group: "discover" as const,
      })),
      ...(hasPlugin(me, "chat")
        ? [
            {
              id: "chat",
              group: "discover" as const,
              label: "Chat About This",
              icon: icon(MessageSquare),
              onSelect: () => {
                chatAbout([m]);
                navigate("/chat");
              },
            },
          ]
        : []),
      // A picture starts a new trail, so the next typed change builds on it; on a trail, its own
      // Continue From Here does that.
      ...(m.kind === "image" && !options.trail
        ? [
            {
              id: "iterate",
              group: "discover" as const,
              label: "Continue in Iterate",
              description: ABOUT.iterate,
              icon: icon(IterationCw),
              onSelect: () => {
                newTrail(m.id);
                navigate("/iterate");
              },
            },
          ]
        : []),
      // Discover's rows are the item's menus' own; until those load, the row that stands in has no id.
      ...menus
        .discover(m)
        .map((d, i) => ({ id: `discover-${i}`, ...d, group: "discover" as const })),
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
      // Revoke Links undoes Copy Link, so it stays beside it.
      ...(revoke ? [{ ...revoke, group: "share" as const }] : []),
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
        hint: options.keys === "viewer" ? keyHint(SHORTCUTS.Viewer.remove.keys) : undefined,
        onSelect: () => remove(m),
      },
    ]);
  };

  /** Every action for one item, as the context menu and the viewer's bar and More menu show them. */
  // Audio keeps Recreate; a clip already at the largest size every upscaler makes has no Upscale.
  const all = (m: StoreMedia) =>
    divide(
      every(m).flatMap((a): ItemAction[] =>
        (m.kind === "audio" && (PICTURE_ONLY.includes(a.id) || a.id.startsWith("discover-"))) ||
        (a.id === "upscale" && !menus.upscale.available(m))
          ? []
          : [a],
      ),
    );

  /** The context menu's rows: every action. */
  const context = (m: StoreMedia): MenuItem[] => all(m);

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
