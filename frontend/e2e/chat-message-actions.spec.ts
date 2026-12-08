import type { APIRequestContext } from "@playwright/test";

import { expect, isPhone, test, unique } from "./fixtures";

const thread = (request: APIRequestContext, id: string) =>
  request
    .get(`/api/plugins/chat/conversations/${id}`)
    .then(
      (response) =>
        response.json() as Promise<{ messages: { id: number; role: string; content?: string }[] }>,
    );

test("A chat's messages copy, regenerate and edit, and a running reply stops", async ({
  page,
  request,
}) => {
  const created = await request.post("/api/plugins/chat/conversations", {
    data: { title: unique("Edits"), model: "fixture-chat" },
  });
  const { id } = (await created.json()) as { id: string };
  await page.goto(`/chat/${id}`);
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  const send = page.getByRole("button", { name: "Send", exact: true });
  await message.fill("fixture:reply First answer.");
  await send.click();
  const reply = page.getByRole("group", { name: "Actions for Reply", exact: true });
  await expect(reply.getByRole("button", { name: "Regenerate", exact: true })).toBeVisible();

  await reply.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(reply.getByRole("button", { name: "Copied", exact: true })).toBeVisible();

  const before = (await thread(request, id)).messages.at(-1)!.id;
  await reply.getByRole("button", { name: "Regenerate", exact: true }).click();
  await expect
    .poll(async () => (await thread(request, id)).messages.at(-1)!.id)
    .toBeGreaterThan(before);
  await expect(page.getByText("First answer.", { exact: true })).toHaveCount(1);

  const mine = page.getByRole("group", { name: "Actions for Your Message", exact: true });
  await mine.getByRole("button", { name: "Edit", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Edit Message", exact: true })
    .fill("fixture:reply Second answer.");
  await page.getByRole("button", { name: "Send", exact: true }).first().click();
  await expect(page.getByText("Second answer.", { exact: true })).toBeVisible();
  await expect(page.getByText("First answer.", { exact: true })).toHaveCount(0);

  await message.fill("fixture:hold Partial");
  await send.click();
  await expect(page.getByText("Partial", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(send).toBeVisible();
  await expect(reply.last().getByRole("button", { name: "Regenerate", exact: true })).toBeVisible();
  await expect(page.getByText("Partial", { exact: true })).toBeVisible();
});

test("On a phone, the newest reply's actions stay in reach after typing", async ({
  page,
  request,
}) => {
  test.skip(!isPhone(page), "Phones type with the keyboard over the thread.");
  const created = await request.post("/api/plugins/chat/conversations", {
    data: { title: unique("Long Reply"), model: "fixture-chat" },
  });
  const { id } = (await created.json()) as { id: string };
  await page.goto(`/chat/${id}`);
  const lines = Array.from({ length: 30 }, (_, line) => `Line ${line + 1} of a long answer.`);
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill(`fixture:reply ${lines.join("\n")}`);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const reply = page.getByRole("group", { name: "Actions for Reply", exact: true });
  await expect(reply.getByRole("button", { name: "Regenerate", exact: true })).toBeVisible();
  // Leaving the message box keeps the thread at its newest reply, so the tap lands on Copy.
  const end = await page.evaluate(() => window.scrollY);
  expect(end).toBeGreaterThan(0);
  await reply.getByRole("button", { name: "Copy", exact: true }).tap();
  await expect(reply.getByRole("button", { name: "Copied", exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.scrollY)).toBe(end);
});
