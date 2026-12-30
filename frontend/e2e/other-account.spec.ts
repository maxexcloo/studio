// Two people on one browser, whose tabs share a session, on a Studio of its own as the shared one is
// single-user.
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { APIRequestContext, APIResponse, Page } from "@playwright/test";

import { expect, solidPng, test } from "./fixtures";
import { freePort, started } from "./global-setup";

let dir: string, studio: ChildProcess;
test.use({
  // oxlint-disable-next-line no-empty-pattern
  baseURL: async ({}, use) => {
    dir = await mkdtemp(join(tmpdir(), "studio-two-"));
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    await writeFile(
      join(dir, "studio.yaml"),
      `
server: { host: "127.0.0.1", port: ${port}, public-url: "${origin}" }
data-dir: ${join(dir, "data")}
auth: { mode: local }
radiance: { url: "${process.env.RADIANCE_URL}", api-key-env: RADIANCE_API_KEY }
plugins: { chat: { enabled: true }, dream: { enabled: true } }
`,
    );
    studio = spawn(process.env.STUDIO_BINARY!, ["--config", join(dir, "studio.yaml")], {
      env: { PATH: process.env.STUDIO_PATH, RADIANCE_API_KEY: "fixture-key" },
      stdio: ["ignore", "inherit", "inherit"],
    });
    await started(origin, studio);
    await use(origin);
    studio.kill("SIGTERM");
    await (studio.exitCode ?? once(studio, "exit"));
    await rm(dir, { force: true, recursive: true });
  },
});

const noop = () => {};
const ADA = { username: "ada", password: "correct horse" };
const BEN = { username: "ben", password: "battery staple" };
const ok = async (answer: Promise<APIResponse>) => expect((await answer).ok()).toBe(true);
/** Makes both accounts and signs in as Ada, on the cookie the browser's tabs share. */
async function signInAda(api: APIRequestContext) {
  await ok(api.post("/api/sign-in/set-up", { data: ADA }));
  await ok(api.post("/api/admin/setup"));
  const { username: name, password } = BEN;
  await ok(
    api.post("/api/admin/accounts", { data: { name, password, role: "user", subject: name } }),
  );
}
const draft = async (api: APIRequestContext) =>
  ((await (await api.get("/api/preferences")).json()) as { chatDraft?: string }).chatDraft ?? "";
const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
/** Signs Ben in on another tab, and waits for the page to be his: its event stream opened as him. */
async function becomesBens(page: Page, leave = async () => {}) {
  const his = page.waitForResponse((r) => r.url().includes("studio-account=2") && r.ok());
  await ok(page.context().request.post("/api/sign-in", { data: BEN }));
  await leave();
  await his;
}
/** Signs Ada in again, on a tab of her own. */
async function adaReturns(page: Page) {
  await ok(page.context().request.post("/api/sign-in", { data: ADA }));
  return page.context().newPage();
}
const saved = (page: Page) =>
  page.waitForResponse(
    (r) => r.url().endsWith("/api/preferences") && r.request().method() === "PATCH" && r.ok(),
  );

test("New Chat text whose save comes after another signs in reloads the page once, and waits for who typed it @shared", async ({
  page,
}) => {
  const api = page.context().request;
  await signInAda(api);
  await page.goto("/chat/new");
  const settled = saved(page);
  await message(page).fill("Ada's first words");
  await settled;
  let loads = 0;
  page.on("domcontentloaded", () => loads++);
  await message(page).fill("Ada's private words");
  await becomesBens(page);
  await expect(message(page)).toHaveValue("");
  expect(loads).toBe(1);
  expect(await draft(api)).toBe("");

  const again = await adaReturns(page);
  await again.goto("/chat/new");
  await expect(message(again)).toHaveValue("Ada's private words");
  await expect.poll(() => draft(api)).toBe("Ada's private words");
});

test("Text saved as the page is left waits for who typed it, in New Chat and in a chat @shared", async ({
  page,
}) => {
  const api = page.context().request;
  await signInAda(api);
  const { id } = await (
    await api.post("/api/plugins/chat/conversations", { data: { title: "Ada's Chat" } })
  ).json();
  for (const [path, words] of [
    ["/chat/new", "Ada's private words"],
    [`/chat/${id}`, "Ada's reply"],
  ] as const) {
    const tab = await page.context().newPage();
    await tab.goto(path);
    await message(tab).fill(words);
    // The page may be reloading itself by then.
    await becomesBens(tab, () => tab.reload().then(noop, noop));
    expect(await draft(api)).toBe("");
    const again = await adaReturns(tab);
    await tab.close();
    await again.goto(path);
    await expect(message(again)).toHaveValue(words);
    await again.close();
  }
  await expect.poll(() => draft(api)).toBe("Ada's private words");
  const chat = await (await api.get(`/api/plugins/chat/conversations/${id}`)).json();
  expect(chat.conversation.unsent).toBe("Ada's reply");
});

test("Every request names the page's account @shared", async ({ page }) => {
  await signInAda(page.context().request);
  await page.goto("/images");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("studio:account"))).toBe("1");
  const seen = new Set<string>(),
    unnamed: string[] = [];
  page.on("request", (r) => {
    const { pathname, searchParams } = new URL(r.url());
    const kind = r.resourceType();
    if (!pathname.startsWith("/api/") || !["eventsource", "fetch", "xhr"].includes(kind)) return;
    seen.add(kind);
    if ((r.headers()["studio-account"] ?? searchParams.get("studio-account")) !== "1")
      unnamed.push(`${r.method()} ${pathname}`);
  });
  for (const path of [
    "/images",
    "/iterate",
    "/dream",
    "/settings",
    "/administration",
    "/chat/new",
  ]) {
    await page.goto(path);
    await expect(
      page.getByRole("navigation", { name: "Pages", includeHidden: true }),
    ).toBeAttached();
  }
  const settled = saved(page);
  await message(page).fill("Hello");
  await settled;
  await page.goto("/images");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  const choosing = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "Upload Files…", exact: true }).click();
  const uploaded = page.waitForResponse((r) => r.url().endsWith("/api/media/import"));
  await (
    await choosing
  ).setFiles({ buffer: solidPng(64, 64, [90, 60, 120]), mimeType: "image/png", name: "a.png" });
  expect((await uploaded).ok()).toBe(true);
  expect(unnamed).toEqual([]);
  expect([...seen].sort()).toEqual(["eventsource", "fetch", "xhr"]);
});
