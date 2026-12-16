import { createSignal, For, onSettled, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import { usePeople, type Person } from "./people";

// What follows an `@` before the caret: a name's start, which may hold spaces ("Anna Lee").
const TOKEN = /(?:^|[\s("'])@([\p{L}\p{N}_][\p{L}\p{N}_ .'-]{0,59})?$/u;

/**
 * The `@` people list above a prompt or message: typing `@` and a name's start at the caret lists
 * matching people; arrows move, Enter or Tab picks, Escape closes. A pick replaces the typed start
 * with `@Name ` and keeps the caret after it.
 */
export function PromptMentions(props: {
  field: () => HTMLTextAreaElement;
  onChange: (text: string) => void;
  below?: boolean;
}) {
  const people = usePeople();
  const [typed, setTyped] = createSignal<{ start: number; end: number; query: string }>();
  const [active, setActive] = createSignal(0);
  const matches = (): Person[] => {
    const t = typed();
    return t
      ? people()
          .filter((p) => p.name.toLowerCase().startsWith(t.query.toLowerCase()))
          .slice(0, 8)
      : [];
  };
  const look = () => {
    const f = props.field(),
      at = f.selectionStart;
    const found = at === f.selectionEnd ? TOKEN.exec(f.value.slice(0, at)) : null;
    const query = found?.[1] ?? "";
    setTyped(found ? { start: at - query.length - 1, end: at, query } : undefined);
    setActive(0);
  };
  const pick = (p: Person) => {
    const f = props.field(),
      t = typed();
    if (!t) return;
    const inserted = `@${p.name} `,
      after = f.value.slice(t.end).replace(/^ /, "");
    setTyped(undefined);
    props.onChange(f.value.slice(0, t.start) + inserted + after);
    const caret = t.start + inserted.length;
    requestAnimationFrame(() => {
      f.focus({ preventScroll: true });
      f.setSelectionRange(caret, caret);
    });
  };
  onSettled(() => {
    const f = props.field();
    const key = (e: KeyboardEvent) => {
      const n = matches().length;
      if (!n || e.isComposing) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        return setTyped(undefined);
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setActive((a) => (a + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
      } else if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        e.stopPropagation();
        pick(matches()[Math.min(active(), n - 1)]);
      }
    };
    // Capture, ahead of the form's own Enter and Escape handling.
    f.addEventListener("keydown", key, true);
    for (const type of ["input", "click", "keyup"]) f.addEventListener(type, look);
    return () => {
      f.removeEventListener("keydown", key, true);
      for (const type of ["input", "click", "keyup"]) f.removeEventListener(type, look);
    };
  });
  return (
    <Show when={matches().length}>
      <div class="relative h-0">
        <div
          role="listbox"
          aria-label="People"
          class={[
            "popover absolute inset-x-0 z-(--layer-raised) max-h-60 overflow-y-auto p-1",
            props.below ? "top-full mt-1" : "bottom-full mb-2",
          ]}
        >
          <For each={matches()}>
            {(p, i) => (
              <button
                type="button"
                role="option"
                aria-selected={i() === active() ? "true" : "false"}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => pick(p)}
                class="list-box-item list-box-item--default w-full aria-selected:bg-default"
              >
                <Show
                  when={p.image}
                  fallback={<span class="size-8 shrink-0 rounded-full bg-default" />}
                >
                  {(id) => (
                    <img
                      src={thumbUrl({ id: id() })}
                      alt=""
                      class="size-8 shrink-0 rounded-full object-cover"
                    />
                  )}
                </Show>
                <span class="min-w-0 flex-1 text-left">
                  <span class="block truncate">{p.name}</span>
                  <Show when={p.description}>
                    <span class="block truncate text-xs text-muted">{p.description}</span>
                  </Show>
                </span>
              </button>
            )}
          </For>
        </div>
      </div>
    </Show>
  );
}
