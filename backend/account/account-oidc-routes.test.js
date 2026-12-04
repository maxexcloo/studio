import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import { temporaryFolder } from "../fixtures/temporary.ts";

const temporary = temporaryFolder("studio-oidc-routes-");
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

let identity = null;
const routes = {};
registerMultiUserAuthRoutes(
  {
    get: (route, handler) => {
      routes[`GET ${route}`] = handler;
    },
    post: (route, handler) => {
      routes[`POST ${route}`] = handler;
    },
    patch: (route, handler) => {
      routes[`PATCH ${route}`] = handler;
    },
    delete: (route, handler) => {
      routes[`DELETE ${route}`] = handler;
    },
  },
  {
    oidcClient: {
      label: "Pocket ID",
      start: async () => ({ url: "https://id.example.test/authorize?state=s1", state: "s1" }),
      finish: async ({ parameters, expectedState }) => {
        if (parameters.get("state") !== expectedState) throw new Error("mismatch");
        return identity;
      },
    },
  },
);

function call(handler, req) {
  const res = {
    headers: {},
    statusCode: 200,
    body: null,
    location: "",
    setHeader(name, value) {
      this.headers[name] = value;
      return this;
    },
    getHeader(name) {
      return this.headers[name];
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
    redirect(code, location) {
      this.statusCode = code;
      this.location = location;
      return this;
    },
  };
  return Promise.resolve(handler(req, res)).then(() => res);
}
const browser = (cookie = "", query = {}) => ({
  socket: { remoteAddress: "192.168.1.40" },
  headers: {
    host: "studio.example.test",
    "x-forwarded-proto": "https",
    ...(cookie ? { cookie } : {}),
  },
  originalUrl: `/api/accounts/oidc/callback?${new URLSearchParams(query)}`,
});

test("single sign-on sets a Lax state cookie, then signs new identities straight in", async () => {
  assert.deepEqual((await call(routes["GET /api/accounts/status"], browser())).body.oidc, {
    label: "Pocket ID",
  });
  const started = await call(routes["GET /api/accounts/oidc/start"], browser());
  assert.equal(started.location, "https://id.example.test/authorize?state=s1");
  const stateCookie = [].concat(started.headers["Set-Cookie"])[0];
  assert.match(stateCookie, /SameSite=Lax/);
  assert.match(stateCookie, /Path=\/api\/accounts\/oidc/);
  const cookie = stateCookie.split(";")[0];

  identity = {
    issuer: "https://id.example.test",
    subject: "new-person",
    email: "new@example.test",
    emailVerified: true,
  };
  const elsewhere = await call(
    routes["GET /api/accounts/oidc/callback"],
    browser("", { code: "c", state: "s1" }),
  );
  assert.equal(elsewhere.location, "/?sign-in=failed");
  const signedIn = await call(
    routes["GET /api/accounts/oidc/callback"],
    browser(cookie, { code: "c", state: "s1" }),
  );
  assert.equal(signedIn.location, "/");
  const session = []
    .concat(signedIn.headers["Set-Cookie"])
    .find((value) => value.startsWith("studio_account=") && !value.startsWith("studio_account=;"));
  assert.match(session, /SameSite=Strict/);
  assert.equal(
    accountForRequest({ ...browser(session.split(";")[0]), path: "/api/gallery", method: "GET" })
      .role,
    "user",
  );
});
