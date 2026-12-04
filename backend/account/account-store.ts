import crypto from "node:crypto";
import { promisify } from "node:util";

import { digest } from "../domain/values.ts";
import { dataDir } from "../persistence/data-dir.ts";
import { readRuntimeDocument, writeRuntimeDocument } from "../persistence/runtime.ts";
import {
  accountRoles,
  builtInAccessProfile,
  effectiveAccountAccess,
  normaliseAccessProfile,
  personalFeatures,
  validAccountKey,
} from "./account-policy.ts";
import { accountPreferences, forgetAccountPreferences } from "./account-preferences.ts";

type Role = (typeof accountRoles)[keyof typeof accountRoles];
type Password = { kdf: string; salt: string; hash: string };
type OidcIdentity = { issuer: string; subject: string; linkedAt: string };
type Account = {
  id: string;
  username: string;
  role: Role;
  accessProfileId?: string;
  disabled?: boolean;
  createdAt: string;
  identity?: { provider: string };
  oidc?: OidcIdentity;
  password?: Password;
  emailSetBySelf?: boolean;
  mcpTokenHash?: string;
  mcpToken?: string;
  mcpTokenCreatedAt?: string;
};
type AccountStore = {
  version: number;
  accounts: Account[];
  profiles: Record<string, ReturnType<typeof normaliseAccessProfile>>;
  sessions: {
    tokenHash: string;
    accountId: string;
    agent?: boolean;
    createdAt: string;
    expiresAt: number;
  }[];
  gatewayLinks: { identity: string; accountId: string; linkedAt: string; byEmail?: boolean }[];
  gatewayPending: { identity: string; firstSeenAt: string; lastSeenAt: string }[];
  deletedIdentities: { email: string; issuer?: string; subject?: string; deletedAt: string }[];
  defaultAccessProfileId?: string;
  gatewayAdminTools?: boolean;
};
type LocalAccountInput = {
  username?: unknown;
  password?: unknown;
  role?: Role;
  accessProfileId?: string;
  identity?: Account["identity"] | null;
  onlyIfEmpty?: boolean;
};
type AccountChange = { username?: unknown; newPassword?: unknown; currentPassword?: unknown };

