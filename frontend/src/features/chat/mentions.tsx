import { createSignal, For, onCleanup } from "solid-js";

import { useLibraryItems } from "../../queries/library";

/** The `@` people list above the message box; ↑ ↓ choose, Enter or Tab inserts, Escape closes. */
export function Mentions(props: {
  query: string;
  onPick: (name: string) => void;
  onClose: () => void;
}) {
  const people = useLibraryItems(() => "people");
  const [active, setActive] = createSignal(0);
  const matches = () =>
    (people.data ?? [])
      .filter((p) => p.name.toLowerCase().startsWith(props.query.toLowerCase()))
      .slice(0, 6);
  const onKey = (e: KeyboardEvent) => {
    const n = matches().length;
    if (e.key === "Escape") return props.onClose();
    if (!n) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => (a + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
    }
    if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      props.onPick(matches()[Math.min(active(), n - 1)].name);
    }
  };
  // Listens in the capture phase, ahead of the box's own Enter-to-send.
  document.addEventListener("keydown", onKey, true);
  onCleanup(() => document.removeEventListener("keydown", onKey, true));
  return (
    <div
      role="listbox"
      aria-label="People"
      class="popover absolute inset-x-0 bottom-full z-(--layer-raised) mb-1 max-h-60 overflow-y-auto p-1"
    >
      <For
        each={matches()}
        fallback={
          <p class="px-3 py-2 text-sm text-muted">
            {(people.data ?? []).length ? "No one matches." : "No people yet. Add them in Library."}
          </p>
        }
      >
        {(p, i) => (
          <button
            type="button"
            role="option"
            aria-selected={i() === active() ? "true" : "false"}
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => props.onPick(p.name)}
            class="list-box-item list-box-item--default w-full aria-selected:bg-default"
          >
            {p.name}
            <span class="truncate text-xs text-muted">{p.description}</span>
          </button>
        )}
      </For>
    </div>
  );
}
