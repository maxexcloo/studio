// Prompt enhancement: the Improve Prompt style Studio rewrites a prompt with before it runs.
import { useStyles } from "../../queries/composer";
import { usePreferences } from "../../queries/settings";

export const OFF = "off";
/** The levels, lightest first; any other Improve Prompt style also works as one. */
export const LEVELS = [
  { id: OFF, name: "Off", hint: "Send as typed" },
  { id: "improve:tidy", name: "Tidy", hint: "Fix the wording, add nothing" },
  { id: "improve:enhance", name: "Enhance", hint: "Expand what's there" },
  { id: "improve:creative", name: "Creative", hint: "Add details freely" },
];

/** The account's default level, its other Improve Prompt styles and a level's name. */
export function useEnhance() {
  const preferences = usePreferences(),
    styles = useStyles("improve");
  const others = () => (styles.data ?? []).filter((s) => !LEVELS.some((l) => l.id === s.id));
  return {
    fallback: () => preferences.data?.enhance || OFF,
    others,
    name: (id: string) =>
      LEVELS.find((l) => l.id === id)?.name ?? others().find((s) => s.id === id)?.name ?? id,
  };
}
