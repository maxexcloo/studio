import { createSignal } from "solid-js";

import { persisted } from "../../lib/persisted";
import { desktop } from "../../lib/viewport";

// Desktop opens with Details beside the media; the strip waits for its handle.
const [layout, saveLayout] = persisted("viewer", { panel: true, strip: false });

/** Details shows as the desktop's side panel. */
export const wide = () => desktop() && layout.panel;
export const togglePanel = () => saveLayout({ panel: !layout.panel });

/** The thumbnail strip shows. */
export const stripShown = () => layout.strip;
export const toggleStrip = () => saveLayout({ strip: !layout.strip });

/** How far the desktop bar, wrapped onto more rows in a narrow window, rises past its one row. */
export const [raise, setRaise] = createSignal(0, { ownedWrite: true });
