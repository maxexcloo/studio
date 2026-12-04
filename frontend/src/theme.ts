import {
  ActionBar,
  ActionIcon,
  AppShell,
  Badge,
  Button,
  type CSSProperties,
  type CSSVariablesResolver,
  Card,
  Checkbox,
  CloseButton,
  Collapse,
  Combobox,
  ComboboxPopover,
  Divider,
  Drawer,
  DrawerContent,
  DrawerRoot,
  type DrawerRootProps,
  FloatingIndicator,
  Input,
  type MantineTheme,
  Menu,
  Modal,
  ModalContent,
  MultiSelect,
  NavLink,
  Notification,
  Paper,
  PasswordInput,
  Popover,
  Radio,
  ScrollArea,
  SegmentedControl,
  Select,
  Slider,
  Switch,
  Table,
  Tabs,
  Tooltip,
  alpha,
  createTheme,
  defaultCssVariablesResolver,
  getDefaultZIndex,
  rem,
} from "@mantine/core";
import { ChevronDown } from "lucide-react";
import { type ComponentPropsWithRef, createElement } from "react";

import type { Appearance } from "../../shared/appearance";
import { FullScreenContent } from "./ui/FullScreenLayer";
import { PopupRoot } from "./ui/PopupRoot";

import classes from "./theme.module.css";

const chevron = createElement(ChevronDown, { size: 16 });
// The keyboard's current option takes the light selection tint, as chosen chips and segments do.
const option = { option: classes.option };

// Adapted from MantineHub's exported Shadcn theme (MIT, RubixCube Innovations).
// https://github.com/RubixCube-Innovations/mantine-theme-builder/tree/main/src/themes/shadcn
// Retain keyboard focus, standard Mantine palette lengths and Studio's amber accent.

export type Background = Appearance["background"];
export const backgrounds = {
  default: { label: "Default", light: "#ffffff", dark: "#09090b" },
  neutral: { label: "Neutral", light: "#f4f4f5", dark: "#111113" },
  warm: { label: "Warm", light: "#faf6ef", dark: "#17130f" },
  cool: { label: "Cool", light: "#f1f5f9", dark: "#0f1720" },
} as const satisfies Record<Background, { label: string; light: string; dark: string }>;
/** Every action and row menu's width; their icons are 16px. */
export const menuWidth = 220;
/** Popups flip and shift to stay 12 px inside the screen. */
export const popupMiddlewares = { flip: true, shift: { padding: 12, crossAxis: true } };
export type MotionSpeed = Appearance["motion"];
export const motionSpeeds = {
  off: 0,
  fast: 100,
  standard: 160,
  relaxed: 260,
} as const satisfies Record<MotionSpeed, number>;
// Entrances ease out over the motion duration; exits are quicker and accelerate away. A released
// drag carries on from the finger, starting at 1 / 0.58 times its average speed, and slows to a
// stop. None overshoots. CSS reads enter and exit as --studio-ease-enter/-exit and
// --studio-motion-exit.
export const easing = {
  enter: "cubic-bezier(0.2, 0, 0, 1)",
  exit: "cubic-bezier(0.4, 0, 1, 1)",
  release: "cubic-bezier(0, 0, 0.58, 1)",
} as const;
const exitDuration = (duration: number) => Math.round(duration * 0.7);
export const motionTransition = (duration: number) => ({
  duration,
  exitDuration: exitDuration(duration),
  timingFunction: easing.enter,
});
const controlMotion = {
  transitionDuration: "var(--studio-motion-duration)",
  transitionTimingFunction: "var(--studio-ease-enter)",
};
// Anchored overlays keep a consistent containing block for their nested dropdowns in WebKit.
const rise = "translateY(var(--studio-overlay-rise, 0px))";
const raise = {
  in: { opacity: 1, transform: "translateY(0) scale(1)" },
  out: { opacity: 0, transform: `${rise} scale(var(--studio-overlay-scale, 0.98))` },
  transitionProperty: "transform, opacity",
};
// A lasting identity matrix on a full-screen scroller with sticky children flickers on iOS.
const dialogRaise = { ...raise, in: { ...raise.in, transform: "none" } };
// A full-screen drawer rises a little like a full-screen dialog, rather than sliding its whole height
// over a backdrop that doesn't fade (theme.module.css).
export const fullScreenRise = {
  in: { transform: "none" },
  out: { transform: rise },
  transitionProperty: "transform",
};
export type Rounding = Appearance["rounding"];

