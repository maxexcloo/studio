import { Avatar, Group, Popover, Text, UnstyledButton, usePopoverContext } from "@mantine/core";
import {
  type KeyboardEvent,
  type ReactElement,
  type SyntheticEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { keepFocus } from "./keepFocus";
import { useVisibleRect } from "./useKeyboard";
import { usePhone } from "./usePhone";

/** A name a text box offers after `@`, such as a saved person. */
export interface MentionOption {
  name: string;
  description?: string;
  image?: string;
}

// What follows the `@` before the caret: a name's start, which may hold spaces ("Anna Lee").
const token = /(?:^|[\s("'])@([\p{L}\p{N}_][\p{L}\p{N}_ .'-]{0,59})?$/u;

const mirrored = [
  "boxSizing",
  "width",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "borderTopWidth",
  "borderRightWidth",
  "borderBottomWidth",
  "borderLeftWidth",
  "fontFamily",
  "fontSize",
  "fontStyle",
  "fontWeight",
  "letterSpacing",
  "lineHeight",
  "tabSize",
  "textTransform",
  "wordSpacing",
] as const;

/** The line box at `at` in `field`, in viewport coordinates, measured on a hidden copy of its text. */
function caretRect(field: HTMLTextAreaElement, at: number) {
  const style = getComputedStyle(field);
  const copy = document.createElement("div");
  for (const name of mirrored) copy.style[name] = style[name];
  Object.assign(copy.style, {
    position: "absolute",
    top: "0",
    left: "-9999px",
    visibility: "hidden",
    overflow: "hidden",
    whiteSpace: "pre-wrap",
    overflowWrap: "break-word",
  });
  copy.textContent = field.value.slice(0, at);
  const marker = copy.appendChild(document.createElement("span"));
  marker.textContent = "\u200b";
  document.body.append(copy);
  const box = field.getBoundingClientRect();
  const rect = new DOMRect(
    box.left + field.clientLeft + marker.offsetLeft - field.scrollLeft,
    box.top + field.clientTop + marker.offsetTop - field.scrollTop,
    0,
    marker.offsetHeight,
  );
  copy.remove();
  return rect;
}

/** Anchors the list to the line of the typed `@` in place of a target. */
function CaretAnchor({ field, at }: { field: HTMLTextAreaElement; at: number }) {
  const { reference } = usePopoverContext();
  useLayoutEffect(() => {
    // Floating UI takes a virtual element; Mantine's type names only HTML elements.
    reference({
      getBoundingClientRect: () => caretRect(field, at),
      contextElement: field,
    } as never);
  }, [reference, field, at]);
  return null;
}

/**
 * `@` mentions for a text box: typing `@` and a name's start at the caret lists the matching
 * `options` above the box (on phones, where the box fills the screen, under the typed line and
 * within the box's visible part, clear of its action bar); arrows move, Enter or Tab picks, and a
 * pick replaces the typed start with `@Name ` and keeps the caret after it. Spread `inputProps` on
 * each textarea that edits the value and `wrap` each in its list, which opens on the one being
 * typed into.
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
  const phone = usePhone();
  const visible = useVisibleRect(phone && Boolean(open));
  return {
    inputProps: {
      "aria-autocomplete": "list" as const,
      "aria-expanded": Boolean(open),
      "aria-controls": open ? id : undefined,
      "aria-activedescendant": open ? `${id}-${active}` : undefined,
      onInput: (event: SyntheticEvent<HTMLTextAreaElement>) => look(event.currentTarget),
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
    /** The textarea `field`, which anchors the list while it is the one being typed into. */
    wrap: (field: ReactElement, slot: string) => {
      const shown = open?.field.dataset.mentionSlot === slot ? open : undefined;
      const bounds = shown && {
        boundary: shown.field,
        rootBoundary: visible ?? ("viewport" as const),
        padding: 4,
      };
      return (
        <Popover
          opened={Boolean(shown)}
          onChange={(opened) => !opened && setOpen(null)}
          position={phone ? "bottom-start" : "top-start"}
          width={Math.min(320, rect?.width ?? 320)}
          trapFocus={false}
          returnFocus={false}
          withRoles={false}
          withinPortal
          {...(phone &&
            bounds && {
              middlewares: { flip: bounds, shift: { ...bounds, crossAxis: true }, size: bounds },
              preventPositionChangeWhenVisible: false,
            })}
        >
          {phone && shown && <CaretAnchor field={shown.field} at={shown.start} />}
          {phone ? field : <Popover.Target>{field}</Popover.Target>}
          <Popover.Dropdown p={4} style={{ overflowY: "auto" }}>
            <div role="listbox" id={id} aria-label="People">
              {open?.matches.map((option, index) => (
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
      );
    },
  };
}
