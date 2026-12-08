// The design-token layer: every colour, radius, spacing step, control size, shadow, glass surface
// and motion value the app uses, and the Appearance knobs that choose between them. Components
// read these through Mantine's theme and the CSS variables below, never as literal values.
import {
  type CSSVariablesResolver,
  type MantineTheme,
  alpha,
  defaultCssVariablesResolver,
  rem,
} from "@mantine/core";
import type { CSSProperties } from "react";

/** Each knob's choices, in the order Appearance lists them. */
export const appearanceChoices = {
  accent: ["studio", "blue", "cyan", "grape", "green", "orange", "pink", "red", "teal", "violet"],
  colourScheme: ["auto", "light", "dark"],
  corners: ["square", "soft", "round"],
  density: ["compact", "standard", "comfortable"],
  layout: ["full", "fixed"],
  motion: ["off", "fast", "standard", "relaxed"],
  theme: ["default", "neutral", "warm", "cool"],
} as const;

export type Appearance = {
  [knob in keyof typeof appearanceChoices]: (typeof appearanceChoices)[knob][number];
};

export const defaultAppearance: Appearance = {
  accent: "studio",
  colourScheme: "auto",
  corners: "soft",
  density: "standard",
  layout: "full",
  motion: "standard",
  theme: "default",
};

/** A theme is a token set: the page surface in each scheme, which glass and raised surfaces mix. */
export const themes = {
  default: { label: "Default", light: "#ffffff", dark: "#09090b" },
  neutral: { label: "Neutral", light: "#f4f4f5", dark: "#111113" },
  warm: { label: "Warm", light: "#faf6ef", dark: "#17130f" },
  cool: { label: "Cool", light: "#f1f5f9", dark: "#0f1720" },
} as const satisfies Record<Appearance["theme"], { label: string; light: string; dark: string }>;

/** Studio's amber accent and its dark greys; the other accents are Mantine's palettes. */
export const palette = {
  studio: [
    "#fff7e6",
    "#ffebc2",
    "#ffdd8f",
    "#ffce5c",
    "#ffc13d",
    "#ffb31a",
    "#e59b09",
    "#bd7d05",
    "#946003",
    "#704802",
  ],
  dark: [
    "#fafafa",
    "#a1a1aa",
    "#71717a",
    "#52525b",
    "#3f3f46",
    "#27272a",
    "#18181b",
    "#111113",
    "#09090b",
    "#050506",
  ],
} as const;

/** The corner radius in rem each Corners choice scales the radius steps from. */
export const cornerRadius = { square: 0, soft: 0.5, round: 0.75 } as const satisfies Record<
  Appearance["corners"],
  number
>;

/**
 * Control heights in px for a fine pointer: form controls (standard buttons and inputs) and bars
 * (icons and compact buttons). Touch screens always use 44 px touch targets.
 */
export const densities = {
  compact: { form: 32, bar: 28 },
  standard: { form: 36, bar: 32 },
  comfortable: { form: 40, bar: 36 },
} as const satisfies Record<Appearance["density"], { form: number; bar: number }>;
export const touchTarget = 44;

export const motionSpeeds = {
  off: 0,
  fast: 100,
  standard: 160,
  relaxed: 260,
} as const satisfies Record<Appearance["motion"], number>;

// Entrances ease out over the motion duration; exits are quicker and accelerate away. A released
// drag carries on from the finger, starting at 1 / 0.58 times its average speed, and slows to a
// stop. None overshoots.
export const easing = {
  enter: "cubic-bezier(0.2, 0, 0, 1)",
  exit: "cubic-bezier(0.4, 0, 1, 1)",
  release: "cubic-bezier(0, 0, 0.58, 1)",
} as const;
export const exitDuration = (duration: number) => Math.round(duration * 0.7);

export const typography = {
  fontFamily: "Geist Variable, system-ui, sans-serif",
  headings: {
    fontFamily: "Geist Variable, system-ui, sans-serif",
    fontWeight: "600",
    sizes: {
      h1: { fontSize: "2.25rem", lineHeight: "2.75rem" },
      h2: { fontSize: "1.875rem", lineHeight: "2.375rem" },
      h3: { fontSize: "1.5rem", lineHeight: "2rem" },
      h4: { fontSize: "1.25rem", lineHeight: "1.875rem" },
    },
  },
};
/**
 * The one spacing scale, on a 4 px grid with a 2 px step for nudges: Mantine's spacing props
 * (`gap="2xs"`) and `--mantine-spacing-*` carry it.
 */
export const spacing = {
  "3xs": ".125rem",
  "2xs": ".25rem",
  xs: ".5rem",
  sm: ".75rem",
  md: "1rem",
  lg: "1.25rem",
  xl: "1.5rem",
};
declare module "@mantine/core" {
  export interface MantineThemeSizesOverride {
    spacing: Record<keyof typeof spacing, string>;
  }
}
/**
 * Icon sizes in px: beside small text, in compact buttons, in buttons and menus, in bar icons, and
 * in the header. Touch screens raise bar icons to `xl`.
 */
export const iconSizes = { xs: 12, sm: 14, md: 16, lg: 18, xl: 20 } as const;
/** Square thumbnails in px: in chips and strips, list rows, and cards. */
export const thumbSizes = { sm: 36, md: 48, lg: 64 } as const;
export const shadows = {
  xs: "0 1px 2px rgb(0 0 0 / .05)",
  sm: "0 1px 3px rgb(0 0 0 / .1), 0 1px 2px rgb(0 0 0 / .06)",
  md: "0 4px 6px rgb(0 0 0 / .1), 0 2px 4px rgb(0 0 0 / .06)",
  lg: "0 12px 32px rgb(0 0 0 / .18), 0 2px 6px rgb(0 0 0 / .08)",
  xl: "0 24px 64px rgb(0 0 0 / .28), 0 4px 12px rgb(0 0 0 / .1)",
};
/** Every action and row menu's width; their icons are `iconSizes.md`. */
export const menuWidth = 220;

