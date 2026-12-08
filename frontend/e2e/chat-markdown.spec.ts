import type { Page } from "@playwright/test";

import { expect, test, unique } from "./fixtures";

/** Opens a new chat, sends `reply` for the fake model to give back, and waits for it to save. */
async function reply(page: Page, text: string) {
  const created = await page.request.post("/api/plugins/chat/conversations", {
    data: { title: unique("Markdown"), model: "fixture-chat" },
  });
  const { id } = (await created.json()) as { id: string };
  await page.goto(`/chat/${id}`);
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(`fixture:reply ${text}`);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  // The saved reply replaces the one streamed in, so wait for it before acting on it.
  await expect(
    page
      .getByRole("group", { name: "Actions for Reply", exact: true })
      .getByRole("button", { name: "Regenerate", exact: true }),
  ).toBeVisible();
  return page.getByRole("log", { name: "Messages", exact: true });
}

test("A reply's Markdown shows formatted", async ({ page }) => {
  const log = await reply(
    page,
    "## Plan\n\n- **First** step\n- Second step\n\n| Model | Steps |\n| - | - |\n| Krea | 8 |\n\n```sh\nmise run build\n```",
  );
  await expect(log.getByRole("heading", { name: "Plan", exact: true })).toBeVisible();
  await expect(log.getByRole("listitem")).toHaveCount(2);
  await expect(log.getByText("First", { exact: true })).toHaveCSS("font-weight", "700");
  await expect(log.getByRole("cell", { name: "Krea", exact: true })).toBeVisible();
  await expect(log.getByText("mise run build", { exact: true })).toBeVisible();
});

test("A reply's code block copies with its Copy @shared", async ({ page }) => {
  const log = await reply(page, "```sh\nmise run build\n```");
  await log.getByRole("button", { name: "Copy Code", exact: true }).click();
  await expect(log.getByRole("button", { name: "Copied", exact: true })).toBeVisible();
});
