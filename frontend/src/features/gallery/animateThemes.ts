import type { Action } from "../../ui/ActionBar";
import { compareNames } from "../../ui/DataTable";
import { icons } from "../../ui/icons";
import type { AssistantOption } from "../generation/PromptAssistant";

const themeGroups = [
  { id: "camera", label: "Camera & Reveals", themes: ["cinematic", "reveal"] },
  { id: "motion", label: "Light & Surroundings", themes: ["atmosphere", "changing-light"] },
  { id: "subject", label: "Subject Movement", themes: ["action", "living"] },
];

/** Group menu choices while running the exact selected theme, including administrator edits. */
export function animateThemeActions(
  themes: AssistantOption[],
  pick: (theme: string) => void,
  disabled?: boolean,
): Action[] {
  const available = themes.filter(({ id }) => id !== "custom");
  const action = ({ id, label, description, uncensored }: AssistantOption): Action => ({
    id: `animate:${id}`,
    label,
    description,
    marker: uncensored ? icons.uncensored : undefined,
    disabled,
    onClick: () => pick(id),
  });
  const grouped = new Set<string>();
  const groups = themeGroups.flatMap(({ id, label, themes }): Action[] => {
    const options = available.filter((theme) => themes.includes(theme.id));
    if (options.length < 2) return [];
    for (const option of options) grouped.add(option.id);
    return [
      {
        id: `animate-group:${id}`,
        label,
        disabled,
        menu: [options.sort((a, b) => compareNames(a.label, b.label)).map(action)],
      },
    ];
  });
  return [...available.filter(({ id }) => !grouped.has(id)).map(action), ...groups];
}
