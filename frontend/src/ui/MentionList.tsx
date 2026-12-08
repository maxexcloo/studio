import { Avatar, Combobox, Group, Text, useCombobox } from "@mantine/core";
import {
  type KeyboardEvent,
  type ReactElement,
  Suspense,
  type SyntheticEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { thumbSizes } from "../theme";
import { lazyLoaded } from "./lazyLoaded";
import { useVisibleRect } from "./useKeyboard";
import { usePhone } from "./usePhone";

/** A name a text box offers after `@`, such as a saved person. */
export interface MentionOption {
  name: string;
  description?: string;
  image?: string;
}

// The caret anchor loads once a box offers names, before anyone types `@`.
const [CaretAnchor, preloadAnchor] = lazyLoaded(() =>
  import("./CaretAnchor").then((module) => module.CaretAnchor),
);

// What follows the `@` before the caret: a name's start, which may hold spaces ("Anna Lee").
const token = /(?:^|[\s("'])@([\p{L}\p{N}_][\p{L}\p{N}_ .'-]{0,59})?$/u;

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
  const offered = options.length > 0;
  useEffect(() => {
    if (!offered) return;
    void preloadAnchor();
  }, [offered]);
  const [open, setOpen] = useState<{
    field: HTMLTextAreaElement;
    start: number;
    end: number;
    matches: MentionOption[];
  } | null>(null);
  // One store per slot, as the phone editor opens over its box.
  const slot = open?.field.dataset.mentionSlot;
  const box = useCombobox({ opened: slot === "box", onDropdownClose: () => setOpen(null) });
  const editor = useCombobox({ opened: slot === "editor", onDropdownClose: () => setOpen(null) });
  const combobox = slot === "editor" ? editor : box;
  const { selectFirstOption } = combobox;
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
  // Enter picks the first match until an arrow moves on.
  const selection = open && `${open.start} ${open.matches.map((match) => match.name)}`;
  useEffect(() => {
    if (selection) selectFirstOption();
  }, [selectFirstOption, selection]);
  const rect = open?.field.getBoundingClientRect();
  const phone = usePhone();
  const visible = useVisibleRect(phone && Boolean(open));
  return {
    inputProps: {
      "aria-autocomplete": "list" as const,
      "aria-expanded": Boolean(open),
      onInput: (event: SyntheticEvent<HTMLTextAreaElement>) => look(event.currentTarget),
      onSelect: (event: SyntheticEvent<HTMLTextAreaElement>) => look(event.currentTarget),
      onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (!open || event.nativeEvent.isComposing) return false;
        // The combobox picks on Enter itself; the box's own Enter, such as Send, must not run.
        if (event.key === "Tab") combobox.clickSelectedOption();
        else if (event.key !== "Enter") return false;
        event.preventDefault();
        return true;
      },
    },
    /** The textarea `field`, which anchors the list while it is the one being typed into. */
    wrap: (field: ReactElement, name: string) => {
      const shown = slot === name ? open : undefined;
      const bounds = shown && {
        boundary: shown.field,
        rootBoundary: visible ?? ("viewport" as const),
        padding: 4,
      };
      return (
        <Combobox
          store={name === "editor" ? editor : box}
          onOptionSubmit={(name) => pick(open!.matches.find((match) => match.name === name)!)}
          position={phone ? "bottom-start" : "top-start"}
          width={Math.min(320, rect?.width ?? 320)}
          keepMounted={false}
          {...(phone &&
            bounds && {
              middlewares: { flip: bounds, shift: { ...bounds, crossAxis: true }, size: bounds },
              preventPositionChangeWhenVisible: false,
            })}
        >
          {phone && shown && (
            <Suspense>
              <CaretAnchor field={shown.field} at={shown.start} />
            </Suspense>
          )}
          {phone ? (
            <Combobox.EventsTarget>{field}</Combobox.EventsTarget>
          ) : (
            <Combobox.Target>{field}</Combobox.Target>
          )}
          <Combobox.Dropdown p="2xs" style={{ overflowY: "auto" }}>
            <Combobox.Options aria-label="People">
              {(open?.matches ?? []).map((option) => (
                <Combobox.Option key={option.name} value={option.name}>
                  <Group gap="sm" wrap="nowrap">
                    <Avatar src={option.image} alt="" size={thumbSizes.sm} />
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
                </Combobox.Option>
              ))}
            </Combobox.Options>
          </Combobox.Dropdown>
        </Combobox>
      );
    },
  };
}
