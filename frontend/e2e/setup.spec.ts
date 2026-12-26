// The setup steps on a Studio of its own, as the shared one is already in use.
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Page } from "@playwright/test";

import { expect, isPhone, test } from "./fixtures";
import { freePort, started } from "./global-setup";
import { shown } from "./helpers";

let dir: string, studio: ChildProcess, origin: string;

async function startStudio(readOnly = false, extraEnv: Record<string, string> = {}) {
  dir = await mkdtemp(join(tmpdir(), "studio-setup-"));
  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  const configPath = join(dir, "studio.yaml");
  // Nothing says where Radiance is, Compare is set in studio.yaml and Civitai has no key.
  await writeFile(
    configPath,
    `
server: { host: "127.0.0.1", port: ${port}, public-url: "${origin}" }
data-dir: ${join(dir, "data")}
auth: { mode: local }
plugins: { civitai: { enabled: true }, compare: { enabled: true } }
`,
  );
  if (readOnly) await chmod(configPath, 0o444);
  studio = spawn(process.env.STUDIO_BINARY!, ["--config", configPath], {
    env: { PATH: process.env.STUDIO_PATH, ...extraEnv },
    stdio: ["ignore", "inherit", "inherit"],
  });
  await started(origin, studio);
}

test.afterEach(async () => {
  if (studio) {
    studio.kill("SIGTERM");
    await (studio.exitCode ?? once(studio, "exit"));
  }
  if (dir) {
    await chmod(join(dir, "studio.yaml"), 0o600).catch(() => {});
    await rm(dir, { force: true, recursive: true });
  }
});

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const step = (page: Page, name: string) =>
  expect(page.getByRole("heading", { name, exact: true })).toBeVisible({ timeout: 20_000 });

test("A new Studio's administrator is taken from an account to a first picture, once", async ({
  page,
}) => {
  test.slow();
  await startStudio(false);
  await page.goto(origin);
  await page.getByLabel("Username", { exact: true }).fill("ada");
  await page.getByLabel("Password", { exact: true }).fill("correct horse");
  await page.getByLabel("Confirm Password", { exact: true }).fill("correct horse");
  await button(page, "Create Account").click();

  await step(page, "Your Account");
  await expect(page.getByText("ada", { exact: true })).toBeVisible();
  // Display name is editable inline in the Account step.
  await button(page, "Edit").first().click();
  await page.getByLabel("Display Name", { exact: true }).fill("Ada Lovelace");
  await button(page, "Save").click();
  await expect(page.getByText("Ada Lovelace", { exact: true })).toBeVisible();
  await button(page, "Continue").click();

  // An address nothing answers at fails Test Connection and Connect; the right one answers with its model count.
  await step(page, "Connect Radiance");
  await expect(page).toHaveURL(/\/setup\/radiance$/);
  const address = page.getByLabel("Radiance Address", { exact: true });
  await address.fill("http://127.0.0.1:1");
  await button(page, "Test Connection").click();
  await expect(page.getByText("Nothing answers at http://127.0.0.1:1.")).toBeVisible();
  await address.fill(process.env.RADIANCE_URL!);
  await button(page, "Test Connection").click();
  await expect(page.getByRole("status").filter({ hasText: "Connected ·" })).toBeVisible();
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

  // Plugins show nicer copyable env-var callouts, and writable studio.yaml unlocks file settings.
  await step(page, "Choose Plugins");
  await expect(page.getByText("STUDIO_MCP_SIGNING_KEY", { exact: true })).toBeVisible();
  await expect(page.getByText("STUDIO_CIVITAI_API_KEY", { exact: true })).toBeVisible();
  await expect(page.getByRole("switch", { name: "Civitai", exact: true })).toBeChecked();
  await expect(page.getByRole("switch", { name: "Compare", exact: true })).toBeEnabled();
  await page.getByRole("switch", { name: "Push", exact: true }).press("Space");
  await button(page, "Restart & Continue").click();

  await step(page, "Make a First Picture");
  const me = await page.request.get(`${origin}/api/me`).then((r) => r.json());
  expect(me.name).toBe("Ada Lovelace");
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

test("A read-only studio.yaml and environment variables keep their settings locked @shared", async ({
  page,
}) => {
  await startStudio(true, { STUDIO_PLUGINS_PUSH_ENABLED: "false" });
  await page.goto(origin);
  await page.request.post(`${origin}/api/sign-in/set-up`, {
    data: { username: "ada", password: "correct horse" },
    headers: { Origin: origin },
  });
  await page.goto(`${origin}/setup/plugins`);
  await step(page, "Choose Plugins");
  await expect(page.getByRole("switch", { name: "Civitai", exact: true })).toBeDisabled();
  await expect(page.getByRole("switch", { name: "Compare", exact: true })).toBeDisabled();
  await expect(page.getByRole("switch", { name: "Push", exact: true })).toBeDisabled();
  await expect(page.getByRole("switch", { name: "Push", exact: true })).not.toBeChecked();
  // Playwright waits for a disabled switch's label to be enabled; a finger doesn't.
  await page.getByText("Compare", { exact: true }).click({ force: true });
  await expect(
    page.getByRole("status").filter({ hasText: "Set in read-only studio.yaml" }).first(),
  ).toBeVisible();
  await page.getByText("Push", { exact: true }).click({ force: true });
  await expect(
    page.getByRole("status").filter({ hasText: "Set by STUDIO_PLUGINS_PUSH_ENABLED" }).first(),
  ).toBeVisible();
});

test("Every setup step can be skipped @shared", async ({ page }) => {
  await startStudio(false);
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
