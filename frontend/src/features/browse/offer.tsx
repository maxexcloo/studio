import {
  ArrowRight,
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
  /** The bar's first part, by name, A–Z: importing it and making from it. */
  first: ExternalAction[];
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
  /** Go To's rows: the creator's or place's listing, then its page on the site. */
  goTo: MenuItem[];
};

/** The bar's first part, A–Z, so Animate leads wherever it shows. */
export const firstPart = (o: Offer) => [...o.first].sort((a, b) => a.label.localeCompare(b.label));

const hideIcon = { item: EyeOff, creator: User, model: Box, place: Rss };

/** Like's rows: saving it to Saved or a collection, then its model and following. */
export const likeRows = (o: Offer): MenuItem[] => [
  ...o.collections,
  ...group([
    ...(o.model
      ? [{ label: "Save Model", checked: o.model.saved, toggle: true, onSelect: o.model.toggle }]
      : []),
    ...o.follows.map((f) => ({
      label: `${f.following ? "Unfollow" : "Follow"} ${f.name}`,
      icon: <Icon of={f.following ? UserCheck : UserPlus} />,
      onSelect: f.toggle,
    })),
    ...(o.feeds
      ? [{ label: "Add Subreddit to Feed", icon: <Icon of={ListPlus} />, items: o.feeds }]
      : []),
  ]),
];

/** Dislike's rows: hiding it, then who made it, its model or its place, each undone the same way. */
export const dislikeRows = (o: Offer): MenuItem[] =>
  o.hides.map((h, i) => ({
    label: `${h.hidden ? "Show" : "Hide"} ${h.role === "item" ? "This" : h.name}`,
    icon: <Icon of={h.hidden ? Eye : hideIcon[h.role]} />,
    divider: i === 1,
    onSelect: () => (h.hidden ? unhide(o.source, h) : hide(o.source, h)),
  }));

/** Select, which a listing's menus end with. */
export type Select = { onSelect: () => void };

/** ⋯'s rows: Use Prompt and Add to Project, then Go To, then Select in a listing. */
export const moreRows = (o: Offer, select?: Select): MenuItem[] => [
  ...(o.usePrompt
    ? [{ label: "Use Prompt", icon: <Icon of={WandSparkles} />, onSelect: o.usePrompt }]
    : []),
  ...(o.project ?? []),
  ...group(
    o.goTo.length ? [{ label: "Go To", icon: <Icon of={ArrowRight} />, items: o.goTo }] : [],
  ),
  ...group(select ? [{ label: "Select", icon: <Icon of={SquareCheck} />, ...select }] : []),
];

/** A tile's ⋯ and right click: the bar's first part, then Like and Dislike, then ⋯'s own rows. */
export const menuOf = (o: Offer, select?: Select): MenuItem[] => [
  ...firstPart(o).map((a): MenuItem => {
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
  }),
  ...group([
    { label: "Like", icon: <Icon of={LIKE} />, items: likeRows(o) },
    { label: "Dislike", icon: <Icon of={DISLIKE} />, items: dislikeRows(o) },
  ]),
  ...group(moreRows(o, select)),
];

/** Hides the item itself at once, as a tile's Dislike does. */
export const hideItem = (o: Offer) => {
  const item = o.hides.find((h) => h.role === "item");
  if (item) (item.hidden ? unhide : hide)(o.source, item);
};
