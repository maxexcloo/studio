import { resetAccountState } from "./account-reset";

const KEY = "studio:account";

/** The account whose saved state this page loaded; empty until one has signed in on this device. */
let scope = localStorage.getItem(KEY) ?? "";

const RELOADED = "studio-reloaded-signed-in";
/** Whether Studio reloaded this page itself while an account was signed in. */
const carried = sessionStorage.getItem(RELOADED) !== null;
sessionStorage.removeItem(RELOADED);
let signedIn = carried;
/** Whether an account was signed in here, on this page or the one Studio reloaded into it. */
export const wasSignedIn = () => signedIn;
/** Reloads the page by Studio's own doing, so a session found ended after it still ended while Studio was open. */
export function reload() {
  if (signedIn) sessionStorage.setItem(RELOADED, "");
  location.reload();
}

/** The number of the account this page is for, empty until known. */
export const pageAccount = () => scope;
/** Where an account's own state is kept: each account on a shared device keeps its own. */
export const accountKey = (name: string) => `studio:${scope}:${name}`;

let leaving = false;
/**
 * A device's first account takes over the state this page kept before it was known, in place. Another
 * account than the one this page loaded for empties what modules hold (`onAccountReset`) and reloads,
 * so nothing of the first one stays, even while the page is going.
 */
export function adopt(id: number) {
  signedIn = true;
  // Several requests may each bring word of the other account before the reload.
  if (String(id) === scope || leaving) return;
  localStorage.setItem(KEY, String(id));
  if (scope) {
    leaving = true;
    resetAccountState();
    return location.reload();
  }
  const from = "studio::";
  for (const k of Object.keys(localStorage)) {
    if (!k.startsWith(from)) continue;
    localStorage.setItem(`studio:${id}:${k.slice(from.length)}`, localStorage.getItem(k)!);
    localStorage.removeItem(k);
  }
  scope = String(id);
}
