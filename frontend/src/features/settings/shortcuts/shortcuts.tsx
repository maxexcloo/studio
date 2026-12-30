import { allShortcuts } from "../../../lib/keys/shortcut-keys";
import { sortedBy } from "../../../lib/lists/sort";
import { ShortcutGroups } from "./shortcut-list";

/** Keyboard Shortcuts: every surface's keys, A–Z; ? shows the surface in front. */
export default function Shortcuts() {
  return <ShortcutGroups scopes={sortedBy(allShortcuts(), (scope) => scope.name)} />;
}
