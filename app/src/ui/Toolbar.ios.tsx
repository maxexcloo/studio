// iOS has no band: the shared navigation bar (Spaces.ios) shows the open space's search and menu,
// and a bottom toolbar while selecting. Named menus and view actions join that one menu.
import { useEffect } from "react";

import { publish, unpublish } from "./bars";
import type { ToolbarProps } from "./types";

export function Toolbar({ menus = [], viewActions = [], ...props }: ToolbarProps) {
  const actions = [
    ...menus.flatMap((menu) => menu.actions),
    ...(props.actions ?? []),
    ...viewActions,
  ];
  useEffect(() => publish({ ...props, actions }));
  useEffect(() => () => unpublish(props.space), [props.space]);
  return null;
}
