import { createEffect } from "solid-js";

import { usePreferences, useSavePreferences } from "../queries/settings";
import { paintTheme, type Theme } from "./presets";

/** Follows the account's saved theme, so a change on another device arrives here too. */
export function useThemeSync() {
  const preferences = usePreferences();
  createEffect(
    // Each setting is read here, as a refresh changes them within the same object.
    (): Theme => {
      const a = preferences.data?.appearance;
      return {
        accent: a?.accent ?? "studio",
        corners: a?.corners ?? "theme",
        density: a?.density ?? "theme",
        mode: a?.colourScheme ?? "auto",
        motion: a?.motion ?? "standard",
        preset: a?.preset ?? "studio",
        size: a?.size ?? "standard",
        trueBlack: a?.trueBlack ?? false,
        width: a?.width ?? "full",
      };
    },
    (theme) => paintTheme(theme),
  );
}

/** Changes the theme at once on this device and saves it to the account. */
export function useSaveTheme() {
  const save = useSavePreferences();
  return ({ mode, ...rest }: Partial<Theme>) => {
    paintTheme({ ...rest, ...(mode && { mode }) });
    save.mutate({ appearance: { ...rest, ...(mode && { colourScheme: mode }) } });
  };
}
