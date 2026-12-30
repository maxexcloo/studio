import {
  BookmarkMinus,
  BookmarkPlus,
  Box,
  Eye,
  EyeOff,
  FolderPlus,
  ListPlus,
  Plus,
  Rss,
  SquareCheck,
  User,
  UserCheck,
  UserPlus,
  WandSparkles,
} from "lucide";

import type { Source } from "../../data/plugin-cache/hides";
import { DISLIKE, Icon, LIKE } from "../../ui/marks/icon";
import { type MenuItem, newTab } from "../../ui/menus/menu";
import { byLabel, group, menuSection } from "../../ui/menus/menu-items";
import type { ExternalAction } from "./external-viewer";
import { hide, unhide, type HideRef } from "./hides";

/** Something Dislike hides: the item itself, or who made it, its model or its place. */
export type Hideable = HideRef & {
  role: "item" | "creator" | "model" | "place";
  /** How Hidden names it: a title, a creator, a model or r/name. */
  name: string;
  thumbnail?: string;
  prompt?: string;
  hidden: boolean;
};

/**
 * What a browsed item offers, for its viewer's bar and its tile's menu alike, which build their rows
 * here so every kind reads the same.
 */
export type Offer = {
  source: Source;
  /** Making from it, which leads the bar's first part and a tile's menu after Select. */
  first: ExternalAction[];
  /** Importing it, or showing the copy imported: in the bar's first part, and under Add to Dream Project in a tile's menu. */
  imports?: ExternalAction[];
  /** Listings it opens, such as a model's More Images: a part of their own after the first. */
  more?: ExternalAction[];
  /** Whether it is liked, which Like shows. */
  liked: boolean;
  /** Likes it, or takes its like back. */
  like: () => void;
  /** Add to Collection's rows (`collectionRows`). */
  collections: MenuItem[];
  /** Keeping a model among the places. */
  save?: { saved: boolean; toggle: () => void };
  /** Who and where to follow. */
  follows: { name: string; following: boolean; toggle: () => void }[];
  /** A subreddit's Add to Feed rows. */
  feeds?: MenuItem[];
  hides: Hideable[];
  usePrompt?: () => void;
  /** Add to Dream Project's row, none while Dream is off. */
  project?: MenuItem[];
  /** Character's row for a picture, which imports it first. */
  character?: MenuItem;
  /** Continue in Iterate for a picture, which imports it first. */
  iterate?: MenuItem;
  /** Where it leads: the creator's or place's listing, then its page on the site. */
  goTo: MenuItem[];
  /** Its own address in Studio, which a tile's menu opens in a new tab. */
  href: string;
};

/** Its imports, one `Import` holding both where it can bring in the item or its whole post. */
const importsOf = (o: Offer): ExternalAction[] => {
  const all = o.imports ?? [];
  return all.length > 1 && all.every((a) => a.label.startsWith("Import"))
    ? [{ ...all[0]!, items: () => all.map((a) => actionRow({ ...a, items: undefined })) }]
    : all;
};

/** The bar's first part, A–Z, so Animate leads wherever it shows. */
export const firstPart = (o: Offer) => byLabel([...o.first, ...importsOf(o)]);

/** An action as a menu's row: a press runs it, or its choices open. */
export const actionRow = (a: ExternalAction): MenuItem => {
  const items = a.items;
  return items
    ? {
        label: a.label,
        slot: a.slot,
        icon: <Icon of={a.icon} />,
        disabled: a.busy,
        ...(a.run && { split: true, onSelect: () => void a.run() }),
        get items() {
          return items();
        },
      }
    : {
        label: a.label,
        slot: a.slot,
        icon: <Icon of={a.icon} />,
        disabled: a.busy,
        onSelect: () => void a.run(),
      };
};

const hideIcon = { item: EyeOff, creator: User, model: Box, place: Rss };

/**
 * Add to Collection's rows, for one item and for a selection alike: each collection with a box after
 * those holding everything asked about, and a new one.
 */
export const collectionRows = (o: {
  collections: { name: string; on: boolean; toggle: () => void }[];
  create: () => void;
}): MenuItem[] => [
  ...o.collections.map((c) => ({
    label: c.name,
    checked: c.on,
    toggle: true,
    onSelect: c.toggle,
  })),
  { label: "New Collection…", icon: <Icon of={Plus} />, divider: true, onSelect: o.create },
];

/** Add to Collection, as the gallery's. */
export const collectionRow = (items: MenuItem[]): MenuItem => ({
  label: "Add to Collection",
  icon: <Icon of={FolderPlus} />,
  items,
});

