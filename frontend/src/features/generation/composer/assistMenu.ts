// The one shape of the assistant's menus: any settings, then the templates in group submenus
// (General for ungrouped ones, groups A–Z) followed by the suggestions, then Custom… and Refresh,
// then further groups.
import type { LibraryStyle } from "studio-web/types";

import type { Action, ActionGroups } from "../../../ui/actions";
import { icons } from "../../../ui/icons";
import { recordPick, type SuggestionSurface } from "../../settings/recordUsage";

type Choices = { options: Action[]; refresh: Action };
/** A template and the group whose submenu holds it; General holds ungrouped ones. */
export type Template = Action & { group?: string };
/** A suggestion as the assistant offers it: a label, a one-line brief and what picking it sends. */
export type Choice = { label: string; brief?: string; text: string };

/** Templates in their groups' submenus, the groups A–Z, each keeping the order it was given. */
function templateGroups(templates: Template[]): Action[] {
  const groups = new Map<string, Action[]>();
  for (const { group = "General", ...action } of templates)
    groups.set(group, [...(groups.get(group) ?? []), action]);
  return [...groups]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([group, actions]) => ({ id: `template-group:${group}`, label: group, menu: [actions] }));
}

/** Library styles as templates under their group, A–Z within it. */
export const styleTemplates = (
  styles: LibraryStyle[],
  action: (style: LibraryStyle) => Partial<Action>,
): Template[] =>
  [...styles]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((style) => ({
      id: `change:${style.id}`,
      label: style.name,
      description: style.description,
      group: style.group,
      ...action(style),
    }));

export const assistMenu = ({
  settings = [],
  templates,
  suggestions,
  custom = [],
  others = [],
}: {
  settings?: Action[];
  templates: Template[];
  suggestions?: Choices;
  custom?: Action[];
  others?: ActionGroups;
}): ActionGroups => [
  settings,
  [...templateGroups(templates), ...(suggestions?.options ?? [])],
  [...custom, ...(suggestions ? [suggestions.refresh] : [])],
  ...others,
];

/**
 * Suggestions as menu items, keeping the current ones while Refresh asks for others. While none
 * are there one greyed line says why: loading, the failure, or none.
 */
export function choiceActions({
  list,
  loading,
  error,
  onPick,
  onRefresh,
  surface,
}: {
  list?: Choice[];
  loading: boolean;
  error?: string;
  /** Gets the suggestion's text and its label. */
  onPick: (text: string, label: string) => void;
  onRefresh: () => void;
  surface: SuggestionSurface;
}): Choices {
  const options: Action[] = list?.length
    ? list.map(({ label, brief, text }, index) => ({
        id: `suggestion:${index}`,
        label,
        description: brief,
        onClick: () => {
          recordPick(surface);
          onPick(text, label);
        },
      }))
    : [
        {
          disabled: true,
          id: "suggestions-status",
          label:
            list && !loading ? error || "No suggestions." : error && !loading ? error : "Loading…",
        },
      ];
  return {
    options,
    refresh: {
      disabled: loading,
      icon: icons.refresh,
      id: "refresh",
      keepOpen: true,
      label: "Refresh",
      onClick: onRefresh,
    },
  };
}

/** The Custom dialog's AI tool: change templates send at once; a suggestion fills the request. */
export const templateTools = (
  templates: LibraryStyle[],
  send: (templateId: string) => void,
  suggestions?: { list: Choice[]; onPick: (text: string) => void },
): Action => ({
  heading: false,
  icon: icons.assistant,
  id: "assistant",
  label: "AI",
  menu: [
    [
      ...templateGroups(styleTemplates(templates, (style) => ({ onClick: () => send(style.id) }))),
      ...(suggestions?.list ?? []).map(({ label, brief, text }, index) => ({
        id: `request:${index}`,
        label,
        description: brief,
        onClick: () => suggestions!.onPick(text),
      })),
    ],
  ],
});

/** The main Improve Prompt styles, which lead General in this order; the rest sit under Styles. */
const mainStyles = ["enhance", "guide", "structure", "concise", "fix"].map((id) => `improve:${id}`);

/**
 * Improve Prompt's styles, the last used checked; with one style or none it is a single Improve
 * Prompt.
 */
export function improveTemplates(
  styles: LibraryStyle[],
  chosen: string,
  improve: (templateId?: string) => void,
): Template[] {
  if (styles.length < 2)
    return [
      {
        description: "Rewrite it so the model renders it well",
        id: "style:rewrite",
        label: "Improve Prompt",
        onClick: () => improve(styles[0]?.id),
      },
    ];
  const rank = (style: LibraryStyle) =>
    mainStyles.includes(style.id) ? mainStyles.indexOf(style.id) : mainStyles.length;
  const sorted = [...styles].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  // The last one used, else the first main style.
  const checked = styles.some((style) => style.id === chosen) ? chosen : sorted[0]!.id;
  return sorted.map((style) => ({
    checked: style.id === checked,
    description: style.description,
    group: mainStyles.includes(style.id) ? "General" : "Styles",
    id: `style:${style.id}`,
    label: style.name,
    onClick: () => improve(style.id),
  }));
}
