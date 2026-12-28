import { allShortcuts } from "../../../lib/shortcut-keys";
import { sortedBy } from "../../../lib/sort";
import { ShortcutGroups } from "../../shell/shortcut-list";

/** Keyboard Shortcuts: every surface's keys, A–Z; ? shows the surface in front. */
export default function Shortcuts() {
  return <ShortcutGroups scopes={sortedBy(allShortcuts(), (scope) => scope.name)} />;
}
