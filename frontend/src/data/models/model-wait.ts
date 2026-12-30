import { createSignal } from "solid-js";

import type { StoreModelWaiting } from "../../api/types.gen.ts";

/** How long a wait shows without word from the server, which repeats it every two seconds. */
const STALE = 10_000;

const [waits, setWaits] = createSignal<readonly StoreModelWaiting[]>([]);
const timers = new Map<string, ReturnType<typeof setTimeout>>();

const drop = (model: string) => {
  clearTimeout(timers.get(model));
  timers.delete(model);
  setWaits((all) => all.filter((w) => w.model !== model));
};

/** Keeps what the text being written for this account waits on, as `model.waiting` events tell it. */
export function noteModelWait(wait: StoreModelWaiting) {
  if (!wait.waiting) return drop(wait.model);
  clearTimeout(timers.get(wait.model));
  timers.set(
    wait.model,
    setTimeout(() => drop(wait.model), STALE),
  );
  setWaits((all) => [...all.filter((w) => w.model !== wait.model), wait]);
}

/** Why text being written now has yet to begin, such as "Loading Qwen · 40% Read", or "". */
export const modelWait = () => waits().at(-1)?.waiting ?? "";

/** `modelWait` for a button, which keeps its width: only that a model loads or is restored, or "". */
export const modelWaitShort = () => {
  const verb = modelWait().split(" ")[0];
  return verb === "Loading" || verb === "Restoring" ? `${verb} Model…` : "";
};
