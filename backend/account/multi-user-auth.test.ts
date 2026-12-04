import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import type { Request } from "express";

import { temporaryFolder } from "../fixtures/temporary.ts";

const temporary = temporaryFolder("studio-multi-user-auth-");
process.env.STUDIO_DATA_DIR = path.join(temporary, "data");
process.env.STUDIO_MULTI_USER = "1";
process.env.STUDIO_WORKERS = JSON.stringify([
  {
    id: "primary",
    url: "http://127.0.0.1:9",
    capabilities: ["image", "video", "upscale", "models"],
  },
]);
const { registerMultiUserAuthRoutes, accountForRequest, mcpAccount } =
  await import("./multi-user-auth.ts");
const { readRuntimeDocument } = await import("../persistence/runtime.ts");
const { routeErrors } = await import("../http/route-access.ts");

type Handler = (request: object, response: object) => unknown;
const routes: Record<string, Handler> = {};
registerMultiUserAuthRoutes(
  {
    get: (route: string, handler: Handler) => {
      routes[`GET ${route}`] = handler;
    },
    post: (route: string, handler: Handler) => {
      routes[`POST ${route}`] = handler;
    },
    patch: (route: string, handler: Handler) => {
      routes[`PATCH ${route}`] = handler;
    },
    delete: (route: string, handler: Handler) => {
      routes[`DELETE ${route}`] = handler;
    },
  } as unknown as Parameters<typeof registerMultiUserAuthRoutes>[0],
  { availableProfiles: async () => ["image-fast", "video"] },
);

function call(handler: Handler, req: object) {
  const res = {
    headers: {} as Record<string, string | string[]>,
    statusCode: 200,
    body: null as {
      account: {
        id: string;
        username: string;
        role: string;
        accessProfileId: string;
        disabled?: boolean;
      };
      profile: { generationProfiles: string[] };
      token: string;
      accounts: { id: string; username: string; accessProfileId: string }[];
      gateway: {
        adminTools?: boolean;
        pending: { identity: string }[];
        links: { identity: string; accountId: string; linkedAt: string }[];
      };
      defaultAccessProfileId: string;
      ok: boolean;
      error: string;
      [key: string]: unknown;
    } | null,
    setHeader(name: string, value: string | string[]) {
      this.headers[name] = value;
      return this;
    },
    getHeader(name: string) {
      return this.headers[name];
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body as typeof this.body;
      return this;
    },
  };
  // As the gate does before any account route (multi-user-gate.ts).
  accountForRequest(req as Request);
  // As the app's last handler answers a route's error.
  return Promise.resolve()
    .then(() => handler(req, res))
    .catch((error) =>
      routeErrors(
        error,
        req as Parameters<typeof routeErrors>[1],
        res as unknown as Parameters<typeof routeErrors>[2],
        () => {},
      ),
    )
    .then(() => res);
}

const local = (body = {}) => ({
  socket: { remoteAddress: "127.0.0.1" },
  headers: { host: "127.0.0.1:8787" },
  body,
});

test("only the local machine can bootstrap the first recovery administrator, once", async () => {
  const outsider = await call(routes["POST /api/accounts/bootstrap"], {
    ...local({ username: "recovery", password: "a secure recovery password" }),
    socket: { remoteAddress: "192.168.1.90" },
  });
  assert.equal(outsider.statusCode, 403);
  const short = await call(
    routes["POST /api/accounts/bootstrap"],
    local({ username: "recovery", password: "short" }),
  );
  assert.equal(short.statusCode, 400);
  assert.match(short.body!.error, /at least 8 characters/);

  const created = await call(
    routes["POST /api/accounts/bootstrap"],
    local({ username: "recovery", password: "a secure recovery password" }),
  );
  assert.equal(created.statusCode, 201);
  assert.equal(created.body!.account.role, "administrator");
  const cookie = ([] as string[]).concat(created.headers["Set-Cookie"])[0].split(";")[0];
  const signedIn = { ...local(), headers: { ...local().headers, cookie } };
  assert.equal(accountForRequest(signedIn)!.role, "administrator");
  const status = await call(routes["GET /api/accounts/status"], signedIn);
  assert.equal(status.body!.account.id, accountForRequest(signedIn)!.userId);
  assert.equal(status.body!.account.username, "recovery");

  const repeated = await call(
    routes["POST /api/accounts/bootstrap"],
    local({ username: "second", password: "a secure second password" }),
  );
  assert.equal(repeated.statusCode, 409);
  assert.equal(
    (readRuntimeDocument(path.join(temporary, "data"), "accounts") as { accounts: object[] })
      .accounts.length,
    1,
  );
});

