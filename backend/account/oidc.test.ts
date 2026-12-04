import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import test from "node:test";

import { temporaryFolder } from "../fixtures/temporary.ts";

const temporary = temporaryFolder("studio-oidc-");
process.env.STUDIO_DATA_DIR = path.join(temporary, "data");
process.env.STUDIO_MULTI_USER = "1";
process.env.STUDIO_WORKERS = JSON.stringify([
  {
    id: "primary",
    url: "http://127.0.0.1:9",
    capabilities: ["image", "video", "upscale", "models"],
  },
]);
const { createOidcClient, oidcConfigFromEnv } = await import("./oidc.ts");
const store = await import("./account-store.ts");

const issuer = "https://id.example.test";
const config = {
  issuer,
  clientId: "studio",
  clientSecret: "",
  redirectUri: "https://studio.example.test/api/accounts/oidc/callback",
  label: "Pocket ID",
  scopes: "openid email profile",
};
const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "key-1", alg: "RS256", use: "sig" };

function idToken(claims: Record<string, unknown>, { kid = "key-1", key = privateKey } = {}) {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", kid })).toString("base64url");
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = crypto
    .sign("sha256", Buffer.from(`${header}.${payload}`), key)
    .toString("base64url");
  return `${header}.${payload}.${signature}`;
}

function provider(claimsFor: (body: URLSearchParams) => string, settings = config) {
  const exchanges: URLSearchParams[] = [];
  const fetchImpl: typeof fetch = async (url, init = {}) => {
    const target = String(url);
    if (target === `${issuer}/.well-known/openid-configuration`)
      return Response.json({
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
      });
    if (target === `${issuer}/jwks`) return Response.json({ keys: [jwk] });
    if (target === `${issuer}/token`) {
      const body = new URLSearchParams(String(init.body));
      exchanges.push(body);
      return Response.json({
        access_token: "test-token",
        token_type: "Bearer",
        id_token: claimsFor(body),
      });
    }
    return new Response("not found", { status: 404 });
  };
  return { client: createOidcClient(settings, { fetchImpl }), exchanges };
}

const nonceOf = (url: string) => new URL(url).searchParams.get("nonce");
const callback = (state: string, expectedState = state) => ({
  parameters: new URLSearchParams({ code: "code-1", state }),
  expectedState,
});
const baseClaims = (nonce: string, extra = {}) => ({
  iss: issuer,
  aud: "studio",
  sub: "subject-1",
  exp: Math.floor(Date.now() / 1000) + 300,
  iat: Math.floor(Date.now() / 1000),
  nonce,
  email: "n@excloo.com",
  email_verified: true,
  ...extra,
});

test("configuration needs issuer, client and HTTPS callback", () => {
  assert.equal(oidcConfigFromEnv({}), null);
  assert.throws(() =>
    oidcConfigFromEnv({
      STUDIO_OIDC_ISSUER: "http://id.example.test",
      STUDIO_OIDC_CLIENT_ID: "studio",
      STUDIO_OIDC_REDIRECT_URI: "https://studio.example.test/cb",
    }),
  );
  assert.equal(
    oidcConfigFromEnv({
      STUDIO_OIDC_ISSUER: `${issuer}/`,
      STUDIO_OIDC_CLIENT_ID: "studio",
      STUDIO_OIDC_REDIRECT_URI: "https://studio.example.test/cb",
    })!.issuer,
    `${issuer}/`,
  );
});

test("a partial single sign-on configuration fails and names what is missing", () => {
  assert.throws(
    () => oidcConfigFromEnv({ STUDIO_OIDC_ISSUER: issuer, STUDIO_OIDC_CLIENT_ID: "studio" }),
    /STUDIO_OIDC_REDIRECT_URI/,
  );
  assert.throws(
    () => oidcConfigFromEnv({ STUDIO_OIDC_LABEL: "Pocket ID" }),
    /STUDIO_OIDC_ISSUER, STUDIO_OIDC_CLIENT_ID, STUDIO_OIDC_REDIRECT_URI/,
  );
  const complete = {
    STUDIO_OIDC_ISSUER: issuer,
    STUDIO_OIDC_CLIENT_ID: "studio",
    STUDIO_OIDC_REDIRECT_URI: "https://studio.example.test/cb",
  };
  assert.equal(oidcConfigFromEnv(complete)!.label, "Single Sign-On");
  assert.equal(
    oidcConfigFromEnv({ ...complete, STUDIO_OIDC_LABEL: "Pocket ID" })!.label,
    "Pocket ID",
  );
});

