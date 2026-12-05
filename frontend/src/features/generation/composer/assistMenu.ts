// The one shape of the assistant's menus: any settings, then the templates in group submenus
// (General for ungrouped ones, groups A–Z) followed by the suggestions, then Custom… and Refresh,
// then further groups.
import type { LibraryStyle } from "studio-web/types";

import type { Action, ActionGroups } from "../../../ui/ActionBar";
import { icons } from "../../../ui/icons";

type Choices = { options: Action[]; refresh: Action };

export const assistMenu = ({
  settings = [],
  templates,
  suggestions,
  custom = [],
  others = [],
}: {
  settings?: Action[];
  templates: Action[];
  suggestions?: Choices;
  custom?: Action[];
  others?: ActionGroups;
}): ActionGroups => [
  settings,
  [
    ...(templates.length
      ? [{ id: "template-group:general", label: "General", menu: [templates] }]
      : []),
    ...(suggestions?.options ?? []),
  ],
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
}: {
  list?: string[];
  loading: boolean;
  error?: string;
  onPick: (text: string) => void;
  onRefresh: () => void;
}): Choices {
  const options: Action[] = list?.length
    ? list.map((text, index) => ({
        id: `suggestion:${index}`,
        label: text,
        onClick: () => onPick(text),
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
  suggestions?: { list: string[]; onPick: (text: string) => void },
): Action => ({
  heading: false,
  icon: icons.assistant,
  id: "assistant",
  label: "AI",
  menu: [
    [
      ...(templates.length
        ? [
            {
              id: "change-group:general",
              label: "General",
              menu: [
                [...templates]
                  .sort((a, b) => a.name.localeCompare(b.name))
                  .map((template) => ({
                    description: template.description,
                    id: `change:${template.id}`,
                    label: template.name,
                    onClick: () => send(template.id),
                  })),
              ],
            },
          ]
        : []),
      ...(suggestions?.list ?? []).map((text, index) => ({
        id: `request:${index}`,
        label: text,
        onClick: () => suggestions!.onPick(text),
      })),
    ],
  ],
});