test("local password sign-in sets an HttpOnly session and sign-out revokes it", async () => {
  const signedIn = await call(
    routes["POST /api/accounts/sign-in"],
    local({ username: "RECOVERY", password: "a secure recovery password" }),
  );
  assert.equal(signedIn.statusCode, 200);
  const cookie = ([] as string[]).concat(signedIn.headers["Set-Cookie"])[0];
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.match(cookie, /Max-Age=34560000/);
  const token = cookie.match(/studio_account=([^;]+)/)![1];
  const req = { ...local(), headers: { ...local().headers, cookie: `studio_account=${token}` } };
  assert.equal(accountForRequest(req)!.role, "administrator");

  await call(routes["POST /api/accounts/sign-out"], req);
  assert.equal(
    accountForRequest({
      ...local(),
      headers: { ...local().headers, cookie: `studio_account=${token}` },
    }),
    null,
  );
});

test("only an authenticated administrator can create profiles and ordinary accounts", async () => {
  const signedIn = await call(
    routes["POST /api/accounts/sign-in"],
    local({ username: "recovery", password: "a secure recovery password" }),
  );
  const cookie = ([] as string[]).concat(signedIn.headers["Set-Cookie"])[0].split(";")[0];
  const admin = { ...local(), headers: { ...local().headers, cookie } };

  const createdProfile = await call(routes["POST /api/accounts/profiles"], {
    ...admin,
    body: {
      id: "artists",
      name: "Artists",
      generationProfiles: ["image-fast", "not-approved"],
      features: { loras: true },
    },
  });
  assert.deepEqual(createdProfile.body!.profile.generationProfiles, ["image-fast"]);
  const createdUser = await call(routes["POST /api/accounts/users"], {
    ...admin,
    body: { username: "artist", password: "an approved user password", accessProfileId: "artists" },
  });
  assert.equal(createdUser.statusCode, 201);
  assert.equal(createdUser.body!.account.role, "user");
  assert.equal(createdUser.body!.account.accessProfileId, "artists");

  // A group is deleted only once it has no members and isn't the default.
  const remove = (id: string) =>
    call(routes["DELETE /api/accounts/profiles/:id"], { ...admin, params: { id } });
  assert.equal((await remove("artists")).statusCode, 400);
  await call(routes["POST /api/accounts/profiles"], {
    ...admin,
    body: { id: "spare", name: "Spare" },
  });
  await call(routes["POST /api/accounts/default-profile"], {
    ...admin,
    body: { accessProfileId: "spare" },
  });
  assert.equal((await remove("spare")).statusCode, 400);
  const cleared = await call(routes["POST /api/accounts/default-profile"], {
    ...admin,
    body: { accessProfileId: "" },
  });
  assert.equal(cleared.statusCode, 400, "there is always a default group");
  await call(routes["POST /api/accounts/default-profile"], {
    ...admin,
    body: { accessProfileId: "artists" },
  });
  assert.equal((await remove("spare")).statusCode, 200);
  assert.equal((await remove("spare")).statusCode, 400);

  const anonymous = await call(routes["GET /api/accounts/admin"], local());
  assert.equal(anonymous.statusCode, 403);

  const endpoint = await call(routes["GET /api/accounts/mcp-token"], {
    ...admin,
    protocol: "https",
    get: () => "studio.example.test",
  });
  assert.equal(endpoint.body!.endpoint, "https://studio.example.test/mcp");
  const createdToken = await call(routes["POST /api/accounts/mcp-token"], admin);
  const token = createdToken.body!.token;
  const bearer = (method: string, routePath: string) => ({
    ...local(),
    method,
    path: routePath,
    headers: { ...local().headers, authorization: `Bearer ${token}` },
  });
  assert.equal(
    accountForRequest(bearer("GET", "/api/models"))!.userId,
    accountForRequest(admin)!.userId,
  );
  // Search reads the account's own gallery.
  assert.equal(
    accountForRequest(bearer("GET", "/api/gallery"))!.userId,
    accountForRequest(admin)!.userId,
  );
  // A personal MCP token is not a general API or administrator credential.
  assert.equal(accountForRequest(bearer("POST", "/api/accounts/gateway-admin")), null);
  assert.equal(accountForRequest(bearer("POST", "/api/accounts/mcp-token")), null);
  assert.equal(accountForRequest(bearer("POST", "/api/runtime/restart")), null);
  const { canAdmin } = await import("../http/access.ts");
  assert.equal(canAdmin(bearer("GET", "/comfy/view")), false);
  const revoked = await call(routes["POST /api/accounts/mcp-token/revoke"], admin);
  assert.equal(revoked.body!.enabled, false);
  assert.equal(accountForRequest(bearer("GET", "/api/models")), null);
});

