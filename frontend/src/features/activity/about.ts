/** What pausing does, said the same in the panel's menu, a run's and a job's. */
export const pauseAll = (paused: boolean | undefined) =>
  paused ? "Starts your waiting work again." : "Holds your waiting work; the rest finishes.";
export const pauseRun = (held: boolean) =>
  held
    ? "Starts this run's waiting work again."
    : "Holds this run's waiting work; the rest finishes.";
