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

/** The solid bars' heights, which the media sits between: the header and the bottom bar without a video's controls. */
export const [bars, setBars] = createSignal({ top: 0, bottom: 0 }, { ownedWrite: true });
/** The height of a video's controls, which sit above the rest of the bottom bar. */
export const VIDEO_CONTROLS = 56;
/** PhotoSwipe's page arrow width. */
export const ARROW = 75;
