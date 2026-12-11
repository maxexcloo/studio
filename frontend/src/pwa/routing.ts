// How the service worker answers a request. API calls, the event stream, media, share pages and
// MCP always go straight to the network, so the worker never serves stale account data.
export type Strategy = "asset" | "navigation" | undefined;

/** How long a page load waits for the network before using the cached shell. */
export const NAVIGATION_TIMEOUT_MS = 3000;

// /next/ is the Solid app in development, which this worker must never answer with its own shell.
const NETWORK_ONLY = ["/api/", "/mcp", "/next/", "/share/"];
/** Where the build puts content-hashed files. */
const HASHED = "/assets/";

export function strategy(
  request: Pick<Request, "method" | "mode" | "url">,
  origin: string,
): Strategy {
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== origin) return undefined;
  if (NETWORK_ONLY.some((prefix) => url.pathname.startsWith(prefix))) return undefined;
  if (request.mode === "navigate") return "navigation";
  // Hashed build files never change, so a cached copy is always right.
  return url.pathname.startsWith(HASHED) ? "asset" : undefined;
}

/**
 * Network first: the newest shell when the network answers within the timeout, otherwise the
 * cached shell. A slow answer still wins when nothing is cached.
 */
export async function networkFirst(
  network: Promise<Response>,
  cached: () => Promise<Response | undefined>,
  timeout: Promise<void>,
) {
  const answer = network.then((response) =>
    response.ok ? response : Promise.reject(new Error(`${response.status}`)),
  );
  answer.catch(() => {});
  try {
    const first = await Promise.race([answer, timeout]);
    if (first) return first;
  } catch {
    return (await cached()) ?? network;
  }
  return (await cached()) ?? answer.catch(() => network);
}
