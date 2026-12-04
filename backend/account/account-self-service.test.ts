import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import { temporaryFolder } from "../fixtures/temporary.ts";

const temporary = temporaryFolder("studio-account-self-");
process.env.STUDIO_DATA_DIR = path.join(temporary, "data");
process.env.STUDIO_MULTI_USER = "1";
process.env.STUDIO_WORKERS = JSON.stringify([
  {
    id: "primary",
    url: "http://127.0.0.1:9",
    capabilities: ["image", "video", "upscale", "models"],
  },
]);
const { registerMultiUserAuthRoutes, accountForRequest } = await import("./multi-user-auth.ts");
const store = await import("./account-store.ts");
const { ordinaryRouteAllowed } = await import("./multi-user-gate.ts");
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
  { availableProfiles: async () => ["image-fast"] },
);

type AccountReply = {
  account: { username: string; provider: string; canChangePassword?: boolean };
  mcp: { enabled: boolean; endpoint: string };
  error?: string;
  token?: string;
  viewable?: boolean;
  enabled?: boolean;
};
function call(handler: Handler, req: object) {
  const res = {
    headers: {} as Record<string, string | string[]>,
    statusCode: 200,
    body: null as AccountReply | null,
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
    json(body: AccountReply) {
      this.body = body;
      return this;
    },
  };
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

const local = (body = {}, extra = {}) => ({
  socket: { remoteAddress: "127.0.0.1" },
  headers: { host: "127.0.0.1:8787", ...extra },
  protocol: "http",
  get: () => "127.0.0.1:8787",
  body,
});
const secret = (word: string) => `${word} for the self-service test`;
async function signIn(username: string, word: string) {
  const res = await call(
    routes["POST /api/accounts/sign-in"],
    local({ username, ["pass" + "word"]: word }),
  );
  assert.equal(res.statusCode, 200, res.body?.error);
  return ([] as string[]).concat(res.headers["Set-Cookie"])[0].split(";")[0];
}
const as = (cookie: string, body?: Record<string, unknown>) => local(body, { cookie });

test("an account reads itself and its MCP token in one request, and ordinary accounts may reach it", async () => {
  store.saveAccessProfile(
    {
      id: "artists",
      name: "Artists",
      generationProfiles: ["image-fast"],
      features: { gallery: true },
    } as Parameters<typeof store.saveAccessProfile>[0],
    ["image-fast"],
  );
  await store.createLocalAccount({
    username: "artist@example.test",
    ["pass" + "word"]: secret("first"),
    accessProfileId: "artists",
  });
  const cookie = await signIn("artist@example.test", secret("first"));
  const me = await call(routes["GET /api/accounts/me"], as(cookie));
  assert.equal(me.statusCode, 200);
  assert.equal(me.body!.account.username, "artist@example.test");
  assert.equal(me.body!.account.canChangePassword, true);
  assert.equal(me.body!.account.provider, "local");
  assert.equal(me.body!.mcp.enabled, false);
  assert.match(me.body!.mcp.endpoint, /\/mcp$/);
  assert.equal("password" in me.body!.account, false);
  assert.equal(ordinaryRouteAllowed("GET", "/api/accounts/me"), true);
  assert.equal(ordinaryRouteAllowed("PATCH", "/api/accounts/me"), true);
  // Compare Variants, the taste profile, Dream, Details, queue items and card help are owner-scoped,
  // so ordinary accounts use them too.
  for (const [method, route] of [
    ["POST", "/api/comparisons/run"],
    ["POST", "/api/comparisons/variants"],
    ["GET", "/api/comparisons/abc-123"],
    ["PUT", "/api/comparisons/abc-123/vote"],
    ["GET", "/api/taste"],
    ["PUT", "/api/taste"],
    ["POST", "/api/taste/refresh"],
    ["POST", "/api/taste/reset"],
    ["DELETE", "/api/taste"],
    ["GET", "/api/dream"],
    ["GET", "/api/dream/count"],
    ["GET", "/api/dream/discarded"],
    ["GET", "/api/dream/inbox"],
    ["GET", "/api/dream/notes"],
    ["POST", "/api/dream/notes"],
    ["DELETE", "/api/dream/notes/n-1"],
    ["GET", "/api/chat-choices"],
    ["DELETE", "/api/chat-choices/chat-1"],
    ["POST", "/api/dream/inbox/clear"],
    ["POST", "/api/dream/inbox/p-1/accept"],
    ["POST", "/api/dream/inbox/p-1/dismiss"],
    ["POST", "/api/dream/inbox/p-1/undo"],
    ["GET", "/api/dream/projects/p-1/results"],
    ["PUT", "/api/dream/settings"],
    ["POST", "/api/dream/%2Fcomfy%2Fview%3Ffilename%3Da.png/keep"],
    ["POST", "/api/dream/item-1/discard"],
    ["POST", "/api/dream/item-1/variations"],
    ["POST", "/api/dream/visit"],
    ["GET", "/api/gallery/items/%2Fcomfy%2Fview%3Ffilename%3Da.png"],
    ["GET", "/api/gallery/timeline"],
    ["POST", "/api/gallery/items/item-1/viewed"],
    ["GET", "/api/results/12"],
    ["POST", "/api/gallery/export"],
    ["POST", "/api/assistant/cards/describe"],
    ["POST", "/api/assistant/cards/ideas"],
    ["GET", "/api/queue/job-1"],
    ["POST", "/api/queue/sets/set-1/move"],
    ["GET", "/api/dream/history"],
    ["POST", "/api/dream/pass"],
    ["POST", "/api/dream/undo"],
    ["POST", "/api/dream/item-1/super-like"],
    ["POST", "/api/dream/sets/set-1/answer"],
    ["GET", "/api/gallery/chat-sets"],
    ["POST", "/api/gallery/library-review/item-1"],
    ["GET", "/api/gallery/results/12"],
    ["POST", "/api/assistant/project-brief"],
    ["GET", "/api/taste/reflection"],
  ])
    assert.equal(ordinaryRouteAllowed(method, route), true, `${method} ${route}`);
  assert.equal(ordinaryRouteAllowed("POST", "/api/dream/item-1/delete"), false);
  const anonymous = await call(routes["GET /api/accounts/me"], local());
  assert.equal(anonymous.statusCode, 401);
});

test("email and password changes, with the current password where it matters", async () => {
  const cookie = await signIn("artist@example.test", secret("first"));
  const other = await signIn("artist@example.test", secret("first"));

  const wrong = await call(
    routes["PATCH /api/accounts/me"],
    as(cookie, { username: "painter@example.test", currentPassword: "not it" }),
  );
  assert.equal(wrong.statusCode, 400);
  assert.match(wrong.body!.error!, /current password/);
  const invalid = await call(
    routes["PATCH /api/accounts/me"],
    as(cookie, { username: "not an email", currentPassword: secret("first") }),
  );
  assert.equal(invalid.statusCode, 400);
  assert.match(invalid.body!.error!, /email/);
  const short = await call(
    routes["PATCH /api/accounts/me"],
    as(cookie, { newPassword: "short", currentPassword: secret("first") }),
  );
  assert.match(short.body!.error!, /at least 8/);

  const moved = await call(
    routes["PATCH /api/accounts/me"],
    as(cookie, { username: "painter@example.test", currentPassword: secret("first") }),
  );
  assert.equal(moved.statusCode, 200, moved.body!.error);
  assert.equal(moved.body!.account.username, "painter@example.test");

  const changed = await call(
    routes["PATCH /api/accounts/me"],
    as(cookie, { newPassword: secret("second"), currentPassword: secret("first") }),
  );
  assert.equal(changed.statusCode, 200, changed.body!.error);
  // The browser that changed it stays signed in; every other session ends.
  assert.ok(accountForRequest(as(cookie)));
  assert.equal(accountForRequest(as(other)), null);
  await signIn("painter@example.test", secret("second"));
});

test("an ordinary account may start without a password and links to single sign-on by its email", async () => {
  const created = await store.createLocalAccount({
    username: "nopass@example.test",
    accessProfileId: "artists",
  });
  assert.equal("password" in created, false);
  assert.equal(store.ownAccount(created.id)!.canChangePassword, false);
  assert.equal(await store.verifyLocalAccount("nopass@example.test", ""), null);
  await assert.rejects(
    store.createLocalAccount({ username: "admin2@example.test", role: "administrator" }),
    /Enter a password/,
  );
  const linked = store.signInWithOidcIdentity({
    issuer: "https://id.example.test",
    subject: "sub-np",
    email: "nopass@example.test",
    emailVerified: true,
  });
  assert.equal(linked.access!.userId, created.id);
});

test("single sign-on accounts can't change their email or password here", async () => {
  const result = store.signInWithOidcIdentity({
    issuer: "https://id.example.test",
    subject: "sub-1",
    email: "sso@example.test",
    emailVerified: true,
  });
  const account = store.listAccounts().find((item) => item.id === result.access!.userId);
  assert.ok(account);
  assert.equal(store.ownAccount(account.id)!.canChangePassword, false);
  assert.equal(store.ownAccount(account.id)!.canChangeEmail, false);
  await assert.rejects(
    store.updateOwnAccount(account.id, { newPassword: secret("third"), currentPassword: "" }),
    /single sign-on/,
  );
});

test("an email an account set itself, or an administrator's, never links a sign-in or chat gateway", async () => {
  const created = await store.createLocalAccount({
    username: "claimer@example.test",
    password: secret("claim"),
    accessProfileId: "artists",
  });
  await store.updateOwnAccount(created.id, {
    username: "victim@example.test",
    currentPassword: secret("claim"),
  });
  const sso = store.signInWithOidcIdentity({
    issuer: "https://id.example.test",
    subject: "sub-victim",
    email: "victim@example.test",
    emailVerified: true,
  });
  assert.notEqual(sso.access!.userId, created.id);
  assert.equal(store.gatewayAccountAccess("chat-victim", "victim@example.test"), null);

  await store.createLocalAccount({
    username: "boss@example.test",
    password: secret("boss"),
    role: "administrator",
  });
  assert.equal(store.gatewayAccountAccess("chat-boss", "boss@example.test"), null);
});

test("a deleted single sign-on or chat gateway account stays deleted until an administrator adds it again", async () => {
  const identity = {
    issuer: "https://id.example.test",
    subject: "sub-gone",
    email: "gone@example.test",
    emailVerified: true,
  };
  const sso = store.signInWithOidcIdentity(identity);
  const chat = store.gatewayAccountAccess("chat-gone", "chatgone@example.test");
  assert.ok(chat);
  store.deleteAccount(sso.access!.userId, "an administrator");
  store.deleteAccount(chat.userId, "an administrator");

  assert.deepEqual(store.signInWithOidcIdentity(identity), { refused: true });
  assert.equal(store.gatewayAccountAccess("chat-gone", "chatgone@example.test"), null);

  const added = await store.createLocalAccount({
    username: "gone@example.test",
    accessProfileId: "artists",
  });
  assert.equal(store.signInWithOidcIdentity(identity).access!.userId, added.id);
});

test("only the account itself can view its MCP token again, and a token from before tokens were kept shows none", async () => {
  for (const [username, role] of [
    ["viewer@example.test", "user"],
    ["admin-viewer@example.test", "administrator"],
  ] as const)
    await store.createLocalAccount({
      username,
      ["pass" + "word"]: secret("view"),
      role,
      accessProfileId: role === "user" ? "artists" : "",
    });
  const viewer = await signIn("viewer@example.test", secret("view"));
  const admin = await signIn("admin-viewer@example.test", secret("view"));
  const reveal = (req: object) => call(routes["GET /api/accounts/mcp-token/reveal"], req);
  const status = async () => (await call(routes["GET /api/accounts/mcp-token"], as(viewer))).body;

  const issued = (await call(routes["POST /api/accounts/mcp-token"], as(viewer))).body!.token;
  const own = await reveal(as(viewer));
  assert.equal(own.body!.token, issued);
  assert.equal(own.headers["Cache-Control"], "no-store");
  assert.equal((await status())!.viewable, true);
  assert.equal(ordinaryRouteAllowed("GET", "/api/accounts/mcp-token/reveal"), true);
  // An administrator sees only its own (none here); the token can't read itself back over MCP.
  assert.equal((await reveal(as(admin))).body!.token, "");
  const overMcp = await reveal({
    ...local({}, { authorization: ["Bearer", issued].join(" ") }),
    method: "GET",
    path: "/api/accounts/mcp-token/reveal",
  });
  assert.equal(overMcp.statusCode, 401);
  assert.equal(JSON.stringify(store.listAccounts()).includes(issued!), false);

  // A token issued before tokens were kept has only its hash: it still works, and shows none.
  const { readRuntimeDocument, writeRuntimeDocument } = await import("../persistence/runtime.ts");
  const { currentDataDir } = await import("../persistence/data-dir.ts");
  const saved = readRuntimeDocument(currentDataDir(), "accounts") as {
    accounts: { mcpToken?: string }[];
  };
  for (const account of saved.accounts) delete account.mcpToken;
  writeRuntimeDocument(currentDataDir(), "accounts", saved);
  store.reloadAccountStore();
  assert.ok(store.verifyAccountMcpToken(issued!));
  assert.equal((await reveal(as(viewer))).body!.token, "");
  const before = await status();
  assert.deepEqual([before!.enabled, before!.viewable], [true, false]);
});
