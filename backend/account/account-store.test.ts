import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { temporaryFolder } from "../fixtures/temporary.ts";

const temporary = temporaryFolder("studio-account-store-");
process.env.STUDIO_DATA_DIR = path.join(temporary, "data");
process.env.STUDIO_WORKERS = JSON.stringify([
  {
    id: "primary",
    url: "http://127.0.0.1:9",
    capabilities: ["image", "video", "upscale", "models"],
  },
]);
const store = await import("./account-store.ts");
const { readRuntimeDocument, writeRuntimeDocument } = await import("../persistence/runtime.ts");
const dataDir = path.join(temporary, "data");
type SavedAccounts = {
  sessions: { agent?: boolean; expiresAt: number }[];
  profiles: Record<
    string,
    {
      id: string;
      name: string;
      generationProfiles?: string[];
      features?: Record<string, boolean>;
      allModels?: boolean;
    }
  >;
};
const readAccounts = () => readRuntimeDocument(dataDir, "accounts") as SavedAccounts;
const savedText = () => JSON.stringify(readRuntimeDocument(dataDir, "accounts"));

test("local account passwords and bearer sessions are stored only as verifiers", async () => {
  store.saveAccessProfile(
    {
      id: "artists",
      name: "Artists",
      generationProfiles: ["image-fast"],
      features: { gallery: true },
    } as Parameters<typeof store.saveAccessProfile>[0],
    ["image-fast", "video"],
  );
  const account = await store.createLocalAccount({
    username: "artist.one",
    password: "a secure local password",
    accessProfileId: "artists",
  });
  assert.equal(account.role, "user");
  assert.equal("password" in account, false);
  assert.equal(
    (await store.verifyLocalAccount("ARTIST.ONE", "a secure local password"))!.userId,
    account.id,
  );
  assert.equal(await store.verifyLocalAccount("artist.one", "incorrect password"), null);

  const session = store.createAccountSession(account.id);
  assert.equal(store.accountSession(session.token)!.userId, account.id);
  const saved = savedText();
  assert.equal(saved.includes("a secure local password"), false);
  assert.equal(saved.includes(session.token), false);
  assert.match(saved, /scrypt-n32768-r8-p1/);
  assert.equal(fs.statSync(path.join(dataDir, "studio.sqlite")).mode & 0o777, 0o600);

  store.revokeAccountSession(session.token);
  assert.equal(store.accountSession(session.token), null);
  assert.equal(readAccounts().sessions.length, 0);

  const mcp = store.rotateAccountMcpToken(account.id);
  assert.equal(store.verifyAccountMcpToken(mcp.token)!.userId, account.id);
  // Kept beside its hash so its own account can view it again (Settings › Account).
  assert.equal(savedText().includes(mcp.token), true);
  const rotated = store.rotateAccountMcpToken(account.id);
  assert.equal(store.verifyAccountMcpToken(mcp.token), null);
  assert.equal(store.verifyAccountMcpToken(rotated.token)!.userId, account.id);
  assert.equal(savedText().includes(mcp.token), false);
  store.revokeAccountMcpToken(account.id);
  assert.equal(store.verifyAccountMcpToken(rotated.token), null);
  assert.equal(savedText().includes(rotated.token), false);

  // Agents' day-long sign-ins replace only each other, never the person's own sessions.
  const own = store.createAccountSession(account.id);
  const agents = Array.from({ length: 12 }, () => store.createEmailSession("artist.one"));
  assert.equal(agents[0].maxAge, 24 * 60 * 60);
  assert.equal(store.accountSession(own.token)!.userId, account.id);
  assert.equal(store.accountSession(agents[0].token), null);
  assert.equal(store.accountSession(agents.at(-1)!.token)!.userId, account.id);

  // A person's session rolls forward on use; an agent's day-long one does not.
  const day = 24 * 60 * 60 * 1000;
  assert.equal(own.maxAge, 400 * 24 * 60 * 60);
  const document = readAccounts();
  document.sessions.find((item) => !item.agent)!.expiresAt = Date.now() + day;
  writeRuntimeDocument(dataDir, "accounts", document);
  store.reloadAccountStore();
  assert.ok(store.renewAccountSession(own.token)!.maxAge > 399 * 24 * 60 * 60);
  assert.ok(
    readAccounts().sessions.find((item) => !item.agent)!.expiresAt > Date.now() + 399 * day,
  );
  assert.equal(store.renewAccountSession(agents.at(-1)!.token), null);
});

