import { createSignal, For } from "solid-js";

import { activeShortcuts, registeredShortcuts } from "../../lib/shortcuts";
import { Sheet } from "../../ui/sheet";
import { Keys } from "./shortcut-keys";

const [open, setOpen] = createSignal(false);
export const openShortcuts = () => setOpen(true);

/** The ? help sheet: the keys of the surface in front, then Studio's own. */
export function ShortcutsSheet() {
  const scopes = () => {
    const front = activeShortcuts(),
      studio = registeredShortcuts().find((s) => s.name === "Studio");
    return [...new Set([front, studio])].filter((s) => !!s);
  };
  return (
    <Sheet open={open()} onOpenChange={setOpen} title="Keyboard Shortcuts" placement="right">
      <div class="space-y-5">
        <For each={scopes()}>
          {(scope) => (
            <section>
              <h3 class="mb-1 text-xs text-muted">{scope.name}</h3>
              <For each={scope.list}>
                {(s) => (
                  <div class="flex min-h-10 items-center justify-between gap-4 text-sm">
                    <span>{s.label}</span>
                    <Keys keys={s.keys} />
                  </div>
                )}
              </For>
            </section>
          )}
        </For>
      </div>
    </Sheet>
  );
}