// The longest browsers keep a cookie; each visit renews a person's session (renewAccountSession).
const sessionLifetimeMs = 400 * 24 * 60 * 60 * 1000;
const renewAfterMs = 24 * 60 * 60 * 1000;
const agentSessionLifetimeMs = 24 * 60 * 60 * 1000;
// Each account's newest sessions; an agent's sign-ins count apart, so they never
// sign the person out.
const maxSessions = { person: 500, agent: 10 };
const kdf = "scrypt-n32768-r8-p1";
const scrypt = promisify(crypto.scrypt) as (
  password: string,
  salt: Buffer,
  length: number,
  options: crypto.ScryptOptions,
) => Promise<Buffer>;
// Async, on libuv's thread pool: scryptSync at this cost blocks the server for 50-100 ms per guess.
const scryptAsync = (password: unknown, salt: Buffer) =>
  scrypt(String(password || ""), salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
let cache: AccountStore | null;

const emptyStore = (): AccountStore => ({
  version: 1,
  accounts: [],
  profiles: {},
  sessions: [],
  gatewayLinks: [],
  gatewayPending: [],
  deletedIdentities: [],
});
const maxPendingGatewayIdentities = 100;
const validGatewayIdentity = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= 256 &&
  !/[\x00-\x1f\x7f]/.test(value);
const tokenHash = (token: unknown) =>
  crypto.createHash("sha256").update(String(token)).digest("base64url");
// Email addresses are valid usernames, so a verified sign-in can match them.
const validUsername = (value: unknown) =>
  /^[\p{L}\p{N}][\p{L}\p{N}._@+-]{1,127}$/u.test(String(value || "").trim());
const usernameKey = (value: unknown) =>
  String(value || "")
    .trim()
    .normalize("NFKC")
    .toLocaleLowerCase("en-AU");

/** What an account may use now: its role, its group, and the features it turned off for itself. */
const accessFor = (account: Account, profiles = readStore().profiles) =>
  effectiveAccountAccess(account, profiles, null, accountPreferences(account.id));
const enabledAdministrators = (store: AccountStore) =>
  store.accounts.filter(
    (item) => item.role === accountRoles.administrator && item.disabled !== true,
  );
const lastAdministrator = "Keep at least one enabled administrator account.";

/** Whether this email or provider identity belongs to a deleted account nobody has added again. */
const wasDeleted = (store: AccountStore, { email = "", issuer = "", subject = "" }) =>
  store.deletedIdentities.some(
    (item) =>
      (email && item.email === usernameKey(email)) ||
      (subject && item.issuer === issuer && item.subject === subject),
  );

function readStore() {
  if (cache) return cache;
  const stored = readRuntimeDocument(dataDir, "accounts") as Partial<AccountStore> | null;
  cache = { ...emptyStore(), ...stored };
  return cache;
}

function saveStore() {
  const store = readStore();
  const now = Date.now();
  const kept = new Map<string, number>();
  store.sessions = store.sessions
    .slice()
    .reverse()
    .filter((session) => {
      if (Number(session.expiresAt) <= now) return false;
      const kind = session.agent ? "agent" : "person";
      const key = `${kind}:${session.accountId}`;
      const count = (kept.get(key) ?? 0) + 1;
      kept.set(key, count);
      return count <= maxSessions[kind];
    })
    .reverse();
  writeRuntimeDocument(dataDir, "accounts", store);
}

/** Forgets the cached store, so the next read takes the saved document (tests). */
export function reloadAccountStore() {
  cache = null;
}

export function accountStoreSnapshot() {
  const store = readStore();
  return {
    version: store.version,
    accounts: store.accounts.map(
      ({ id, username, role, accessProfileId, disabled, createdAt, identity, oidc, password }) => ({
        id,
        username,
        role,
        accessProfileId,
        disabled,
        createdAt,
        identity,
        // Whether an administrator may set a new password: single sign-on accounts have none here.
        passwordSignIn: Boolean(password) && identity?.provider !== "pocket-id",
        ...(oidc ? { signInLinked: true } : {}),
      }),
    ),
    profiles: structuredClone(store.profiles),
    sessions: store.sessions.length,
  };
}

export function listAccounts() {
  return accountStoreSnapshot().accounts;
}

export function accountAccessForId(accountId: string) {
  const store = readStore();
  const account = store.accounts.find((item) => item.id === accountId);
  return account ? accessFor(account, store.profiles) : null;
}

/**
 * The personal features (account-policy.ts) an account's role or group grants, before its own
 * choices: all of them for an administrator.
 */
export function groupGrants(accountId: string) {
  const store = readStore();
  const account = store.accounts.find((item) => item.id === accountId);
  if (account?.role === accountRoles.administrator)
    return Object.fromEntries(personalFeatures.map((feature) => [feature, true]));
  if (account?.role !== accountRoles.user) return null;
  const group = store.profiles[account.accessProfileId || ""];
  if (!group) return null;
  const { features } = normaliseAccessProfile(group);
  return Object.fromEntries(personalFeatures.map((feature) => [feature, features[feature]]));
}

/** Stored grants stay listed while discovery is degraded; the UI marks them unavailable. */
export function listAccessProfiles() {
  return Object.values(readStore().profiles).map((profile) => normaliseAccessProfile(profile));
}

/**
 * Adds the built-in User access profile where no profile has its ID; an existing one is never
 * changed. Without a default group, User becomes the default. Removes the Administrator group
 * earlier versions added, unless it has members or is the default: administrators have full access
 * by role.
 */
export function ensureBuiltInAccessProfile() {
  const store = readStore();
  let changed = false;
  if (
    store.profiles.administrator &&
    store.defaultAccessProfileId !== "administrator" &&
    !store.accounts.some((account) => account.accessProfileId === "administrator")
  ) {
    delete store.profiles.administrator;
    changed = true;
  }
  const added = !store.profiles[builtInAccessProfile.id];
  if (added) store.profiles[builtInAccessProfile.id] = structuredClone(builtInAccessProfile);
  if (!store.profiles[store.defaultAccessProfileId || ""]) {
    store.defaultAccessProfileId = builtInAccessProfile.id;
    changed = true;
  }
  if (added || changed) saveStore();
  return added;
}

/**
 * The access profile every new ordinary account starts on: single sign-on decides who may sign in,
 * so a new account is active at once.
 */
export function defaultAccessProfileId() {
  ensureBuiltInAccessProfile();
  return readStore().defaultAccessProfileId!;
}

/**
 * Chat Gateway Admin Tools: whether chat users linked through the trusted gateway to an
 * administrator account get MCP's admin tools (Library, catalogue, profiles). Off unless an
 * administrator turned it on; direct administrator MCP tokens have them either way.
 */
export function gatewayAdminTools() {
  return readStore().gatewayAdminTools === true;
}

export function setGatewayAdminTools(on: unknown) {
  if (typeof on !== "boolean") throw new Error("Choose on or off.");
  readStore().gatewayAdminTools = on;
  saveStore();
  return gatewayAdminTools();
}

export function setDefaultAccessProfile(profileId: unknown) {
  const store = readStore();
  if (!validAccountKey(profileId) || !store.profiles[profileId])
    throw new Error("Choose an existing group.");
  store.defaultAccessProfileId = profileId;
  saveStore();
  return defaultAccessProfileId();
}

export function saveAccessProfile(
  input: Parameters<typeof normaliseAccessProfile>[0],
  availableProfiles: string[] = [],
  cloudProfiles: string[] = [],
) {
  // New grants must be currently available; keep existing grants if discovery is degraded.
  const stored = validAccountKey(input?.id) ? readStore().profiles[input.id] : null;
  const existing = stored?.generationProfiles || [];
  const cloud = new Set(cloudProfiles);
  // Cloud profiles follow Cloud Models, never a grant of their own.
  const profile = normaliseAccessProfile(
    {
      ...input,
      generationProfiles: Array.isArray(input?.generationProfiles)
        ? input.generationProfiles.filter((id) => !cloud.has(id))
        : [],
    },
    [...availableProfiles, ...existing].filter((id) => !cloud.has(id)),
  );
  if (!profile.id) throw new Error("Choose a valid profile ID.");
  if (!profile.name) throw new Error("Enter a name for this group");
  readStore().profiles[profile.id] = profile;
  saveStore();
  return structuredClone(profile);
}

/** Deletes a group nobody belongs to that isn't the default for new accounts. */
export function deleteAccessProfile(profileId: unknown) {
  const store = readStore();
  if (!validAccountKey(profileId) || !store.profiles[profileId])
    throw new Error("Choose an existing group.");
  if (store.defaultAccessProfileId === profileId)
    throw new Error("Choose another default group before deleting this one.");
  if (store.accounts.some((account) => account.accessProfileId === profileId))
    throw new Error("Move this group's members to another group before deleting it.");
  delete store.profiles[profileId];
  saveStore();
}

export function assignAccessProfile(accountId: string, profileId: unknown) {
  const store = readStore();
  const account = store.accounts.find(
    (item) => item.id === accountId && item.role === accountRoles.user,
  );
  if (!account) throw new Error("That ordinary user account was not found.");
  if (!validAccountKey(profileId) || !store.profiles[profileId])
    throw new Error("Choose an existing group.");
  account.accessProfileId = profileId;
  saveStore();
  return { id: account.id, accessProfileId: account.accessProfileId };
}

/** Refuses a password shorter than every password form asks for. */
function checkPassword(password: unknown, label = "a password") {
  if (typeof password !== "string" || password.length < 8)
    throw new Error(`Use ${label} of at least 8 characters.`);
}

export async function createLocalAccount({
  username = /** @type {unknown} */ (undefined),
  password = /** @type {unknown} */ (undefined),
  role = /** @type {(typeof accountRoles)[keyof typeof accountRoles]} */ (accountRoles.user),
  accessProfileId = "",
  identity = null,
  onlyIfEmpty = false,
}: LocalAccountInput = {}) {
  const key = usernameKey(username);
  // Without a choice, an ordinary account starts on the default access profile.
  if (role === accountRoles.user && !accessProfileId) accessProfileId = defaultAccessProfileId();
  if (!validUsername(username)) throw new Error("Use an email address of up to 128 characters.");
  // An ordinary account may start without a password and sign in through single sign-on only.
  const withPassword = Boolean(String(password || ""));
  if (!withPassword && role !== accountRoles.user) throw new Error("Enter a password.");
  if (withPassword) checkPassword(password);
  if (role !== accountRoles.administrator && role !== accountRoles.user)
    throw new Error("Choose administrator or user.");
  if (
    role === accountRoles.user &&
    (!validAccountKey(accessProfileId) || !readStore().profiles[accessProfileId])
  )
    throw new Error("Assign this user to an existing group.");
  if (readStore().accounts.some((account) => usernameKey(account.username) === key))
    throw new Error("An account with that email already exists.");

  const salt = crypto.randomBytes(16);
  const hash = withPassword ? await scryptAsync(password, salt) : null;
  const account = {
    id: crypto.randomBytes(18).toString("base64url"),
    username: String(username).trim().normalize("NFKC"),
    role,
    ...(role === accountRoles.user ? { accessProfileId } : {}),
    ...(identity ? { identity } : {}),
    disabled: false,
    ...(hash
      ? { password: { kdf, salt: salt.toString("base64url"), hash: hash.toString("base64url") } }
      : {}),
    createdAt: new Date().toISOString(),
  };
  // Recheck after the asynchronous KDF before inserting.
  const store = readStore();
  if (onlyIfEmpty && store.accounts.length)
    throw new Error("Recovery administrator setup is already complete.");
  if (store.accounts.some((item) => usernameKey(item.username) === key))
    throw new Error("An account with that email already exists.");
  store.accounts.push(account);
  // Adding the person again lets their single sign-on and chat gateway identities back in.
  store.deletedIdentities = store.deletedIdentities.filter((item) => item.email !== key);
  saveStore();
  const { password: _secret, ...publicAccount } = account;
  return publicAccount;
}

export async function verifyLocalAccount(username: unknown, password: unknown) {
  const key = usernameKey(username);
  const account = readStore().accounts.find((item) => usernameKey(item.username) === key);
  const saved = account?.password;
  const salt = saved?.salt ? Buffer.from(saved.salt, "base64url") : crypto.randomBytes(16);
  const hash = await scryptAsync(password, salt);
  if (!account || !saved || account.disabled || account.identity?.provider === "pocket-id")
    return null;
  const expected = Buffer.from(saved.hash, "base64url");
  if (expected.length !== hash.length || !crypto.timingSafeEqual(expected, hash)) return null;
  const access = accessFor(account);
  return access.authenticated ? access : null;
}

export function createAccountSession(accountId: string, { agent = false } = {}) {
  const store = readStore();
  const account = store.accounts.find((item) => item.id === accountId && item.disabled !== true);
  if (!account) throw new Error("That account is unavailable.");
  const token = crypto.randomBytes(32).toString("base64url");
  const now = Date.now();
  const lifetime = agent ? agentSessionLifetimeMs : sessionLifetimeMs;
  store.sessions.push({
    tokenHash: tokenHash(token),
    accountId,
    ...(agent && { agent }),
    createdAt: new Date(now).toISOString(),
    expiresAt: now + lifetime,
  });
  saveStore();
  return { token, maxAge: Math.floor(lifetime / 1000) };
}

/** An agent's day-long session for the enabled account with this email. */
export function createEmailSession(email: unknown) {
  const key = usernameKey(email);
  const account = readStore().accounts.find((item) => usernameKey(item.username) === key);
  if (!account) throw new Error("No account has that email.");
  return { accountId: account.id, ...createAccountSession(account.id, { agent: true }) };
}

export function accountSession(token: unknown) {
  if (!token) return null;
  const session = readStore().sessions.find(
    (item) => item.tokenHash === tokenHash(token) && Number(item.expiresAt) > Date.now(),
  );
  if (!session) return null;
  const account = readStore().accounts.find(
    (item) => item.id === session.accountId && item.disabled !== true,
  );
  if (!account) return null;
  const access = accessFor(account);
  return access.authenticated ? access : null;
}

/** Rolls a person's session forward to a full lifetime, at most daily; null for agents and unknown tokens. */
export function renewAccountSession(token: string) {
  if (!token) return null;
  const now = Date.now();
  const session = readStore().sessions.find(
    (item) => item.tokenHash === tokenHash(token) && Number(item.expiresAt) > now,
  );
  if (!session || session.agent) return null;
  if (now + sessionLifetimeMs - Number(session.expiresAt) >= renewAfterMs) {
    session.expiresAt = now + sessionLifetimeMs;
    saveStore();
  }
  return { token, maxAge: Math.floor((session.expiresAt - now) / 1000) };
}

export function verifyAccountMcpToken(token: unknown) {
  if (typeof token !== "string" || token.length < 32) return null;
  const hash = tokenHash(token);
  const account = readStore().accounts.find(
    (item) => item.mcpTokenHash === hash && item.disabled !== true,
  );
  const access = account ? accessFor(account) : null;
  return access?.authenticated ? { ...access, credential: "mcp-token" } : null;
}

export function rotateAccountMcpToken(accountId: string) {
  const account = readStore().accounts.find(
    (item) => item.id === accountId && item.disabled !== true,
  );
  if (!account) throw new Error("That account is unavailable.");
  const token = crypto.randomBytes(32).toString("base64url");
  // The hash authenticates; the token itself is kept only so its own account can view it again.
  account.mcpTokenHash = tokenHash(token);
  account.mcpToken = token;
  account.mcpTokenCreatedAt = new Date().toISOString();
  saveStore();
  return { token, createdAt: account.mcpTokenCreatedAt };
}

export function revokeAccountMcpToken(accountId: string) {
  const account = readStore().accounts.find((item) => item.id === accountId);
  if (!account) throw new Error("That account was not found.");
  delete account.mcpTokenHash;
  delete account.mcpToken;
  delete account.mcpTokenCreatedAt;
  saveStore();
}

export function accountMcpTokenStatus(accountId: string) {
  const account = readStore().accounts.find((item) => item.id === accountId);
  return {
    enabled: Boolean(account?.mcpTokenHash),
    // A token issued before tokens were kept has only its hash: rotating it makes it viewable.
    viewable: Boolean(account?.mcpTokenHash && account.mcpToken),
    createdAt: account?.mcpTokenCreatedAt || "",
  };
}

/** The account's own MCP token, for that account alone to view again; "" when it has none kept. */
export function accountMcpToken(accountId: string) {
  const account = readStore().accounts.find((item) => item.id === accountId);
  return (account?.mcpTokenHash && account.mcpToken) || "";
}

export function revokeAccountSession(token: unknown) {
  if (!token) return false;
  const store = readStore();
  const previous = store.sessions.length;
  store.sessions = store.sessions.filter((item) => item.tokenHash !== tokenHash(token));
  if (store.sessions.length !== previous) saveStore();
  return store.sessions.length !== previous;
}

/** What an account may see and change about itself. Provider accounts have no password here. */
export function ownAccount(accountId: string) {
  const account = readStore().accounts.find(
    (item) => item.id === accountId && item.disabled !== true,
  );
  if (!account) return null;
  const provider = account.identity?.provider === "pocket-id";
  return {
    id: account.id,
    username: account.username,
    role: account.role,
    signInLinked: Boolean(account.oidc),
    provider: provider ? "pocket-id" : "local",
    canChangePassword: !provider && Boolean(account.password),
    canChangeEmail: !provider,
    accessProfile:
      account.role === accountRoles.user && account.accessProfileId
        ? {
            id: account.accessProfileId,
            name: readStore().profiles[account.accessProfileId]?.name || account.accessProfileId,
          }
        : null,
    createdAt: account.createdAt || "",
  };
}

async function passwordMatches(account: Account, password: unknown) {
  const saved = account?.password;
  const salt = saved?.salt ? Buffer.from(saved.salt, "base64url") : crypto.randomBytes(16);
  const hash = await scryptAsync(String(password || ""), salt);
  if (!saved) return false;
  const expected = Buffer.from(saved.hash, "base64url");
  return expected.length === hash.length && crypto.timingSafeEqual(expected, hash);
}

export const wrongCurrentPassword = "Your current password is incorrect.";

/** Everything about a change to one's own account that can be checked without the current password. */
export function validateOwnAccountChange(
  accountId: string,
  { username, newPassword }: AccountChange = {},
) {
  const found = readStore().accounts.find(
    (item) => item.id === accountId && item.disabled !== true,
  );
  if (!found) throw new Error("That account was not found.");
  const provider = found.identity?.provider === "pocket-id";
  const nextUsername = typeof username === "string" ? username.trim().normalize("NFKC") : undefined;
  const nextPassword = typeof newPassword === "string" && newPassword ? newPassword : undefined;
  const emailChanges =
    nextUsername !== undefined && usernameKey(nextUsername) !== usernameKey(found.username);
  const needsPassword = emailChanges || nextPassword !== undefined;
  if (needsPassword && provider)
    throw new Error(
      "This account signs in through single sign-on, so its email and password are managed there.",
    );
  if (
    emailChanges &&
    (!validUsername(nextUsername) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextUsername))
  )
    throw new Error("Enter an email address of up to 128 characters.");
  if (
    emailChanges &&
    readStore().accounts.some(
      (item) => item.id !== accountId && usernameKey(item.username) === usernameKey(nextUsername),
    )
  )
    throw new Error("An account with that email already exists.");
  if (nextPassword !== undefined) checkPassword(nextPassword, "a new password");
  return { found, nextUsername, nextPassword, emailChanges, needsPassword };
}

