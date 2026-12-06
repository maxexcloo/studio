import { expect, isPhone, test, unique } from "./fixtures";

test("Runs fold a chat's runs under its heading, which links to the chat", async ({
  page,
  request,
}) => {
  const word = unique("lantern").split(" ")[1]!;
  const title = `Lantern Ideas ${word}`;
  const prompts = [`A paper lantern ${word}`, `A glass lantern ${word}`];
  const created = await request.post("/api/plugins/chat/conversations", {
    data: { title: "New Chat", model: "fixture-chat" },
  });
  const { id } = (await created.json()) as { id: string };
  // Renamed, the chat keeps its title rather than taking one from its first reply.
  await request.put(`/api/plugins/chat/conversations/${id}`, {
    data: { title, model: "fixture-chat" },
  });
  for (const prompt of prompts) {
    const arguments_ = JSON.stringify({ prompt, models: ["fixture-image"] });
    const sent = await request.post(`/api/plugins/chat/conversations/${id}/messages`, {
      data: { allowGeneration: true, content: `fixture:tool generate ${arguments_}` },
    });
    expect(sent.ok()).toBe(true);
    await expect(async () => {
      const thread = await request.get(`/api/plugins/chat/conversations/${id}`);
      expect(
        ((await thread.json()) as { conversation: { status: string } }).conversation.status,
      ).not.toBe("running");
    }).toPass();
  }
  // Each turn's results save once its run finishes.
  await expect(async () => {
    const runs = await request.get(`/api/sets?kind=image&q=${word}`);
    expect(((await runs.json()) as { items: unknown[] }).items).toHaveLength(2);
  }).toPass();
  await page.goto("/images/runs");
  if (isPhone(page)) await page.getByRole("button", { name: "Search Runs", exact: true }).click();
  await page.getByRole("textbox", { name: "Search Runs", exact: true }).fill(word);
  const heading = page.getByRole("heading", { level: 2, name: `Chat · ${title}`, exact: true });
  await expect(heading).toBeVisible();
  for (const prompt of prompts)
    await expect(page.getByRole("button", { name: prompt, exact: true })).toBeVisible();
  // The heading's row holds its link.
  const row = heading.locator("xpath=..");
  await expect(row.getByRole("link", { name: "Open Chat", exact: true })).toHaveAttribute(
    "href",
    `/chat/${id}`,
  );
});
