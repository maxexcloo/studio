// Two people on one browser, whose tabs share a session, on a Studio of its own as the shared one is
// single-user.
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { APIRequestContext, APIResponse, Page } from "@playwright/test";

import { expect, holdFirst, solidPng, test } from "./fixtures";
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
/** Opens a page of Ada's that has settled, its timers then held so nothing it saves is sent yet. */
async function hold(page: Page, path: string) {
  await page.clock.install();
  // A browser's first page learns whose it is as it loads; later ones know from the start.
  await page.goto("/images");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("studio:account"))).toBe("1");
  const live = page.waitForResponse((r) => r.url().includes("studio-account=1") && r.ok());
  await page.goto(path);
  await live;
  await page.clock.runFor(5000);
  await page.clock.pauseAt(new Date(Date.now() + 60_000));
}
/** Signs Ben in on another tab, then has the held page `act`, and waits for it to become his. */
async function becomesBens(page: Page, act: () => Promise<unknown>) {
  await ok(page.context().request.post("/api/sign-in", { data: BEN }));
  const his = page.waitForResponse((r) => r.url().includes("studio-account=2") && r.ok());
  await act();
  // What reached his account did so by now, whether or not the page has become his.
  expect(await draft(page.context().request)).toBe("");
  await page.clock.resume();
  await his;
  expect(await draft(page.context().request)).toBe("");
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

/** The page asks for something, which has been answered or cut off by a reload once this settles. */
const asks = async (page: Page, method: string, path: RegExp, act: () => Promise<unknown>) => {
  const asked = page.waitForRequest((r) => r.method() === method && path.test(r.url()));
  await act();
  await (await asked).response().catch(noop);
};

/** Where a chat's message goes, a new chat's first included. */
const SENDS = /\/conversations(\/[^/]+\/messages)?$/;
const send = (page: Page) => page.getByRole("button", { name: "Send", exact: true }).click();

test("New Chat text saved after another signs in reloads the page once, and waits for who typed it @shared", async ({
  page,
}) => {
  const api = page.context().request;
  await signInAda(api);
  await hold(page, "/chat/new");
  let loads = 0;
  page.on("domcontentloaded", () => loads++);
  await message(page).fill("Ada's private words");
  await becomesBens(page, () =>
    asks(page, "PATCH", /\/api\/preferences$/, () => page.clock.runFor(1000)),
  );
  await expect(message(page)).toHaveValue("");
  expect(loads).toBe(1);

  const again = await adaReturns(page);
  await again.goto("/chat/new");
  await expect(message(again)).toHaveValue("Ada's private words");
  await expect.poll(() => draft(api)).toBe("Ada's private words");
});

for (const how of ["saved as the page is left", "sent", "still being sent"])
  test(`A message ${how} as another signs in waits for who wrote it, in New Chat and in a chat @shared`, async ({
    page,
  }) => {
    const api = page.context().request;
    await signInAda(api);
    const { id } = await (
      await api.post("/api/plugins/chat/conversations", { data: { title: "Ada's Chat" } })
    ).json();
    const chat = async () =>
      (await (await api.get(`/api/plugins/chat/conversations/${id}`)).json()) as {
        conversation: { unsent?: string };
        messages: unknown[] | null;
      };
    for (const [path, words] of [
      ["/chat/new", "Ada's private words"],
      [`/chat/${id}`, "Ada's reply"],
    ] as const) {
      const tab = await page.context().newPage();
      await hold(tab, path);
      if (how === "sent") {
        // Already on her account, which sending must not leave empty.
        await message(tab).fill(words);
        await asks(tab, path === "/chat/new" ? "PATCH" : "PUT", /preferences$|draft$/, () =>
          tab.clock.runFor(1000),
        );
        await becomesBens(tab, () => asks(tab, "POST", SENDS, () => send(tab)));
      } else if (how === "still being sent") {
        await message(tab).fill(words);
        const sending = await holdFirst(tab, (url) => SENDS.test(url.href));
        await send(tab);
        await sending.asked;
        // Another request is refused, whose reload then cuts the message off.
        await becomesBens(tab, () =>
          asks(tab, "GET", /\/api\/models$/, async () => {
            await tab.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
            await tab.clock.runFor(1000);
          }),
        );
      } else {
        await message(tab).fill(words);
        // The page may be reloading itself by then.
        await becomesBens(tab, () => tab.reload().catch(noop));
      }
      const again = await adaReturns(tab);
      await tab.close();
      await again.goto(path);
      await expect(message(again)).toHaveValue(words);
      await again.close();
    }
    await expect.poll(() => draft(api)).toBe("Ada's private words");
    await expect.poll(async () => (await chat()).conversation.unsent).toBe("Ada's reply");
    expect((await chat()).messages ?? []).toEqual([]);
  });

test("A change sent in Iterate after another signs in waits for who wrote it @shared", async ({
  page,
}) => {
  const api = page.context().request;
  await signInAda(api);
  // As typed, so Generate sends at once.
  await ok(api.patch("/api/preferences", { data: { enhance: "off" } }));
  const prompt = (on: Page) => on.getByRole("textbox", { name: "Prompt", exact: true });
  const generate = () => page.getByRole("button", { name: /^Generate/ }).click();
  const step = page.getByRole("region", { name: "A lighthouse", exact: true });
  await page.goto("/iterate");
  await prompt(page).fill("A lighthouse");
  await generate();
  await expect(step.locator("[data-id]")).toHaveCount(1, { timeout: 15_000 });
  await hold(page, "/iterate");
  await expect(step.locator("[data-id]")).toHaveCount(1);
  // A change to the last step, which clears the prompt for the next.
  await prompt(page).fill("Ada's fog");
  await becomesBens(page, () => asks(page, "POST", /\/api\/assistant\/trail-step$/, generate));
  await expect(prompt(page)).toHaveValue("");
  const again = await adaReturns(page);
  await again.goto("/iterate");
  await expect(prompt(again)).toHaveValue("Ada's fog");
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