/**
 * Changes an account's own email (its name and sign-in) or password.
 * The email and password need the current password; a new password ends every
 * other browser session but keeps the one making the change.
 */
export async function updateOwnAccount(
  accountId: string,
  changes: AccountChange = {},
  { keepSessionToken = "" } = {},
) {
  const { found, nextUsername, nextPassword, emailChanges, needsPassword } =
    validateOwnAccountChange(accountId, changes);
  if (needsPassword && !(await passwordMatches(found, changes.currentPassword)))
    throw new Error(wrongCurrentPassword);
  let hashed = null;
  if (nextPassword !== undefined) {
    const salt = crypto.randomBytes(16);
    hashed = {
      kdf,
      salt: salt.toString("base64url"),
      hash: (await scryptAsync(nextPassword, salt)).toString("base64url"),
    };
  }
  // Recheck after the asynchronous KDF.
  const store = readStore();
  const account = store.accounts.find((item) => item.id === accountId && item.disabled !== true);
  if (!account) throw new Error("That account was not found.");
  if (
    emailChanges &&
    store.accounts.some(
      (item) => item.id !== accountId && usernameKey(item.username) === usernameKey(nextUsername),
    )
  )
    throw new Error("An account with that email already exists.");
  if (emailChanges && nextUsername !== undefined) {
    account.username = nextUsername;
    // An email the account chose itself is unverified: sign-in by email never links to it.
    account.emailSetBySelf = true;
  }
  if (hashed) {
    account.password = hashed;
    const keep = keepSessionToken ? tokenHash(keepSessionToken) : "";
    store.sessions = store.sessions.filter(
      (item) => item.accountId !== accountId || (keep && item.tokenHash === keep),
    );
  }
  saveStore();
  return ownAccount(accountId);
}

