// Item actions in one order with one label everywhere: tile context menus, the viewer and the
// selection bar all build their menus here, A–Z within each group. Unavailable actions show
// greyed rather than hidden.
import {
  Check,
  Clapperboard,
  Copy,
  Download,
  Film,
  Flag,
  ImagePlay,
  Maximize2,
  MessageSquare,
  Pencil,
  PenLine,
  RefreshCw,
  SquareCheck,
  Trash2,
} from "lucide";

import type { StoreMedia } from "../../../api/types.gen";
import { chatAbout, useAskChat } from "../../../app/openers/handover";
import { openReport } from "../../../app/openers/report";
import { usePostRows } from "../../../app/pages/slots";
import { SHORTCUTS } from "../../../lib/keys/shortcut-keys";
import { keyHint, RATING_KEYS } from "../../../lib/keys/shortcuts";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { noop } from "../../../queries/client/client";
import { useDelete, useRating } from "../../../queries/media/media";
import { Spinner } from "../../../ui/marks/empty";
import { DISLIKE, LIKE, icon } from "../../../ui/marks/icon";
import { newTab, type MenuItem } from "../../../ui/menus/menu";
import { copyMenu, menuSection } from "../../../ui/menus/menu-items";
import { useCharacterRow } from "../../composer/characters/character-row";
import { confirmDelete, openRename } from "../dialogs/dialogs";
import { useItemJobs, writingLabel, type Options } from "../runs/item-jobs";
import { galleryToAdd, useAddToProject } from "../send/add-to-project";
import { useIterateRow } from "../send/iterate-row";
import { copyActions, download, downloadGif, makingGif, shareItem } from "../send/share";
import { ABOUT } from "./about";
import { useItemMenus } from "./action-menus";
import { useCollectionItems } from "./selection-menus";

const CREATE = {
  animate: ["Animate", Clapperboard],
  edit: ["Edit", Pencil],
  recreate: ["Recreate", RefreshCw],
  upscale: ["Upscale", Maximize2],
} as const;
/**
 * A create menu's name and icon, wherever it is listed. With an item it names what Studio writes
 * for it meanwhile, which takes a while before its job shows. Animate continues a clip, so on
 * `video` alone it is Extend.
 */
export const createAction = (id: keyof typeof CREATE, item?: number, video = false) => {
  const writing = item === undefined ? undefined : writingLabel(id, item);
  const label = id === "animate" && video ? "Extend" : CREATE[id][0];
  // Extend and what is being written keep the action's own place in an A–Z list.
  return {
    label: writing ?? label,
    slot: CREATE[id][0],
    icon: writing ? <Spinner /> : icon(CREATE[id][1]),
  };
};

/**
 * The groups of an item's menu in their one order, on every screen: selecting and opening it, the
 * create menus, the screen's own ways to make from it (Iterate's Continue From Here), rating,
 * finding and organising, sharing, its record, then what is red: Revoke Links and Delete.
 */
