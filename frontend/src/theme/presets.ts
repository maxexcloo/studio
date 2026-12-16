import { Monitor, Moon, Sun, type IconNode } from "lucide";
import { createEffect, createRoot, createSignal } from "solid-js";

import type {
  StoreAccent,
  StoreCorners,
  StoreDensity,
  StoreLayout,
  StorePreset,
  StoreWidth,
} from "../api/types.gen";
import { persisted } from "../lib/persisted";

/** The presets A–Z; each swatch is its light page, dark page and brand. */
export const PRESETS: { value: StorePreset; label: string; swatch: string }[] = [
  { value: "bloom", label: "Bloom", swatch: "#f7f0ff, #13081f, #ff4fa0" },
  { value: "darkroom", label: "Darkroom", swatch: "#ebe1d1, #120c07, #ffae2e" },
  { value: "deepsea", label: "Deep Sea", swatch: "#f2f7fd, #06101f, #2ee6f0" },
  { value: "studio", label: "Studio", swatch: "#ffffff, #000000, #f7852e" },
].map((p) => {
  const [light, dark, brand] = p.swatch.split(", ");
  return {
    ...p,
    swatch: `linear-gradient(135deg, ${light} 0 38%, ${dark} 38% 72%, ${brand} 72%)`,
  } as { value: StorePreset; label: string; swatch: string };
});
/** Accents beside Theme, which keeps the preset's brand; presets.css holds their colours. */
export const ACCENTS: { value: StoreAccent; label: string }[] = [
  { value: "studio", label: "Theme" },
  { value: "blue", label: "Blue" },
  { value: "cyan", label: "Cyan" },
  { value: "grape", label: "Grape" },
  { value: "green", label: "Green" },
  { value: "orange", label: "Orange" },
  { value: "pink", label: "Pink" },
  { value: "red", label: "Red" },
  { value: "teal", label: "Teal" },
  { value: "violet", label: "Violet" },
];
export const CORNERS: { value: StoreCorners; label: string }[] = [
  { value: "theme", label: "Theme" },
  { value: "square", label: "Square" },
  { value: "soft", label: "Soft" },
  { value: "round", label: "Round" },
];
export const DENSITIES: { value: StoreDensity; label: string }[] = [
  { value: "theme", label: "Theme" },
  { value: "compact", label: "Compact" },
  { value: "standard", label: "Standard" },
  { value: "comfortable", label: "Comfortable" },
];
export const LAYOUTS: { value: StoreLayout; label: string }[] = [
  { value: "auto", label: "Auto" },
  { value: "inset", label: "Inset" },
  { value: "flush", label: "Flush" },
  { value: "bleed", label: "Bleed" },
];
export const WIDTHS: { value: StoreWidth; label: string }[] = [
  { value: "full", label: "Full Width" },
  { value: "fixed", label: "Fixed Width" },
];
export type Theme = {
  accent: StoreAccent;
  corners: StoreCorners;
  density: StoreDensity;
  layout: StoreLayout;
  mode: "auto" | "light" | "dark";
  preset: StorePreset;
  trueBlack: boolean;
  width: StoreWidth;
};
/** The colour schemes, in one order wherever they are offered. */
export const MODES: { value: Theme["mode"]; label: string; icon: IconNode }[] = [
  { value: "auto", label: "System", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
];
/** The account's theme, which Studio keeps; this device's copy only tells index.html what to paint first. */
export const [theme, paintTheme] = persisted<Theme>(
  "theme",
  {
    accent: "studio",
    corners: "theme",
    density: "theme",
    layout: "auto",
    mode: "auto",
    preset: "studio",
    trueBlack: false,
    width: "full",
  },
  true,
);

const systemDark = matchMedia("(prefers-color-scheme: dark)");
const [prefersDark, setPrefersDark] = createSignal(systemDark.matches);
systemDark.addEventListener("change", () => setPrefersDark(systemDark.matches));
export const dark = () => (theme.mode === "auto" ? prefersDark() : theme.mode === "dark");

/** Keeps the root's theme attributes in step; index.html sets them before first paint. */
createRoot(() => {
  const root = document.documentElement;
  createEffect(
    () => [dark(), theme.preset, theme.trueBlack] as const,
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
    () => [theme.accent, theme.corners, theme.density, theme.layout, theme.width] as const,
    ([accent, corners, density, layout, width]) => {
      Object.assign(root.dataset, { accent, corners, density, layout, width });
    },
  );
});
