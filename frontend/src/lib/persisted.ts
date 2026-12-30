import { createStore, getOwner, onCleanup } from "solid-js";

import { accountKey } from "./account";

/** What is saved, or nothing when it is missing or malformed. */
export const parse = (raw: string | null) => {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
};

/**
 * A store saved to localStorage under the account's own key, or `studio:<key>` when `device` makes
 * it device-wide. `unsaved` keys, such as search queries, live in the store but never in storage.
 * Returns the store, its save, and the copy last saved, which is current even while a mutation under
 * way holds back the store's writes.
 */
export function persisted<T extends object>(
  key: string,
  init: T,
  device = false,
  unsaved: (keyof T)[] = [],
) {
  const name = () => (device ? `studio:${key}` : accountKey(key));
  // Saved from this copy, since store writes apply only on flush and back-to-back saves would drop the first.
  const stored = parse(localStorage.getItem(name()));
  for (const f of unsaved) delete stored[f];
  let saved: T = { ...init, ...stored };
  const [state, setState] = createStore<T>({ ...init, ...stored });
  const save = (patch: Partial<T>) => {
    saved = { ...saved, ...patch };
    const out = { ...saved };
    for (const f of unsaved) delete out[f];
    try {
      localStorage.setItem(name(), JSON.stringify(out));
    } catch {
      // Storage may be unavailable or full (e.g. private browsing); keep the in-memory update.
    }
    setState((s) => {
      Object.assign(s, patch);
    });
  };
  // Another tab's save replaces this tab's copy of the saved keys and leaves the unsaved ones be.
  const onStorage = (e: StorageEvent) => {
    if (e.key !== name() || e.storageArea !== localStorage) return;
    const next = { ...init, ...parse(e.newValue) };
    for (const f of unsaved) delete next[f];
    saved = { ...saved, ...next };
    setState((s) => {
      Object.assign(s, next);
    });
  };
  window.addEventListener("storage", onStorage);
  if (getOwner()) onCleanup(() => window.removeEventListener("storage", onStorage));
  return [state, save, (): Readonly<T> => saved] as const;
}
