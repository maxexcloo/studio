// Defaults for controls: buttons, icons, inputs, choices, lists and tables.
import {
  ActionIcon,
  Badge,
  Button,
  Card,
  Checkbox,
  CloseButton,
  Collapse,
  Combobox,
  ComboboxPopover,
  Divider,
  FloatingIndicator,
  Input,
  MultiSelect,
  NavLink,
  PasswordInput,
  Radio,
  ScrollArea,
  SegmentedControl,
  Select,
  Slider,
  Switch,
  Table,
  Tabs,
  rem,
} from "@mantine/core";
import { ChevronDown } from "lucide-react";
import { createElement } from "react";

import type { ThemeContext } from "./index";
import { easing } from "./tokens";

import classes from "./controls.module.css";

const chevron = createElement(ChevronDown, { size: 16 });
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
  // Status pills are light; filled colour is for the one primary action in a view. Labels keep
  // their Title Case. A linked badge (a caption tag) is a touch target on touch screens.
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
  Collapse: Collapse.extend({
    defaultProps: { transitionDuration: motionDuration, transitionTimingFunction: easing.enter },
  }),
  Combobox: Combobox.extend({ classNames: option, styles: { option: target } }),
  ComboboxPopover: ComboboxPopover.extend({
    classNames: option,
    defaultProps: { withCheckIcon: true, checkIconPosition: "right" },
    styles: { option: target },
  }),
  Divider: Divider.extend({ classNames: { root: classes.hairline } }),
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
  // Every control that opens a picker shows ▾, and a chosen option shows a check after its name.
  MultiSelect: MultiSelect.extend({
    classNames: option,
    defaultProps: { withCheckIcon: true, checkIconPosition: "right", rightSection: chevron },
    styles: { option: target },
  }),
  NavLink: NavLink.extend({
    styles: { root: { borderRadius: "var(--mantine-radius-md)", ...target } },
  }),
  PasswordInput: PasswordInput.extend({
    vars: () => ({ root: touch ? { "--psi-button-size": rem(bar) } : {} }),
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
  // The sliding indicator alone marks the choice; its choices fill its bar-density height.
  SegmentedControl: SegmentedControl.extend({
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
  // A sort header is a touch target on touch screens. Digits keep one width, so changing counts
  // and progress don't resize columns.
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
});
