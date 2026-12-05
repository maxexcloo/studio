// iOS has no title row: the shared navigation bar shows the space's actions and menu.
import { Toolbar } from "./Toolbar";
import type { ColumnHeaderProps } from "./types";

export function ColumnHeader({ actions, menu, space }: ColumnHeaderProps) {
  return <Toolbar actions={actions} filter={menu} space={space} />;
}