test("a PKCE sign-in verifies the signed identity token once", async () => {
  let nonce = "";
  const redirectUri = `${config.redirectUri}?source=studio`;
  const { client, exchanges } = provider(() => idToken(baseClaims(nonce)), {
    ...config,
    redirectUri,
  });
  const { url, state } = await client.start();
  nonce = nonceOf(url)!;
  const params = new URL(url).searchParams;
  assert.equal(params.get("code_challenge_method"), "S256");
  assert.equal(params.get("redirect_uri"), redirectUri);
  const identity = await client.finish(callback(state));
  assert.deepEqual(
    [identity.subject, identity.email, identity.emailVerified],
    ["subject-1", "n@excloo.com", true],
  );
  const verifier = exchanges[0].get("code_verifier");
  assert.equal(exchanges[0].get("redirect_uri"), redirectUri);
  assert.equal(
    crypto.createHash("sha256").update(verifier!).digest("base64url"),
    params.get("code_challenge"),
  );
  await assert.rejects(client.finish(callback(state)), /expired/);
});

test("forged, mismatched or stale identity tokens are refused", async () => {
  const { privateKey: otherKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  for (const [label, make] of [
    ["wrong signature", (nonce: string) => idToken(baseClaims(nonce), { key: otherKey })],
    ["wrong audience", (nonce: string) => idToken(baseClaims(nonce, { aud: "someone-else" }))],
    ["wrong issuer", (nonce: string) => idToken(baseClaims(nonce, { iss: `${issuer}/` }))],
    ["missing issued-at", (nonce: string) => idToken(baseClaims(nonce, { iat: undefined }))],
    [
      "expired",
      (nonce: string) => idToken(baseClaims(nonce, { exp: Math.floor(Date.now() / 1000) - 3600 })),
    ],
    ["wrong nonce", () => idToken(baseClaims("another-nonce"))],
  ] as const) {
    let nonce = "";
    const { client } = provider(() => make(nonce));
    const { url, state } = await client.start();
    nonce = nonceOf(url)!;
    await assert.rejects(client.finish(callback(state)), Error, label);
  }
  const { client } = provider(() => "");
  const { state } = await client.start();
  await assert.rejects(client.finish(callback(state, "a-different-browser")), /started elsewhere/);

  // One client's repeated starts replace only its own oldest, never another's.
  const theirs = await client.start("client:198.51.100.2");
  const mine = [];
  for (let index = 0; index < 6; index++) mine.push(await client.start("client:198.51.100.1"));
  await assert.rejects(client.finish(callback(mine[0].state)), /expired/);
  await assert.rejects(
    client.finish(callback(theirs.state)),
    (error) => error instanceof Error && !/expired/.test(error.message),
  );
});

test("verified emails link to matching accounts; other identities become new accounts on the default group", async () => {
  store.saveAccessProfile(
    {
      id: "artists",
      name: "Artists",
      generationProfiles: ["image-fast"],
    },
    ["image-fast"],
  );
  const legacy = await store.createLocalAccount({
    username: "n@excloo.com",
    password: "a legacy studio password",
    accessProfileId: "artists",
  });
  const linked = store.signInWithOidcIdentity({
    issuer,
    subject: "subject-1",
    email: "N@excloo.com",
    emailVerified: true,
  });
  assert.equal(linked.access!.userId, legacy.id);
  // The link is by subject from now on, even if the email changes.
  assert.equal(
    store.signInWithOidcIdentity({
      issuer,
      subject: "subject-1",
      email: "changed@example.test",
      emailVerified: true,
    }).access!.userId,
    legacy.id,
  );

  const unverified = store.signInWithOidcIdentity({
    issuer,
    subject: "subject-2",
    email: "studio",
    emailVerified: false,
  });
  const created = store.listAccounts().find((account) => account.id === unverified.access!.userId);
  assert.ok(created);
  assert.match(created.username, /^oidc-/);
  assert.deepEqual(
    [created.role, created.accessProfileId],
    ["user", store.defaultAccessProfileId()],
  );
  assert.equal(
    store.signInWithOidcIdentity({ issuer, subject: "subject-2" }).access!.userId,
    created.id,
  );

  // A matching email never links an administrator; that identity becomes an account of its own.
  await store.createLocalAccount({
    username: "admin@excloo.com",
    password: "an administrator password",
    role: "administrator",
  });
  assert.equal(
    store.signInWithOidcIdentity({
      issuer,
      subject: "attacker",
      email: "admin@excloo.com",
      emailVerified: true,
    }).access!.role,
    "user",
  );
  assert.equal(
    store.listAccounts().find((account) => account.username === "admin@excloo.com")!.signInLinked,
    undefined,
  );

  store.setAccountDisabled(legacy.id, true);
  assert.equal(store.signInWithOidcIdentity({ issuer, subject: "subject-1" }).refused, true);
});
