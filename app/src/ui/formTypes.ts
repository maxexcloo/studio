// Contracts for form rows: the composer's options, Settings and Library.
import type { Action, IconName, Tone } from "./types";

export type Option = { detail?: string; label: string; tone?: Tone; value: string };

/**
 * One row of a form: the composer's options, Settings and Library. The shared schemas build these;
 * each platform renders every kind, so a new option appears on both.
 */
export type Field =
  | {
      id: string;
      kind: "choice";
      label: string;
      onChange: (value: string) => void;
      options: Option[];
      style: "menu" | "segmented";
      value: string;
    }
  | {
      format?: (value: number) => string;
      id: string;
      kind: "number";
      label: string;
      max: number;
      min: number;
      onChange: (value: number) => void;
      step: number;
      style: "slider" | "stepper";
      value: number;
    }
  | {
      description?: string;
      id: string;
      /** Unavailable for now, such as while its change is saving. */
      disabled?: boolean;
      kind: "toggle";
      label: string;
      onChange: (value: boolean) => void;
      value: boolean;
    }
  | {
      id: string;
      kind: "text";
      label: string;
      multiline?: boolean;
      /** A typed number: a numeric keyboard, and the text kept as typed until the field is left. */
      numeric?: boolean;
      onChange: (value: string) => void;
      placeholder: string;
      value: string;
    }
  | { actions: Action[]; id: string; kind: "menu"; label: string }
  | { action: Action; description?: string; id: string; kind: "button"; label?: string }
  | {
      actions: Action[];
      id: string;
      items: { id: string; thumb: string; title: string }[];
      kind: "media";
      label: string;
      onRemove: (id: string) => void;
      slots: number;
    }
  | { id: string; kind: "note"; text: string }
  /** A read-only value, with an optional flag such as Active. */
  | {
      badge?: string;
      description?: string;
      id: string;
      kind: "value";
      label: string;
      /** A status dot before the value, such as a model's state. */
      tone?: Tone;
      value?: string;
    }
  /** A row picked with a checkmark, such as one of several items to act on together. */
  | {
      description?: string;
      id: string;
      kind: "check";
      label: string;
      onChange: (selected: boolean) => void;
      value: boolean;
    }
  /** A row that opens a deeper page. */
  | {
      detail?: string;
      icon?: IconName;
      id: string;
      kind: "link";
      label: string;
      onPress: () => void;
      /** A status dot before the detail. */
      tone?: Tone;
    };

export type FormSection = {
  collapsed?: boolean;
  /** The Danger Zone: last, with a red heading. */
  danger?: boolean;
  fields: Field[];
  footer?: string;
  id: string;
  title?: string;
};

/** A page of grouped rows, such as a Settings page: an inset grouped list on iPhone. */
export type FormViewProps = { sections: FormSection[] };

/** The composer's options behind a chip: a sheet with detents on iPhone, a popover or drawer on the web. */
export type OptionsFormProps = {
  icon: IconName;
  label: string;
  sections: FormSection[];
  title: string;
};