export function setAccountDisabled(accountId: string, disabled: unknown) {
  const account = readStore().accounts.find((item) => item.id === accountId);
  if (!account) throw new Error("That account was not found.");
  if (
    account.role === accountRoles.administrator &&
    disabled &&
    enabledAdministrators(readStore()).length < 2
  )
    throw new Error(lastAdministrator);
  account.disabled = Boolean(disabled);
  if (account.disabled)
    readStore().sessions = readStore().sessions.filter((item) => item.accountId !== accountId);
  saveStore();
  return { id: account.id, disabled: account.disabled };
}

/**
 * Makes an account an administrator or an ordinary user. A new user joins the default group; an
 * administrator needs none. Nobody changes their own role, and the last enabled administrator stays.
 */
export function setAccountRole(accountId: string, role: unknown, actorId?: string) {
  if (role !== accountRoles.administrator && role !== accountRoles.user)
    throw new Error("Choose administrator or user.");
  if (accountId === actorId) throw new Error("Ask another administrator to change your role.");
  const store = readStore();
  const account = store.accounts.find((item) => item.id === accountId);
  if (!account) throw new Error("That account was not found.");
  if (account.role !== role) {
    if (
      account.role === accountRoles.administrator &&
      account.disabled !== true &&
      enabledAdministrators(store).length < 2
    )
      throw new Error(lastAdministrator);
    if (role === accountRoles.user) account.accessProfileId = defaultAccessProfileId();
    else delete account.accessProfileId;
    account.role = role;
    saveStore();
  }
  return { id: account.id, role: account.role, accessProfileId: account.accessProfileId };
}