test("ordinary accounts keep stored profile grants and explicit administration changes", async () => {
  const signedIn = await call(
    routes["POST /api/accounts/sign-in"],
    local({ username: "recovery", password: "a secure recovery password" }),
  );
  const admin = {
    ...local(),
    headers: {
      ...local().headers,
      cookie: ([] as string[]).concat(signedIn.headers["Set-Cookie"])[0].split(";")[0],
    },
  };
  const userSignIn = await call(routes["POST /api/accounts/sign-in"], {
    ...local({ username: "artist", password: "an approved user password" }),
    socket: { remoteAddress: "192.168.1.20" },
  });
  assert.equal(userSignIn.statusCode, 200);
  const userCookie = ([] as string[]).concat(userSignIn.headers["Set-Cookie"])[0].split(";")[0];
  const user = accountForRequest({
    ...local(),
    headers: { ...local().headers, cookie: userCookie },
  });
  assert.ok(user);
  // Runtime access must not drop grants for lack of a discovery list.
  assert.deepEqual(user.generationProfiles, ["image-fast"]);

  const list = await call(routes["GET /api/accounts/admin"], admin);
  const artist = list.body!.accounts.find((account) => account.username === "artist")!;
  const empty = await call(routes["PATCH /api/accounts/users/:id"], {
    ...admin,
    params: { id: artist.id },
    body: {},
  });
  assert.equal(empty.statusCode, 400);
  const disabled = await call(routes["PATCH /api/accounts/users/:id"], {
    ...admin,
    params: { id: artist.id },
    body: { disabled: true },
  });
  assert.equal(disabled.body!.account.disabled, true);
  const typo = await call(routes["PATCH /api/accounts/users/:id"], {
    ...admin,
    params: { id: artist.id },
    body: { disable: false },
  });
  assert.equal(typo.statusCode, 400);
  const blocked = await call(routes["POST /api/accounts/sign-in"], {
    ...local({ username: "artist", password: "an approved user password" }),
    socket: { remoteAddress: "192.168.1.21" },
  });
  assert.equal(blocked.statusCode, 401);
  await call(routes["PATCH /api/accounts/users/:id"], {
    ...admin,
    params: { id: artist.id },
    body: { disabled: false },
  });

  // An administrator's new password ends the account's sessions.
  const reset = await call(routes["PATCH /api/accounts/users/:id"], {
    ...admin,
    params: { id: artist.id },
    body: { password: "a replacement password" },
  });
  assert.equal(reset.statusCode, 200);

  // Saving while discovery is degraded keeps existing grants but adds no new unknown ones.
  const { saveAccessProfile } = await import("./account-store.ts");
  const saved = saveAccessProfile(
    {
      id: "artists",
      name: "Artists",
      generationProfiles: ["image-fast", "new-unknown"],
      features: { gallery: true },
    } as Parameters<typeof saveAccessProfile>[0],
    [],
  );
  assert.deepEqual(saved.generationProfiles, ["image-fast"]);
});

test("session cookies are Secure behind a TLS-terminating proxy", async () => {
  const signedIn = await call(routes["POST /api/accounts/sign-in"], {
    ...local({ username: "recovery", password: "a secure recovery password" }),
    headers: { host: "studio.example.test", "x-forwarded-proto": "https" },
  });
  assert.match(([] as string[]).concat(signedIn.headers["Set-Cookie"])[0], /; Secure/);
});

