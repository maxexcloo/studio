import { setShortcutsOpen, shortcutsOpen } from "../../app/pages/sheets";
import { activeShortcuts, registeredShortcuts } from "../../lib/keys/shortcuts";
import { Sheet } from "../../ui/layers/sheet";
import { ShortcutGroups } from "../settings/shortcuts/shortcut-list";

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
        <ShortcutGroups scopes={scopes()} />
      </div>
    </Sheet>
  );
}