/**
 * Removes an account with its sessions, MCP token, chat gateway links and preferences. Its gallery
 * files and other saved records stay on disk. Nobody deletes their own account, and the last
 * enabled administrator stays. Its email and single sign-on identity are remembered so neither
 * single sign-on nor the chat gateway makes the account again until an administrator adds that
 * email.
 */
export function deleteAccount(accountId: string, actorId?: string) {
  if (accountId === actorId) throw new Error("Ask another administrator to delete your account.");
  const store = readStore();
  const account = store.accounts.find((item) => item.id === accountId);
  if (!account) throw new Error("That account was not found.");
  if (
    account.role === accountRoles.administrator &&
    account.disabled !== true &&
    enabledAdministrators(store).length < 2
  )
    throw new Error(lastAdministrator);
  store.accounts = store.accounts.filter((item) => item.id !== accountId);
  store.sessions = store.sessions.filter((item) => item.accountId !== accountId);
  store.gatewayLinks = store.gatewayLinks.filter((item) => item.accountId !== accountId);
  store.deletedIdentities.push({
    email: usernameKey(account.username),
    ...(account.oidc ? { issuer: account.oidc.issuer, subject: account.oidc.subject } : {}),
    deletedAt: new Date().toISOString(),
  });
  saveStore();
  forgetAccountPreferences(accountId);
}

