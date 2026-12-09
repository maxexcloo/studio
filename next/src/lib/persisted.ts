import { createStore, snapshot } from "solid-js";

import { accountKey } from "./account";

/** A store saved to localStorage under the account's own key, or `studio:<key>` when `device` makes it device-wide. */
export function persisted<T extends object>(key: string, init: T, device = false) {
  const k = device ? `studio:${key}` : accountKey(key);
  const [state, setState] = createStore<T>({
    ...init,
    ...JSON.parse(localStorage.getItem(k) ?? "{}"),
  });
  const save = (patch: Partial<T>) => {
    setState((s) => {
      Object.assign(s, patch);
    });
    localStorage.setItem(k, JSON.stringify({ ...snapshot(state), ...patch }));
  };
  return [state, save] as const;
}
