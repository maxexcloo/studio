// The contract every platform primitive implements. Screens use only these props, so the native
// (`.ios.tsx`) and web (`.web.tsx`) implementations cannot drift apart in features.
import type { Href } from "expo-router";
import type { ReactNode } from "react";
import type { ColorValue, StyleProp, ViewStyle } from "react-native";

import type { Badge } from "./spaceTypes";

/** Icons by meaning; each platform maps them to SF Symbols or Lucide. */
export type IconName =
  | "add"
  | "ai"
  | "aspect"
  | "back"
  | "bookmark"
  | "chat"
  | "chats"
  | "check"
  | "chevron"
  | "close"
  | "compare"
  | "copy"
  | "create"
  | "details"
  | "dislike"
  | "download"
  | "disliked"
  | "dream"
  | "edit"
  | "filter"
  | "flag"
  | "gallery"
  | "history"
  | "image"
  | "import"
  | "iterate"
  | "library"
  | "like"
  | "liked"
  | "lora"
  | "more"
  | "new"
  | "next"
  | "options"
  | "pass"
  | "person"
  | "previous"
  | "reference"
  | "retry"
  | "select"
  | "send"
  | "settings"
  | "share"
  | "sort"
  | "status"
  | "trash"
  | "undo"
  | "upload"
  | "vary"
  | "video";

/** Colour roles; iOS resolves them to system colours, the web to web.css tokens. */
export type Palette = Record<
  | "accent"
  /** The selected tint: a pale amber fill with dark amber text (dark: deep amber with cream). */
  | "accentFill"
  | "accentText"
  | "background"
  | "bad"
  | "border"
  | "card"
  /** Behind inset grouped lists. */
  | "grouped"
  | "danger"
  | "muted"
  | "ok"
  | "raised"
  | "text"
  | "warn",
  ColorValue
>;

/** A dot beside an option: ready, loading or unavailable. */
export type Tone = "bad" | "ok" | "warn";
export type Rating = "dislike" | "like";

export type * from "./formTypes";
export type * from "./mediaTypes";
export type * from "./spaceTypes";

export type Action = {
  destructive?: boolean;
  /** Shown but not choosable, such as while the request it makes is running. */
  disabled?: boolean;
  /** Trailing text, such as a model's status. */
  detail?: string;
  icon?: IconName;
  key: string;
  onPress: () => void;
  /** Shows a check mark, for choices and filters. */
  selected?: boolean;
  title: string;
  tone?: Tone;
  /** Opens a menu of these instead of acting, such as Add to Collection's collections. */
  menu?: Action[];
  /** Groups consecutive actions under a heading in menus, such as a model picker's states. */
  section?: string;
  /** With `menu`, shows its items as a titled section of the menu holding it, not a submenu. */
  inline?: boolean;
};

/**
 * A button that opens a menu: an icon button in bars, a chip in the composer (a status dot or
 * icon, the label and a chevron) or the prominent primary. Destructive items always come last,
 * after a divider.
 */
export type MenuProps = {
  actions: Action[];
  icon?: IconName;
  /** Chips show only their icon. */
  iconOnly?: boolean;
  label: string;
  /** The actions are one choice (the selected one is current): a native Picker on iOS. */
  picker?: boolean;
  /** Long lists: a filter field above the items on the web; iOS relies on sections. */
  searchable?: boolean;
  /** A status dot on a chip, such as a model's. */
  tone?: Tone;
  /** Icon menus beside large icon buttons, such as Dream's bar, match their size. */
  size?: "lg";
  /** `plain` is a borderless named button with a chevron, such as the viewer's Animate ▾. */
  variant?: "chip" | "icon" | "plain" | "prominent";
};

export type ButtonProps = {
  disabled?: boolean;
  icon?: IconName;
  /** Shows only the icon; the label still names it for assistive technology. */
  iconOnly?: boolean;
  label: string;
  onPress: () => void;
  shape?: "capsule" | "circle";
  size?: "lg" | "md" | "sm" | "xl";
  tone?: "accent" | "danger" | "success";
  /** The view's one filled action, a bordered secondary or a plain (ghost) one. */
  variant?: "bordered" | "plain" | "prominent";
};

/** Choose one of a few: the native segmented control, or the web's sliding pill. */
export type SegmentedProps = {
  /** Icons only, such as the space switcher on phones. */
  compact?: boolean;
  label: string;
  onChange: (value: string) => void;
  options: { badge?: Badge; icon?: IconName; label: string; tone?: Tone; value: string }[];
  /** Null selects nothing, such as when a space outside the switcher is open. */
  value: string | null;
};

