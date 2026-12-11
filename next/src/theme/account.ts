import { createEffect } from "solid-js";

import { usePreferences, useSavePreferences } from "../queries/settings";
import { paintTheme, type Theme } from "./presets";

/** Follows the account's saved theme, so a change on another device arrives here too. */
export function useThemeSync() {
  const preferences = usePreferences();
  createEffect(
    () => preferences.data?.appearance?.colourScheme ?? "auto",
    (mode) => paintTheme({ mode }),
  );
  createEffect(
    () => preferences.data?.appearance?.preset ?? "studio",
    (preset) => paintTheme({ preset }),
  );
}

/** Changes the theme at once on this device and saves it to the account. */
export function useSaveTheme() {
  const save = useSavePreferences();
  return ({ mode, preset }: Partial<Theme>) => {
    paintTheme({ ...(mode && { mode }), ...(preset && { preset }) });
    save.mutate({ appearance: { ...(mode && { colourScheme: mode }), ...(preset && { preset }) } });
  };
}
