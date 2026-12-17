import { createSignal, onSettled } from "solid-js";

import { desktop } from "../../lib/viewport";

/**
 * How far the composer's chips give way to fit their row: 0 named, 1 icons only, 2 (desktop) with
 * the last few in More. The Output switch beside them narrows as they compact, so each step's chip
 * width is noted beside the room it leaves them, and the first step that fits is the one answer
 * for the row's width.
 */
export function useChipFit(row: () => HTMLElement) {
  const [step, setStep] = createSignal(0, { ownedWrite: true });
  let notes: { width: number; room: number }[] = [],
    outerWidth = 0;
  onSettled(() => {
    const chips = row();
    const measure = () => {
      const kids = ([...chips.children] as HTMLElement[]).filter((k) => k.offsetWidth);
      const gap = parseFloat(getComputedStyle(chips).columnGap) || 0;
      const width = kids.reduce((w, k) => w + k.offsetWidth + gap, -gap);
      const outer = chips.parentElement!.clientWidth;
      // A new row width starts again from named chips; new chip content only steps on from here,
      // so text that keeps changing, such as a loading model's, can't make the row flip.
      if (outer !== outerWidth) {
        outerWidth = outer;
        notes = [];
        if (step() !== 0) {
          setStep(0);
          requestAnimationFrame(measure);
          return;
        }
      } else if (notes[step()] && notes[step()].width !== width) notes = [];
      notes[step()] = { width, room: chips.clientWidth };
      const most = desktop() ? 2 : 1;
      const fits = notes.findIndex((n, i) => i <= most && n && n.width <= n.room);
      const next = fits >= 0 ? fits : Math.min(most, step() + 1);
      if (next !== step()) {
        setStep(next);
        requestAnimationFrame(measure);
      }
    };
    const fit = new ResizeObserver(measure);
    fit.observe(chips.parentElement!);
    // A chip's text changing, or chips coming and going, changes what fits.
    const changed = new MutationObserver(measure);
    changed.observe(chips, { childList: true, characterData: true, subtree: true });
    return () => {
      fit.disconnect();
      changed.disconnect();
    };
  });
  return step;
}