test("gateway identities map to accounts only through administrator links, and Studio's own MCP credential reaches only MCP's routes", async () => {
  const { gatewayAccountAccess, noteGatewayIdentity } = await import("./account-store.ts");
  const signedIn = await call(
    routes["POST /api/accounts/sign-in"],
    local({ username: "recovery", password: "a secure recovery password" }),
  );
  const admin = {
    ...local(),
    headers: {
      ...local().headers,
      cookie: ([] as string[]).concat(signedIn.headers["Set-Cookie"])[0].split(";")[0],
    },
  };
  const artist = (await call(routes["GET /api/accounts/admin"], admin)).body!.accounts.find(
    (account) => account.username === "artist",
  )!;

  assert.equal(gatewayAccountAccess("librechat-user-1"), null);
  noteGatewayIdentity("librechat-user-1");
  assert.deepEqual(
    (await call(routes["GET /api/accounts/admin"], admin)).body!.gateway.pending.map(
      (item) => item.identity,
    ),
    ["librechat-user-1"],
  );
  const refused = await call(routes["POST /api/accounts/gateway-links"], {
    ...local({ identity: "librechat-user-1", accountId: artist.id }),
    socket: { remoteAddress: "192.168.1.30" },
  });
  assert.equal(refused.statusCode, 403);
  const linked = await call(routes["POST /api/accounts/gateway-links"], {
    ...admin,
    body: { identity: "librechat-user-1", accountId: artist.id },
  });
  assert.deepEqual(
    linked.body!.gateway.links.map((item) => [item.identity, item.accountId]),
    [["librechat-user-1", artist.id]],
  );
  assert.deepEqual(linked.body!.gateway.pending, []);
  const access = gatewayAccountAccess("librechat-user-1");
  assert.ok(access);
  assert.equal(access.userId, artist.id);
  assert.equal(access.credential, "mcp-token");

  const internal = (method: string, routePath: string) =>
    mcpAccount(artist.id, { internal: true }, method, routePath);
  assert.equal(internal("POST", "/api/generate")!.userId, artist.id);
  assert.equal(internal("POST", "/api/jobs/job-1/cancel")!.userId, artist.id);
  // generate's character reads the account's characters.
  assert.equal(internal("GET", "/api/characters")!.userId, artist.id);
  // status, generate's estimate, the prompt assistant, the cards tool, variants and result numbers.
  for (const [method, routePath] of [
    ["GET", "/api/comparisons"],
    ["GET", "/api/comparisons/cmp-1"],
    ["POST", "/api/comparisons/variants"],
    ["PUT", "/api/comparisons/cmp-1/rating"],
    ["PUT", "/api/comparisons/cmp-1/vote"],
    ["GET", "/api/results/12"],
    ["GET", "/api/estimate"],
    ["POST", "/api/assistant/rewrite"],
    ["POST", "/api/assistant/cards/describe"],
    ["PUT", "/api/characters/chr-1"],
    // The taste tool's edit and the preferences tool.
    ["PUT", "/api/taste"],
    ["GET", "/api/preferences"],
    ["PATCH", "/api/preferences"],
  ])
    assert.equal(internal(method, routePath)?.userId, artist.id, `${method} ${routePath}`);
  assert.equal(internal("DELETE", "/api/characters"), null);
  assert.equal(internal("GET", "/api/accounts/admin"), null);
  assert.equal(mcpAccount(artist.id, undefined, "POST", "/api/generate"), null);

  await call(routes["PATCH /api/accounts/users/:id"], {
    ...admin,
    params: { id: artist.id },
    body: { disabled: true },
  });
  assert.equal(gatewayAccountAccess("librechat-user-1"), null);
  assert.equal(internal("POST", "/api/generate"), null);
  await call(routes["PATCH /api/accounts/users/:id"], {
    ...admin,
    params: { id: artist.id },
    body: { disabled: false },
  });
  const unlinked = await call(routes["POST /api/accounts/gateway-links"], {
    ...admin,
    body: { identity: "librechat-user-1" },
  });
  assert.deepEqual(unlinked.body!.gateway.links, []);
  assert.equal(gatewayAccountAccess("librechat-user-1"), null);
});

test("a forwarded gateway email links its identity to the enabled account with that username, or to a new account on the default group", async () => {
  const { gatewayAccountAccess, noteGatewayIdentity } = await import("./account-store.ts");
  const signedIn = await call(
    routes["POST /api/accounts/sign-in"],
    local({ username: "recovery", password: "a secure recovery password" }),
  );
  const admin = {
    ...local(),
    headers: {
      ...local().headers,
      cookie: ([] as string[]).concat(signedIn.headers["Set-Cookie"])[0].split(";")[0],
    },
  };
  const create = async (username: string) =>
    (
      await call(routes["POST /api/accounts/users"], {
        ...admin,
        body: { username, password: "an approved user password", accessProfileId: "artists" },
      })
    ).body!.account;
  const painter = await create("Painter@Example.test");
  const retired = await create("retired@example.test");
  await call(routes["PATCH /api/accounts/users/:id"], {
    ...admin,
    params: { id: retired.id },
    body: { disabled: true },
  });
  const accounts = (await call(routes["GET /api/accounts/admin"], admin)).body!.accounts.length;

  // Case-insensitive, and recorded like an administrator's link.
  assert.equal(
    gatewayAccountAccess("librechat-painter", "painter@EXAMPLE.test")!.userId,
    painter.id,
  );
  assert.equal(gatewayAccountAccess("librechat-painter")!.userId, painter.id);
  const gateway = (await call(routes["GET /api/accounts/admin"], admin)).body!.gateway;
  assert.deepEqual(
    gateway.links
      .filter((item) => item.identity === "librechat-painter")
      .map((item) => item.accountId),
    [painter.id],
  );
  assert.ok(gateway.links.find((item) => item.identity === "librechat-painter")!.linkedAt);

  // A disabled account is not linked; an unknown email becomes a new account on the default group.
  assert.equal(gatewayAccountAccess("librechat-retired", "retired@example.test"), null);
  noteGatewayIdentity("librechat-retired");
  const stranger = gatewayAccountAccess("librechat-stranger", "stranger@example.test");
  assert.ok(stranger);
  const after = (await call(routes["GET /api/accounts/admin"], admin)).body;
  assert.equal(after!.accounts.length, accounts + 1);
  assert.equal(
    after!.accounts.find((item) => item.id === stranger.userId)!.accessProfileId,
    after!.defaultAccessProfileId,
  );
  assert.deepEqual(
    after!.gateway.links
      .filter((item) => ["librechat-retired", "librechat-stranger"].includes(item.identity))
      .map((item) => item.accountId),
    [stranger.userId],
  );
  assert.deepEqual(
    after!.gateway.pending
      .map((item) => item.identity)
      .filter((identity) => identity !== "librechat-user-1")
      .sort(),
    ["librechat-retired"],
  );
  // An email never overrides an existing link.
  assert.equal(
    gatewayAccountAccess("librechat-painter", "stranger@example.test")!.userId,
    painter.id,
  );
});

