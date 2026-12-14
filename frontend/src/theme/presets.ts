import { Monitor, Moon, Sun, type IconNode } from "lucide";
import { createEffect, createRoot, createSignal } from "solid-js";

import type { StorePreset } from "../api/types.gen";
import { persisted } from "../lib/persisted";

/** Studio's own look (Verdict), then HeroUI's default (blue) and two HeroUI Theme Builder presets. */
export const PRESETS: { value: StorePreset; label: string; swatch: string }[] = [
  { value: "studio", label: "Studio", swatch: "linear-gradient(135deg, #17181d 50%, #f7852e 50%)" },
  { value: "default", label: "Blue", swatch: "oklch(0.6204 0.195 253.83)" },
  { value: "sky", label: "Sky", swatch: "#7dd3fc" },
  { value: "lavender", label: "Lavender", swatch: "#c084fc" },
];
export type Theme = { mode: "auto" | "light" | "dark"; preset: StorePreset };
/** The colour schemes, in one order wherever they are offered. */
export const MODES: { value: Theme["mode"]; label: string; icon: IconNode }[] = [
  { value: "auto", label: "System", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
];
/** The account's theme, which Studio keeps; this device's copy only tells index.html what to paint first. */
export const [theme, paintTheme] = persisted<Theme>(
  "theme",
  { mode: "auto", preset: "studio" },
  true,
);

const systemDark = matchMedia("(prefers-color-scheme: dark)");
const [prefersDark, setPrefersDark] = createSignal(systemDark.matches);
systemDark.addEventListener("change", () => setPrefersDark(systemDark.matches));
export const dark = () => (theme.mode === "auto" ? prefersDark() : theme.mode === "dark");

/** Keeps the root's theme attributes in step; index.html sets them before first paint. */
createRoot(() => {
  createEffect(dark, (on) => {
    document.documentElement.dataset.theme = on ? "dark" : "light";
    document.documentElement.classList.toggle("dark", on);
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", on ? "#000000" : "#ffffff");
  });
  createEffect(
    () => theme.preset,
    (preset) => {
      document.documentElement.dataset.preset = preset;
    },
  );
});