const dropdown = {
  borderColor: "var(--mantine-color-default-border)",
  "--popover-border-color": "var(--mantine-color-default-border)",
  boxShadow: "var(--mantine-shadow-lg)",
} as CSSProperties;
// Title rows sit on their surface; dialogs scroll only their body beneath them.
const overlayHeader = { background: "transparent" } satisfies CSSProperties;
const overlayTitle = { fontWeight: 600 } satisfies CSSProperties;
// A drawer that reaches the top of the screen keeps clear of the status bar in the installed app,
// and one at a side clear of the notch when the phone is held sideways.
const drawerInsets = ({ position = "left", size }: DrawerRootProps): CSSProperties => ({
  ...((position !== "bottom" || size === "100%") && { paddingTop: "var(--studio-safe-top)" }),
  ...(position === "left" && { paddingLeft: "var(--studio-safe-left)" }),
  ...(position === "right" && { paddingRight: "var(--studio-safe-right)" }),
});
// A closing dialog or drawer lets presses through to what it reveals while it fades out.
const fading = (opened: boolean): CSSProperties => (opened ? {} : { pointerEvents: "none" });
const fullScreenContent = {
  renderRoot: (props: ComponentPropsWithRef<"section">) => createElement(FullScreenContent, props),
} as Record<string, unknown>;

