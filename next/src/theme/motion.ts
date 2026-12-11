import { spring } from "motion";

/** The spring behind sheets, the dock and the tab indicator; `--ease-spring` in tokens.css samples it. */
export const SPRING = { type: spring, bounce: 0.15, duration: 0.4 } as const;
/** Sheets slide in and out in 200ms, ease-out. */
export const SLIDE = { duration: 0.2, ease: [0.22, 1, 0.36, 1] } as const;
/** A firmer spring for drags that settle on a snap point. */
export const SNAP = { type: spring, bounce: 0, duration: 0.35 } as const;

export const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
