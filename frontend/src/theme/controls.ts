// Defaults for controls: buttons, icons, inputs, choices, lists and tables.
import {
  type ActionIconFactory,
  type BadgeFactory,
  type ButtonFactory,
  type CardFactory,
  type CheckboxFactory,
  type CloseButtonFactory,
  type CollapseFactory,
  type ComboboxFactory,
  type ComboboxPopoverFactory,
  type DividerFactory,
  type ExtendComponent,
  type FloatingIndicatorFactory,
  type InputFactory,
  type MultiSelectFactory,
  type NavLinkFactory,
  type PasswordInputFactory,
  type RadioFactory,
  type ScrollAreaAutosizeProps,
  type ScrollAreaFactory,
  type SegmentedControlFactory,
  type SelectFactory,
  type SliderFactory,
  type SwitchFactory,
  type TableFactory,
  type TabsFactory,
  rem,
} from "@mantine/core";
import { ChevronDown } from "lucide-react";
import { createElement } from "react";

import type { ThemeContext } from "./index";
import { easing, iconSizes } from "./tokens";

import classes from "./controls.module.css";

const chevron = createElement(ChevronDown, { size: iconSizes.md });
// The keyboard's current option takes the light selection tint, as chosen chips and segments do.
const option = { option: classes.option };

export const controls = ({
  bar,
  controlMotion,
  height,
  motionDuration,
  target,
  touch,
}: ThemeContext) => ({
  // Icons take the bar density. Default icons take the glass fill without a backdrop blur of
  // their own: tiles and the viewer show dozens at once, and each blur layer stalls slow phones.
  ActionIcon: {
    classNames: (_theme, props) => ({
      root: `${classes.actionIcon} ${props.size === bar ? `${classes.barIcon} ${touch ? classes.phoneIcons : ""}` : ""}`,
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
  } satisfies ExtendComponent<ActionIconFactory>,
  // Status pills are light; filled colour is for the one primary action in a view. Labels keep
  // their Title Case. A linked badge (a caption tag) is a touch target on touch screens.
  Badge: {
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
  } satisfies ExtendComponent<BadgeFactory>,
  Button: {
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
  } satisfies ExtendComponent<ButtonFactory>,
  // Content cards share one corner, as the panels around them do.
  Card: { defaultProps: { radius: "md" } } satisfies ExtendComponent<CardFactory>,
  Checkbox: {
    styles: { input: controlMotion, icon: controlMotion },
  } satisfies ExtendComponent<CheckboxFactory>,
  // Close buttons of dialogs, drawers and sheets are touch targets on touch screens.
  CloseButton: {
    vars: () => ({
      root: touch ? { "--cb-size": rem(bar), "--cb-icon-size": rem(iconSizes.xl) } : {},
    }),
  } satisfies ExtendComponent<CloseButtonFactory>,
  Collapse: {
    defaultProps: { transitionDuration: motionDuration, transitionTimingFunction: easing.enter },
  } satisfies ExtendComponent<CollapseFactory>,
  Combobox: {
    classNames: option,
    styles: { option: target },
  } satisfies ExtendComponent<ComboboxFactory>,
  ComboboxPopover: {
    classNames: option,
    defaultProps: { withCheckIcon: true, checkIconPosition: "right" },
    styles: { option: target },
  } satisfies ExtendComponent<ComboboxPopoverFactory>,
  Divider: { classNames: { root: classes.hairline } } satisfies ExtendComponent<DividerFactory>,
  // Selection indicators slide between items with the shared motion.
  FloatingIndicator: {
    defaultProps: { transitionDuration: motionDuration },
    styles: { root: { transitionTimingFunction: easing.enter } },
  } satisfies ExtendComponent<FloatingIndicatorFactory>,
  Input: {
    classNames: { input: classes.input, wrapper: classes.inputWrapper },
    defaultProps: { size: "md" },
    styles: { input: controlMotion },
    vars: (_theme, props) => ({ wrapper: { "--input-height": height(props.size) } }),
  } satisfies ExtendComponent<InputFactory>,
  // Every control that opens a picker shows ▾, and a chosen option shows a check after its name.
  MultiSelect: {
    classNames: option,
    defaultProps: { withCheckIcon: true, checkIconPosition: "right", rightSection: chevron },
    styles: { option: target },
  } satisfies ExtendComponent<MultiSelectFactory>,
  NavLink: {
    styles: { root: { borderRadius: "var(--mantine-radius-md)", ...target } },
  } satisfies ExtendComponent<NavLinkFactory>,
  PasswordInput: {
    vars: () => ({ root: touch ? { "--psi-button-size": rem(bar) } : {} }),
  } satisfies ExtendComponent<PasswordInputFactory>,
  Radio: {
    styles: { radio: controlMotion, icon: controlMotion },
  } satisfies ExtendComponent<RadioFactory>,
  ScrollArea: {
    defaultProps: { type: "never" },
    styles: (_theme, props) => ({
      content: { minWidth: props.scrollbars === "y" ? 0 : undefined },
    }),
  } satisfies ExtendComponent<ScrollAreaFactory>,
  // Vertical panels must shrink to their viewport instead of long labels' min-content width.
  ScrollAreaAutosize: {
    defaultProps: { scrollbars: "y", type: "never" } satisfies ScrollAreaAutosizeProps,
  },
  // The sliding indicator alone marks the choice; its choices fill its bar-density height.
  SegmentedControl: {
    classNames: { root: classes.segmented, label: classes.segmentLabel },
    defaultProps: {
      size: "sm",
      withItemsBorders: false,
      transitionDuration: motionDuration,
      transitionTimingFunction: easing.enter,
    },
    styles: {
      root: { "--segmented-height": rem(bar) } as Record<string, string>,
      control: { height: "100%" },
      label: {
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        height: "100%",
        paddingBlock: 0,
      },
    },
  } satisfies ExtendComponent<SegmentedControlFactory>,
  // A Select without search is a button in effect: its read-only text takes no selection, so a
  // tap on a phone doesn't raise the selection or autofill bar.
  Select: {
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
  } satisfies ExtendComponent<SelectFactory>,
  Slider: { styles: { thumb: controlMotion } } satisfies ExtendComponent<SliderFactory>,
  Switch: {
    classNames: { track: classes.switchTrack },
    styles: {
      thumb: { ...controlMotion, borderColor: "var(--mantine-color-default-border)" },
      track: { ...controlMotion, borderColor: "var(--mantine-color-default-border)" },
      trackLabel: controlMotion,
    },
  } satisfies ExtendComponent<SwitchFactory>,
  // A sort header is a touch target on touch screens. Digits keep one width, so changing counts
  // and progress don't resize columns.
  Table: {
    classNames: { table: classes.hairline, ...(touch && { th: classes.touchHeader }) },
    styles: { table: { fontVariantNumeric: "tabular-nums" } },
  } satisfies ExtendComponent<TableFactory>,
  // Tabs stay on one row, scrolling sideways where they outgrow it.
  Tabs: {
    classNames: { root: classes.hairline },
    styles: {
      list: { flexWrap: "nowrap", overflowX: "auto", overscrollBehaviorX: "contain" },
      tab: { flexShrink: 0 },
    },
  } satisfies ExtendComponent<TabsFactory>,
});
