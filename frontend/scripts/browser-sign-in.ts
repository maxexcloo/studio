// Signs a browser in to live Studio as the account with the email given, or else this checkout's
// Git user (`git config user.email`), with no passkey. Pocket ID mints a one-time access token
// inside its pod through kubectl exec; this process exchanges it for a Pocket ID session, lets a
// headless tab of Orca's browser, in a profile of its own, complete Studio's normal OIDC sign-in with
// it (confirming Pocket ID's prompt), keeps only Studio's cookies, then signs the Pocket ID session
// out. Tokens and cookies go only into private files and are never printed. Each sign-in gets its own
// file, which `mise run browser-sign-out <file>` signs out and deletes once the agent is done. The
// session lasts until then; a tab that is closed or whose browser restarts has lost its cookies, so
// load the file again.
//
// Orca needs a browser on this host: its desktop app, or a server started with
// ORCA_BROWSER_EXECUTABLE set to a Chromium.
//
//   mise run browser-sign-in [email]
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

type Cookie = {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite: string;
};

// Reports only the command and status: output may hold a token.
function run(command: string, args: string[]): string {
  const result = spawnSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (result.status !== 0)
    throw new Error(`${command} ${args.slice(0, 4).join(" ")} failed (${result.status}).`);
  return result.stdout;
}

