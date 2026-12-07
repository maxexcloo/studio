import type { TextareaProps } from "@mantine/core";
import type { ReactNode, Ref } from "react";

import type { Action } from "./actions";
import type { MentionOption } from "./MentionList";
import type { TextSend } from "./TextBoxEditor";

/** What a `TextBox` takes beyond a Textarea's own props. */
export type TextBoxProps = Omit<TextareaProps, "value" | "onChange"> & {
  ref?: Ref<HTMLTextAreaElement>;
  value: string;
  onChange: (value: string) => void;
  /** The box's tools menu; AI uses the magic icon, other tools More. */
  tools?: Action[];
  /** The send, which stays beside the text and out of the phone editor. */
  send?: ReactNode;
  /** Popups its tools open (Recent Prompts), anchored at the box's end where the ⋯ stands. */
  popups?: ReactNode;
  /** What a tool is doing (Improving Prompt…): the ⋯ spins, its menu still open to use. */
  busy?: string;
  /** Leaves the tools out beside the text (a collapsed composer), keeping the text mounted. */
  hideTools?: boolean;
  /** Content under the box, such as assistant suggestions, that the phone editor shows too. */
  below?: ReactNode;
  /**
   * Keeps an AI tool inside the box, and edits in place on phones within its form's tools bar or
   * with its own sends (the Generate sheet).
   */
  inline?: boolean;
  /** Focuses the full-screen field when the user opens it. */
  autoFocusEditor?: boolean;
  /** Rests on one line, ending in an ellipsis, and shows its whole text while focused. */
  oneLine?: boolean;
  /** A one-line box stays expanded while its surrounding controls or their menus are in use. */
  expandWithin?: string;
  /** The text Clear returns to on desktop, as Reset, where the box starts from a text of its own. */
  reset?: string;
  /** Names offered after `@` at the caret, such as saved people (MentionList). */
  mentions?: MentionOption[];
  /** The dialog's main field: on phones it fills the full-screen dialog down to its footer. */
  fill?: boolean;
  /** An in-place phone box's sends, above the keyboard beside its tools; the last is primary. */
  submit?: TextSend[];
};
