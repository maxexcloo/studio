// Native requests go to the configured Studio server with the session token. expo/fetch streams
// response bodies, which the event stream needs and React Native's own fetch cannot.
import { fetch as expoFetch } from "expo/fetch";

import { sessionToken } from "./credentials.native.ts";

const configured = process.env.EXPO_PUBLIC_STUDIO_ORIGIN;
if (!configured) throw new Error("EXPO_PUBLIC_STUDIO_ORIGIN is not set");
export const origin = configured.replace(/\/+$/, "");

function authorisation(): Record<string, string> {
  const token = sessionToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export const platformFetch = ((input: RequestInfo | URL, init: RequestInit = {}) =>
  expoFetch(String(input), {
    body: init.body ?? null,
    headers: { ...(init.headers as Record<string, string>), ...authorisation() },
    method: init.method ?? "GET",
    signal: init.signal ?? null,
  })) as typeof fetch;

/** An image source for a Studio path or URL, such as a media file or a job preview. */
export const mediaSource = (path: string) => ({
  headers: authorisation(),
  uri: path.startsWith("/") ? origin + path : path,
});

/** Posts JSON to a route the generated contract does not describe yet. */
export async function postJSON<T>(path: string, body: unknown): Promise<T> {
  const response = await platformFetch(origin + path, {
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
  const answer = await response.json().catch(() => null);
  if (!response.ok) throw new Error(answer?.error ?? response.statusText);
  return answer as T;
}
