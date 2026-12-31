import type { JSX } from "@solidjs/web";
import { createMemo, Show } from "solid-js";

/** What a form knows of the opening it is for. */
export type Opening = { readonly open: boolean; onClose: () => void };

/**
 * A form for each time something is opened, kept as it was while it closes. What an earlier one
 * still waits for changes nothing in the next: its `onClose` closes only its own opening, and `open`
 * says whether a failure can still show in place.
 */
export function EachOpening<T>(props: {
  /** What is open, if anything is. */
  of: T | undefined;
  onClose: () => void;
  children: (of: T, opening: Opening) => JSX.Element;
}) {
  const last = createMemo<{ of: T } | undefined>((was) => (props.of ? { of: props.of } : was));
  return (
    <Show when={last()} keyed>
      {(own) => {
        const opening = {
          get open() {
            return !!props.of && last() === own;
          },
          onClose: () => {
            if (opening.open) props.onClose();
          },
        };
        return props.children(own.of, opening);
      }}
    </Show>
  );
}
