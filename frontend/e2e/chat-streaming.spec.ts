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

test("A reply that ends early keeps its text, says why and offers Retry", async ({
  page,
  request,
}) => {
  const created = await request.post("/api/plugins/chat/conversations", {
    data: { title: unique("Cut Short"), model: "fixture-chat" },
  });
  const { id } = (await created.json()) as { id: string };
  await page.goto(`/chat/${id}`);
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill("fixture:cut Half a thought");
  await page.getByRole("button", { name: "Send", exact: true }).click();

  const log = page.getByRole("log", { name: "Messages", exact: true });
  await expect(log.getByText("Half a thought", { exact: true })).toBeVisible();
  await expect(log.getByText("Radiance stopped this reply", { exact: true })).toBeVisible();
  const thread = async () =>
    (
      (await (await request.get(`/api/plugins/chat/conversations/${id}`)).json()) as {
        messages: { id: number }[];
      }
    ).messages.at(-1)!.id;
  const before = await thread();
  await log.getByRole("button", { name: "Retry", exact: true }).click();
  // Retry answers the message again, replacing the partial reply.
  await expect.poll(thread).toBeGreaterThan(before);
  await expect(log.getByText("Half a thought", { exact: true })).toHaveCount(1);
});
