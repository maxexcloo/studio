// The native session token, kept in the Keychain. Native requests send it as a bearer token
// because the sign-in browser's cookies never reach the app's own requests.
import { deleteItemAsync, getItem, setItem } from "expo-secure-store";

const KEY = "studio-session";
const listeners = new Set<() => void>();
let token = getItem(KEY);

export const sessionToken = () => token;

export function setSessionToken(next: string | null) {
  token = next;
  if (next) setItem(KEY, next);
  else void deleteItemAsync(KEY);
  for (const listener of listeners) listener();
}

export function onSessionChange(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
