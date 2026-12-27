import {
  Box,
  Eye,
  EyeOff,
  ListPlus,
  Plus,
  Rss,
  SquareCheck,
  User,
  UserCheck,
  UserPlus,
  WandSparkles,
} from "lucide";

import { DISLIKE, Icon, LIKE } from "../../ui/icon";
import { type MenuItem, newTab } from "../../ui/menu";
import { byLabel, group } from "../../ui/menu-items";
import type { ExternalAction } from "./external-viewer";
import { hide, unhide, type HideRef, type Source } from "./hides";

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
  /** Extra making actions moved to ⋯ when the bar's four-button budget is full. */
  overflow?: ExternalAction[];
  /** Importing it, or showing the copy imported: in the bar's first part, and under Add to Project in a tile's menu. */
  imports?: ExternalAction[];
  /** Listings it opens, such as a model's More Images: a part of their own after the first. */
  more?: ExternalAction[];
  /** Whether it is liked, which Like shows. */
  liked: boolean;
  /** Like's first rows (`collectionRows`): Liked, each collection and New Collection…. */
  collections: MenuItem[];
  /** Who and where to follow. */
  follows: { name: string; following: boolean; toggle: () => void }[];
  /** A subreddit's Add to Feed rows. */
  feeds?: MenuItem[];
  hides: Hideable[];
  usePrompt?: () => void;
  /** Add to Project's row, none while Dream is off. */
  project?: MenuItem[];
  /** Where it leads: the creator's or place's listing, then its page on the site. */
  goTo: MenuItem[];
  /** Its page on the site, where its bar has a button for it: a menu lists it last, after `goTo`. */
  site?: ExternalAction;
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
export const firstPart = (o: Offer) =>
  byLabel([...o.first, ...importsOf(o), ...(o.site ? [o.site] : [])]);

/** An action as a menu's row: a press runs it, or its choices open. */
export const actionRow = (a: ExternalAction): MenuItem => {
  const items = a.items;
  return items
    ? {
        label: a.label,
        icon: <Icon of={a.icon} />,
        disabled: a.busy,
        ...(a.run && { split: true, onSelect: () => void a.run() }),
        get items() {
          return items();
        },
      }
    : {
        label: a.label,
        icon: <Icon of={a.icon} />,
        disabled: a.busy,
        onSelect: () => void a.run(),
      };
};

const hideIcon = { item: EyeOff, creator: User, model: Box, place: Rss };

/**
 * Liked, then each collection, a box after those holding everything asked about, and a new one: Like's
 * rows for one item and for a selection alike.
 */
export const collectionRows = (o: {
  liked: { on: boolean; toggle: () => void };
  collections: { name: string; on: boolean; toggle: () => void }[];
  create: () => void;
}): MenuItem[] => [
  ...[{ name: "Liked", ...o.liked }, ...o.collections].map((c) => ({
    label: c.name,
    checked: c.on,
    toggle: true,
    onSelect: c.toggle,
  })),
  { label: "New Collection…", icon: <Icon of={Plus} />, divider: true, onSelect: o.create },
];

/** Like's rows: Liked and its collections, then following who made it and where. */
export const likeRows = (o: Offer): MenuItem[] => [...o.collections, ...group(followRows(o))];

/** Following who made it and where. */
const followRows = (o: Offer): MenuItem[] =>
  o.follows.map((f) => ({
    label: `${f.following ? "Unfollow" : "Follow"} ${f.name}`,
    icon: <Icon of={f.following ? UserCheck : UserPlus} />,
    onSelect: f.toggle,
  }));

/** Adding it to a project and its subreddit to a feed, A–Z. */
const addRows = (o: Offer): MenuItem[] => [
  ...(o.feeds
    ? [{ label: "Add Subreddit to Feed", icon: <Icon of={ListPlus} />, items: o.feeds }]
    : []),
  ...(o.project ?? []),
];

/** Dislike's rows: hiding it, then who made it, its model or its place, each undone the same way. */
export const dislikeRows = (o: Offer): MenuItem[] =>
  o.hides.map((h, i) => ({
    label: `${h.hidden ? "Show" : "Hide"} ${h.role === "item" ? "This" : h.name}`,
    icon: <Icon of={h.hidden ? Eye : hideIcon[h.role]} />,
    divider: i === 1,
    onSelect: () => (h.hidden ? unhide(o.source, h) : hide(o.source, h)),
  }));

/** Select, which a listing's menus lead with. */
export type Select = { onSelect: () => void };

const promptRow = (o: Offer): MenuItem[] =>
  o.usePrompt
    ? [{ label: "Use Prompt", icon: <Icon of={WandSparkles} />, onSelect: o.usePrompt }]
    : [];

/** ⋯'s rows beside the bar's own actions: any overflow action, Add to Feed, Add to Project and Use Prompt, then where it leads. */
export const moreRows = (o: Offer): MenuItem[] => [
  ...byLabel(o.overflow ?? []).map(actionRow),
  ...(o.overflow?.length
    ? group([...addRows(o), ...promptRow(o)])
    : [...addRows(o), ...promptRow(o)]),
  ...group(byLabel(o.goTo)),
];

/**
 * Review's ⋯ rows: Add to Feed, Add to Project and Use Prompt, then creator/subreddit Follow and
 * Hide (since Review's Like and Dislike are direct verdict buttons), then where it leads.
 */
export const reviewMoreRows = (o: Offer): MenuItem[] => [
  ...addRows(o),
  ...promptRow(o),
  ...group(
    byLabel([
      ...followRows(o),
      ...o.hides
        .filter((h) => h.role !== "item")
        .map((h) => ({
          label: `${h.hidden ? "Show" : "Hide"} ${h.name}`,
          icon: <Icon of={h.hidden ? Eye : hideIcon[h.role]} />,
          onSelect: () => (h.hidden ? unhide(o.source, h) : hide(o.source, h)),
        })),
    ]),
  ),
  ...group(byLabel(o.goTo)),
];

/**
 * A tile's ⋯ and right click: Select, making from it, Like and Dislike, keeping it in a project or
 * the gallery, then its source.
 */
export const menuOf = (o: Offer, select?: Select): MenuItem[] => [
  ...(select ? [{ label: "Select", icon: <Icon of={SquareCheck} />, ...select }] : []),
  ...newTab(o.href),
  ...group([...byLabel([...o.first, ...(o.overflow ?? [])]).map(actionRow), ...promptRow(o)]),
  ...group((o.more ?? []).map(actionRow)),
  ...group([
    {
      label: "Like",
      icon: <Icon of={LIKE} />,
      split: true,
      onSelect: () => likeRows(o)[0]?.onSelect?.(),
      items: likeRows(o),
    },
    {
      label: "Dislike",
      icon: <Icon of={DISLIKE} />,
      split: true,
      onSelect: () => void hideItem(o),
      items: dislikeRows(o),
    },
  ]),
  ...group([...addRows(o), ...importsOf(o).map(actionRow)]),
  ...group([...byLabel(o.goTo), ...(o.site ? [actionRow(o.site)] : [])]),
];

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
