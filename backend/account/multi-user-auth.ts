import { BlockList, isIP } from "node:net";

import type { Application, Request, Response } from "express";

import { type RouteAccount, type RouteRun, directRoute } from "../domain/direct-route.ts";
import { accountCookieName, canAdmin, clientOf, cookieToken } from "../http/access.ts";
import { createGuessLimiter, waitWords } from "../http/guess-limit.ts";
import { hostnameOf } from "../http/request-guard.ts";
import { logWarning } from "../runtime/crash-log.ts";
import {
  accountAccessForId,
  accountMcpToken,
  accountMcpTokenStatus,
  accountSession,
  accountStoreSnapshot,
  assignAccessProfile,
  createAccountSession,
  createLocalAccount,
  defaultAccessProfileId,
  deleteAccessProfile,
  deleteAccount,
  dismissGatewayIdentity,
  ensureBuiltInAccessProfile,
  gatewayAdminTools,
  listAccessProfiles,
  listAccounts,
  listGatewayIdentities,
  ownAccount,
  renewAccountSession,
  resetAccountPassword,
  revokeAccountMcpToken,
  revokeAccountSession,
  rotateAccountMcpToken,
  saveAccessProfile,
  setAccountDisabled,
  setAccountRole,
  setDefaultAccessProfile,
  setGatewayAdminTools,
  setGatewayLink,
  signInWithOidcIdentity,
  updateOwnAccount,
  validateOwnAccountChange,
  verifyAccountMcpToken,
  verifyLocalAccount,
  wrongCurrentPassword,
} from "./account-store.ts";
import { queueGroupMutation } from "./multi-user-gate.ts";
import { createOidcClient, oidcConfigFromEnv } from "./oidc.ts";

type AuthRequest = NonNullable<Parameters<typeof clientOf>[0]> &
  Partial<Pick<Request, "path" | "url" | "method">> & {
    studioAccount?: RouteAccount;
  };
type AccountRequest = Request & AuthRequest;
type OidcClient = ReturnType<typeof createOidcClient>;
type RegisterOptions = {
  availableProfiles?: () => Promise<string[]>;
  cloudProfiles?: () => Promise<string[]>;
  oidcClient?: OidcClient | null;
};
type AuthRoute = (req: AccountRequest, res: Response) => unknown;
type RoutePattern = [method: string, path: RegExp];
const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : "Request failed.";

export const multiUserEnabled = process.env.STUDIO_MULTI_USER === "1";
const oidcStateCookie = `${accountCookieName}_oidc`;
const limiter = createGuessLimiter();

// Tailscale's address ranges: people on the owner's own network.
const tailnet = new BlockList();
tailnet.addSubnet("100.64.0.0", 10, "ipv4");
tailnet.addSubnet("fd7a:115c:a1e0::", 48, "ipv6");
const onTailnet = (address: string | undefined) => {
  if (!address) return false;
  const type = isIP(address);
  return type > 0 && tailnet.check(address, type === 4 ? "ipv4" : "ipv6");
};

/**
 * Whose guesses these are. Behind Traefik every request comes from the proxy's address, so a proxied
 * request counts against the client Cloudflare names, else the one the nearest proxy appended to
 * X-Forwarded-For. Tailnet clients (by address, or a MagicDNS name the host guard admitted) and this
 * computer are trusted: never locked out. A client can choose its own bucket with these headers,
 * so they serve only rate limiting, never another trust decision (that stays with clientOf).
 */
