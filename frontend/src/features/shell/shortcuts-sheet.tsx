import { For } from "solid-js";

import { activeShortcuts, registeredShortcuts } from "../../lib/shortcuts";
import { Sheet } from "../../ui/sheet";
import { setShortcutsOpen, shortcutsOpen } from "./sheets";
import { Keys } from "./shortcut-keys";

/** The ? help sheet: the keys of the surface in front, then Studio's own. */
export function ShortcutsSheet() {
  const scopes = () => {
    const front = activeShortcuts(),
      studio = registeredShortcuts().find((s) => s.name === "Studio");
    return [...new Set([front, studio])].filter((s) => !!s);
  };
  return (
    <Sheet
      open={shortcutsOpen()}
      onOpenChange={setShortcutsOpen}
      title="Keyboard Shortcuts"
      placement="right"
    >
      <div class="space-y-5">
        <For each={scopes()}>
          {(scope) => (
            <section>
              <h3 class="mb-1 text-xs text-muted">{scope.name}</h3>
              <ShortcutList list={scope.list} />
            </section>
          )}
        </For>
      </div>
    </Sheet>
  );
}

/** A surface's keys, one row each: what it does, then its keys. */
export const ShortcutList = (props: { list: { keys: string; label: string }[] }) => (
  <For each={props.list}>
    {(s) => (
      <div class="flex min-h-10 items-center justify-between gap-4 text-sm">
        <span>{s.label}</span>
        <Keys keys={s.keys} />
      </div>
    )}
  </For>
);
