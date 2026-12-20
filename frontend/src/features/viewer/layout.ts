import { createSignal, onCleanup, onSettled } from "solid-js";

import { persisted } from "../../lib/persisted";
import { desktop, wide as roomy } from "../../lib/viewport";

// A wide screen opens with Details beside the media; the strip waits for its handle.
const [layout, saveLayout] = persisted("viewer", { panel: true, strip: false });
// A portrait tablet's media would be crushed beside the panel, so there it opens only when asked.
const [tabletPanel, setTabletPanel] = createSignal(false);

/** Details shows as the side panel, on a tablet or wider. */
export const wide = () => desktop() && (roomy() ? layout.panel : tabletPanel());
export const togglePanel = () =>
  roomy() ? saveLayout({ panel: !layout.panel }) : setTabletPanel(!tabletPanel());

/** The thumbnail strip shows. */
export const stripShown = () => layout.strip;
export const toggleStrip = () => saveLayout({ strip: !layout.strip });

/** The solid bars' heights, which the media sits between: the header and the bottom bar without a video's controls. */
const [bars, setBars] = createSignal({ top: 0, bottom: 0 }, { ownedWrite: true });
export { bars };
/**
 * A bar's ref that keeps its height in `bars`, plus any `border` outside it: read as it mounts, so the
 * media opens clear of it, and no longer once it goes, so the next opening starts from it.
 */
export const trackBar =
  (edge: "top" | "bottom", border = 0) =>
  (el: HTMLElement) => {
    const measure = () => setBars((b) => ({ ...b, [edge]: el.offsetHeight + border }));
    const watch = new ResizeObserver(measure);
    onSettled(() => {
      measure();
      watch.observe(el);
    });
    onCleanup(() => watch.disconnect());
  };
/** The height of a video's controls, which sit above the rest of the bottom bar, at every size and density. */
export const VIDEO_CONTROLS = 48;