function guesser(req: AuthRequest) {
  const client = clientOf(req);
  const tailnetHost = hostnameOf(req.headers?.host).endsWith(".ts.net");
  if (!client.proxied)
    return {
      lane: client.address,
      trusted: client.thisComputer || onTailnet(client.address) || tailnetHost,
    };
  const forwarded = String(req.headers?.["x-forwarded-for"] || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const cloudflare = String(req.headers?.["cf-connecting-ip"] || "").trim();
  const named = cloudflare || forwarded.at(-1);
  return {
    lane: named ? `client:${named.slice(0, 64)}` : client.address,
    // Cloudflare names only clients from the internet.
    trusted: !cloudflare && (onTailnet(named) || tailnetHost),
  };
}

// Personal MCP tokens reach only the routes MCP itself calls, never account or studio administration.
const mcpBearerRoutes: RoutePattern[] = [
  // The account's own role and features (mcp/media.ts access), as the status route reports them.
  ["GET", /^\/api\/accounts\/status$/],
  ["GET", /^\/api\/models$/],
  ["GET", /^\/api\/user-presets$/],
  ["POST", /^\/api\/user-presets$/],
  ["PATCH", /^\/api\/user-presets\/[\w-]+$/],
  ["DELETE", /^\/api\/user-presets\/[\w-]+$/],
  ["GET", /^\/api\/loras\/info$/],
  // generate's character and models' character list.
  ["GET", /^\/api\/characters$/],
  // The cards tool's create, update, describe and delete.
  ["POST", /^\/api\/characters$/],
  ["PUT", /^\/api\/characters\/[\w-]+$/],
  ["DELETE", /^\/api\/characters\/[\w-]+$/],
  ["POST", /^\/api\/assistant\/cards\/describe$/],
  // rewrite_prompt, suggest_negative and suggest_loras.
  ["POST", /^\/api\/assistant\/(?:loras|negative|rewrite)$/],
  ["POST", /^\/api\/suggestions(?:\/inspect)?$/],
  ["GET", /^\/api\/assistant$/],
  // generate's finish estimate.
  ["GET", /^\/api\/estimate$/],
  // The account's LoRA likes and dislikes, which order every LoRA list MCP shows.
  ["GET", /^\/api\/loras\/library$/],
  ["POST", /^\/api\/generate$/],
  ["GET", /^\/api\/jobs\/[\w-]+$/],
  ["POST", /^\/api\/jobs\/[\w-]+\/cancel$/],
  ["GET", /^\/api\/gallery\/jobs\/[\w-]+$/],
  // The search tool: the account's own gallery search.
  ["GET", /^\/api\/gallery(?:\/collections)?$/],
  ["GET", /^\/api\/gallery\/items\/[^/]+$/],
  ["PATCH", /^\/api\/gallery\/items\/[^/]+\/metadata$/],
  ["POST", /^\/api\/gallery\/items\/[^/]+\/viewed$/],
  ["POST", /^\/api\/reference-assets\/upload$/],
  // A picture made elsewhere into the account's own uploads (gallery/import.ts), for scripted imports;
  // the multi-user gate keeps it to administrators.
  ["POST", /^\/api\/gallery\/import$/],
  // The reuse tool's extend: a video result's last frame as the next video's first.
  ["POST", /^\/api\/reference-assets\/from-gallery$/],
  // A multi-model run's side-by-side page, of the account's own image jobs.
  ["POST", /^\/api\/comparisons$/],
  // status and results read the comparisons their jobs are in.
  ["GET", /^\/api\/comparisons(?:\/[\w-]+)?$/],
  // The variants tool's lettered options and the user's pick.
  ["POST", /^\/api\/comparisons\/(?:recreate|variants)$/],
  ["POST", /^\/api\/comparisons\/[\w-]+\/again$/],
  ["PUT", /^\/api\/comparisons\/[\w-]+\/(?:rating|vote)$/],
  // A result the chat names by its number ("#12").
  ["GET", /^\/api\/results\/\d+$/],
  // An uploaded reference's own pixels (owner-scoped): rewrite_prompt's vision references and import's upload_id.
  ["GET", /^\/api\/reference-assets\/[^/]+\/media$/],
  ["POST", /^\/api\/reference-assets\/[^/]+\/subject-mask$/],
  ["GET", /^\/comfy\/view$/],
  // The account's own gallery, queue, Dream and taste (mcp/manage.ts) and reuse's upscale, as the
  // UI calls them; each route scopes to the account and checks its group's features.
  [
    "POST",
    /^\/api\/gallery\/(?:delete|export|favorite|frame|video-edit|errors\/clear|library-review\/[^/]+)$/,
  ],
  ["POST", /^\/api\/result-sets\/more$/],
  ["GET", /^\/api\/queue$/],
  ["POST", /^\/api\/queue\/(?:pause|resume|cancel-all|clear-failed|[\w-]+\/(?:clear|move|retry))$/],
  ["POST", queueGroupMutation],
  ["GET", /^\/api\/dream(?:\/discarded|\/inbox|\/notes)?$/],
  ["PUT", /^\/api\/dream\/settings$/],
  ["POST", /^\/api\/dream\/notes$/],
  ["DELETE", /^\/api\/dream\/notes\/[\w-]+$/],
  [
    "POST",
    /^\/api\/dream\/(?:pass|undo|[^/]+\/(?:keep|discard|super-like|more|variations)|(?:pairs|sets)\/[^/]+\/answer|inbox\/(?:clear|[\w-]+\/(?:accept|dismiss|undo)))$/,
  ],
  // The chat's project (mcp/project.ts), which generate keeps to.
  ["GET", /^\/api\/dream\/projects(?:\/[\w-]+\/results)?$/],
  ["POST", /^\/api\/dream\/projects(?:\/attach|\/activity|\/[\w-]+\/undo)?$/],
  ["PUT", /^\/api\/dream\/projects\/[\w-]+$/],
  ["DELETE", /^\/api\/dream\/projects\/[\w-]+$/],
  ["GET", /^\/api\/taste$/],
  ["PUT", /^\/api\/taste$/],
  ["POST", /^\/api\/taste\/reset$/],
  // The preferences tool: the account's own, where its group's grants allow (preference-routes.ts).
  ["GET", /^\/api\/preferences$/],
  ["PATCH", /^\/api\/preferences$/],
  // Its Keep Recent Prompts (prompt-history-routes.ts).
  ["GET", /^\/api\/prompts$/],
  ["POST", /^\/api\/prompts\/enabled$/],
  ["POST", /^\/api\/loras\/library\/ops$/],
  ["POST", /^\/api\/upscale(?:\/toggle)?$/],
];

function mcpBearerRouteAllowed(method: string, routePath: string) {
  return mcpBearerRoutes.some(
    ([allowedMethod, pattern]) => allowedMethod === method && pattern.test(routePath),
  );
}

// A path ID, its colon (custom:…) raw or encoded.
const routeId = "(?:[\\w.:-]|%3[Aa])+";

/**
 * The routes MCP's admin tools call (mcp/admin.ts): the Library, downloads, the catalogue, profiles,
 * guides, Combine Backends, the export, and accounts' groups. Only an administrator's own MCP token reaches them, or
 * Studio's own credential for a gateway-linked administrator while Chat Gateway Admin Tools is on.
 * Nothing here deletes a model file, replaces a download or touches a GPU.
 */
const mcpAdminRoutes: RoutePattern[] = [
  ["GET", /^\/api\/library\/items$/],
  ["GET", /^\/api\/library\/imports$/],
  ["POST", /^\/api\/library\/imports$/],
  ["POST", /^\/api\/library\/imports\/image$/],
  ["POST", /^\/api\/library\/imports\/(?:clear-stale|download-missing)$/],
  ["GET", new RegExp(`^/api/library/imports/${routeId}$`)],
  [
    "POST",
    new RegExp(`^/api/library/imports/${routeId}/(?:download|describe|draft-profile|substitute)$`),
  ],
  ["POST", /^\/api\/library\/lookup$/],
  ["GET", /^\/api\/library\/placement$/],
  ["PATCH", /^\/api\/library\/catalogue$/],
  ["POST", /^\/api\/library\/catalogue\/(?:remove|undo)$/],
  ["GET", /^\/api\/library\/updates$/],
  ["POST", /^\/api\/library\/updates\/(?:check|apply)$/],
  ["GET", /^\/api\/models\/downloads$/],
  ["POST", /^\/api\/models\/downloads$/],
  ["POST", /^\/api\/models\/downloads\/cancel$/],
  ["GET", /^\/api\/profiles\/editable$/],
  ["POST", /^\/api\/profiles\/editable$/],
  ["GET", new RegExp(`^/api/profiles/editable/${routeId}(?:/guide|/versions|/versions/\\d+)?$`)],
  ["PUT", new RegExp(`^/api/profiles/editable/${routeId}$`)],
  ["POST", new RegExp(`^/api/profiles/editable/${routeId}/(?:approve|remove|revert)$`)],
  ["GET", /^\/api\/profiles\/guides$/],
  ["GET", new RegExp(`^/api/profiles/guides/${routeId}(?:/versions|/versions/\\d+)?$`)],
  ["PUT", new RegExp(`^/api/profiles/guides/${routeId}$`)],
  ["POST", new RegExp(`^/api/profiles/guides/${routeId}/(?:approve|revert)$`)],
  ["GET", /^\/api\/profiles\/guide-bindings(?:\/versions|\/versions\/\d+)?$/],
  ["PUT", /^\/api\/profiles\/guide-bindings$/],
  ["POST", /^\/api\/profiles\/guide-bindings\/(?:approve|revert)$/],
  ["GET", /^\/api\/profiles\/prompt-instructions(?:\/[\w-]+\/history)?$/],
  ["PUT", /^\/api\/profiles\/prompt-instructions\/[\w-]+$/],
  ["POST", /^\/api\/profiles\/prompt-instructions\/defaults$/],
  ["GET", /^\/api\/profiles\/prompt-styles(?:\/versions(?:\/\d+)?)?$/],
  ["PUT", /^\/api\/profiles\/prompt-styles$/],
  ["POST", /^\/api\/profiles\/prompt-styles\/(?:approve|revert)$/],
  ["GET", /^\/api\/profiles\/backends$/],
  ["POST", /^\/api\/profiles\/backends\/combine$/],
  ["GET", /^\/api\/profiles\/export$/],
  ["GET", /^\/api\/accounts\/admin$/],
  ["POST", /^\/api\/accounts\/profiles$/],
  ["POST", /^\/api\/accounts\/default-profile$/],
  ["DELETE", new RegExp(`^/api/accounts/profiles/${routeId}$`)],
  ["PATCH", new RegExp(`^/api/accounts/users/${routeId}$`)],
  ["DELETE", new RegExp(`^/api/accounts/users/${routeId}$`)],
  // Removing one import record (its files stay) and the gallery's Import › From URL.
  ["DELETE", new RegExp(`^/api/library/imports/${routeId}$`)],
  ["POST", /^\/api\/gallery\/import\/link$/],
  // The Maintenance tool: migrations, unfinished jobs, the global pause and Merge Duplicate
  // Profiles.
  ["POST", /^\/api\/maintenance\/migrations$/],
  ["GET", /^\/api\/maintenance\/unfinished$/],
  ["POST", /^\/api\/maintenance\/unfinished\/(?:retry|delete)$/],
  ["POST", /^\/api\/queue\/(?:pause|resume)-all$/],
  ["GET", /^\/api\/profiles\/duplicates$/],
  ["POST", /^\/api\/profiles\/duplicates\/merge$/],
  // The settings tool: Studio-wide settings (deployment-routes.ts).
  ["GET", /^\/api\/settings\/deployment$/],
  ["POST", /^\/api\/settings\/deployment$/],
];

export function mcpAdminRouteAllowed(method: string, routePath: string) {
  return mcpAdminRoutes.some(
    ([allowedMethod, pattern]) => allowedMethod === method && pattern.test(routePath),
  );
}

/** An administrator's access on an admin route, marked as MCP's so the routes record chat as its origin. */
const asMcpAdmin = (access: ReturnType<typeof accountAccessForId>) =>
  access?.authenticated && access.role === "administrator"
    ? { ...access, credential: "mcp-admin" }
    : null;

/**
 * The account an MCP call acts as on a route, called in process (mcp/studio-requests.ts): by the
 * account's personal token (`{ token }`), as a bearer request is; or by Studio's own word for
 * `owner` (`{ internal: true }`: a gateway-linked account, a result or upload link).
 */
export function mcpAccount(
  owner: string | undefined,
  credential: { token?: string; internal?: boolean } | null | undefined,
  method: string,
  routePath: string,
) {
  if (credential?.token) {
    if (mcpBearerRouteAllowed(method, routePath)) return verifyAccountMcpToken(credential.token);
    if (mcpAdminRouteAllowed(method, routePath))
      return asMcpAdmin(verifyAccountMcpToken(credential.token));
    return null;
  }
  if (!credential?.internal || !owner) return null;
  const access = accountAccessForId(owner);
  // A gateway-linked administrator reaches the admin routes only while Chat Gateway Admin Tools is on.
  if (mcpAdminRouteAllowed(method, routePath))
    return gatewayAdminTools() ? asMcpAdmin(access) : null;
  if (!mcpBearerRouteAllowed(method, routePath)) return null;
  return access?.authenticated ? { ...access, credential: "mcp-token" } : null;
}

export function accountForRequest(req?: AuthRequest | null): RouteAccount {
  if (req?.studioAccount !== undefined) return req.studioAccount;
  const bearer = /^Bearer ([^\s]+)$/i.exec(String(req?.headers?.authorization || ""))?.[1] || "";
  const routePath = String(req?.path || req?.url || "").split("?")[0];
  const method = String(req?.method || "GET").toUpperCase();
  const account =
    accountSession(cookieToken(req)) ||
    (bearer && mcpBearerRouteAllowed(method, routePath) ? verifyAccountMcpToken(bearer) : null) ||
    (bearer && mcpAdminRouteAllowed(method, routePath)
      ? asMcpAdmin(verifyAccountMcpToken(bearer))
      : null);
  if (req) req.studioAccount = account;
  return account;
}

function appendCookie(
  res: Pick<Response, "getHeader" | "setHeader"> & { headers?: Record<string, unknown> },
  cookie: string,
) {
  const current = res.getHeader?.("Set-Cookie") ?? res.headers?.["Set-Cookie"];
  const cookies = Array.isArray(current) ? current : current ? [String(current)] : [];
  res.setHeader("Set-Cookie", [...cookies, cookie]);
}

// Behind a TLS-terminating proxy the socket is plain HTTP; a forged header only affects its sender.
function secureRequest(req: AuthRequest) {
  return (
    Boolean((req?.socket as { encrypted?: boolean } | undefined)?.encrypted) ||
    String(req?.headers?.["x-forwarded-proto"] || "")
      .split(",")[0]
      .trim()
      .toLowerCase() === "https"
  );
}

function accountCookie(req: AuthRequest, value: string, maxAge = 0) {
  return [
    `${accountCookieName}=${value}`,
    "Path=/",
    `Max-Age=${maxAge}`,
    "HttpOnly",
    "SameSite=Strict",
    ...(secureRequest(req) ? ["Secure"] : []),
  ].join("; ");
}

function publicStatus(req: AuthRequest) {
  // The chat site the navigation links to (LibreChat), if the deployment names one.
  const chat = process.env.STUDIO_CHAT_URL ? { chatUrl: process.env.STUDIO_CHAT_URL } : {};
  const account = multiUserEnabled ? accountForRequest(req) : null;
  const embed = process.env.STUDIO_REDLIB_EMBED_URL;
  const importFrom = process.env.STUDIO_REDLIB_URL;
  const redlib =
    (account || !multiUserEnabled) && importFrom && embed
      ? {
          redlibEmbedUrl: new URL(embed).origin,
          ...(importFrom.startsWith("https://") && { redlibUrl: new URL(importFrom).origin }),
        }
      : {};
  if (!multiUserEnabled) return { ok: true, mode: "single-user", ...chat, ...redlib };
  return {
    ok: true,
    mode: "multi-user",
    ...chat,
    ...redlib,
    signedIn: Boolean(account),
    account: account
      ? {
          id: account.userId,
          role: account.role,
          generationProfiles: account.generationProfiles,
          features: account.features,
          username: account.credential ? undefined : ownAccount(account.userId)?.username,
        }
      : null,
    needsRecoveryAdmin: accountStoreSnapshot().accounts.length === 0,
    ...(oidc ? { oidc: { label: oidc.label } } : {}),
  };
}

function requireAccountAdmin(req: AuthRequest, res: Response) {
  if (multiUserEnabled && canAdmin(req)) return true;
  const { status, payload } = accountAdminRefusal(null)!;
  res.status(status).json(payload);
  return false;
}
/** requireAccountAdmin for a shared route's account (domain/direct-route.ts): the refusal, or null. */
function accountAdminRefusal(account: RouteAccount) {
  if (multiUserEnabled && account?.role === "administrator" && account.credential !== "mcp-token")
    return null;
  return {
    status: multiUserEnabled ? 403 : 404,
    payload: {
      error: multiUserEnabled
        ? "Administrator access is required."
        : "Account management is disabled.",
    },
  };
}

let oidc: OidcClient | null = null;

/**
 * `availableProfiles` lists the grantable local profile ids; `cloudProfiles` the cloud ones,
 * which access profiles grant through their Cloud Models feature instead.
 */
export function registerMultiUserAuthRoutes(
  app: Pick<Application, "get" | "post" | "patch">,
  {
    availableProfiles = async () => [],
    cloudProfiles = async () => [],
    oidcClient,
  }: RegisterOptions = {},
) {
  const config = multiUserEnabled && oidcClient === undefined ? oidcConfigFromEnv() : null;
  oidc = oidcClient !== undefined ? oidcClient : config ? createOidcClient(config) : null;
  // Single-user mode answers only the status route, even if an old account store remains.
  const route = (method: "get" | "post" | "patch") => (path: string, handler: AuthRoute) =>
    app[method](path, (req, res) =>
      multiUserEnabled || path === "/api/accounts/status"
        ? handler(req, res)
        : res.status(404).json({ error: "Accounts are disabled." }),
    );
  const [get, post, patch] = (["get", "post", "patch"] as const).map(route);
  /** An administrator's account route that MCP's admin tools also call. */
  const admin = (method: string, path: string, run: RouteRun) =>
    directRoute(app, method, path, (account, input) => {
      if (!multiUserEnabled) return { status: 404, payload: { error: "Accounts are disabled." } };
      return accountAdminRefusal(account) || run(account, input);
    });
  let bootstrapping: ReturnType<typeof createLocalAccount> | null = null;

  // Whoever asks, so the status finds the caller's account itself (MCP passes the one it found).
  app.get("/api/accounts/status", (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    if (multiUserEnabled && accountForRequest(req)) {
      // Each visit keeps a person signed in for another full session.
      const renewed = renewAccountSession(cookieToken(req));
      if (renewed) appendCookie(res, accountCookie(req, renewed.token, renewed.maxAge));
    }
    next();
  });
  directRoute(app, "GET", "/api/accounts/status", (account) => ({
    status: 200,
    payload: publicStatus({ studioAccount: account ?? null }),
  }));

  post("/api/accounts/bootstrap", async (req, res) => {
    if (!multiUserEnabled || accountStoreSnapshot().accounts.length) {
      res.status(409).json({ error: "Recovery administrator setup is already complete." });
      return;
    }
    if (!clientOf(req).thisComputer) {
      res.status(403).json({
        reason: "this-computer",
        error: "Create the recovery administrator on the computer running Studio.",
      });
      return;
    }
    if (bootstrapping) {
      res.status(409).json({ error: "Recovery administrator setup is already in progress." });
      return;
    }
    try {
      bootstrapping = createLocalAccount({
        username: req.body?.username,
        password: req.body?.password,
        role: "administrator",
        onlyIfEmpty: true,
      });
      const account = await bootstrapping;
      const session = createAccountSession(account.id);
      appendCookie(res, accountCookie(req, session.token, session.maxAge));
      res.status(201).json(
        publicStatus({
          ...req,
          studioAccount: {
            authenticated: true,
            userId: account.id,
            role: account.role,
            generationProfiles: [],
            features: {},
          },
        }),
      );
    } catch (error) {
      res.status(400).json({ error: errorMessage(error) });
    } finally {
      bootstrapping = null;
    }
  });

  post("/api/accounts/sign-in", async (req, res) => {
    if (!multiUserEnabled) return res.status(404).json({ error: "Account sign-in is disabled." });
    const { lane, trusted } = guesser(req);
    const result = await limiter.attempt(lane, trusted, () =>
      verifyLocalAccount(req.body?.username, req.body?.password),
    );
    if (result.reason === "busy") {
      res
        .status(429)
        .setHeader("Retry-After", "1")
        .json({ error: "Wait a moment, then try again." });
      return;
    }
    if (result.reason === "locked") {
      res
        .status(429)
        .setHeader("Retry-After", String(Math.ceil(result.retryAfterMs / 1000)))
        .json({
          error: `Too many sign-in attempts. Try again in ${waitWords(result.retryAfterMs)}.`,
        });
      return;
    }
    if (!result.ok || !result.value) {
      if (result.retryAfterMs)
        res.setHeader("Retry-After", String(Math.ceil(result.retryAfterMs / 1000)));
      res.status(401).json({
        error: "That email or password is incorrect, or the account is not approved.",
      });
      return;
    }
    const session = createAccountSession(result.value.userId);
    appendCookie(res, accountCookie(req, session.token, session.maxAge));
    req.studioAccount = result.value;
    res.json(publicStatus(req));
  });

  // The provider's redirect back is a cross-site navigation, so this short-lived state cookie is Lax.
  const stateCookie = (req: AuthRequest, value: string, maxAge: number) =>
    [
      `${oidcStateCookie}=${value}`,
      "Path=/api/accounts/oidc",
      `Max-Age=${maxAge}`,
      "HttpOnly",
      "SameSite=Lax",
      ...(secureRequest(req) ? ["Secure"] : []),
    ].join("; ");

  get("/api/accounts/oidc/start", async (req, res) => {
    if (!oidc) return res.status(404).json({ error: "Single sign-on is not configured." });
    try {
      const { url, state } = await oidc.start(guesser(req).lane);
      appendCookie(res, stateCookie(req, state, 600));
      res.setHeader("Cache-Control", "no-store");
      res.redirect(302, url);
    } catch (error) {
      logWarning(`Single sign-on could not start: ${errorMessage(error)}`);
      res.redirect(302, "/?sign-in=unavailable");
    }
  });

  get("/api/accounts/oidc/callback", async (req, res) => {
    if (!oidc) return res.status(404).json({ error: "Single sign-on is not configured." });
    appendCookie(res, stateCookie(req, "", 0));
    res.setHeader("Cache-Control", "no-store");
    try {
      const identity = await oidc.finish({
        parameters: new URL(req.originalUrl, "http://localhost").searchParams,
        expectedState: cookieToken(req, oidcStateCookie),
      });
      const result = signInWithOidcIdentity(identity);
      if (result.refused) return res.redirect(302, "/?sign-in=refused");
      const session = createAccountSession(result.access!.userId);
      appendCookie(res, accountCookie(req, session.token, session.maxAge));
      res.redirect(302, "/");
    } catch (error) {
      logWarning(`Single sign-on failed: ${errorMessage(error)}`);
      res.redirect(302, "/?sign-in=failed");
    }
  });

  // The account's session ends.
  post("/api/accounts/sign-out", (req, res) => {
    revokeAccountSession(cookieToken(req));
    appendCookie(res, accountCookie(req, ""));
    req.studioAccount = null;
    res.json({ ok: true });
  });

  get("/api/accounts/mcp-token", (req, res) => {
    const account = accountForRequest(req);
    if (!account) return res.status(401).json({ error: "Sign in to manage your MCP token." });
    res.setHeader("Cache-Control", "no-store");
    const endpointBase =
      process.env.STUDIO_MCP_PUBLIC_URL?.replace(/\/+$/, "") ||
      `${req.protocol}://${req.get("host")}`;
    res.json({
      ok: true,
      endpoint: `${endpointBase}/mcp`,
      ...accountMcpTokenStatus(account.userId),
    });
  });

  // The signed-in account's own token, viewable again in Settings › Account: never another
  // account's, an administrator's view of one, or an MCP credential's.
  get("/api/accounts/mcp-token/reveal", (req, res) => {
    const account = accountForRequest(req);
    if (!account || account.credential)
      return res.status(401).json({ error: "Sign in to view your MCP token." });
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, token: accountMcpToken(account.userId) });
  });

  post("/api/accounts/mcp-token", (req, res) => {
    const account = accountForRequest(req);
    if (!account) return res.status(401).json({ error: "Sign in to manage your MCP token." });
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, ...rotateAccountMcpToken(account.userId) });
  });

  post("/api/accounts/mcp-token/revoke", (req, res) => {
    const account = accountForRequest(req);
    if (!account) return res.status(401).json({ error: "Sign in to manage your MCP token." });
    revokeAccountMcpToken(account.userId);
    res.json({ ok: true, ...accountMcpTokenStatus(account.userId) });
  });

  // Settings › Account: the signed-in account, what it may change, and its MCP token in one request.
  get("/api/accounts/me", (req, res) => {
    const access = accountForRequest(req);
    const account = access && ownAccount(access.userId);
    if (!account) return res.status(401).json({ error: "Sign in to see your account." });
    res.setHeader("Cache-Control", "no-store");
    const endpointBase =
      process.env.STUDIO_MCP_PUBLIC_URL?.replace(/\/+$/, "") ||
      `${req.protocol}://${req.get("host")}`;
    res.json({
      ok: true,
      account,
      mcp: { endpoint: `${endpointBase}/mcp`, ...accountMcpTokenStatus(account.id) },
    });
  });

  patch("/api/accounts/me", async (req, res) => {
    const access = accountForRequest(req);
    if (!access || access.credential === "mcp-token")
      return res.status(401).json({ error: "Sign in to change your account." });
    const body = req.body || {};
    const changes = {
      username: body.username,
      currentPassword: body.currentPassword,
      newPassword: body.newPassword,
    };
    validateOwnAccountChange(access.userId, changes);
    // Checking the current password is a guess like a sign-in, so it shares the client's lane.
    const { lane, trusted } = guesser(req);
    const result = await limiter.attempt(lane, trusted, async () => {
      try {
        return await updateOwnAccount(access.userId, changes, {
          keepSessionToken: cookieToken(req),
        });
      } catch (error) {
        if (errorMessage(error) === wrongCurrentPassword) return null;
        throw error;
      }
    });
    if (result.reason === "busy" || result.reason === "locked") {
      res
        .status(429)
        .setHeader(
          "Retry-After",
          String(Math.max(1, Math.ceil((result.retryAfterMs || 1000) / 1000))),
        )
        .json({
          error:
            result.reason === "locked"
              ? `Too many attempts. Try again in ${waitWords(result.retryAfterMs)}.`
              : "Wait a moment, then try again.",
        });
      return;
    }
    if (!result.ok || !result.value) return res.status(400).json({ error: wrongCurrentPassword });
    res.json({ ok: true, account: result.value });
  });

  app.get("/api/accounts/admin", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  admin("GET", "/api/accounts/admin", async () => {
    const profiles = await availableProfiles();
    ensureBuiltInAccessProfile();
    return {
      status: 200,
      payload: {
        ok: true,
        accounts: listAccounts(),
        accessProfiles: listAccessProfiles(),
        availableProfiles: profiles,
        defaultAccessProfileId: defaultAccessProfileId(),
        gateway: { ...listGatewayIdentities(), adminTools: gatewayAdminTools() },
      },
    };
  });

  admin("POST", "/api/accounts/default-profile", (_account, { body }) => {
    try {
      return {
        status: 200,
        payload: {
          ok: true,
          defaultAccessProfileId: setDefaultAccessProfile(body?.accessProfileId),
        },
      };
    } catch (error) {
      return { status: 400, payload: { error: errorMessage(error) } };
    }
  });

  // Chat Gateway Admin Tools: gateway-linked administrators get MCP's admin tools (off by default).
  post("/api/accounts/gateway-admin", (req, res) => {
    if (!requireAccountAdmin(req, res)) return;
    res.json({ ok: true, adminTools: setGatewayAdminTools(req.body?.on) });
  });

  post("/api/accounts/gateway-links", (req, res) => {
    if (!requireAccountAdmin(req, res)) return;
    res.json({
      ok: true,
      gateway: setGatewayLink(
        req.body?.identity,
        typeof req.body?.accountId === "string" ? req.body.accountId : "",
      ),
    });
  });

  post("/api/accounts/gateway-pending/dismiss", (req, res) => {
    if (!requireAccountAdmin(req, res)) return;
    res.json({ ok: true, gateway: dismissGatewayIdentity(req.body?.identity) });
  });

  admin("POST", "/api/accounts/profiles", async (_account, { body }) => {
    try {
      const [profiles, cloud] = await Promise.all([availableProfiles(), cloudProfiles()]);
      return {
        status: 200,
        payload: { ok: true, profile: saveAccessProfile(body, profiles, cloud) },
      };
    } catch (error) {
      return { status: 400, payload: { error: errorMessage(error) } };
    }
  });

  admin("DELETE", "/api/accounts/profiles/:id", (_account, { params }) => {
    try {
      deleteAccessProfile(params.id);
      return { status: 200, payload: { ok: true } };
    } catch (error) {
      return { status: 400, payload: { error: errorMessage(error) } };
    }
  });

  post("/api/accounts/users", async (req, res) => {
    if (!requireAccountAdmin(req, res)) return;
    const account = await createLocalAccount({ ...req.body, role: "user" });
    res.status(201).json({ ok: true, account });
  });

  admin("PATCH", "/api/accounts/users/:id", async (actor, { params, body = {} }) => {
    try {
      // Each change is explicit: a missing or misspelt field must never re-enable an account.
      let account;
      if (typeof body.accessProfileId === "string")
        account = assignAccessProfile(params.id, body.accessProfileId);
      else if (typeof body.disabled === "boolean")
        account = setAccountDisabled(params.id, body.disabled);
      else if (typeof body.role === "string")
        account = setAccountRole(params.id, body.role, actor?.userId);
      else if (typeof body.password === "string")
        account = await resetAccountPassword(params.id, body.password);
      else
        return {
          status: 400,
          payload: { error: "Choose a group, role, account status or password" },
        };
      return { status: 200, payload: { ok: true, account } };
    } catch (error) {
      return { status: 400, payload: { error: errorMessage(error) } };
    }
  });

  admin("DELETE", "/api/accounts/users/:id", (actor, { params }) => {
    try {
      deleteAccount(params.id, actor?.userId);
      return { status: 200, payload: { ok: true } };
    } catch (error) {
      return { status: 400, payload: { error: errorMessage(error) } };
    }
  });
}
