// Defaults for surfaces and layers: the shell, dialogs, drawers, popups, menus, banners and tips.
import {
  type ActionBarFactory,
  type AppShellFactory,
  type CSSProperties,
  type DrawerFactory,
  type DrawerRootProps,
  type ExtendComponent,
  type MantineTheme,
  type MenuFactory,
  type ModalFactory,
  type NotificationFactory,
  type PaperFactory,
  type PopoverFactory,
  type TooltipFactory,
  getDefaultZIndex,
} from "@mantine/core";
import { type ComponentPropsWithRef, createElement } from "react";

import { FullScreenContent } from "../ui/FullScreenLayer";
import { PopupRoot } from "../ui/PopupRoot";
import type { ThemeContext } from "./index";

import classes from "./surfaces.module.css";

/** Popups flip and shift to stay 12 px inside the screen. */
export const popupMiddlewares = { flip: true, shift: { padding: 12, crossAxis: true } };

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
const join = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(" ");

export const overlays = ({
  dialogTransition,
  popupTransition,
  touch,
  transitionProps,
}: ThemeContext) => ({
  ActionBar: {
    defaultProps: { transitionProps: popupTransition },
  } satisfies ExtendComponent<ActionBarFactory>,
  AppShell: {
    classNames: {
      header: classes.shellHeader,
      aside: classes.chromeGlass,
      footer: classes.chromeGlass,
      navbar: classes.chromeGlass,
    },
    styles: {
      root: { "--app-shell-border-color": "var(--mantine-color-default-border)" } as CSSProperties,
    },
  } satisfies ExtendComponent<AppShellFactory>,
  // A drawer's content is its scroller; a full-height one is a full-screen surface.
  Drawer: {
    classNames: (_theme, props) => ({
      content: join(
        props.size === "100%" && classes.fullScreen,
        !props.opened && classes.closedLayer,
      ),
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
  } satisfies ExtendComponent<DrawerFactory>,
  // On the parts, so a compound Drawer (a header with its own actions) shares them.
  DrawerContent: { defaultProps: fullScreenContent },
  DrawerOverlay: { defaultProps: { backgroundOpacity: 0.4 } },
  DrawerRoot: {
    defaultProps: { transitionProps },
    styles: (_theme: MantineTheme, props: DrawerRootProps) => ({
      content: { ...drawerInsets(props), overscrollBehavior: "contain" },
    }),
  },
  // Menus scroll within the viewport when their options outgrow it.
  Menu: {
    defaultProps: {
      transitionProps: popupTransition,
      middlewares: { ...popupMiddlewares, size: { padding: 12 } },
    },
    classNames: { dropdown: `${classes.menuDropdown} ${classes.solidSurface}` },
    styles: { dropdown, item: { minHeight: "var(--studio-form-height)" } },
  } satisfies ExtendComponent<MenuFactory>,
  // Dialogs sit centred on a raised plane: a dimmed backdrop (a blur there halves the frame rate),
  // a clear border and a deep shadow. Full-screen dialogs fill the viewport instead.
  Modal: {
    defaultProps: {
      // A dialog's header is not a second page banner.
      attributes: { header: { role: "none" } },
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
        content: join(
          classes.dialogContent,
          solidScreen && classes.fullScreen,
          !props.opened && classes.closedLayer,
        ),
        overlay: solidScreen ? classes.fullScreenOverlay : undefined,
        inner: classes.dialogInner,
        body: join(
          classes.dialogBody,
          !props.fullScreen &&
            props.size !== "xs" &&
            props.size !== "sm" &&
            props.variant !== "compact" &&
            classes.roomyDialogBody,
        ),
      };
    },
    // The body scrolls under a fixed title row, so a table's rows never pass under the title.
    styles: (_theme, props) => ({
      content: {
        "--studio-return-layer-focus": props.returnFocus === false ? undefined : 1,
        display: "flex",
        flexDirection: "column",
        ...fading(props.opened),
        ...(!props.fullScreen && {
          border: "1px solid var(--mantine-color-default-border)",
          boxShadow: "var(--mantine-shadow-xl)",
        }),
      },
      body: { flex: "1 1 auto", overflowY: "auto", overscrollBehavior: "contain" },
      header: overlayHeader,
      overlay: fading(props.opened),
      title: overlayTitle,
    }),
  } satisfies ExtendComponent<ModalFactory>,
  // Compound modals share the Modal styles and take their default props from their own Root.
  ModalContent: { defaultProps: fullScreenContent },
  ModalRoot: { defaultProps: { transitionProps: dialogTransition } },
  // A small solid banner on one line, readable over the header it drops onto; a failure marks its
  // colour with a dot.
  Notification: {
    classNames: (_theme, props) => ({
      root: `${classes.notification} ${props.color ? classes.alert : ""}`,
    }),
    defaultProps: { withBorder: true, closeButtonProps: { "aria-label": "Dismiss Notification" } },
    styles: {
      root: {
        background: "var(--studio-glass-solid)",
        borderColor: "var(--mantine-color-default-border)",
        boxShadow: "var(--mantine-shadow-md)",
      },
    },
  } satisfies ExtendComponent<NotificationFactory>,
  // Paper also renders Card, Dialog, ActionBar and Modal/Drawer content.
  Paper: {
    classNames: { root: classes.glass },
    styles: { root: { "--paper-border-color": "var(--mantine-color-default-border)" } },
  } satisfies ExtendComponent<PaperFactory>,
  // Popover also renders Menu and Combobox dropdowns. Fixed positioning keeps a popup anchored to
  // fixed chrome still while the page scrolls. Outside presses close popups through
  // ui/popupClicks.ts; Mantine's own check runs on mousedown alone, which a tap also sends.
  Popover: {
    defaultProps: {
      clickOutsideEvents: ["mousedown"],
      floatingStrategy: "fixed",
      middlewares: popupMiddlewares,
      ...(touch && {
        withOverlay: true,
        overlayProps: { backgroundOpacity: 0, fixed: true, zIndex: 299 },
      }),
      transitionProps: popupTransition,
    },
    classNames: { dropdown: classes.glass },
    styles: { dropdown },
  } satisfies ExtendComponent<PopoverFactory>,
  // Every popover, menu and combobox dropdown renders PopoverDropdown; `data-popup` marks them
  // for the shared outside-click rule (ui/popupClicks.ts) and their transform origin.
  PopoverDropdown: {
    defaultProps: {
      "data-popup": true,
      renderRoot: (props: ComponentPropsWithRef<"div">) => createElement(PopupRoot, props),
    } as Record<string, unknown>,
  },
  // A tapped tooltip lingers on touch, so touch screens show none, whatever a call's `disabled`.
  Tooltip: {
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
  } satisfies ExtendComponent<TooltipFactory>,
});
