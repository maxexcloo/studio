import type { TextareaProps } from "@mantine/core";
import { Check } from "lucide-react";
import {
  type InputEvent,
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";

import type { Action, ActionGroups } from "./actions";
import { useCopy } from "./clipboard";
import { icons } from "./icons";
import { type MentionOption, useMentions } from "./MentionList";

/** A box's tools as menu groups: each tool's options headed by its name, then the plain tools. */
export function toolGroups(tools: Action[] = []): ActionGroups {
  return [
    ...tools.flatMap((tool) => {
      if (!tool.menu) return [];
      const groups = tool.menu
        .filter((group) => group.length)
        .map((group) =>
          group.map((option) => ({ ...option, disabled: option.disabled || tool.disabled })),
        );
      if (tool.heading === false || groups.some((group) => group.some((option) => option.heading)))
        return groups;
      const [first = [], ...rest] = groups;
      return [[{ id: tool.id, label: tool.label, heading: true }, ...first], ...rest];
    }),
    tools.filter((action) => !action.menu),
  ];
}

/**
 * A box's Copy, and its Clear, or Reset to `resetTo`: either turns into Undo, which restores the
 * text, until the text next changes.
 */
export function useEdits({
  value,
  onChange,
  resetTo,
  readOnly,
  title,
}: {
  value: string;
  onChange: (value: string) => void;
  resetTo?: string;
  readOnly?: boolean;
  title: string;
}) {
  const start = resetTo ?? "";
  const [cleared, setCleared] = useState<{ from: string; to: string } | null>(null);
  useEffect(() => {
    if (cleared && value !== cleared.to) setCleared(null);
  }, [value, cleared]);
  const clear: Action = cleared
    ? { id: "clear", label: "Undo", icon: icons.undo, onClick: () => onChange(cleared.from) }
    : {
        id: "clear",
        label: resetTo === undefined ? "Clear" : "Reset",
        icon: resetTo === undefined ? icons.clear : icons.reset,
        disabled: value === start || readOnly,
        onClick: () => {
          setCleared({ from: value, to: start });
          onChange(start);
        },
      };
  const copier = useCopy();
  const copy: Action = {
    id: "copy",
    label: copier.copied ? "Copied" : "Copy",
    icon: copier.copied ? Check : icons.copy,
    disabled: !value,
    onClick: () => copier.copy(value, title),
  };
  return { clear, copy };
}

/** `@` mentions at the caret, chained before the box's own input and key handlers. */
export function useMentionInput(
  options: MentionOption[] | undefined,
  onChange: (value: string) => void,
  props: Pick<TextareaProps, "onInput" | "onKeyDown">,
) {
  const mention = useMentions({ options, onChange });
  const mentionProps = options?.length
    ? {
        ...mention.inputProps,
        onInput: (event: InputEvent<HTMLTextAreaElement>) => {
          props.onInput?.(event);
          mention.inputProps.onInput(event);
        },
        onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => {
          if (!mention.inputProps.onKeyDown(event)) props.onKeyDown?.(event);
        },
      }
    : {};
  return { mention, mentionProps };
}

/**
 * Whether an in-place phone box joins its form's tools bar: only a box in the bar's own surface,
 * not one in a dialog opened from it, does, showing its tools there while typing. Its surface is
 * known once it has mounted, before paint.
 */
export function useBarred(
  inline: boolean,
  bar: HTMLElement | null,
  field: RefObject<HTMLTextAreaElement | null>,
) {
  const [barred, setBarred] = useState(() => inline && bar !== null);
  useLayoutEffect(() => {
    setBarred(
      inline &&
        bar !== null &&
        bar.closest('[role="dialog"]') === field.current?.closest('[role="dialog"]'),
    );
  }, [inline, bar]);
  return barred;
}