// Glass mixes the theme's surface so it keeps its tint; opacity stays high enough for body text
// over bright or busy media.
const glassTokens = (scheme: "light" | "dark", transparency: boolean) => {
  const opacity = transparency ? (scheme === "dark" ? "80%" : "78%") : "100%";
  const lift = scheme === "dark" ? "white 7%" : "white 60%";
  const hover = scheme === "dark" ? "white 13%" : "black 5%";
  const translucent = (colour: string) => `color-mix(in srgb, ${colour} ${opacity}, transparent)`;
  const raised = `color-mix(in srgb, var(--mantine-color-body), ${lift})`;
  return {
    "--studio-glass-chrome": translucent("var(--mantine-color-body)"),
    "--studio-glass-raised": translucent(raised),
    "--studio-glass-solid": raised,
    "--studio-glass-raised-hover": translucent(
      `color-mix(in srgb, var(--mantine-color-body), ${hover})`,
    ),
    // The one hairline for every edge and divider: translucent, so it takes the tint beneath it.
    "--mantine-color-default-border":
      scheme === "dark" ? "rgb(255 255 255 / .1)" : "rgb(0 0 0 / .09)",
  };
};

/** The theme's values as CSS variables, for CSS modules and inline styles. */
export const cssVariablesResolver: CSSVariablesResolver = (theme) => {
  const { appearance, bar, form, motionDuration, transparency } = theme.other as {
    appearance: Appearance;
    bar: number;
    form: string;
    motionDuration: number;
    transparency: boolean;
  };
  const surface = themes[appearance.theme];
  return {
    variables: {
      "--studio-workspace-width": "1600px",
      "--studio-composer-width": "820px",
      "--studio-panel-min-height": "min(6rem, 18dvh)",
      "--studio-popup-width": "25rem",
      "--studio-popup-wide-width": "56rem",
      "--studio-picker-height": "clamp(18rem, calc(100dvh - 440px), 620px)",
      // Bars (toolbars, action rows) take the bar height and list rows at least the form height,
      // both following Density and raised to the touch target on touch screens.
      "--studio-bar-height": rem(bar),
      "--studio-form-height": form,
      // Chips (filters, composer options) sit a step shorter than the bar they live in.
      "--studio-chip-height": `calc(${rem(bar)} - 0.5rem)`,
      ...Object.fromEntries(
        Object.entries(iconSizes).map(([size, px]) => [`--studio-icon-${size}`, rem(px)]),
      ),
      ...Object.fromEntries(
        Object.entries(thumbSizes).map(([size, px]) => [`--studio-thumb-${size}`, rem(px)]),
      ),
      "--studio-motion-duration": `${motionDuration}ms`,
      "--studio-motion-exit": `${exitDuration(motionDuration)}ms`,
      "--studio-ease-enter": easing.enter,
      "--studio-ease-exit": easing.exit,
      "--studio-scroll-behavior": motionDuration ? "smooth" : "auto",
      "--studio-glass-filter": transparency ? "blur(24px) saturate(1.5)" : "none",
      // Page layers under Mantine's header (app), dialogs (modal) and popups (popover): sticky
      // toolbars, then controls floating over the page, then the composer dock over the header.
      "--studio-z-sticky": "5",
      "--studio-z-float": "6",
      "--studio-z-dock": "calc(var(--mantine-z-index-app) + 1)",
      "--mantine-primary-color-filled-hover": alpha("var(--mantine-primary-color-filled)", 0.9),
    },
    // Mantine sets its placeholder per scheme, so each scheme restates it.
    dark: {
      "--mantine-color-placeholder": "var(--mantine-color-dimmed)",
      "--mantine-color-body": surface.dark,
      "--mantine-color-default": "#18181b",
      "--mantine-color-default-hover": "#27272a",
      "--mantine-color-dimmed":
        "color-mix(in srgb, var(--mantine-color-dark-1), var(--mantine-color-dark-0) 45%)",
      // Mantine's dark light-variant red is near white, so a subtle Delete lost its colour.
      "--mantine-color-red-light-color": "var(--mantine-color-red-4)",
      ...glassTokens("dark", transparency),
    },
    light: {
      "--mantine-color-placeholder": "var(--mantine-color-dimmed)",
      "--mantine-color-body": surface.light,
      "--mantine-color-default": "#ffffff",
      "--mantine-color-default-hover": "#f4f4f5",
      "--mantine-color-dimmed": "var(--mantine-color-gray-7)",
      // Coloured text and links take the text shade of light buttons; the filled shade is too pale
      // to read on a light surface.
      "--mantine-color-anchor": "var(--mantine-primary-color-light-color)",
      ...Object.fromEntries(
        Object.keys(theme.colors).map((name) => [
          `--mantine-color-${name}-text`,
          `var(--mantine-color-${name}-light-color)`,
        ]),
      ),
      ...glassTokens("light", transparency),
    },
  };
};

// Mantine sets scheme variables on the root only, so a surface that stays dark in either scheme
// (Dream's fullscreen stage) restates them beside its data-mantine-color-scheme="dark".
export const darkScheme = (theme: MantineTheme) =>
  ({
    colorScheme: "dark",
    ...defaultCssVariablesResolver(theme).dark,
    ...cssVariablesResolver(theme).dark,
  }) as CSSProperties;