const ITEM_GROUPS = [
  "open",
  "create",
  "make",
  "rate",
  "discover",
  "share",
  "record",
  "delete",
] as const;
/** An item action with a stable id; its group sets its place and where menus draw dividers. */
type ItemAction = MenuItem & { id: string; group: (typeof ITEM_GROUPS)[number] };
/** A screen's own rows for an item's menu, each put in its group's place. */
export type ScreenRows = {
  /** Selects the item, where the screen selects. */
  select?: () => void;
  /** Where the item opens, for Open in New Tab. */
  href?: string;
  open?: MenuItem[];
  make?: MenuItem[];
  record?: MenuItem[];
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

/**
 * The actions by group, each group in the order every menu section keeps, so a screen's rows join
 * the shared ones. Create menus and ratings keep the order given, as a discard's Like stays above
 * its Accept, and every menu puts its red rows in order itself.
 */
const ordered = (list: ItemAction[]) =>
  divide(
    ITEM_GROUPS.flatMap((g) => {
      const rows = list.filter((a) => a.group === g);
      return ["create", "rate", "delete"].includes(g) ? rows : menuSection(rows);
    }),
  );

// Audio has no picture to make from or ask about, only the waveform or cover standing in for one.
const PICTURE_ONLY = ["animate", "chat", "edit", "project", "upscale"];

export function useItemActions(options: Options = {}) {
  const askChat = useAskChat();
  const me = useMe();
  const jobs = useItemJobs(options);
  const { menus, prepare, want } = useItemMenus(options, jobs);
  const rating = useRating(),
    del = useDelete(),
    collections = useCollectionItems(),
    toProject = useAddToProject(),
    toCharacter = useCharacterRow(options.onCharacter),
    toIterate = useIterateRow(),
    toPost = usePostRows(),
    copy = copyActions();

  const star = (m: StoreMedia) => rating.star(m);
  const hide = (m: StoreMedia) => rating.hide(m);
  const remove = (m: StoreMedia) => confirmDelete(1, () => void del.mutate(m.id).catch(noop));

  const every = (m: StoreMedia): ItemAction[] => {
    const accept = options.accept?.(m);
    // A result Dream still holds joins nothing and has no link, but collecting it accepts its card.
    const waiting = !accept && !!m.hidden && m.action !== "upscale";
    const { copies, revoke } = copy(m, !accept && !waiting);
    const keep = waiting ? options.keep?.(m) : undefined;
    const character = m.kind === "image" && {
      ...toCharacter(() => m.id),
      id: "character",
      group: "discover" as const,
    };
    const gif = makingGif() === m.id;
    const recreateDefault = menus.recreate.defaultRun(m);
    return divide([
      {
        id: "animate",
        group: "create",
        ...createAction("animate", m.id, m.kind === "video"),
        ...(menus.animate.canCompose(m) && {
          split: true,
          onSelect: () => menus.animate.inComposer(m),
        }),
        get items() {
          return menus.animate(m);
        },
        onOpen: () => want("motion", m),
      },
      {
        id: "edit",
        group: "create",
        ...createAction("edit", m.id),
        ...(m.kind === "image" &&
          menus.edit.canCompose(m) && {
            split: true,
            onSelect: () => menus.edit.inComposer(m),
          }),
        get items() {
          return menus.edit(m);
        },
        onOpen: () => want("edit", m),
      },
      {
        id: "recreate",
        group: "create",
        ...createAction("recreate", m.id),
        ...(recreateDefault && { split: true, onSelect: recreateDefault }),
        get items() {
          return menus.recreate(m);
        },
        onOpen: () => want("recreate", m),
      },
      {
        id: "upscale",
        group: "create",
        ...createAction("upscale"),
        ...(menus.upscale.grows(m) && {
          split: true,
          onSelect: () => menus.upscale.runDefault(m),
        }),
        get items() {
          return menus.upscale(m);
        },
      },
      // Like then Dislike stay a pair, out of A–Z. Discards replace Dislike with Accept, and Like accepts too.
      {
        id: "like",
        group: "rate",
        label: m.verdict === "star" ? "Undo Like" : "Like",
        icon: icon(LIKE),
        hint: options.keys ? keyHint(RATING_KEYS.like) : undefined,
        disabled: rating.held(m),
        onSelect: () => (accept ? void Promise.resolve(accept()).then(() => star(m)) : star(m)),
      },
      ...(accept
        ? [
            {
              id: "accept",
              group: "rate" as const,
              label: "Accept",
              icon: icon(Check),
              hint: options.keys === "viewer" ? keyHint(SHORTCUTS.Viewer.accept.keys) : undefined,
              onSelect: () => void accept(),
            },
          ]
        : [
            {
              id: "dislike",
              group: "rate" as const,
              label: m.verdict === "hide" ? "Undo Dislike" : "Dislike",
              icon: icon(DISLIKE),
              hint: options.keys ? keyHint(RATING_KEYS.dislike) : undefined,
              disabled: rating.held(m),
              onSelect: () => hide(m),
            },
          ]),
      // Organising, chatting and sharing only apply once a discarded item has been accepted.
      ...(!accept
        ? [
            // Assigned rather than spread, which would build the rows before the menu opens.
            ...(waiting && !keep
              ? []
              : [
                  Object.assign(collections({ ids: [m.id] }, undefined, keep), {
                    id: "collection",
                    group: "discover" as const,
                    ...(keep && { description: ABOUT.acceptsToo }),
                  }),
                ]),
            ...(waiting ? [] : toProject(galleryToAdd([m]))).map((row) => ({
              ...row,
              id: "project",
              group: "discover" as const,
            })),
            ...(character ? [character] : []),
            ...(hasPlugin(me, "chat")
              ? [
                  {
                    id: "chat",
                    group: "discover" as const,
                    label: "Chat About This",
                    icon: icon(MessageSquare),
                    onSelect: () => askChat(chatAbout([m])),
                  },
                ]
              : []),
            // None on a session, whose own Continue From Here does it.
            ...(m.kind === "image" && !options.trail
              ? [{ ...toIterate(() => m.id), id: "iterate", group: "discover" as const }]
              : []),
            // Discover's rows are the item's menus' own; until those load, the row that stands in has no id.
            ...menus
              .discover(m)
              .map((d, i) => ({ id: `discover-${i}`, ...d, group: "discover" as const })),
          ]
        : []),
      { ...copyMenu(copies, icon(Copy)), id: "copy", group: "share" },
      {
        id: "download",
        group: "share",
        label: "Download",
        // Making a GIF takes seconds, so its row says so with a spinner meanwhile, as does this one.
        icon: gif ? <Spinner /> : icon(Download),
        ...(m.kind === "video"
          ? {
              items: [
                {
                  label: gif ? "Making GIF…" : "GIF",
                  slot: "GIF",
                  icon: gif ? <Spinner /> : icon(ImagePlay),
                  disabled: !!makingGif(),
                  onSelect: () => void downloadGif(m),
                },
                { label: "Video", icon: icon(Film), onSelect: () => void download(m) },
              ],
            }
          : { onSelect: () => void download(m) }),
      },
      ...(accept
        ? []
        : [
            ...toPost([m]).map((row) => ({ ...row, id: "post", group: "share" as const })),
            ...shareItem([m]).map((row) => ({ ...row, id: "share", group: "share" as const })),
          ]),
      {
        id: "report",
        group: "record",
        label: "Report…",
        icon: icon(Flag),
        onSelect: () => openReport(m),
      },
      ...(!accept
        ? [
            {
              id: "rename",
              group: "record" as const,
              label: "Title & Notes…",
              icon: icon(PenLine),
              onSelect: () => openRename(m),
            },
          ]
        : []),
      ...(!accept && !waiting && revoke ? [{ ...revoke, group: "delete" as const }] : []),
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
  // Audio keeps Recreate; an item no upscaler takes has no Upscale.
  const offered = (m: StoreMedia) =>
    every(m).flatMap((a): ItemAction[] =>
      (m.kind === "audio" && (PICTURE_ONLY.includes(a.id) || a.id.startsWith("discover-"))) ||
      (a.id === "upscale" && !menus.upscale.available(m))
        ? []
        : [a],
    );
  const all = (m: StoreMedia) => ordered(offered(m));

  /**
   * An item's menu on any screen: every action, with the screen's own rows in their groups' places,
   * so the gallery, Chat, Iterate and the rest list them in one order.
   */
  const context = (m: StoreMedia, screen: ScreenRows = {}): ItemAction[] => {
    const rows = (group: ItemAction["group"], items: MenuItem[] = []) =>
      items.map((item, i) => ({ ...item, id: `${group}-${i}`, group }));
    const extra = [
      ...rows("open", [
        ...(screen.select
          ? [{ label: "Select", icon: icon(SquareCheck), onSelect: screen.select }]
          : []),
        ...(screen.href ? newTab(screen.href) : []),
        ...(screen.open ?? []),
      ]),
      ...rows("make", screen.make),
      ...rows("record", screen.record),
    ];
    return ordered([...offered(m), ...extra]);
  };

  return {
    menus,
    all,
    context,
    star,
    hide,
    held: rating.held,
    remove,
    again: jobs.again,
    runsAsIs: jobs.runsAsIs,
    prepare,
    want,
    motion: jobs.motion,
    upscale: jobs.upscale,
    report: openReport,
  };
}