test("administrators can dismiss a pending gateway identity, which returns only if the gateway sends it again", async () => {
  const { noteGatewayIdentity } = await import("./account-store.ts");
  const signedIn = await call(
    routes["POST /api/accounts/sign-in"],
    local({ username: "recovery", password: "a secure recovery password" }),
  );
  const admin = {
    ...local(),
    headers: {
      ...local().headers,
      cookie: ([] as string[]).concat(signedIn.headers["Set-Cookie"])[0].split(";")[0],
    },
  };
  const pending = async () =>
    (await call(routes["GET /api/accounts/admin"], admin)).body!.gateway.pending.map(
      (item) => item.identity,
    );
  noteGatewayIdentity("librechat-probe");
  assert.ok((await pending()).includes("librechat-probe"));

  const refused = await call(routes["POST /api/accounts/gateway-pending/dismiss"], {
    ...local({ identity: "librechat-probe" }),
    socket: { remoteAddress: "192.168.1.30" },
  });
  assert.equal(refused.statusCode, 403);
  assert.ok((await pending()).includes("librechat-probe"));

  const dismissed = await call(routes["POST /api/accounts/gateway-pending/dismiss"], {
    ...admin,
    body: { identity: "librechat-probe" },
  });
  assert.equal(dismissed.body!.ok, true);
  assert.equal(
    dismissed.body!.gateway.pending.some((item) => item.identity === "librechat-probe"),
    false,
  );
  assert.equal((await pending()).includes("librechat-probe"), false);
  const missing = await call(routes["POST /api/accounts/gateway-pending/dismiss"], {
    ...admin,
    body: { identity: "librechat-probe" },
  });
  assert.equal(missing.statusCode, 400);

  noteGatewayIdentity("librechat-probe");
  assert.ok((await pending()).includes("librechat-probe"));
});

