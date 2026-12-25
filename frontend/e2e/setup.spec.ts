// The setup steps on a Studio of its own, as the shared one is already in use.
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Page } from "@playwright/test";

import { expect, isPhone, test } from "./fixtures";
import { freePort, started } from "./global-setup";
import { shown } from "./helpers";

let dir: string, studio: ChildProcess, origin: string;

test.beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "studio-setup-"));
  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  // Nothing says where Radiance is, one setting is locked and a plugin turned on has no key.
  await writeFile(
    join(dir, "studio.yaml"),
    `
server: { host: "127.0.0.1", port: ${port}, public-url: "${origin}" }
data-dir: ${join(dir, "data")}
auth: { mode: local }
plugins: { civitai: { enabled: true }, compare: { enabled: true } }
`,
  );
  studio = spawn(process.env.STUDIO_BINARY!, ["--config", join(dir, "studio.yaml")], {
    env: { PATH: process.env.STUDIO_PATH },
    stdio: ["ignore", "inherit", "inherit"],
  });
  await started(origin, studio);
});

test.afterEach(async () => {
  studio.kill("SIGTERM");
  await (studio.exitCode ?? once(studio, "exit"));
  await rm(dir, { force: true, recursive: true });
});

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const step = (page: Page, name: string) =>
  expect(page.getByRole("heading", { name, exact: true })).toBeVisible({ timeout: 20_000 });

test("A new Studio's administrator is taken from an account to a first picture, once", async ({
  page,
}) => {
  test.slow();
  await page.goto(origin);
  await page.getByLabel("Username", { exact: true }).fill("ada");
  await page.getByLabel("Password", { exact: true }).fill("correct horse");
  await page.getByLabel("Confirm Password", { exact: true }).fill("correct horse");
  await button(page, "Create Account").click();

  await step(page, "Your Account");
  await expect(page.getByText("ada", { exact: true })).toBeVisible();
  await button(page, "Continue").click();

  // An address nothing answers at says so and stays; the right one is saved and applied.
  await step(page, "Connect Radiance");
  await expect(page).toHaveURL(/\/setup\/radiance$/);
  const address = page.getByLabel("Radiance Address", { exact: true });
  await address.fill("http://127.0.0.1:1");
  await button(page, "Connect").click();
  await expect(page.getByText("Nothing answers at http://127.0.0.1:1.")).toBeVisible();
  await address.fill(process.env.RADIANCE_URL!);
  await button(page, "Connect").click();

  // Radiance's models show, with one picked for what Studio does itself.
  await step(page, "Choose Models");
  await expect(button(page, "Fixture Embed")).toBeVisible();
  await page.goBack();
  await step(page, "Connect Radiance");
  await expect(page.getByRole("status").filter({ hasText: "Connected ·" })).toBeVisible();
  await button(page, "Continue").click();
  await step(page, "Choose Models");
  await button(page, "Continue").click();

  // A plugin says what it still needs, and a file's setting is locked.
  await step(page, "Choose Plugins");
  await expect(
    page.getByText("Needs the environment variable STUDIO_MCP_SIGNING_KEY."),
  ).toBeVisible();
  await expect(page.getByText("Off until STUDIO_CIVITAI_API_KEY is set.")).toBeVisible();
  await expect(page.getByRole("switch", { name: "Civitai", exact: true })).not.toBeChecked();
  await expect(page.getByRole("switch", { name: "Civitai", exact: true })).toBeDisabled();
  await expect(page.getByRole("switch", { name: "Compare", exact: true })).toBeDisabled();
  // Playwright waits for a disabled switch's label to be enabled; a finger doesn't.
  await page.getByText("Compare", { exact: true }).click({ force: true });
  await expect(
    page.getByRole("status").filter({ hasText: "Set in studio.yaml" }).first(),
  ).toBeVisible();
  await page.getByRole("switch", { name: "Push", exact: true }).press("Space");
  await button(page, "Restart & Continue").click();

  await step(page, "Make a First Picture");
  const me = await page.request.get(`${origin}/api/me`).then((r) => r.json());
  expect(me.enabledPlugins).not.toContain("push");
  expect(me.enabledPlugins).not.toContain("civitai");
  if (isPhone(page)) {
    // The foot stays above an open keyboard.
    await page.evaluate(() =>
      document.documentElement.style.setProperty("--visual-viewport-height", "420px"),
    );
    const foot = (await button(page, "Generate").boundingBox())!;
    expect(foot.y + foot.height).toBeLessThanOrEqual(420);
  }
  await page.getByLabel("Prompt", { exact: true }).last().fill("A gum tree at dawn");
  await button(page, "Generate").click();
  await expect(page).toHaveURL(/\/images$/);
  await expect(page.locator(`a[data-id]${shown}`).first()).toBeVisible({ timeout: 20_000 });

  // Done, they stay away until asked for, and closing them returns to where they were opened.
  await page.reload();
  await expect(page.locator(`a[data-id]${shown}`).first()).toBeVisible();
  await expect(page).toHaveURL(/\/images$/);
  await page.goto(`${origin}/administration/upkeep`);
  await page.getByRole("link", { name: "Open", exact: true }).click();
  await step(page, "Your Account");
  await button(page, "Continue").click();
  await step(page, "Connect Radiance");
  await button(page, "Close").last().click();
  await expect(page).toHaveURL(/\/administration\/upkeep$/);
});

test("Every setup step can be skipped @shared", async ({ page }) => {
  await page.goto(origin);
  await page.request.post(`${origin}/api/sign-in/set-up`, {
    data: { username: "ada", password: "correct horse" },
    headers: { Origin: origin },
  });
  await page.goto(origin);
  await step(page, "Your Account");
  await button(page, "Continue").click();
  await step(page, "Connect Radiance");
  await button(page, "Skip").click();
  await step(page, "Choose Models");
  await button(page, "Continue").click();
  await step(page, "Choose Plugins");
  await button(page, "Continue").click();
  await step(page, "Make a First Picture");
  await button(page, "Done").click();
  await expect(page).toHaveURL(/\/images$/);
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Set Up Studio", exact: true })).toBeHidden();
});
