import {
  MantineProvider,
  localStorageColorSchemeManager,
  useComputedColorScheme,
  useMantineColorScheme,
  useMantineTheme,
} from "@mantine/core";
import { useLocalStorage, useMediaQuery, useReducedMotion } from "@mantine/hooks";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, createContext, use, useEffect, useLayoutEffect, useMemo } from "react";
import { api, keys, queries } from "studio-web";
import type { StorePreferences } from "studio-web/types";

import { studioTheme } from "../theme";
import {
  type Appearance,
  cssVariablesResolver,
  defaultAppearance,
  motionSpeeds,
  themes,
} from "../theme/tokens";
import { usePhone, useSideways, useTouch } from "./usePhone";

const Context = createContext<{
  appearance: Appearance;
  setAppearance: (update: (previous: Appearance) => Appearance) => void;
} | null>(null);
const colourSchemeManager = localStorageColorSchemeManager({ key: "studio-colour-scheme" });
// Glass needs backdrop blur; without it, translucent surfaces would show the page through text.
const blurs =
  CSS.supports("backdrop-filter", "blur(1px)") ||
  CSS.supports("-webkit-backdrop-filter", "blur(1px)");

// The generated contract does not name `appearance` yet; this is its one local type.
type Preferences = StorePreferences & { appearance?: Partial<Appearance> | null };

/**
 * The account's Appearance: its saved choices once preferences load, and until then the copy this
 * browser keeps of them. Choices apply at once and save to the account.
 */
function useAccountAppearance() {
  const client = useQueryClient();
  const signedIn = !!useQuery(queries.me()).data;
  const preferences = useQuery({ ...queries.preferences(), enabled: signedIn }).data as
    | Preferences
    | undefined;
  const [saved, setSaved] = useLocalStorage<Partial<Appearance>>({
    key: "studio-appearance",
    defaultValue: {},
    getInitialValueInEffect: false,
  });
  const account = preferences?.appearance;
  useEffect(() => {
    if (account) setSaved(account);
  }, [account, setSaved]);
  const save = useMutation({
    mutationFn: (appearance: Appearance) =>
      api.request("PATCH /api/preferences", { body: { appearance } as Preferences }),
    onMutate: (appearance) =>
      client.setQueryData<Preferences>(keys.preferences, (current) => ({ ...current, appearance })),
    onSuccess: (answer) => client.setQueryData(keys.preferences, answer),
  });
  const appearance: Appearance = { ...defaultAppearance, ...(account ?? saved) };
  const setAppearance = (update: (previous: Appearance) => Appearance) => {
    const next = update(appearance);
    setSaved(next);
    if (preferences) save.mutate(next);
  };
  return { appearance, setAppearance };
}

/** Applies the account's Appearance knobs through Studio's Mantine theme. */
export function AppearanceProvider({ children }: { children: ReactNode }) {
  const { appearance, setAppearance } = useAccountAppearance();
  const reduced = useReducedMotion();
  const motionDuration = reduced ? 0 : motionSpeeds[appearance.motion];
  const opaque = useMediaQuery("(prefers-reduced-transparency: reduce)", false, {
    getInitialValueInEffect: false,
  });
  const phone = usePhone();
  const sideways = useSideways();
  const touch = useTouch();
  // CSS keys its phone layout off this attribute, so it always agrees with usePhone().
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (phone) root.dataset.phone = sideways ? "sideways" : "";
    else delete root.dataset.phone;
  }, [phone, sideways]);
  const { accent, corners, density, theme } = appearance;
  const configured = useMemo(
    () =>
      studioTheme(
        { ...defaultAppearance, accent, corners, density, theme },
        { motionDuration, touch, transparency: blurs && !opaque },
      ),
    [accent, corners, density, theme, motionDuration, touch, opaque],
  );
  return (
    <Context value={{ appearance, setAppearance }}>
      <MantineProvider
        theme={configured}
        cssVariablesResolver={cssVariablesResolver}
        defaultColorScheme="auto"
        colorSchemeManager={colourSchemeManager}
      >
        <ColourScheme value={appearance.colourScheme} theme={appearance.theme} />
        {children}
      </MantineProvider>
    </Context>
  );
}

/** Mantine keeps the colour scheme itself; this keeps it on the appearance's. */
function ColourScheme({
  value,
  theme,
}: {
  value: Appearance["colourScheme"];
  theme: Appearance["theme"];
}) {
  const { colorScheme, setColorScheme } = useMantineColorScheme({ keepTransitions: true });
  const scheme = useComputedColorScheme("light", { getInitialValueInEffect: false });
  const themeColour = themes[theme][scheme];
  useEffect(() => {
    if (colorScheme !== value) setColorScheme(value);
  }, [colorScheme, value, setColorScheme]);
  useLayoutEffect(() => {
    document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!.content = themeColour;
  }, [themeColour]);
  return null;
}

export function useAppearance() {
  const context = use(Context);
  if (!context) throw new Error("useAppearance needs an AppearanceProvider");
  return context;
}

export function useMotionDuration() {
  return useMantineTheme().other.motionDuration as number;
}
