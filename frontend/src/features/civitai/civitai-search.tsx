import { createEffect, createSignal, onCleanup, untrack } from "solid-js";

import { civitaiLink, type CivitaiLink } from "../../app/browse/civitai-link";
import { desktop } from "../../lib/screen/viewport";
import { SearchField as Field } from "../../ui/fields/text-field";
import { setView, TABS, view } from "./civitai-options";

/** The search: names on Models, what the pages read say on Images and Videos, and what was saved; a pasted Civitai link opens what it names. */
export function SearchField(props: {
  onLink: (link: CivitaiLink) => void;
  autofocus?: boolean;
  /** Gives a phone's row back once entered. */
  onDone?: () => void;
}) {
  const now = () => view.q;
  const [text, setText] = createSignal(untrack(now));
  let timer = 0;
  const apply = (value: string, entered = false) => {
    clearTimeout(timer);
    // A link opens once entered, whole.
    const link = civitaiLink(value);
    if (link) {
      if (!entered) return;
      setText(now());
      return props.onLink(link);
    }
    // Words under Models look through all of them, not one open alone.
    if (value.trim() !== now())
      setView({ q: value.trim(), ...(view.tab === "models" && { model: undefined }) });
  };
  // A tab or a saved search brings its own words, over any typed and not yet searched for.
  createEffect(now, (q) => {
    if (untrack(text).trim() === q) return;
    clearTimeout(timer);
    setText(q);
  });
  onCleanup(() => clearTimeout(timer));
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        apply(text(), true);
        // Enter on a phone's keyboard puts it away.
        if (!desktop()) (document.activeElement as HTMLElement | null)?.blur();
        props.onDone?.();
      }}
      class="relative min-w-0 flex-1"
    >
      <Field
        label="Search Civitai"
        autofocus={props.autofocus}
        // Only a phone's opens focused, in a row that ends in Close Search.
        clearable={!props.autofocus}
        placeholder={`Search ${TABS.find((t) => t.value === view.tab)!.label}`}
        value={text()}
        onChange={(value) => {
          setText(value);
          clearTimeout(timer);
          timer = window.setTimeout(() => apply(value), 400);
        }}
        onClear={() => {
          setText("");
          apply("");
        }}
      />
    </form>
  );
}
