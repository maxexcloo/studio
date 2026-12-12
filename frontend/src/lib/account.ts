const KEY = "studio:account";

/** The account whose saved state this page loaded; empty until one has signed in on this device. */
const scope = localStorage.getItem(KEY) ?? "";

/** Where an account's own state is kept: each account on a shared device keeps its own. */
export const accountKey = (name: string) => `studio:${scope}:${name}`;

/** Another account than the one this page loaded for has signed in, so the page reloads with its state. */
export function adopt(id: number) {
  if (String(id) === scope) return;
  localStorage.setItem(KEY, String(id));
  location.reload();
}

/** Signing out leaves the next sign-in with no account's state loaded. */
export const forget = () => localStorage.removeItem(KEY);