test("MCP admin routes take only an administrator's own token, or a gateway-linked administrator while Chat Gateway Admin Tools is on", async () => {
  const { rotateAccountMcpToken } = await import("./account-store.ts");
  const { mcpAdminRouteAllowed } = await import("./multi-user-auth.ts");
  const { canAdmin } = await import("../http/access.ts");
  const { fromChat } = await import("../http/route-access.ts");
  const signedIn = await call(
    routes["POST /api/accounts/sign-in"],
    local({ username: "recovery", password: "a secure recovery password" }),
  );
  const admin = {
    ...local(),
    headers: {
      ...local().headers,
      cookie: ([] as string[]).concat(signedIn.headers["Set-Cookie"])[0].split(";")[0],
    },
  };
  const adminId = accountForRequest(admin)!.userId;
  const artist = (await call(routes["GET /api/accounts/admin"], admin)).body!.accounts.find(
    (account) => account.username === "artist",
  )!;
  const bearer = (token: string, method: string, routePath: string) => ({
    ...local(),
    method,
    path: routePath,
    headers: { ...local().headers, authorization: `Bearer ${token}` },
  });
  const internal = (accountId: string, method: string, routePath: string) =>
    mcpAccount(accountId, { internal: true }, method, routePath);

  assert.equal(mcpAdminRouteAllowed("POST", "/api/library/imports"), true);
  assert.equal(mcpAdminRouteAllowed("PUT", "/api/profiles/editable/flux-fast"), true);
  assert.equal(mcpAdminRouteAllowed("GET", "/api/profiles/editable/custom%3Aimage-fast"), true);
  assert.equal(mcpAdminRouteAllowed("POST", "/api/profiles/editable"), true);
  assert.equal(mcpAdminRouteAllowed("POST", "/api/profiles/backends/combine"), true);
  assert.equal(mcpAdminRouteAllowed("GET", "/api/accounts/admin"), true);
  assert.equal(mcpAdminRouteAllowed("DELETE", "/api/accounts/profiles/artists"), true);
  assert.equal(mcpAdminRouteAllowed("PATCH", "/api/accounts/users/a1"), true);
  assert.equal(mcpAdminRouteAllowed("DELETE", "/api/accounts/users/a1"), true);
  // Nothing that deletes or replaces files, creates accounts or tokens, or administers GPUs.
  for (const [method, routePath] of [
    ["DELETE", "/api/models/downloads"],
    ["POST", "/api/accounts/users"],
    ["POST", "/api/accounts/mcp-token"],
    ["POST", "/api/library/imports/x/folder"],
  ])
    assert.equal(mcpAdminRouteAllowed(method, routePath), false, `${method} ${routePath}`);

  const adminToken = (await call(routes["POST /api/accounts/mcp-token"], admin)).body!.token;
  const asAdmin = accountForRequest(bearer(adminToken, "POST", "/api/library/imports"));
  assert.ok(asAdmin);
  assert.equal(asAdmin.credential, "mcp-admin");
  assert.equal(canAdmin({ studioAccount: asAdmin }), true);
  assert.equal(fromChat(asAdmin), true);
  assert.equal(accountForRequest(bearer(adminToken, "POST", "/api/accounts/users")), null);
  // delete_user with an administrator's token still never removes its own account.
  const own = await call(routes["DELETE /api/accounts/users/:id"], {
    ...bearer(adminToken, "DELETE", `/api/accounts/users/${adminId}`),
    params: { id: adminId },
  });
  assert.equal(own.statusCode, 400, own.body!.error);
  assert.equal(
    accountForRequest(bearer(adminToken, "GET", "/api/models"))!.credential,
    "mcp-token",
  );
  assert.equal(
    (
      await call(
        routes["GET /api/accounts/status"],
        bearer(adminToken, "GET", "/api/accounts/status"),
      )
    ).body!.account.role,
    "administrator",
    "MCP's access() reads the account's own role and features",
  );
  assert.equal(
    accountForRequest(bearer(adminToken, "GET", "/api/reference-assets/asset-1/media"))!.credential,
    "mcp-token",
    "an upload's pixels, for its owner",
  );
  assert.equal(
    accountForRequest(bearer(adminToken, "POST", "/api/gallery/import"))!.credential,
    "mcp-token",
    "a scripted import into the account's own uploads",
  );
  const artistToken = rotateAccountMcpToken(artist.id).token;
  assert.equal(accountForRequest(bearer(artistToken, "POST", "/api/library/imports")), null);
  // The account's own gallery, queue, Dream and taste take any account's token, never as an administrator.
  for (const [method, routePath] of [
    ["GET", "/api/gallery/collections"],
    ["GET", "/api/user-presets"],
    ["POST", "/api/user-presets"],
    ["PATCH", "/api/user-presets/preset-1"],
    ["DELETE", "/api/user-presets/preset-1"],
    ["POST", "/api/gallery/delete"],
    ["POST", "/api/gallery/favorite"],
    ["GET", "/api/queue"],
    ["POST", "/api/queue/pause"],
    ["POST", "/api/queue/job-1/retry"],
    ["POST", "/api/queue/groups/set%3Aset-1/pause"],
    ["POST", "/api/queue/groups/prompt%3Abatch-1/cancel-waiting"],
    ["POST", "/api/queue/sets/set-1/move"],
    ["POST", "/api/queue/sets/set-1/clear-failed"],
    ["GET", "/api/dream"],
    ["POST", "/api/dream/item-1/keep"],
    ["GET", "/api/dream/projects"],
    ["POST", "/api/dream/projects/activity"],
    ["PUT", "/api/dream/projects/project-1"],
    ["POST", "/api/taste/reset"],
    ["POST", "/api/loras/library/ops"],
    ["POST", "/api/upscale"],
    ["POST", "/api/upscale/toggle"],
  ]) {
    assert.equal(
      accountForRequest(bearer(artistToken, method, routePath))?.credential,
      "mcp-token",
      `${method} ${routePath}`,
    );
    assert.equal(
      canAdmin({ studioAccount: accountForRequest(bearer(adminToken, method, routePath)) }),
      false,
    );
  }
  // Maintenance and import removal stay with administrators.
  for (const [method, routePath] of [
    ["POST", "/api/maintenance/migrations"],
    ["POST", "/api/maintenance/unfinished/delete"],
    ["POST", "/api/queue/pause-all"],
    ["POST", "/api/profiles/duplicates/merge"],
    ["GET", "/api/profiles/prompt-instructions"],
    ["GET", "/api/profiles/prompt-instructions/chat-media/history"],
    ["PUT", "/api/profiles/prompt-instructions/chat-media"],
    ["GET", "/api/profiles/prompt-styles/versions/1"],
    ["POST", "/api/profiles/prompt-styles/approve"],
    ["DELETE", "/api/library/imports/imp-1"],
    ["POST", "/api/gallery/import/link"],
  ]) {
    assert.equal(accountForRequest(bearer(artistToken, method, routePath)), null);
    assert.equal(
      accountForRequest(bearer(adminToken, method, routePath))?.credential,
      "mcp-admin",
      `${method} ${routePath}`,
    );
  }

  // The switch is off by default: a gateway-linked administrator's MCP calls stay out.
  assert.equal(
    (await call(routes["GET /api/accounts/admin"], admin)).body!.gateway.adminTools,
    false,
  );
  assert.equal(internal(adminId, "POST", "/api/library/imports"), null);
  assert.equal(internal(adminId, "POST", "/api/generate")!.credential, "mcp-token");
  const refused = await call(routes["POST /api/accounts/gateway-admin"], {
    ...local({ on: true }),
    socket: { remoteAddress: "192.168.1.30" },
  });
  assert.equal(refused.statusCode, 403);
  assert.equal(
    (await call(routes["POST /api/accounts/gateway-admin"], { ...admin, body: { on: "yes" } }))
      .statusCode,
    400,
  );
  assert.equal(
    (await call(routes["POST /api/accounts/gateway-admin"], { ...admin, body: { on: true } })).body!
      .adminTools,
    true,
  );
  assert.equal(internal(adminId, "POST", "/api/library/imports")!.credential, "mcp-admin");
  assert.equal(internal(artist.id, "POST", "/api/library/imports"), null);
  await call(routes["POST /api/accounts/gateway-admin"], { ...admin, body: { on: false } });
  assert.equal(internal(adminId, "POST", "/api/library/imports"), null);
});

