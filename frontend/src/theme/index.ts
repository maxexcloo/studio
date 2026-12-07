// Studio's Mantine theme: the token layer (tokens.ts) applied to Mantine's own scales, and the
// component defaults that consume it. Adapted from MantineHub's exported Shadcn theme (MIT,
// RubixCube Innovations), keeping keyboard focus, standard palette lengths and the amber accent.
import { createTheme, rem } from "@mantine/core";

import { controls } from "./controls";
import { overlays } from "./overlays";
import {
  type Appearance,
  cornerRadius,
  densities,
  easing,
  exitDuration,
  palette,
  shadows,
  spacing,
  touchTarget,
  typography,
} from "./tokens";

export const motionTransition = (duration: number) => ({
  duration,
  exitDuration: exitDuration(duration),
  timingFunction: easing.enter,
});

/** What the component defaults derive from: the knobs, the device and the motion setting. */
export type ThemeContext = ReturnType<typeof themeContext>;

function themeContext(appearance: Appearance, motionDuration: number, touch: boolean) {
  const density = densities[appearance.density];
  // Two control densities: form controls and bars; touch screens raise both to touch targets.
  const form = rem(touch ? touchTarget : density.form);
  const bar = touch ? touchTarget : density.bar;
  // Anchored overlays rise a little and scale up as they open.
  const rise = "translateY(var(--studio-overlay-rise, 0px))";
  const raise = {
    in: { opacity: 1, transform: "translateY(0) scale(1)" },
    out: { opacity: 0, transform: `${rise} scale(var(--studio-overlay-scale, 0.98))` },
    transitionProperty: "transform, opacity",
  };
  // A lasting identity matrix on a full-screen scroller with sticky children flickers on iOS.
  const dialogRaise = { ...raise, in: { ...raise.in, transform: "none" } };
  const transitionProps = motionTransition(motionDuration);
  return {
    bar,
    controlMotion: {
      transitionDuration: "var(--studio-motion-duration)",
      transitionTimingFunction: "var(--studio-ease-enter)",
    },
    dialogTransition: { ...transitionProps, transition: dialogRaise },
    form,
    /** The height a size takes: `md` is a form control; small and compact sizes are bars. */
    height: (size: unknown) =>
      size === "md"
        ? form
        : size === "xs" || size === "sm" || String(size).startsWith("compact")
          ? rem(bar)
          : undefined,
    motionDuration,
    popupTransition: { ...transitionProps, transition: raise },
    /** Option rows are touch targets on touch screens. */
    target: touch ? { minHeight: bar } : {},
    touch,
    transitionProps,
  };
}

export function studioTheme(
  appearance: Appearance,
  {
    motionDuration,
    touch,
    transparency,
  }: { motionDuration: number; touch: boolean; transparency: boolean },
) {
  const context = themeContext(appearance, motionDuration, touch);
  const radius = cornerRadius[appearance.corners];
  return createTheme({
    primaryColor: appearance.accent,
    // Match both schemes so contrast resolves against the displayed accent shade.
    primaryShade: 5,
    autoContrast: true,
    respectReducedMotion: true,
    luminanceThreshold: 0.179,
    focusRing: "auto",
    colors: { studio: [...palette.studio], dark: [...palette.dark] },
    ...typography,
    defaultRadius: "sm",
    radius: {
      xs: `${radius / 2}rem`,
      sm: `${radius}rem`,
      md: `${radius * 1.5}rem`,
      lg: `${radius * 2}rem`,
      xl: `${radius * 3}rem`,
    },
    spacing,
    shadows,
    cursorType: "pointer",
    activeClassName: "",
    other: { appearance, bar: context.bar, form: context.form, motionDuration, transparency },
    // One size and emphasis scale (frontend/AGENTS.md › Theme & Layout). Standard controls take these defaults;
    // compact surfaces (rows, toolbars, chip rails, popover forms) step down one tier.
    // Typed plain objects rather than `Component.extend()`, which would load every component the
    // theme styles with the page.
    components: { ...controls(context), ...overlays(context) },
  });
}

export { darkScheme, easing, iconSizes, menuWidth, thumbSizes } from "./tokens";
export { popupMiddlewares } from "./overlays";

// A full-screen drawer rises a little like a full-screen dialog, rather than sliding its whole
// height over a backdrop that doesn't fade.
export const fullScreenRise = {
  in: { transform: "none" },
  out: { transform: "translateY(var(--studio-overlay-rise, 0px))" },
  transitionProperty: "transform",
};
