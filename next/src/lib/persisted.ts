import { createStore, snapshot } from "solid-js";

import { accountKey } from "./account";

/**
 * A store saved to localStorage under the account's own key, or `studio:<key>` when `device` makes
 * it device-wide. `unsaved` keys, such as search queries, live in the store but never in storage.
 */
export function persisted<T extends object>(
  key: string,
  init: T,
  device = false,
  unsaved: (keyof T)[] = [],
) {
  const k = device ? `studio:${key}` : accountKey(key);
  const stored = JSON.parse(localStorage.getItem(k) ?? "{}");
  for (const f of unsaved) delete stored[f];
  const [state, setState] = createStore<T>({ ...init, ...stored });
  const save = (patch: Partial<T>) => {
    setState((s) => {
      Object.assign(s, patch);
    });
    const out = { ...snapshot(state), ...patch };
    for (const f of unsaved) delete out[f];
    localStorage.setItem(k, JSON.stringify(out));
  };
  return [state, save] as const;
}
