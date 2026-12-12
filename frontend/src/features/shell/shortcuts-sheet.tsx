import { createSignal, For, Show } from "solid-js";

import { activeShortcuts } from "../../lib/shortcuts";
import { Sheet } from "../../ui/sheet";

const [open, setOpen] = createSignal(false);
export const openShortcuts = () => setOpen(true);

const GLOBAL = [
  ["?", "Keyboard Shortcuts"],
  ["1 – 4", "Chat, Images, Videos, Dream"],
  ["/", "Search the gallery"],
  ["N", "Open the composer"],
  ["Esc", "Close the topmost layer"],
];
const Keys = (props: { keys: string }) => (
  <span class="flex gap-1">
    <For
      each={props.keys
        .replace("1 or 2 or 3 or 4 or 5 or 6 or 7 or 8 or 9", "1 – 9")
        .replace("Mod", navigator.platform.startsWith("Mac") ? "⌘" : "Ctrl")
        .split(/(?<=\S) or /)}
    >
      {(k) => <kbd class="kbd">{k === " " ? "Space" : k}</kbd>}
    </For>
  </span>
);

/** The ? help sheet: the keys of the surface in front, then Studio's own. */
export function ShortcutsSheet() {
  const row = "flex min-h-10 items-center justify-between gap-4 text-sm";
  return (
    <Sheet open={open()} onOpenChange={setOpen} title="Keyboard Shortcuts" placement="right">
      <div class="space-y-5">
        <Show when={activeShortcuts()?.name !== "Studio" && activeShortcuts()}>
          {(scope) => (
            <section>
              <h3 class="mb-1 text-xs text-muted">{scope().name}</h3>
              <For each={scope().list}>
                {(s) => (
                  <div class={row}>
                    <span>{s.label}</span>
                    <Keys keys={s.keys} />
                  </div>
                )}
              </For>
            </section>
          )}
        </Show>
        <section>
          <h3 class="mb-1 text-xs text-muted">Studio</h3>
          <For each={GLOBAL}>
            {([keys, label]) => (
              <div class={row}>
                <span>{label}</span>
                <Keys keys={keys} />
              </div>
            )}
          </For>
        </section>
      </div>
    </Sheet>
  );
}
