import { useSyncExternalStore } from "react";

import { noHistory } from "./environment";

// Installed or framed apps never push history entries: back is the app's own stack.
const stack: string[] = [];
const listeners = new Set<() => void>();
let current = location.pathname + location.search;
let reloadOnNavigate = false;

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function commit(to: string, push: boolean) {
  if (push) history.pushState(null, "", to);
  else history.replaceState(null, "", to);
  current = to;
  emit();
}

window.addEventListener("popstate", () => {
  stack.pop();
  current = location.pathname + location.search;
  emit();
});

/** A new service worker took over: the next navigation loads the new build. */
export function reloadOnNextNavigation() {
  reloadOnNavigate = true;
}

/**
 * Goes to a path, optionally with a query (`/?section=models&record=aurora`). `replace` updates
 * the current entry, for state such as a selected record that Back should not step through.
 */
export function navigate(to: string, { replace = false } = {}) {
  if (to === current) return;
  if (reloadOnNavigate) {
    location.replace(to);
    return;
  }
  if (!replace) stack.push(current);
  commit(to, !replace && !noHistory);
}

export function back(fallback = "/") {
  if (!noHistory && stack.length > 0) {
    history.back();
    return;
  }
  commit(stack.pop() ?? fallback, false);
}

export function useRoute() {
  const href = useSyncExternalStore(subscribe, () => current);
  const url = new URL(href, location.origin);
  return { params: url.searchParams, path: url.pathname };
}
