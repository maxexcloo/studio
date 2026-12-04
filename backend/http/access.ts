import { accountSession } from "../account/account-store.ts";
import { classifyClient } from "./client-trust.ts";

type AccountRequest = NonNullable<Parameters<typeof classifyClient>[0]> & {
  studioClient?: ReturnType<typeof classifyClient>;
  studioAccount?: { role?: string; credential?: unknown } | null;
};

/** Who is asking, worked out once per request. */
export function clientOf(req?: AccountRequest | null) {
  if (!req) return { address: "", proxied: false, thisComputer: false };
  if (!req.studioClient) req.studioClient = classifyClient(req);
  return req.studioClient;
}

export const accountCookieName = "studio_account";

export function cookieToken(req?: AccountRequest | null, name = accountCookieName) {
  for (const part of String(req?.headers?.cookie || "").split(";")) {
    const index = part.indexOf("=");
    if (index < 0 || part.slice(0, index).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      return "";
    }
  }
  return "";
}

/**
 * Looking after the studio: an administrator account in account mode; in single-user mode,
 * the computer Studio runs on, the only one it answers.
 */
export function canAdmin(req?: AccountRequest | null) {
  if (process.env.STUDIO_MULTI_USER === "1") {
    if (!req?.studioAccount && req) req.studioAccount = accountSession(cookieToken(req));
    // A personal MCP token never carries administrator authority.
    return (
      req?.studioAccount?.role === "administrator" && req.studioAccount.credential !== "mcp-token"
    );
  }
  return clientOf(req).thisComputer;
}
