/** What pausing does, said the same in the panel's menu, a run's and a job's. */
export const pauseAll = (paused: boolean | undefined) =>
  paused ? "Starts your waiting work again." : "Pauses your waiting work.";
export const pauseRun = (held: boolean) =>
  held ? "Starts its waiting work again." : "Pauses its waiting work.";
