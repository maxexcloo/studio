// iOS has no band: the shared navigation bar (Spaces.ios) shows the open space's search and menu,
// and a bottom toolbar while selecting. View actions join that one menu; named menus, such as
// Import, become titled sections in it.
import { useEffect } from "react";

import { publish, unpublish } from "./bars";
import type { ToolbarProps } from "./types";

export function Toolbar({ viewActions = [], ...props }: ToolbarProps) {
  const actions = [...(props.actions ?? []), ...viewActions];
  useEffect(() => publish({ ...props, actions }));
  useEffect(() => () => unpublish(props.space), [props.space]);
  return null;
}
