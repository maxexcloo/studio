// Sheets: a centred dialog on desktop and a drawer from the bottom on phones (web/panel-base.tsx).
// The panel loads with the other popups after the first paint (web/popups.ts).
import { lazy, type ReactNode, Suspense, useState } from "react";

import type { SheetProps } from "./types";

const Base = lazy(() => import("./web/popups").then((module) => ({ default: module.Panel })));

export type PanelProps = SheetProps & { footer?: ReactNode; full?: boolean };

export function Panel(props: PanelProps) {
  // Once opened it stays mounted, so closing still animates.
  const [used, setUsed] = useState(props.open);
  if (props.open && !used) setUsed(true);
  return used ? (
    <Suspense>
      <Base {...props} />
    </Suspense>
  ) : null;
}

/** The shared sheet contract: a titled panel with Close and no footer. */
export function Sheet(props: SheetProps) {
  return <Panel {...props} />;
}
