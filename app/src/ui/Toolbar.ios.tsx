// iOS has no band: the shared navigation bar (Spaces.ios) shows the open space's search and menu,
// and a bottom toolbar while selecting.
import { useEffect } from "react";

import { publish, unpublish } from "./bars";
import type { ToolbarProps } from "./types";

export function Toolbar(props: ToolbarProps) {
  useEffect(() => publish(props));
  useEffect(() => () => unpublish(props.space), [props.space]);
  return null;
}
