/** What pausing does, said the same on Activity's top bar and in a run's and a job's menu. */
export const pauseAll = (paused: boolean | undefined) =>
  paused ? "Starts your waiting work again." : "Pauses your waiting work.";
/** What an administrator's Pause Dream does, in Activity's top bar as in Workers. */
export const pauseDream = (held: boolean | undefined) =>
  held ? "Resumes Dream for every account." : "Pauses Dream for every account.";
export const pauseRun = (held: boolean) =>
  held ? "Starts its waiting work again." : "Pauses its waiting work.";
/** What Activity's Stop All reaches, which it stops without asking. */
export const stopEverything = (everyone: boolean, dream: boolean) =>
  `Stops ${everyone ? "every account's" : "your"} waiting and running work${dream ? ", Dream's included" : ""}.`;
