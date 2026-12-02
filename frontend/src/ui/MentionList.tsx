import { Avatar, Group, Popover, Text, UnstyledButton } from "@mantine/core";
import {
  type KeyboardEvent,
  type SyntheticEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { keepFocus } from "./keepFocus";

/** A name a text box offers after `@`, such as a saved person. */
export interface MentionOption {
  name: string;
  description?: string;
  image?: string;
}

// What follows the `@` before the caret: a name's start, which may hold spaces ("Anna Lee").
const token = /(?:^|[\s("'])@([\p{L}\p{N}_][\p{L}\p{N}_ .'-]{0,59})?$/u;

/**
 * `@` mentions for a text box: typing `@` and a name's start at the caret lists the matching
 * `options` above the box; arrows move, Enter or Tab picks, and a pick replaces the typed start
 * with `@Name ` and keeps the caret after it. Spread `inputProps` on each textarea that edits the
 * value; `list` renders the open list beside the one being typed into.
 */
export function useMentions({
  options = [],
  onChange,
}: {
  options?: MentionOption[];
  onChange: (value: string) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState<{
    field: HTMLTextAreaElement;
    start: number;
    end: number;
    matches: MentionOption[];
  } | null>(null);
  const [active, setActive] = useState(0);
  const caret = useRef<{ field: HTMLTextAreaElement; at: number } | null>(null);
  useLayoutEffect(() => {
    if (!caret.current) return;
    const { field, at } = caret.current;
    caret.current = null;
    field.focus({ preventScroll: true });
    field.setSelectionRange(at, at);
  });
  const look = (field: HTMLTextAreaElement) => {
    const at = field.selectionStart;
    const found =
      options.length && at === field.selectionEnd ? token.exec(field.value.slice(0, at)) : null;
    const typed = (found?.[1] ?? "").toLocaleLowerCase();
    const matches = found
      ? options.filter((option) => option.name.toLocaleLowerCase().startsWith(typed)).slice(0, 8)
      : [];
    if (!matches.length) return setOpen(null);
    if (open?.start !== at - typed.length - 1) setActive(0);
    setOpen({ field, start: at - typed.length - 1, end: at, matches });
  };
  const pick = (option: MentionOption) => {
    if (!open) return;
    const { field, start, end } = open;
    const inserted = `@${option.name} `;
    const after = field.value.slice(end).replace(/^ /, "");
    caret.current = { field, at: start + inserted.length };
    setOpen(null);
    onChange(field.value.slice(0, start) + inserted + after);
  };
  const rect = open?.field.getBoundingClientRect();
  return {
    inputProps: {
      "aria-autocomplete": "list" as const,
      "aria-expanded": Boolean(open),
      "aria-controls": open ? id : undefined,
      "aria-activedescendant": open ? `${id}-${active}` : undefined,
      onSelect: (event: SyntheticEvent<HTMLTextAreaElement>) => look(event.currentTarget),
      onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (!open || event.nativeEvent.isComposing) return false;
        const count = open.matches.length;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          setActive((active + (event.key === "ArrowDown" ? 1 : count - 1)) % count);
        } else if (event.key === "Enter" || event.key === "Tab") {
          pick(open.matches[active] ?? open.matches[0]);
        } else return false;
        event.preventDefault();
        return true;
      },
    },
    list: open && rect && (
      <Popover
        opened
        onChange={(opened) => !opened && setOpen(null)}
        position="top-start"
        width={Math.min(320, rect.width)}
        trapFocus={false}
        returnFocus={false}
        withinPortal
      >
        <Popover.Target>
          <div
            aria-hidden
            style={{
              position: "fixed",
              left: rect.left,
              top: rect.top,
              width: rect.width,
              height: rect.height,
              pointerEvents: "none",
            }}
          />
        </Popover.Target>
        <Popover.Dropdown p={4}>
          <div role="listbox" id={id} aria-label="People">
            {open.matches.map((option, index) => (
              <UnstyledButton
                key={option.name}
                id={`${id}-${index}`}
                role="option"
                aria-selected={index === active}
                tabIndex={-1}
                w="100%"
                p={6}
                style={{
                  borderRadius: "var(--mantine-radius-sm)",
                  background: index === active ? "var(--mantine-color-default-hover)" : undefined,
                }}
                onMouseDown={keepFocus}
                onMouseEnter={() => setActive(index)}
                onClick={() => pick(option)}
              >
                <Group gap="sm" wrap="nowrap">
                  <Avatar src={option.image} alt="" size={32} />
                  <div style={{ minWidth: 0 }}>
                    <Text size="sm" fw={500} truncate>
                      {option.name}
                    </Text>
                    {option.description && (
                      <Text size="xs" c="dimmed" truncate>
                        {option.description}
                      </Text>
                    )}
                  </div>
                </Group>
              </UnstyledButton>
            ))}
          </div>
        </Popover.Dropdown>
      </Popover>
    ),
  };
}