/** Keeping it in a feed, a collection, a project, a character, a session or the places, for `menuSection` to order. */
const addRows = (o: Offer): MenuItem[] => [
  ...(o.feeds
    ? [{ label: "Add Subreddit to Feed", icon: <Icon of={ListPlus} />, items: o.feeds }]
    : []),
  collectionRow(o.collections),
  ...(o.project ?? []),
  ...(o.character ? [o.character] : []),
  ...(o.iterate ? [o.iterate] : []),
  ...(o.save
    ? [
        {
          label: o.save.saved ? "Unsave Model" : "Save Model",
          slot: "Save Model",
          icon: <Icon of={o.save.saved ? BookmarkMinus : BookmarkPlus} />,
          onSelect: o.save.toggle,
        },
      ]
    : []),
];

const hideRow = (o: Offer, h: Hideable): MenuItem => {
  const name = h.role === "item" ? "This" : h.name;
  return {
    label: `${h.hidden ? "Show" : "Hide"} ${name}`,
    slot: `Hide ${name}`,
    icon: <Icon of={h.hidden ? Eye : hideIcon[h.role]} />,
    onSelect: () => (h.hidden ? unhide(o.source, h) : hide(o.source, h)),
  };
};

/** What holding or right-clicking Dislike offers: hiding it, then who made it, its model or its place. */
export const dislikeRows = (o: Offer): MenuItem[] =>
  o.hides.map((h, i) => ({ ...hideRow(o, h), divider: i === 1 }));

/** Each creator and place it names in turn: following it, hiding it and more from it. */
const partyRows = (o: Offer): MenuItem[] => {
  const names = new Set([
    ...o.follows.map((f) => f.name),
    ...o.hides.flatMap((h) => (h.role === "item" ? [] : [h.name])),
  ]);
  return [...names].flatMap((name) =>
    menuSection([
      ...o.follows
        .filter((f) => f.name === name)
        .map((f) => ({
          label: `${f.following ? "Unfollow" : "Follow"} ${name}`,
          slot: `Follow ${name}`,
          icon: <Icon of={f.following ? UserCheck : UserPlus} />,
          onSelect: f.toggle,
        })),
      ...o.hides.filter((h) => h.role !== "item" && h.name === name).map((h) => hideRow(o, h)),
      ...o.goTo.filter((g) => g.label === `More from ${name}`),
    ]),
  );
};

/** Who made it and where, then its post and its page on the site. */
const leadRows = (o: Offer): MenuItem[] => {
  const parties = partyRows(o);
  const shown = new Set(parties.map((p) => p.label));
  return [...group(parties), ...group(byLabel(o.goTo.filter((g) => !shown.has(g.label))))];
};

/** Select, which a listing's menus lead with. */
export type Select = { onSelect: () => void };

const promptRow = (o: Offer): MenuItem[] =>
  o.usePrompt
    ? [{ label: "Use Prompt", icon: <Icon of={WandSparkles} />, onSelect: o.usePrompt }]
    : [];

/**
 * ⋯'s rows beside the bar's own actions: the listings it opens where the bar left them out,
 * keeping it and Use Prompt, then who made it and where it leads.
 */
export const moreRows = (o: Offer, listings = false): MenuItem[] => [
  ...[listings ? (o.more ?? []).map(actionRow) : [], menuSection([...addRows(o), ...promptRow(o)])]
    .filter((rows) => rows.length)
    .flatMap((rows, i) => (i ? group(rows) : rows)),
  ...leadRows(o),
];

/**
 * A tile's ⋯ and right click: Select, making from it, Like and Dislike, keeping it in a collection,
 * a project or the gallery, then who made it and its source.
 */
export const menuOf = (o: Offer, select?: Select): MenuItem[] => [
  ...(select ? [{ label: "Select", icon: <Icon of={SquareCheck} />, ...select }] : []),
  ...newTab(o.href),
  ...group(menuSection([...o.first.map(actionRow), ...promptRow(o)])),
  ...group((o.more ?? []).map(actionRow)),
  ...group([
    { label: o.liked ? "Undo Like" : "Like", icon: <Icon of={LIKE} />, onSelect: o.like },
    {
      label: disliked(o) ? "Undo Dislike" : "Dislike",
      icon: <Icon of={DISLIKE} />,
      onSelect: () => void hideItem(o),
    },
  ]),
  ...group(menuSection([...addRows(o), ...importsOf(o).map(actionRow)])),
  ...leadRows(o),
];

/** Whether the item itself is hidden, which Dislike shows. */
export const disliked = (o: Offer) => o.hides.some((h) => h.role === "item" && h.hidden);

/** What the notice says as things leave Liked or a collection. */
export const removedFrom = (list: string, n: number) =>
  n === 1 ? `Removed from ${list}` : `Removed ${n} from ${list}`;

/** Hides the item itself at once, as a tile's Dislike does. */
export const hideItem = (o: Offer) =>
  toggleHidden(
    o.source,
    o.hides.filter((h) => h.role === "item"),
  );

/** Hides items together, or shows them again once every one is hidden. */
export const toggleHidden = (source: Source, items: Hideable[]) =>
  items.every((h) => h.hidden)
    ? unhide(source, ...items)
    : hide(source, ...items.filter((h) => !h.hidden));
