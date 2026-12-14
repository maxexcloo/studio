import { createSignal } from "solid-js";

import { persisted } from "../../lib/persisted";
import { desktop } from "../../lib/viewport";

// Desktop opens with Details and the strip beside the media; phones always show the strip.
const [layout, saveLayout] = persisted("viewer", { desktopStrip: true, panel: true });

/** Details shows as the desktop's side panel. */
export const wide = () => desktop() && layout.panel;
export const togglePanel = () => saveLayout({ panel: !layout.panel });

/** The thumbnail strip shows. */
export const stripShown = () => !desktop() || layout.desktopStrip;
export const toggleStrip = () => desktop() && saveLayout({ desktopStrip: !layout.desktopStrip });

/** How far the desktop bar, wrapped onto more rows in a narrow window, rises past its one row. */
export const [raise, setRaise] = createSignal(0, { ownedWrite: true });