test("profile assignment, duplicate names and account disabling fail closed", async () => {
  const admin = await store.createLocalAccount({
    username: "recovery",
    password: "another secure password",
    role: "administrator",
  });
  await assert.rejects(
    store.createLocalAccount({
      username: "RECOVERY",
      password: "a different secure password",
      role: "administrator",
    }),
    /already exists/,
  );
  const user = await store.createLocalAccount({
    username: "artist.two",
    password: "a third secure password",
    accessProfileId: "artists",
  });
  store.setAccountDisabled(user.id, true);
  assert.equal(await store.verifyLocalAccount("artist.two", "a third secure password"), null);
  assert.equal(
    store.accountSession(store.createAccountSession(admin.id).token)!.role,
    "administrator",
  );
  assert.equal(
    store.listAccounts().some((account) => "password" in account),
    false,
  );
});

test("ordinary accounts cannot be created without one existing profile", async () => {
  await assert.rejects(
    store.createLocalAccount({
      username: "no.profile",
      password: "a valid long password",
      accessProfileId: "missing",
    }),
    /existing group/,
  );
  // An ordinary account may go without a password (single sign-on only); an administrator may not.
  assert.equal(
    (await store.createLocalAccount({ username: "empty.pass", password: "" })).accessProfileId,
    "user",
  );
  await assert.rejects(
    store.createLocalAccount({ username: "empty.admin", password: "", role: "administrator" }),
    /Enter a password/,
  );
});

test("the built-in User profile is added only where its ID is free, and an empty Administrator group is removed", () => {
  const saved = readAccounts();
  saved.profiles.user = {
    id: "user",
    name: "Our Users",
    generationProfiles: ["image-fast"],
    features: { gallery: true },
  };
  saved.profiles.administrator = { id: "administrator", name: "Administrator", allModels: true };
  writeRuntimeDocument(dataDir, "accounts", saved);
  store.reloadAccountStore();
  assert.equal(store.ensureBuiltInAccessProfile(), false);
  const profiles = store.listAccessProfiles();
  assert.equal(
    profiles.find((item) => item.id === "user")!.name,
    "Our Users",
    "an existing profile is never replaced",
  );
  assert.equal(
    profiles.some((item) => item.id === "administrator"),
    false,
  );
});

test("new accounts start on the default access profile at once: local, single sign-on and chat gateway", async () => {
  store.saveAccessProfile({ id: "starter", name: "Starter", generationProfiles: ["image-fast"] }, [
    "image-fast",
  ]);
  // Without a choice, the built-in User group is the default; there is always one.
  assert.equal(store.defaultAccessProfileId(), "user");
  assert.throws(() => store.setDefaultAccessProfile("missing"), /existing group/);
  assert.throws(() => store.setDefaultAccessProfile(""), /existing group/);
  assert.equal(store.setDefaultAccessProfile("starter"), "starter");
  const local = await store.createLocalAccount({
    username: "local@example.com",
    password: "a valid long password",
  });
  assert.equal(local.accessProfileId, "starter");
  const profileOf = (username: string) =>
    store.listAccounts().find((item) => item.username === username);

  const signedOn = store.signInWithOidcIdentity({
    issuer: "https://id.example",
    subject: "two",
    email: "two@example.com",
    emailVerified: true,
  });
  assert.equal(signedOn.access!.authenticated, true);
  assert.equal(profileOf("two@example.com")!.accessProfileId, "starter");
  const chat = store.gatewayAccountAccess("chat-two", "chat.two@example.com");
  assert.ok(chat);
  assert.equal(chat.authenticated, true);
  assert.equal(profileOf("chat.two@example.com")!.accessProfileId, "starter");
  assert.equal(profileOf("chat.two@example.com")!.identity!.provider, "gateway");
  assert.equal(
    store.gatewayAccountAccess("chat-two")!.userId,
    chat.userId,
    "the identity stays linked to its new account",
  );
  const linksOf = (accountId: string) =>
    store.listGatewayIdentities().links.filter((item) => item.accountId === accountId);
  store.setGatewayLink("chat-admin-made", chat.userId);
  assert.equal(
    store.gatewayAccountAccess("chat-script", "chat.two@example.com")!.userId,
    chat.userId,
  );
  assert.deepEqual(
    linksOf(chat.userId).map((item) => item.identity),
    ["chat-admin-made", "chat-script"],
    "a new ID with the same email replaces the earlier email link, not an administrator's",
  );
});