export function studioTheme({
  primaryColor,
  rounding,
  background,
  motionDuration,
  touch,
  transparency,
}: {
  primaryColor: string;
  rounding: Rounding;
  background: Background;
  motionDuration: number;
  /** A coarse pointer (phones and tablets): controls are touch targets and tooltips stay off. */
  touch: boolean;
  transparency: boolean;
}) {
  // Two control densities: form controls (standard Button and inputs) and bars (icons, and the
  // stepped-down compact sizes); touch screens raise both to 44 px touch targets.
  const form = rem(touch ? 44 : 36);
  const bar = touch ? 44 : 32;
  const target = touch ? { minHeight: bar } : {};
  const height = (size: unknown) =>
    size === "md"
      ? form
      : size === "xs" || size === "sm" || String(size).startsWith("compact")
        ? rem(bar)
        : undefined;
  const radius = rounding === "square" ? 0 : rounding === "round" ? 0.75 : 0.5;
  const transitionProps = motionTransition(motionDuration);
  const popupTransition = { ...transitionProps, transition: raise };
  const dialogTransition = { ...transitionProps, transition: dialogRaise };
  return createTheme({
    primaryColor,
    // Match both schemes so contrast resolves against the displayed amber shade.
    primaryShade: 5,
    autoContrast: true,
    respectReducedMotion: true,
    luminanceThreshold: 0.179,
    focusRing: "auto",
    colors: {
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
    },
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
    defaultRadius: "sm",
    radius: {
      xs: `${radius / 2}rem`,
      sm: `${radius}rem`,
      md: `${radius * 1.5}rem`,
      lg: `${radius * 2}rem`,
      xl: `${radius * 3}rem`,
    },
    spacing: { xs: ".625rem", sm: ".75rem", md: "1rem", lg: "1.25rem", xl: "1.5rem" },
    shadows: {
      xs: "0 1px 2px rgb(0 0 0 / .05)",
      sm: "0 1px 3px rgb(0 0 0 / .1), 0 1px 2px rgb(0 0 0 / .06)",
      md: "0 4px 6px rgb(0 0 0 / .1), 0 2px 4px rgb(0 0 0 / .06)",
      lg: "0 12px 32px rgb(0 0 0 / .18), 0 2px 6px rgb(0 0 0 / .08)",
      xl: "0 24px 64px rgb(0 0 0 / .28), 0 4px 12px rgb(0 0 0 / .1)",
    },
    cursorType: "pointer",
    activeClassName: "",
    other: { background, motionDuration, transparency },
    // One size and emphasis scale (frontend/AGENTS.md › Theme & Layout). Standard controls take these
    // defaults; compact surfaces (rows, toolbars, chip rails, popover forms) step down one tier.
    components: {
      ActionBar: ActionBar.extend({ defaultProps: { transitionProps: popupTransition } }),
      // Icons take the bar density; the radius follows the Corners setting. Default
      // icons take the glass fill without a backdrop blur of their own: tiles and the viewer show
      // dozens at once, and each blur layer stalls rendering on slow phones.
      ActionIcon: ActionIcon.extend({
        classNames: (_theme, props) => ({
          root: `${classes.actionIcon} ${touch && props.size === bar ? classes.phoneIcons : ""}`,
        }),
        defaultProps: { size: bar, radius: "xl" },
        styles: { icon: controlMotion },
        vars: (_theme, props) => ({
          root: {
            // Touch screens raise the compact icon sizes to the touch target too.
            ...(touch && (props.size === "xs" || props.size === "sm") && { "--ai-size": rem(bar) }),
            ...(props.variant === "default" && {
              "--ai-bg": "var(--studio-glass-raised)",
              "--ai-hover": "var(--studio-glass-raised-hover)",
              "--ai-bd": "1px solid var(--mantine-color-default-border)",
            }),
          },
        }),
      }),
      AppShell: AppShell.extend({
        classNames: {
          header: classes.shellHeader,
          aside: classes.chromeGlass,
          footer: classes.chromeGlass,
          navbar: classes.chromeGlass,
        },
        styles: {
          root: {
            "--app-shell-border-color": "var(--mantine-color-default-border)",
          } as CSSProperties,
        },
      }),
      // Status pills are light; filled colour is for the one primary action in a view. Labels keep
      // their Title Case instead of Mantine's upper case.
      // A linked badge (a caption tag) is a touch target on touch screens.
      Badge: Badge.extend({
        classNames: touch ? { root: classes.touchBadge } : {},
        defaultProps: { variant: "light", tt: "none" },
        vars: (_theme, { color, variant }) => ({
          root:
            color === "green" && variant === "light"
              ? {
                  "--badge-color":
                    "light-dark(color-mix(in srgb, var(--mantine-color-green-9), black 25%), var(--mantine-color-green-light-color))",
                }
              : {},
        }),
      }),
      Button: Button.extend({
        classNames: (_theme, props) => ({
          root: `${classes.button} ${touch && height(props.size) ? classes.phoneIcons : ""} ${String(props.size).startsWith("compact") ? classes.compact : ""}`,
        }),
        defaultProps: { size: "md", fw: 500, autoContrast: true },
        // A touch button is at least as wide as it is tall (All, Clear).
        styles: (_theme, props) => ({
          inner: controlMotion,
          root: touch && height(props.size) ? { minWidth: bar } : {},
        }),
        vars: (_theme, props) => ({ root: { "--button-height": height(props.size) } }),
      }),
      // Content cards share one corner, as the panels around them do.
      Card: Card.extend({ defaultProps: { radius: "md" } }),
      Checkbox: Checkbox.extend({ styles: { input: controlMotion, icon: controlMotion } }),
      // Close buttons of dialogs, drawers and sheets are touch targets on touch screens.
      CloseButton: CloseButton.extend({
        vars: () => ({ root: touch ? { "--cb-size": rem(bar), "--cb-icon-size": rem(20) } : {} }),
      }),
      // Expanding sections share the motion setting.
      Collapse: Collapse.extend({
        defaultProps: {
          transitionDuration: motionDuration,
          transitionTimingFunction: easing.enter,
        },
      }),
      // Option rows are touch targets on touch screens: Recent Prompts here, the chips' lists
      // (ComboboxPopover) next, and Select and MultiSelect below.
      Combobox: Combobox.extend({ classNames: option, styles: { option: target } }),
      ComboboxPopover: ComboboxPopover.extend({
        classNames: option,
        defaultProps: { withCheckIcon: true, checkIconPosition: "right" },
        styles: { option: target },
      }),
      // A drawer's content is its scroller; a full-height one is a full-screen surface.
      Divider: Divider.extend({ classNames: { root: classes.hairline } }),
      Drawer: Drawer.extend({
        classNames: (_theme, props) => ({
          content: [
            props.size === "100%" && classes.fullScreen,
            !props.opened && classes.closedLayer,
          ]
            .filter(Boolean)
            .join(" "),
          overlay: props.size === "100%" ? classes.fullScreenOverlay : undefined,
        }),
        styles: (_theme, props) => ({
          content: {
            "--studio-return-layer-focus": props.returnFocus === false ? undefined : 1,
            ...fading(props.opened),
            ...drawerInsets(props),
            overscrollBehavior: "contain",
          },
          header: overlayHeader,
          overlay: fading(props.opened),
          title: overlayTitle,
        }),
      }),
      // On the parts, so a compound Drawer (a header with its own actions) shares them.
      DrawerContent: DrawerContent.extend({ defaultProps: fullScreenContent }),
      DrawerOverlay: { defaultProps: { backgroundOpacity: 0.4 } },
      DrawerRoot: DrawerRoot.extend({
        defaultProps: { transitionProps },
        styles: (_theme, props) => ({
          content: { ...drawerInsets(props), overscrollBehavior: "contain" },
        }),
      }),
      // Selection indicators slide between items with the shared motion.
      FloatingIndicator: FloatingIndicator.extend({
        defaultProps: { transitionDuration: motionDuration },
        styles: { root: { transitionTimingFunction: easing.enter } },
      }),
      Input: Input.extend({
        classNames: { input: classes.input, wrapper: classes.inputWrapper },
        defaultProps: { size: "md" },
        styles: { input: controlMotion },
        vars: (_theme, props) => ({ wrapper: { "--input-height": height(props.size) } }),
      }),
      // Menus scroll within the viewport when their options outgrow it.
      Menu: Menu.extend({
        defaultProps: {
          transitionProps: popupTransition,
          middlewares: { ...popupMiddlewares, size: { padding: 12 } },
        },
        classNames: { dropdown: `${classes.menuDropdown} ${classes.solidSurface}` },
        styles: {
          dropdown,
          item: { minHeight: touch ? bar : 36 },
        },
      }),
      // Dialogs sit centred on a raised plane: a dimmed backdrop (a blur there halves the frame
      // rate), a clear border and a deep shadow. Full-screen dialogs (the viewer, phone panels) fill
      // the viewport instead.
      Modal: Modal.extend({
        defaultProps: {
          centered: true,
          closeButtonProps: { "aria-label": "Close" },
          overlayProps: { backgroundOpacity: 0.55 },
          transitionProps: dialogTransition,
          radius: "lg",
          size: "lg",
        },
        classNames: (_theme, props) => {
          // The viewer draws its own see-through backdrop and fades in over the page.
          const solidScreen = props.fullScreen && props.variant !== "viewer";
          return {
            content: [
              classes.dialogContent,
              solidScreen && classes.fullScreen,
              !props.opened && classes.closedLayer,
            ]
              .filter(Boolean)
              .join(" "),
            overlay: solidScreen ? classes.fullScreenOverlay : undefined,
            body: [
              classes.dialogBody,
              !props.fullScreen &&
                props.size !== "xs" &&
                props.size !== "sm" &&
                props.variant !== "compact" &&
                classes.roomyDialogBody,
            ]
              .filter(Boolean)
              .join(" "),
          };
        },
        // The body scrolls under a fixed title row, so a table's rows and sort header never pass
        // under the title, as they would with Mantine's sticky header over a scrolling content.
        styles: (_theme, props) => ({
          content: {
            "--studio-return-layer-focus": props.returnFocus === false ? undefined : 1,
            display: "flex",
            flexDirection: "column",
            ...fading(props.opened),
            ...(props.fullScreen
              ? {}
              : {
                  border: "1px solid var(--mantine-color-default-border)",
                  boxShadow: "var(--mantine-shadow-xl)",
                }),
          },
          body: {
            flex: "1 1 auto",
            overflowY: "auto",
            overscrollBehavior: "contain",
          },
          header: overlayHeader,
          overlay: fading(props.opened),
          title: overlayTitle,
        }),
      }),
      // Compound modals share the Modal styles and take their default props from their own Root.
      ModalContent: ModalContent.extend({ defaultProps: fullScreenContent }),
      ModalRoot: { defaultProps: { transitionProps: dialogTransition } },
      NavLink: NavLink.extend({
        styles: { root: { borderRadius: "var(--mantine-radius-md)", ...target } },
      }),
      // A small solid banner on one line, readable over the header it drops onto; a failure marks
      // its colour with a dot.
      Notification: Notification.extend({
        classNames: (_theme, props) => ({
          root: `${classes.notification} ${props.color ? classes.alert : ""}`,
        }),
        defaultProps: {
          withBorder: true,
          closeButtonProps: { "aria-label": "Dismiss Notification" },
        },
        styles: {
          root: {
            background: "var(--studio-glass-solid)",
            borderColor: "var(--mantine-color-default-border)",
            boxShadow: "var(--mantine-shadow-md)",
          },
        },
      }),
      // Paper also renders Card, Dialog, ActionBar and Modal/Drawer content.
      Paper: Paper.extend({
        classNames: { root: classes.glass },
        styles: {
          root: { "--paper-border-color": "var(--mantine-color-default-border)" },
        },
      }),
      // Popover also renders Menu and Combobox dropdowns (Select, Autocomplete and similar).
      // Fixed positioning keeps a popup anchored to fixed chrome (header, composer) still while the
      // page scrolls, instead of scrolling away and being pulled back a frame later.
      // The show/hide toggle is a touch target too.
      PasswordInput: PasswordInput.extend({
        vars: () => ({ root: touch ? { "--psi-button-size": rem(bar) } : {} }),
      }),
      // Outside presses close popups through ui/popupClicks.ts; Mantine's own check runs on
      // mousedown alone, which a tap also sends, so a touch's start stays the scroll lock's.
      Popover: Popover.extend({
        defaultProps: {
          clickOutsideEvents: ["mousedown"],
          floatingStrategy: "fixed",
          middlewares: popupMiddlewares,
          transitionProps: popupTransition,
        },
        classNames: { dropdown: classes.glass },
        styles: { dropdown },
      }),
      // Every popover, menu and combobox dropdown renders PopoverDropdown; `data-popup` marks them
      // for the shared outside-click rule (ui/popupClicks.ts) and their transform origin.
      PopoverDropdown: Popover.Dropdown.extend({
        defaultProps: {
          "data-popup": true,
          renderRoot: (props: ComponentPropsWithRef<"div">) => createElement(PopupRoot, props),
        } as Record<string, unknown>,
      }),
      Radio: Radio.extend({ styles: { radio: controlMotion, icon: controlMotion } }),
      ScrollArea: ScrollArea.extend({
        defaultProps: { type: "never" },
        styles: (_theme, props) => ({
          content: { minWidth: props.scrollbars === "y" ? 0 : undefined },
        }),
      }),
      // Vertical panels must shrink to their viewport instead of long labels' min-content width.
      ScrollAreaAutosize: ScrollArea.Autosize.extend({
        defaultProps: { scrollbars: "y", type: "never" },
      }),
      // The sliding indicator alone marks the choice; separators between items flicker and fade
      // unevenly beside it.
      SegmentedControl: SegmentedControl.extend({
        classNames: { root: classes.segmented, label: classes.segmentLabel },
        defaultProps: {
          // Compact text everywhere; its height follows the bar density below.
          size: "sm",
          withItemsBorders: false,
          transitionDuration: motionDuration,
          transitionTimingFunction: easing.enter,
        },
        // Its choices fill its height (theme.module.css) inside whatever padding it has.
        styles: {
          control: { height: "100%" },
          label: {
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            height: "100%",
            paddingBlock: 0,
          },
        },
      }),
      // Every control that opens a picker shows ▾, as the chips do (frontend/AGENTS.md › UI Patterns).
      // A chosen option shows a check after its name in every list (frontend/AGENTS.md › Actions & Menus).
      MultiSelect: MultiSelect.extend({
        classNames: option,
        defaultProps: { withCheckIcon: true, checkIconPosition: "right", rightSection: chevron },
        styles: { option: target },
      }),
      // A Select without search is a button in effect: its read-only text takes no selection, so a
      // tap on a phone doesn't raise the selection or autofill bar.
      Select: Select.extend({
        classNames: option,
        defaultProps: {
          withCheckIcon: true,
          checkIconPosition: "right",
          rightSection: chevron,
          autoComplete: "off",
        },
        styles: (_theme, props) => ({
          option: target,
          input: props.searchable
            ? {}
            : {
                userSelect: "none",
                WebkitUserSelect: "none",
                WebkitTouchCallout: "none",
                caretColor: "transparent",
              },
        }),
      }),
      Slider: Slider.extend({ styles: { thumb: controlMotion } }),
      Switch: Switch.extend({
        classNames: { track: classes.switchTrack },
        styles: {
          thumb: { ...controlMotion, borderColor: "var(--mantine-color-default-border)" },
          track: { ...controlMotion, borderColor: "var(--mantine-color-default-border)" },
          trackLabel: controlMotion,
        },
      }),
      // A sort header is a touch target on touch screens (ui/DataTable.tsx). Digits keep one
      // width, so changing counts and progress don't resize columns.
      Table: Table.extend({
        classNames: { table: classes.hairline, ...(touch && { th: classes.touchHeader }) },
        styles: { table: { fontVariantNumeric: "tabular-nums" } },
      }),
      // Tabs stay on one row, scrolling sideways where they outgrow it.
      Tabs: Tabs.extend({
        classNames: { root: classes.hairline },
        styles: {
          list: { flexWrap: "nowrap", overflowX: "auto", overscrollBehaviorX: "contain" },
          tab: { flexShrink: 0 },
        },
      }),
      // A tapped tooltip lingers on touch, so touch screens show none, whatever a call's `disabled`.
      Tooltip: Tooltip.extend({
        classNames: { tooltip: touch ? classes.touchTooltip : classes.glass },
        // Above every layer, the bare viewer over dialogs included.
        defaultProps: { transitionProps, disabled: touch, zIndex: getDefaultZIndex("max") },
        styles: {
          tooltip: {
            "--tooltip-bg": "var(--studio-glass-raised)",
            "--tooltip-color": "var(--mantine-color-text)",
            border: "1px solid var(--mantine-color-default-border)",
            boxShadow: "var(--mantine-shadow-md)",
          } as CSSProperties,
        },
      }),
    },
  });
}

