import { useSyncExternalStore } from "react";

import { noHistory, standalone } from "./environment";

// Installed or framed apps never push history entries: back is the app's own stack.
const stack: string[] = [];
const listeners = new Set<() => void>();
/** Where this device was last, so launching the installed app resumes there. */
const LAST = "studio-last-location";
if (standalone && location.pathname === "/" && !location.search) {
  const last = localStorage.getItem(LAST);
  if (last) history.replaceState(null, "", last);
}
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
  localStorage.setItem(LAST, to);
  emit();
}

window.addEventListener("popstate", () => {
  stack.pop();
  current = location.pathname + location.search;
  emit();
});

/** A new service worker took over: the next navigation (not a query update) loads the new build. */
export function reloadOnNextNavigation() {
  reloadOnNavigate = true;
}

/**
 * Goes to a path, optionally with a query (`/?section=models&record=aurora`). `replace` updates
 * the current entry, for state such as a selected record that Back should not step through.
 */
export function navigate(to: string, { replace = false } = {}) {
  if (to === current) return;
  // Swaps to a new build on a real navigation, never on a query update mid-flow.
  if (reloadOnNavigate && !replace) {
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

/** Replaces the given query keys (undefined removes one) on the URL as it is now. */
export function setParams(next: Record<string, string | undefined>) {
  const query = new URLSearchParams(location.search);
  for (const [key, value] of Object.entries(next)) {
    if (value === undefined) query.delete(key);
    else query.set(key, value);
  }
  const search = query.toString();
  navigate(search ? `${location.pathname}?${search}` : location.pathname, { replace: true });
}
