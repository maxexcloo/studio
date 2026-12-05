import {
  MantineProvider,
  localStorageColorSchemeManager,
  useComputedColorScheme,
  useMantineColorScheme,
  useMantineTheme,
} from "@mantine/core";
import { useLocalStorage, useMediaQuery, useReducedMotion } from "@mantine/hooks";
import { type ReactNode, createContext, use, useEffect, useLayoutEffect, useMemo } from "react";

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

/** Applies the Appearance knobs, which this browser keeps, through Studio's Mantine theme. */
export function AppearanceProvider({ children }: { children: ReactNode }) {
  const [saved, setSaved] = useLocalStorage<Partial<Appearance>>({
    key: "studio-appearance",
    defaultValue: {},
    getInitialValueInEffect: false,
  });
  const appearance = { ...defaultAppearance, ...saved };
  const setAppearance = (update: (previous: Appearance) => Appearance) =>
    setSaved(update(appearance));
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