/** One short line, at most one action; failures read distinctly from empty. */
export type EmptyProps = {
  action?: Action;
  failed?: boolean;
  icon?: IconName;
  /** A plain way out beside the action, such as Close on a full-screen failure. */
  secondary?: Action;
  title: string;
};

/** A pushed screen's bar: back, title and a menu. Native draws it in the navigation bar. */
export type HeaderProps = {
  /** One trailing button, such as New Chat. */
  action?: Action;
  large?: boolean;
  menu?: MenuProps;
  search?: { onChange: (text: string) => void; placeholder: string; value: string };
  title: string;
};

/**
 * A space's title and actions over its content column: a slim row on the web, the shared
 * navigation bar's items on iOS.
 */
export type ColumnHeaderProps = {
  actions: Action[];
  menu?: MenuProps;
  space: string;
  title: string;
};

export type Density = {
  max: number;
  min: number;
  onChange: (columns: number) => void;
  value: number;
};

/**
 * A space's own controls. The web draws them as a glass band at the top of the space; iOS moves
 * them into the shared navigation bar (search, one menu) and a bottom toolbar while selecting.
 */
export type ToolbarProps = {
  /** Named actions, such as Import and Select. */
  actions?: Action[];
  count?: string;
  density?: Density;
  filter?: MenuProps;
  /** Named menus beside the actions, such as Import; iOS folds them into the bar's menu. */
  menus?: MenuProps[];
  search?: {
    /** On the web, focuses the field each time it changes, such as a count the `/` key bumps. */
    focusRequest?: number;
    onChange: (text: string) => void;
    placeholder: string;
    value: string;
  };
  segmented?: SegmentedProps;
  /** Actions after the view choices, such as Save View; iOS folds them into the bar's menu. */
  viewActions?: Action[];
  /**
   * Selection mode. Buttons are disabled with nothing selected unless they set `disabled`
   * themselves; menus stay open so items such as Select All work, and each item decides.
   */
  selection?: { actions: Action[]; count: number; onCancel: () => void };
  /** The space the controls belong to; only the open space's controls show on iOS. */
  space: string;
  /** Names the open item on the web, such as a chat; iOS's bar holds the switcher instead. */
  title?: string;
};

/** A link that opens a menu on long press (native) or right click and long press (web). */
export type LinkMenuProps = {
  actions: Action[];
  children: ReactNode;
  href: Href;
  label: string;
  style?: StyleProp<ViewStyle>;
  /** The media id the destination zooms from this element to (iOS 18 zoom, PhotoSwipe on the web). */
  zoom?: string;
};

/** Marks the element a zoom transition lands on. */
export type ZoomTargetProps = { children: ReactNode };

export type ConfirmOptions = {
  /** The trigger's native tag (findNodeHandle), which an iPad sheet points at; centred without. */
  anchor?: number | null;
  /** The way back when "Cancel" would be ambiguous, such as "Keep Waiting" before "Cancel Runs". */
  cancel?: string;
  confirm: string;
  message?: string;
  title: string;
};
export type Confirm = (options: ConfirmOptions) => Promise<boolean>;
export type PromptOptions = {
  /** The button that accepts, named by its verb, such as Rename or Import. */
  confirm: string;
  message?: string;
  placeholder?: string;
  title: string;
  value?: string;
};
/** Asks for one line of text; resolves null when cancelled. */
export type Prompt = (options: PromptOptions) => Promise<string | null>;
export type Share = (options: { title: string; url: string }) => Promise<void>;
/**
 * Acknowledges an outcome: a haptic on iPhone, where the change shows in place, and a toast on the
 * web only for failures and things that happen out of view.
 */
export type Notify = (message: string, kind?: "success" | "warning") => void;

export type IconProps = { color: ColorValue; name: IconName; size?: number };
/** A light selection haptic on iPhone; nothing on the web. */
export type Tap = () => void;

/** Top and bottom space a scroller leaves for bars drawn over it. */
export type Insets = { bottom: number; top: number };

/** One row of a list, such as a chat: title, trailing detail, a one-line subtitle and a menu. */
export type ListRowProps = {
  actions: Action[];
  detail?: string;
  href: Href;
  subtitle?: string;
  title: string;
};

/** A chat turn: the user's in a bubble at the trailing edge, the assistant's as plain body text. */
export type BubbleProps = { from: "assistant" | "user"; text: string };

/** One muted line of supporting text, such as a footnote or a status. */
export type CaptionProps = {
  lines?: number;
  text: string;
  /** A failure reads in the danger colour. */
  tone?: "danger";
};

/** Label and value rows divided by hairlines, such as a viewer's details; values are selectable. */
export type DetailListProps = { rows: [label: string, value: string][] };
