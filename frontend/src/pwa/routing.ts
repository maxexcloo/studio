// How the service worker answers a request. API calls, the event stream, media, share pages and
// MCP always go straight to the network, so the worker never serves stale account data.
type Strategy = "asset" | "navigation" | undefined;

const NETWORK_ONLY = ["/admin/radiance", "/api/", "/mcp", "/share/"];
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

/** Whether a window at `raw` mounts Studio's shell and can handle in-app notification routing. */
export function isShellClient(raw: string, origin: string) {
  const url = new URL(raw);
  if (url.origin !== origin) return false;
  return (
    url.pathname !== "/sign-in" && !NETWORK_ONLY.some((prefix) => url.pathname.startsWith(prefix))
  );
}
