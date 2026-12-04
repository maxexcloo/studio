import { expect, test } from "@playwright/test";

import { fixtures, section, signIn } from "./fixtures";

test("Settings warms Maintenance and Users counts before opening their sections @shared", async ({
  page,
}) => {
  const data = await fixtures(page);
  await signIn(page, { id: "admin", role: "administrator" });
  data.galleryOwners.member = {
    items: 9,
    images: 7,
    videos: 0,
    cloudJobs: 0,
    gpuMs: 0,
    bytes: 8192,
  };
  const scopes = { all: 12, missing: 2, outdated: 5 };
  let release = () => {};
  const paused = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/gallery/captions**", async (route) => {
    const account = new URL(route.request().url()).searchParams.has("owner");
    if (account) await paused;
    return route.fulfill({
      json: {
        state: "ready",
        active: false,
        scope: "outdated",
        scopes: account ? { ...scopes, outdated: 6 } : scopes,
        ownerScopes: { member: scopes },
      },
    });
  });

  const captionsReady = page.waitForResponse("**/api/gallery/captions");
  const usersReady = page.waitForResponse("**/api/gallery/owners");
  try {
    await page.goto("/settings#account");
    await Promise.all([captionsReady, usersReady]);
    await section(page, "Settings", "Studio");
    const maintenance = page.getByRole("region", { name: "Maintenance" });
    await expect(maintenance.getByText("Ready · 5 to caption", { exact: true })).toBeVisible();
    await maintenance.getByRole("combobox", { name: "Gallery Captions Users" }).click();
    await page.getByRole("option", { name: "member@example.test (5)" }).click();
    await expect(maintenance.getByText("5 to caption", { exact: true })).toBeVisible();
    await expect(
      maintenance.getByRole("button", { name: "Catch Up Gallery Captions" }),
    ).toBeDisabled();
    release();
    await expect(maintenance.getByText("Ready · 6 to caption", { exact: true })).toBeVisible();

    await section(page, "Settings", "Users");
    const member = page.getByRole("row", { name: /member@example\.test/ });
    await expect(member.getByText("7 Images", { exact: true })).toBeVisible();
    await expect(member.getByText("8.2 KB", { exact: true })).toBeVisible();
  } finally {
    release();
  }
});
