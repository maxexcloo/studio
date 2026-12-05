// Contracts for the spaces: the four in the pager and the pushed pages in the bar.
import type { IconName, Tone } from "./types";

/** A count, or a dot, asking for attention, such as unseen Dream cards. */
export type Badge = number | "dot";

export type Space = {
  badge?: Badge;
  icon: IconName;
  name: string;
  /** The main four swipe in the pager; Chats leads the bar and the rest trail it as pushed pages. */
  place: "lead" | "main" | "trail";
  title: string;
  /** Tints the space's icon, such as bad while runs have failed. */
  tone?: Tone;
};
/** Every space in one swipe pager under a shared bar. */
export type SpacesProps = { spaces: Space[] };
