import { createStore, snapshot } from "solid-js";

/** A store saved to localStorage under `studio:<key>`. */
export function persisted<T extends object>(key: string, init: T) {
  const k = `studio:${key}`;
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
