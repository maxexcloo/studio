import {
  Box,
  Eye,
  EyeOff,
  ListPlus,
  Rss,
  SquareCheck,
  User,
  UserCheck,
  UserPlus,
  WandSparkles,
} from "lucide";

import { DISLIKE, Icon, LIKE } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { group } from "../../ui/menu-items";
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
  /** Importing it, or showing the copy imported: in the bar's first part, and under Add to Project in a tile's menu. */
  imports?: ExternalAction[];
  /** Listings it opens, such as a model's More Images: a part of their own after the first. */
  more?: ExternalAction[];
  /** Whether it is saved, which Like shows. */
  saved: boolean;
  toggleSave: () => void;
  /** Its collections' rows: Save, each collection and New Collection…. */
  collections: MenuItem[];
  /** An image's model, saved with its own row. */
  model?: { saved: boolean; toggle: () => void };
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
};

const byLabel = <T extends { label: string }>(list: T[]) =>
  list.toSorted((a, b) => a.label.localeCompare(b.label));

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
const actionRow = (a: ExternalAction): MenuItem => {
  const items = a.items;
  return items
    ? {
        label: a.label,
        icon: a.icon,
        disabled: a.busy,
        get items() {
          return items();
        },
      }
    : { label: a.label, icon: a.icon, disabled: a.busy, onSelect: () => void a.run() };
};

const hideIcon = { item: EyeOff, creator: User, model: Box, place: Rss };

/** Like's rows: saving it to Saved or a collection, then its model, then following who made it and where. */
export const likeRows = (o: Offer): MenuItem[] => [
  ...o.collections,
  ...group(
    o.model
      ? [{ label: "Save Model", checked: o.model.saved, toggle: true, onSelect: o.model.toggle }]
      : [],
  ),
  ...group(followRows(o)),
];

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

/** ⋯'s rows beside the bar's own actions: Add to Feed, Add to Project and Use Prompt, then where it leads. */
export const moreRows = (o: Offer): MenuItem[] => [
  ...addRows(o),
  ...promptRow(o),
  ...group(byLabel(o.goTo)),
];

/**
 * A tile's ⋯ and right click: Select, making from it, Like and Dislike, keeping it in a project or
 * the gallery, then its source.
 */
export const menuOf = (o: Offer, select?: Select): MenuItem[] => [
  ...(select ? [{ label: "Select", icon: <Icon of={SquareCheck} />, ...select }] : []),
  ...group([...byLabel(o.first).map(actionRow), ...promptRow(o)]),
  ...group((o.more ?? []).map(actionRow)),
  ...group([
    { label: "Like", icon: <Icon of={LIKE} />, items: likeRows(o) },
    { label: "Dislike", icon: <Icon of={DISLIKE} />, items: dislikeRows(o) },
  ]),
  ...group([...addRows(o), ...importsOf(o).map(actionRow)]),
  ...group(byLabel(o.goTo)),
];

/** Hides the item itself at once, as a tile's Dislike does. */
export const hideItem = (o: Offer) => {
  const item = o.hides.find((h) => h.role === "item");
  if (item) (item.hidden ? unhide : hide)(o.source, item);
};
