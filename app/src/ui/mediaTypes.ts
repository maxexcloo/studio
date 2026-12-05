// Contracts for the media primitives: tiles, grids, Dream's card, sheets, the viewer and the prompt bar.
import type { Href } from "expo-router";
import type { ReactNode } from "react";
import type { LayoutChangeEvent, StyleProp, ViewStyle } from "react-native";

import type { Action, MenuProps, Rating, SegmentedProps } from "./types";

export type TileMedia = {
  duration?: string;
  id: string;
  kind: "image" | "video";
  thumb: string;
  tint?: string;
  title: string;
};

/**
 * One piece of media in a grid or stream, filling the box its parent sizes. The web overlays a time
 * badge, ⋯ and ratings as legacy did; iOS follows Photos (badges only, actions in the context menu).
 */
export type MediaTileProps = {
  actions: Action[];
  /** A time, shown top-left on the web. */
  badge?: string;
  /** One line along the tile's foot, such as its caption, when the account shows captions. */
  caption?: string;
  href?: Href;
  media?: TileMedia;
  /** Opens something other than a route, such as a set inside Gallery. */
  onPress?: () => void;
  onRate?: (rating: Rating) => void;
  rating?: Rating;
  selection?: { onToggle: () => void; selected: boolean };
  /** Work in progress: a muted wash with its status and progress, or a failed wash with Retry. */
  status?: { failed?: boolean; label: string; onRetry?: () => void; progress?: number };
  style?: StyleProp<ViewStyle>;
  zoom?: string;
};

export type GridSection<T> = { items: T[]; key: string; title: string };

/** Day-sectioned media: Photos-style square crops on iOS, legacy's rounded tiles on the web. */
export type MediaGridProps<T> = {
  columns: number;
  empty: ReactNode;
  /** Scrolls with the grid, such as the web's toolbar band. */
  header?: ReactNode;
  keyOf: (item: T) => string;
  onColumnsChange: (columns: number) => void;
  /** Asks for the next page as the end of the grid nears. */
  onEndReached?: () => void;
  renderItem: (item: T) => ReactNode;
  sections: GridSection<T>[];
};

/** Throw up or down; arrow keys on desktop. A stamp names the verdict while dragging. */
export type ThrowCardProps = {
  children: ReactNode;
  /** Arrow keys throw the card only while its space is the one shown. */
  keyboard: boolean;
  onThrow: (direction: "down" | "up") => void;
  /** Named on the stage behind the card, which stays put while the card moves. */
  stamps: { down: string; up: string };
};

/** A surface that stays dark in both schemes. */
export type StageProps = { children: ReactNode };
/** The stage's action bar: a dark capsule on the web, native glass buttons in a row on iOS. */
export type StageBarProps = { children: ReactNode };

export type SheetProps = {
  children: ReactNode;
  onClose: () => void;
  open: boolean;
  title: string;
};

export type ViewerItem = {
  height: number;
  id: string;
  kind: "image" | "video";
  prompt?: string;
  src: string;
  /** Model, steps and size, under the title. */
  subtitle: string;
  thumb: string;
  title: string;
  width: number;
};

/** Photos-style: a tap hides the bars, a strip shows the set and Iterate leads the actions. */
export type ViewerProps = {
  /** Icon actions after the named ones: share, ratings and delete. */
  actions: Action[];
  details: ReactNode;
  detailsOpen: boolean;
  index: number;
  items: ViewerItem[];
  /** Named iterations, such as Animate and Vary. */
  iterate: Action[];
  onClose: () => void;
  onDetailsOpenChange: (open: boolean) => void;
  onIndexChange: (index: number) => void;
  /** Runs the shown prompt again, edited or not. */
  onPrompt: (prompt: string) => void;
  onPromptChange: (prompt: string) => void;
  /** The prompt under the media, which the wand and Iterate also read. */
  prompt: string;
  /** Bump to focus the prompt, as the P key does on the web. */
  promptFocusRequest?: number;
  /** Work in progress under the prompt that doesn't block it, such as "Loading model…". */
  status?: string;
  /** The AI menu behind the prompt's wand, as in the composer. */
  tools?: MenuProps;
  /** Where the strip's items come from, such as the list it opened on, the set and versions. */
  strip?: SegmentedProps;
  /** The shown video's playback position in seconds, which the viewer keeps current. */
  playbackRef?: { current: number };
  /** Whether videos start muted; the viewer reports changes so the choice can be remembered. */
  muted?: boolean;
  onMutedChange?: (muted: boolean) => void;
  /** Bump to zoom the shown image, as the + − 0 keys do on the web. */
  zoomRequest?: { level: ZoomLevel; seq: number };
};

/** Fit shows the whole image, Fill covers the screen and Actual shows one image pixel per pixel. */
export type ZoomLevel = "actual" | "fill" | "fit" | "in" | "out";

export type PromptBarProps = {
  /** Composer chips: above the bar on iOS, under the prompt on the web. */
  accessory?: ReactNode;
  /**
   * iOS: what sits under the bar, safe area included, such as the viewer's toolbar; the bar
   * still lands on the keyboard. The web places its docks in their own layouts.
   */
  bottomOffset?: number;
  history?: MenuProps;
  /** The bar's own size, for content placed above it, such as the viewer's strip (iOS). */
  onLayout?: (event: LayoutChangeEvent) => void;
  /** Image or video. */
  mode?: SegmentedProps;
  /** Why the prompt can't run as set, shown under it; send is disabled while it shows. */
  notice?: string;
  /** Work in progress that doesn't block send, such as "Loading model…", shown under the bar. */
  status?: string;
  onChange: (text: string) => void;
  onClear?: () => void;
  /** Images pasted into or dropped on the bar (web). */
  onFiles?: (files: File[]) => void;
  onSubmit: (text: string) => void;
  placeholder: string;
  /** The web's labelled primary, such as "Generate Images"; iOS shows only the arrow. */
  submitLabel?: string;
  /** Completions for what is being typed, such as @-mentioned people; each one applies itself. */
  suggestions?: Action[];
  /** The AI menu behind the wand. */
  tools?: MenuProps;
  value: string;
};

/** One image of a split comparison: a Studio path or URL, and its corner label. */
export type SplitSide = { label: string; src: string };

/**
 * Two images over one another, split by a divider dragged across them (pointer or the arrow keys
 * on the web). The left image shows left of the divider; each side has a corner label.
 */
export type SplitCompareProps = {
  left: SplitSide;
  /** Where the divider starts, from 0 (left edge) to 1 (right edge); 0.5 when unset. */
  position?: number;
  right: SplitSide;
  style?: StyleProp<ViewStyle>;
};
