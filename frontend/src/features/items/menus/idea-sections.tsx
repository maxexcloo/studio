import { Layers, Palette, ScanText, Sparkles } from "lucide";

import type { useReviewFirst } from "../../../app/items/review-first";
import { Icon } from "../../../ui/marks/icon";
import type { MenuItem } from "../../../ui/menus/menu";
import { byLabel, group } from "../../../ui/menus/menu-items";

/** The box that has the assistant's prompt shown before it runs, in every menu whose actions write one. */
export const reviewRow = (review: ReturnType<typeof useReviewFirst>): MenuItem => ({
  label: "Check Prompt First",
  icon: <Icon of={ScanText} />,
  checked: review.first(),
  toggle: true,
  onSelect: review.toggle,
});

/**
 * A create menu's body, the same in every one: the Library's templates, in the order given (templateGroups),
 * ending with the menu's own Custom…, then the assistant's suggestions with Refresh, each a labelled section when it has rows.
 */
export const ideaSections = (
  templates: MenuItem[],
  ideas: { options: MenuItem[]; refresh: MenuItem[] },
  custom: MenuItem,
): MenuItem[] => [
  ...(templates.length
    ? section("Templates", [
        ...templates.map((t) => ({
          ...t,
          icon: <Icon of={t.items ? Layers : Palette} />,
        })),
        custom,
      ])
    : group([custom])),
  ...section("Suggestions", [
    // A greyed status line, such as Loading…, has no icon.
    ...byLabel(ideas.options).map((s) => (s.onSelect ? { ...s, icon: <Icon of={Sparkles} /> } : s)),
    ...ideas.refresh,
  ]),
];
const section = (label: string, items: MenuItem[]): MenuItem[] =>
  items.map((x, i) => (i ? x : { ...x, section: label }));