/** An administrator sets a new password for an account that signs in with one; its sessions end. */
export async function resetAccountPassword(accountId: string, password: unknown) {
  const found = readStore().accounts.find((item) => item.id === accountId);
  if (!found) throw new Error("That account was not found.");
  if (!found.password || found.identity?.provider === "pocket-id")
    throw new Error("This account doesn't sign in with a password.");
  checkPassword(password);
  const salt = crypto.randomBytes(16);
  const hashed = {
    kdf,
    salt: salt.toString("base64url"),
    hash: (await scryptAsync(password, salt)).toString("base64url"),
  };
  // Recheck after the asynchronous KDF.
  const store = readStore();
  const account = store.accounts.find((item) => item.id === accountId);
  if (!account) throw new Error("That account was not found.");
  account.password = hashed;
  store.sessions = store.sessions.filter((item) => item.accountId !== accountId);
  saveStore();
  return { id: account.id };
}

/* -------------------------------------------- Trusted chat gateway identities */

/**
 * A trusted gateway (Bifrost for LibreChat) authenticates with its shared key and
 * forwards its own user ID, and optionally the user's email. A link maps that ID
 * to an account: an administrator's, or one made here when the forwarded email is
 * an enabled account's username. Unlinked IDs are remembered so they can be
 * linked, and get nothing. A forwarded email no account has becomes a new account on the default
 * access profile.
 */
