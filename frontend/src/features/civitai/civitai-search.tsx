import { createEffect, createSignal, untrack } from "solid-js";

import { desktop } from "../../lib/viewport";
import { SearchField as Field } from "../../ui/text-field";
import { civitaiLink, type CivitaiLink } from "./civitai-link";
import { isMedia, setView, TABS, view } from "./civitai-options";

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
    if (value.trim() !== now()) setView({ q: value.trim() });
  };
  // The model whose images or videos these are, as More Images leaves it.
  const within = () => {
    const of = isMedia() ? (view.version ?? view.model) : undefined;
    return (
      of && { label: of.name, onRemove: () => setView({ model: undefined, version: undefined }) }
    );
  };
  // A tab or a saved search brings its own words.
  createEffect(now, (q) => {
    if (untrack(text).trim() !== q) setText(q);
  });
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
        placeholder={`Search ${TABS.find((t) => t.value === view.tab)!.label}`}
        token={within()}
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