/** Runs one of Orca's browser commands and gives its result; a failure names only Orca's own code for it. */
function orca<T>(...args: string[]): T {
  const { status, stdout } = spawnSync("orca", ["browser", ...args, "--json"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  let answer: { ok?: boolean; result?: T; error?: { code?: string } } = {};
  try {
    answer = JSON.parse(stdout) as typeof answer;
  } catch {
    // Reported below by its status.
  }
  if (status !== 0 || !answer.ok)
    throw new Error(
      `orca browser ${args.slice(0, 2).join(" ")} failed (${answer.error?.code ?? status}).`,
    );
  return answer.result as T;
}

function cookie(header: string, domain: string): Cookie {
  const [pair = "", ...attributes] = header.split(";").map((part) => part.trim());
  const split = pair.indexOf("=");
  const options = new Map(
    attributes.map((attribute) => {
      const [key = "", value = ""] = attribute.split("=");
      return [key.toLowerCase(), value];
    }),
  );
  const maxAge = Number(options.get("max-age"));
  const expires = options.has("max-age")
    ? Math.floor(Date.now() / 1000) + maxAge
    : options.has("expires")
      ? Math.floor(Date.parse(options.get("expires")!) / 1000)
      : -1;
  return {
    name: pair.slice(0, split),
    value: pair.slice(split + 1),
    domain,
    path: options.get("path") || "/",
    expires,
    httpOnly: options.has("httponly"),
    secure: options.has("secure"),
    sameSite: options.get("samesite") || "Lax",
  };
}

const email =
  process.argv[2] || execFileSync("git", ["config", "user.email"], { encoding: "utf8" }).trim();
const config = run("kubectl", [
  "get",
  "configmap",
  "-n",
  "studio",
  "studio",
  "-o",
  "jsonpath={.data.studio\\.yaml}",
]);
const studio = new URL(/public-url:\s*(\S+)/.exec(config)?.[1] ?? "").origin;
const login = await fetch(`${studio}/api/auth/login`, { redirect: "manual" });
const issuer = new URL(login.headers.get("location") ?? "").origin;

const directory = path.join(
  process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local/state"),
  "studio-sign-in",
);
fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
const scratch = fs.mkdtempSync(path.join(directory, "scratch-"));
const file = path.join(directory, `${randomUUID().slice(0, 8)}.json`);
let profile = "";
let page = "";
let identity: Cookie[] = [];
try {
  // First, so that a host without a browser is told so before a token is made.
  const label = path.basename(scratch);
  const isolated = ["--label", label, "--scope", "isolated"];
  profile = orca<{ profile: { id: string } }>("tab", "profile", "create", ...isolated).profile.id;
  const blank = ["--headless", "--profile", profile, "--url", "about:blank"];
  page = orca<{ browserPageId: string }>("tab", "create", ...blank).browserPageId;
  const act = (command: string) => orca("exec", "--page", page, "--command", command);
  const wait = (...until: string[]) => orca("wait", "--page", page, ...until);

  const minted = run("kubectl", [
    "exec",
    "-n",
    "pocket-id",
    "deploy/pocket-id",
    "-c",
    "pocket-id",
    "--",
    "/app/pocket-id",
    "one-time-access-token",
    email,
  ]);
  const token = /\/lc\/(\S+)/.exec(minted)?.[1];
  if (!token) throw new Error("Pocket ID gave no one-time access token.");
  const exchange = await fetch(`${issuer}/api/one-time-access-token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });
  if (!exchange.ok)
    throw new Error(`Pocket ID refused the one-time access token (${exchange.status}).`);
  identity = exchange.headers
    .getSetCookie()
    .map((header) => cookie(header, new URL(issuer).hostname));

  const seed = path.join(scratch, "seed.json");
  fs.writeFileSync(seed, JSON.stringify({ cookies: identity, origins: [] }), { mode: 0o600 });
  act(`state load '${seed}'`);
  orca("goto", "--page", page, "--url", `${studio}/api/auth/login`);
  wait("--load", "load");
  // Pocket ID asks the user to confirm the sign-in to Studio's client.
  const { tab } = orca<{ tab: { url: string } }>("tab", "show", "--page", page);
  if (new URL(tab.url).origin === issuer) {
    act('find role button click --name "Continue to Studio" --exact');
    wait("--url", `${studio}/**`);
    wait("--load", "load");
  }
  const saved = path.join(scratch, "saved.json");
  act(`state save '${saved}'`);
  const { cookies } = JSON.parse(fs.readFileSync(saved, "utf8")) as { cookies: Cookie[] };
  const host = new URL(studio).hostname;
  const signedIn = cookies.filter(
    (item) => item.domain.replace(/^\./, "") === host && !item.name.includes("oidc"),
  );
  if (signedIn.length === 0)
    throw new Error(`${host} didn't sign in; check that ${email} may use its Pocket ID client.`);
  fs.writeFileSync(
    file,
    JSON.stringify({ cookies: signedIn, origins: [{ origin: studio, localStorage: [] }] }),
    { mode: 0o600 },
  );
  fs.chmodSync(file, 0o600);
  const until = Math.min(...signedIn.map((item) => (item.expires > 0 ? item.expires : Infinity)));
  console.log(
    `Signed in to ${host}${Number.isFinite(until) ? ` until ${new Date(until * 1000).toLocaleString("en-AU")}` : ""}.`,
  );
  console.log("orca browser tab profile create --label <name> --scope isolated --json");
  console.log("orca browser tab create --headless --profile <profile id> --json");
  console.log(`orca browser exec --page <page id> --command "state load '${file}'"`);
  console.log(`orca browser goto --page <page id> --url ${studio}`);
  console.log("Load it again if the browser restarts and Studio asks to sign in.");
  console.log(`mise run browser-sign-out ${file}`);
} finally {
  // Neither may keep the Pocket ID session from being signed out below.
  for (const args of [
    page && ["tab", "close", "--page", page],
    profile && ["tab", "profile", "delete", "--profile", profile],
  ])
    if (args) spawnSync("orca", ["browser", ...args], { stdio: "ignore" });
  fs.rmSync(scratch, { recursive: true, force: true });
  if (identity.length > 0) {
    const session = identity.map((item) => `${item.name}=${item.value}`).join("; ");
    await fetch(`${issuer}/api/webauthn/logout`, {
      method: "POST",
      headers: { cookie: session },
    }).catch(() => undefined);
  }
}