export function gatewayAccountAccess(identity: unknown, email = "") {
  if (!validGatewayIdentity(identity)) return null;
  const store = readStore();
  const link = store.gatewayLinks.find((item) => item.identity === identity);
  if (!link) return linkGatewayEmail(store, identity, email);
  const account = store.accounts.find(
    (item) => item.id === link.accountId && item.disabled !== true,
  );
  const access = account ? accessFor(account, store.profiles) : null;
  return access?.authenticated ? { ...access, credential: "mcp-token" } : null;
}

// The gateway is trusted and its emails come from the shared identity provider, so a matching
// username an administrator or the provider set is the same person. Never an administrator, as with
// single sign-on, nor an email the account set itself. An email no account has becomes a new account
// on the default access profile.
function linkGatewayEmail(store: AccountStore, identity: string, email: string) {
  if (!validGatewayIdentity(email) || !email.includes("@")) return null;
  const key = usernameKey(email);
  let account = store.accounts.find((item) => usernameKey(item.username) === key);
  if (account && (account.role === accountRoles.administrator || account.emailSetBySelf))
    return null;
  if (!account && validUsername(email) && !wasDeleted(store, { email })) {
    account = {
      id: crypto.randomBytes(18).toString("base64url"),
      username: String(email).trim().normalize("NFKC"),
      role: accountRoles.user,
      accessProfileId: defaultAccessProfileId(),
      identity: { provider: "gateway" },
      disabled: false,
      createdAt: new Date().toISOString(),
    };
    store.accounts.push(account);
  }
  if (!account || account.disabled) return null;
  const ownerId = account.id;
  const access = accessFor(account, store.profiles);
  if (!access.authenticated) return null;
  // One email link per account: a client sending a new ID with the same email replaces the last
  // one, which would only link again by email. Administrators' links stay.
  store.gatewayLinks = store.gatewayLinks.filter(
    (item) => !(item.byEmail && item.accountId === ownerId),
  );
  store.gatewayLinks.push({
    identity,
    accountId: account.id,
    byEmail: true,
    linkedAt: new Date().toISOString(),
  });
  store.gatewayPending = store.gatewayPending.filter((item) => item.identity !== identity);
  saveStore();
  return { ...access, credential: "mcp-token" };
}