test("behind the proxy, one client's wrong passwords lock out only that client", async () => {
  const via = (client: string, password: string) => ({
    socket: { remoteAddress: "10.42.0.7" },
    headers: {
      host: "studio.example.test",
      "x-forwarded-for": "10.42.0.9",
      "cf-connecting-ip": client,
    },
    body: { username: "recovery", password },
  });
  for (let index = 0; index < 5; index += 1)
    await call(routes["POST /api/accounts/sign-in"], via("198.51.100.1", "not the password"));
  const locked = await call(
    routes["POST /api/accounts/sign-in"],
    via("198.51.100.1", "a secure recovery password"),
  );
  assert.equal(locked.statusCode, 429);
  const other = await call(
    routes["POST /api/accounts/sign-in"],
    via("198.51.100.2", "a secure recovery password"),
  );
  assert.equal(other.statusCode, 200, other.body!.error);
});

test("tailnet clients are never locked out, even behind one proxy address", async () => {
  const via = (headers: Record<string, unknown>, password: string) => ({
    socket: { remoteAddress: "10.42.0.7" },
    headers: { host: "studio.example.test", ...headers },
    body: { username: "recovery", password },
  });
  const tailnet = [
    { "x-forwarded-for": "100.101.102.103" },
    { "x-forwarded-for": "fd7a:115c:a1e0::5" },
  ];
  for (const headers of tailnet) {
    for (let index = 0; index < 8; index += 1)
      await call(routes["POST /api/accounts/sign-in"], via(headers, "not the password"));
    const signedIn = await call(
      routes["POST /api/accounts/sign-in"],
      via(headers, "a secure recovery password"),
    );
    assert.equal(signedIn.statusCode, 200, signedIn.body!.error);
  }
  // Cloudflare naming a tailnet-looking address is still someone on the internet.
  const internet = { "x-forwarded-for": "100.64.0.9", "cf-connecting-ip": "100.64.0.9" };
  for (let index = 0; index < 5; index += 1)
    await call(routes["POST /api/accounts/sign-in"], via(internet, "not the password"));
  const locked = await call(
    routes["POST /api/accounts/sign-in"],
    via(internet, "a secure recovery password"),
  );
  assert.equal(locked.statusCode, 429);
});

