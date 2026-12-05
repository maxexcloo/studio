// Native requests go to the configured Studio server with the session token. expo/fetch streams
// response bodies, which the event stream needs and React Native's own fetch cannot.
import { fetch as expoFetch } from "expo/fetch";

import { sessionToken } from "./credentials.native.ts";

const configured = process.env.EXPO_PUBLIC_STUDIO_ORIGIN;
if (!configured) throw new Error("EXPO_PUBLIC_STUDIO_ORIGIN is not set");
export const origin = configured.replace(/\/+$/, "");

export { onSessionChange } from "./credentials.native.ts";

/** The session token, for Studio's own URLs only; Civitai and Reddit media must never see it. */
function authorisation(url: string): Record<string, string> {
  const token = sessionToken();
  const own = url === origin || url.startsWith(`${origin}/`);
  return token && own ? { Authorization: `Bearer ${token}` } : {};
}

/** The bearer token is the only credential, so cookies are neither sent nor stored. */
export const platformFetch = ((input: RequestInfo | URL, init: RequestInit = {}) => {
  const url = String(input);
  return expoFetch(url, {
    body: init.body ?? null,
    credentials: "omit",
    headers: { ...(init.headers as Record<string, string>), ...authorisation(url) },
    method: init.method ?? "GET",
    signal: init.signal ?? null,
  });
}) as typeof fetch;

/** An image source for a Studio path or any URL, such as a media file or a job preview. */
export function mediaSource(path: string) {
  const uri = path.startsWith("/") ? origin + path : path;
  return { headers: authorisation(uri), uri };
}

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