export function noteGatewayIdentity(identity: unknown) {
  if (!validGatewayIdentity(identity)) return;
  const store = readStore();
  if (store.gatewayLinks.some((item) => item.identity === identity)) return;
  const now = new Date().toISOString();
  const pending = store.gatewayPending.find((item) => item.identity === identity);
  if (pending) {
    // At most one write a minute per identity: a chat retries often.
    if (Date.now() - Date.parse(String(pending.lastSeenAt || 0)) < 60_000) return;
    pending.lastSeenAt = now;
  } else {
    store.gatewayPending.push({ identity, firstSeenAt: now, lastSeenAt: now });
    store.gatewayPending = store.gatewayPending.slice(-maxPendingGatewayIdentities);
  }
  saveStore();
}

export function listGatewayIdentities() {
  const store = readStore();
  return {
    links: store.gatewayLinks.map(({ identity, accountId, linkedAt }) => ({
      identity,
      accountId,
      linkedAt,
    })),
    pending: store.gatewayPending.map(({ identity, firstSeenAt, lastSeenAt }) => ({
      identity,
      firstSeenAt,
      lastSeenAt,
    })),
  };
}

/** Link (or, with no account, unlink) one gateway identity. Each identity maps to one account. */
export function setGatewayLink(identity: unknown, accountId?: string | null) {
  if (!validGatewayIdentity(identity)) throw new Error("Choose a valid gateway user ID.");
  const store = readStore();
  store.gatewayLinks = store.gatewayLinks.filter((item) => item.identity !== identity);
  if (accountId) {
    if (!store.accounts.some((item) => item.id === accountId))
      throw new Error("That account was not found.");
    store.gatewayLinks.push({ identity, accountId, linkedAt: new Date().toISOString() });
    store.gatewayPending = store.gatewayPending.filter((item) => item.identity !== identity);
  }
  saveStore();
  return listGatewayIdentities();
}

/** Forget one pending gateway identity. It reappears if the gateway sends it again. */
export function dismissGatewayIdentity(identity: unknown) {
  if (!validGatewayIdentity(identity)) throw new Error("Choose a valid gateway user ID.");
  const store = readStore();
  const pending = store.gatewayPending.filter((item) => item.identity !== identity);
  if (pending.length === store.gatewayPending.length)
    throw new Error("That chat user is not waiting.");
  store.gatewayPending = pending;
  saveStore();
  return listGatewayIdentities();
}

/* ------------------------------------------------------- OpenID Connect sign-in */

/**
 * A verified provider identity: its linked account, else the account whose
 * username is the identity's verified email, else a new account on the default
 * access profile. The provider decides who signs in, never roles or access.
 */
export function signInWithOidcIdentity({
  issuer,
  subject,
  email = "",
  emailVerified = false,
}: { issuer?: string; subject?: string; email?: string; emailVerified?: boolean } = {}) {
  if (!issuer || !subject) throw new Error("The sign-in identity is incomplete.");
  const store = readStore();
  let account = store.accounts.find(
    (item) => item.oidc?.issuer === issuer && item.oidc?.subject === subject,
  );
  if (!account && emailVerified && email) {
    const key = usernameKey(email);
    const match = store.accounts.find((item) => usernameKey(item.username) === key);
    // Never an administrator: whoever controls a matching email at the provider would become one.
    // Nor an email the account set itself, which nobody verified.
    if (
      match &&
      !match.oidc &&
      match.role !== accountRoles.administrator &&
      !match.emailSetBySelf
    ) {
      match.oidc = { issuer, subject, linkedAt: new Date().toISOString() };
      account = match;
      saveStore();
    }
  }
  if (!account && wasDeleted(store, { email: emailVerified ? email : "", issuer, subject }))
    return { refused: true };
  if (!account) {
    const base =
      validUsername(email) && emailVerified
        ? email
        : `oidc-${digest(`${issuer}|${subject}`).slice(0, 12)}`;
    let username = base;
    for (
      let suffix = 2;
      store.accounts.some((item) => usernameKey(item.username) === usernameKey(username));
      suffix += 1
    )
      username = `${base}-${suffix}`;
    account = {
      id: crypto.randomBytes(18).toString("base64url"),
      username,
      role: accountRoles.user,
      identity: { provider: "pocket-id" },
      oidc: { issuer, subject, linkedAt: new Date().toISOString() },
      accessProfileId: defaultAccessProfileId(),
      disabled: false,
      createdAt: new Date().toISOString(),
    };
    store.accounts.push(account);
    saveStore();
  }
  const access = accessFor(account, store.profiles);
  return access.authenticated ? { access } : { refused: true };
}