test("MCP's in-process calls meet the gate a request with the same credential meets", async () => {
  const { listAccounts, rotateAccountMcpToken } = await import("./account-store.ts");
  const { directRoute } = await import("../domain/direct-route.ts");
  const { registerSuggestionRoutes } = await import("../domain/suggestions.ts");
  const { createMcpDomainRequest } = await import("../mcp/studio-requests.ts");
  const artist = listAccounts().find((account) => account.username === "artist")!;
  assert.ok(artist);
  const token = rotateAccountMcpToken(artist.id).token;
  const app = {};
  const reviewedRoutes = [
    ["GET", "/api/assistant"],
    ["DELETE", "/api/characters/:id"],
    ["GET", "/api/comparisons/:id"],
    ["PUT", "/api/comparisons/:id/rating"],
    ["POST", "/api/comparisons/recreate"],
    ["POST", "/api/comparisons/:id/again"],
    ["POST", "/api/gallery/export"],
    ["POST", "/api/gallery/frame"],
    ["POST", "/api/gallery/video-edit"],
    ["POST", "/api/gallery/library-review/:id"],
    ["POST", "/api/gallery/items/:id/viewed"],
    ["POST", "/api/result-sets/more"],
    ["GET", "/api/dream/inbox"],
    ["POST", "/api/dream/inbox/clear"],
    ...["accept", "dismiss", "undo"].map((action) => ["POST", `/api/dream/inbox/:id/${action}`]),
    ["POST", "/api/dream/pass"],
    ["POST", "/api/dream/undo"],
    ["POST", "/api/dream/:id/super-like"],
    ["POST", "/api/dream/sets/:id/answer"],
    ["GET", "/api/dream/projects/:id/results"],
    ["POST", "/api/dream/projects/:id/undo"],
    ["DELETE", "/api/dream/projects/:id"],
  ];
  for (const [method, route] of [
    ["POST", "/api/queue/:id/move"],
    ["POST", "/api/maintenance/unfinished"],
    ["GET", "/api/dream/notes"],
    ["POST", "/api/dream/notes"],
    ["DELETE", "/api/dream/notes/:id"],
    ["PATCH", "/api/gallery/items/:id/metadata"],
    ["POST", "/api/assistant/cards/describe"],
    ...reviewedRoutes,
  ])
    directRoute(app, method, route, (account, { params, query, body }) => ({
      status: 200,
      payload: { owner: account!.userId, params, query: { ...query }, body },
    }));
  let assistantOn = true;
  const assistantCalls: {
    action: string;
    owner: string;
    body: Record<string, unknown>;
    signal?: AbortSignal;
  }[] = [];
  const answer =
    (action: string) =>
    async (
      owner: string,
      body: Record<string, unknown>,
      { signal }: { signal?: AbortSignal } = {},
    ) => {
      assistantCalls.push({ action, owner, body, signal });
      return { action, owner };
    };
  registerSuggestionRoutes(app, {
    suggestions: {
      inspect: answer("inspect"),
      suggest: answer("suggest"),
    } as unknown as Parameters<typeof registerSuggestionRoutes>[1]["suggestions"],
    refusal: () => (assistantOn ? "" : "The prompt assistant is off for this account."),
  });
  const generated: { input: unknown; owner: string; scope: unknown; origin: unknown }[] = [];
  const call = createMcpDomainRequest({
    app,
    admit: async (input, account, scope, origin) => {
      generated.push({ input, owner: account!.userId, scope, origin });
      return { status: 200, payload: {} };
    },
    ownsItem: (owner, id) => owner === artist.id && id === "artist-result-2",
  });
  assert.deepEqual(
    await call("POST", "/api/queue/job-1/move?at=1", { to: 0 }, artist.id, { token }),
    {
      status: 200,
      payload: { owner: artist.id, params: { id: "job-1" }, query: { at: "1" }, body: { to: 0 } },
    },
  );
  assert.equal(
    (await call("POST", "/api/queue/job-1/move", {}, artist.id, { internal: true })).status,
    200,
  );
  for (const [method, route] of [
    ["GET", "/api/dream/notes"],
    ["POST", "/api/dream/notes"],
    ["DELETE", "/api/dream/notes/note-1"],
    ["PATCH", "/api/gallery/items/output-2/metadata"],
    ["POST", "/api/assistant/cards/describe"],
    ...reviewedRoutes.map(([method, route]) => [method, route.replace(":id", "test-1")]),
  ]) {
    for (const credential of [{ token }, { internal: true }]) {
      const answer = await call(method, route, { title: "Study" }, artist.id, credential);
      assert.equal(answer.status, 200, `${method} ${route}`);
      assert.ok("payload" in answer);
      assert.equal((answer.payload as { owner: string }).owner, artist.id);
    }
  }
  const body = { jobId: "job-1", itemId: "item-2" };
  const signal = new AbortController().signal;
  for (const [action, suffix] of [
    ["suggest", ""],
    ["inspect", "/inspect"],
  ]) {
    const route = `/api/suggestions${suffix}`;
    assert.equal((await call("POST", route, body, artist.id)).status, 401);
    for (const credential of [{ token }, { internal: true }]) {
      assert.deepEqual(await call("POST", route, body, artist.id, credential, signal), {
        status: 200,
        payload: { action, owner: artist.id },
      });
      assert.deepEqual(assistantCalls.at(-1), { action, owner: artist.id, body, signal });
    }
  }
  assistantOn = false;
  assert.equal(
    (await call("POST", "/api/suggestions/inspect", body, artist.id, { token })).status,
    403,
  );
  assert.equal(assistantCalls.length, 4);
  // An administrator's route, or no credential at all, is refused as a request would be.
  assert.equal(
    (await call("POST", "/api/maintenance/unfinished", {}, artist.id, { token })).status,
    401,
  );
  assert.equal((await call("POST", "/api/queue/job-1/move", {}, artist.id)).status, 401);
  assert.equal(
    (
      await call(
        "POST",
        "/api/generate",
        {
          prompt: "An owned revision",
          parentItemId: "artist-result-2",
          queueSet: "chat-set",
        },
        artist.id,
        { token },
      )
    ).status,
    200,
  );
  assert.deepEqual(generated, [
    {
      input: { prompt: "An owned revision" },
      owner: artist.id,
      scope: undefined,
      origin: { priority: 1, queueSet: "chat-set", parentItemId: "artist-result-2" },
    },
  ]);
  assert.equal(
    (
      await call(
        "POST",
        "/api/generate",
        {
          prompt: "A foreign revision",
          parentItemId: "another-account-result",
        },
        artist.id,
        { token },
      )
    ).status,
    404,
  );
  assert.equal(generated.length, 1);
});
