import { Monitor, Moon, MoonStar, Sun, type IconNode } from "lucide";
import { createEffect, createRoot, createSignal } from "solid-js";

import type {
  StoreAccent,
  StoreColourScheme,
  StoreDensity,
  StoreMotion,
  StorePreset,
  StoreSize,
  StoreWidth,
} from "../api/types.gen";
import { persisted } from "../lib/saved/persisted";
import { desktop } from "../lib/screen/viewport";

/** The presets A–Z; each swatch is its light page, dark page and brand. */
export const PRESETS: { value: StorePreset; label: string; swatch: string }[] = [
  { value: "bloom", label: "Bloom", swatch: "#f7f0ff, #13081f, #ff4fa0" },
  { value: "darkroom", label: "Darkroom", swatch: "#ebe1d1, #120c07, #ffae2e" },
  { value: "deepsea", label: "Deep Sea", swatch: "#f2f7fd, #06101f, #2ee6f0" },
  { value: "studio", label: "Studio", swatch: "#ffffff, #09090b, #ffb31a" },
].map((p) => {
  const [light, dark, brand] = p.swatch.split(", ");
  return {
    ...p,
    swatch: `linear-gradient(135deg, ${light} 0 38%, ${dark} 38% 72%, ${brand} 72%)`,
  } as { value: StorePreset; label: string; swatch: string };
});
/** Accents by hue after Theme, which keeps the preset's brand; presets.css holds their colours. */
export const ACCENTS: { value: StoreAccent; label: string }[] = [
  { value: "studio", label: "Theme" },
  { value: "red", label: "Red" },
  { value: "orange", label: "Orange" },
  { value: "green", label: "Green" },
  { value: "teal", label: "Teal" },
  { value: "cyan", label: "Cyan" },
  { value: "blue", label: "Blue" },
  { value: "violet", label: "Violet" },
  { value: "grape", label: "Grape" },
  { value: "pink", label: "Pink" },
];
/** Density's choices; unset, it is `theme`, the preset's own. */
export const DENSITIES: { value: Exclude<StoreDensity, "theme">; label: string }[] = [
  { value: "compact", label: "Compact" },
  { value: "standard", label: "Standard" },
  { value: "comfortable", label: "Roomy" },
];
export const MOTIONS: { value: StoreMotion; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "fast", label: "Fast" },
  { value: "standard", label: "Standard" },
];
export const SIZES: { value: StoreSize; label: string }[] = [
  { value: "small", label: "Small" },
  { value: "standard", label: "Standard" },
  { value: "large", label: "Large" },
];
export const WIDTHS: { value: StoreWidth; label: string }[] = [
  { value: "full", label: "Full" },
  { value: "fixed", label: "Fixed" },
];
export type Theme = {
  accent: StoreAccent;
  density: StoreDensity;
  mode: StoreColourScheme;
  motion: StoreMotion;
  preset: StorePreset;
  size: StoreSize;
  width: StoreWidth;
};
/** The colour schemes, in one order wherever they are offered. */
export const MODES: { value: Theme["mode"]; label: string; icon: IconNode }[] = [
  { value: "auto", label: "System", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "black", label: "Black", icon: MoonStar },
];
/** What each part of the theme is while the account leaves it unset. */
export const DEFAULT_THEME: Theme = {
  accent: "studio",
  density: "theme",
  mode: "auto",
  motion: "fast",
  preset: "studio",
  size: "small",
  width: "full",
};
/**
 * The account's theme, which Studio keeps; this device's copy for each account only tells index.html
 * what to paint first, so switching accounts paints the new one's at once.
 */
export const [theme, paintTheme] = persisted<Theme>("theme", { ...DEFAULT_THEME });

/** What Size and Density make of the gallery's own pixel sizes, as tokens.css does for the rest. */
export const scaled = (px: number) =>
  Math.round(px * { small: 0.9375, standard: 1, large: 1.125 }[theme.size]);
/** The density in effect: unset, tokens.css spaces each preset, and every phone as Standard. */
export const density = () =>
  theme.density !== "theme"
    ? theme.density
    : desktop()
      ? (
          {
            bloom: "standard",
            darkroom: "compact",
            deepsea: "comfortable",
            studio: "standard",
          } as const
        )[theme.preset]
      : "standard";
export const tileGap = () => ({ compact: 4, standard: 6, comfortable: 8 })[density()];

const systemDark = matchMedia("(prefers-color-scheme: dark)");
const [prefersDark, setPrefersDark] = createSignal(systemDark.matches);
systemDark.addEventListener("change", () => setPrefersDark(systemDark.matches));
const dark = () => (theme.mode === "auto" ? prefersDark() : theme.mode !== "light");

/** Keeps the root's theme attributes in step; index.html sets them before first paint. */
createRoot(() => {
  const root = document.documentElement;
  createEffect(
    () => [dark(), theme.preset, theme.mode === "black"] as const,
    ([on, preset, black]) => {
      root.dataset.theme = on ? "dark" : "light";
      root.classList.toggle("dark", on);
      root.dataset.preset = preset;
      root.toggleAttribute("data-black", black);
      document
        .querySelector('meta[name="theme-color"]')
        ?.setAttribute("content", getComputedStyle(root).getPropertyValue("--background"));
    },
  );
  createEffect(
    () => ({
      accent: theme.accent,
      density: theme.density,
      motion: theme.motion,
      size: theme.size,
      width: theme.width,
    }),
    (knobs) => void Object.assign(root.dataset, knobs),
  );
});