// Glass mixes the selected background so surfaces keep its tint; opacity stays high enough for
// body text over bright or busy media.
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
    // The one hairline for every edge and divider: translucent, so it takes the tint of the
    // background and surface beneath it.
    "--mantine-color-default-border":
      scheme === "dark" ? "rgb(255 255 255 / .1)" : "rgb(0 0 0 / .09)",
  };
};

export const cssVariablesResolver: CSSVariablesResolver = (theme) => {
  const background = backgrounds[theme.other.background as Background];
  const transparency = theme.other.transparency as boolean;
  return {
    variables: {
      "--studio-workspace-width": "1600px",
      "--studio-composer-width": "820px",
      "--studio-panel-min-height": "min(6rem, 18dvh)",
      "--studio-popup-width": "25rem",
      "--studio-popup-wide-width": "56rem",
      "--studio-picker-height": "clamp(18rem, calc(100dvh - 440px), 620px)",
      "--studio-motion-duration": `${theme.other.motionDuration}ms`,
      "--studio-motion-exit": `${exitDuration(theme.other.motionDuration)}ms`,
      "--studio-ease-enter": easing.enter,
      "--studio-ease-exit": easing.exit,
      "--studio-scroll-behavior": theme.other.motionDuration ? "smooth" : "auto",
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
      "--mantine-color-body": background.dark,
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
      "--mantine-color-body": background.light,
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
