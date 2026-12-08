import { expect, test, unique } from "./fixtures";

test("A reply streams in as it arrives, and its tool calls show as cards, however many run at once", async ({
  page,
  request,
}) => {
  const created = await request.post("/api/plugins/chat/conversations", {
    data: { title: unique("Streaming"), model: "fixture-chat" },
  });
  const { id } = (await created.json()) as { id: string };
  await page.goto(`/chat/${id}`);
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  const send = page.getByRole("button", { name: "Send", exact: true });
  const log = page.getByRole("log", { name: "Messages", exact: true });

  // The fake holds this reply open, so the text shows while it still runs.
  await message.fill("fixture:hold Arriving now");
  await send.click();
  await expect(log.getByText("Arriving now", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(send).toBeVisible();

  const prompt = unique("A lighthouse at dusk");
  await message.fill(
    `fixture:tool generate ${JSON.stringify({ prompt, models: ["fixture-image"] })}`,
  );
  await send.click();
  await expect(log.getByText("Generate", { exact: true })).toBeVisible();
  await expect(log.getByRole("button", { name: /^Open / })).toHaveCount(1);

  // Ten calls at once stream under indices past any small limit.
  await message.fill(`fixture:tools 10 search {"query":"fixture"}`);
  await send.click();
  await expect(log.getByText("Search Gallery", { exact: true })).toHaveCount(10);
  await expect(log.getByText("A deterministic Studio fixture reply.").last()).toBeVisible();
});
