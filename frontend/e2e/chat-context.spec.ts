import { expect, test, unique } from "./fixtures";

test("A long chat marks where earlier messages fall outside the model's context @shared", async ({
  page,
  request,
}) => {
  const created = await request.post("/api/plugins/chat/conversations", {
    data: { title: unique("Long"), model: "fixture-chat" },
  });
  const { id } = (await created.json()) as { id: string };
  const thread = () =>
    request
      .get(`/api/plugins/chat/conversations/${id}`)
      .then(
        (response) =>
          response.json() as Promise<{ conversation: { status: string }; messages: unknown[] }>,
      );
  // Six messages of about 3,750 tokens each, by the fake's count, overflow its chat model's
  // 32,768-token context.
  for (const turn of [1, 2, 3, 4, 5, 6]) {
    await request.post(`/api/plugins/chat/conversations/${id}/messages`, {
      data: { content: `Part ${turn} ${"words ".repeat(2500)}` },
    });
    await expect.poll(async () => (await thread()).messages.length).toBe(turn * 2);
  }
  await page.goto(`/chat/${id}`);
  await expect(
    page.getByText("Earlier messages are outside this model's context", { exact: true }),
  ).toBeVisible();
});
