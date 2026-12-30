import { createSignal, onSettled } from "solid-js";

import { persisted } from "../../../lib/saved/persisted";
import { desktop, wide as roomy } from "../../../lib/screen/viewport";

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

/** The solid bars' heights, which the media sits between: the header and the bottom bar. */
const [bars, setBars] = createSignal({ top: 0, bottom: 0 });
export { bars };
/**
 * A bar's ref that keeps its height in `bars`, plus any `border` outside it: read as it mounts, so the
 * media opens clear of it, and no longer once it goes, so the next opening starts from it.
 */
export function trackBar(edge: "top" | "bottom", border = 0) {
  let bar!: HTMLElement;
  onSettled(() => {
    const measure = () => setBars((b) => ({ ...b, [edge]: bar.offsetHeight + border }));
    const watch = new ResizeObserver(measure);
    measure();
    watch.observe(bar);
    return () => watch.disconnect();
  });
  return (el: HTMLElement) => void (bar = el);
}
