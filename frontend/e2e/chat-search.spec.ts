import { expect, open, test, unique } from "./fixtures";
import { chatWithReply, createChat, log } from "./helpers-chat";

test("A chat search shows the line that matched and opens the chat at it", async ({
  page,
  request,
}) => {
  const word = unique("Quince").replace(/\W/g, "");
  const chat = await createChat(request, "Found Here");
  // The match is the first of eight replies, so the chat opens far above its end.
  for (let i = 0; i < 8; i++) {
    const reply =
      i === 0 ? `Bake the ${word} slowly.` : `Reply ${i}.\n\n${"Filler line.\n\n".repeat(6)}`;
    await request.post(`/api/plugins/chat/conversations/${chat.id}/messages`, {
      data: { content: `fixture:reply ${reply}` },
    });
    await expect
      .poll(async () => {
        const thread = await (
          await request.get(`/api/plugins/chat/conversations/${chat.id}`)
        ).json();
        return (thread as { messages: { role: string }[] }).messages.length;
      })
      .toBe(2 * (i + 1));
  }
  await open(page, "/chat");
  await page.getByRole("textbox", { name: "Search Chats", exact: true }).fill(word);
  const row = page
    .getByRole("navigation", { name: "Chats", exact: true })
    .getByRole("link", { name: new RegExp(`^${chat.title} `) });
  await expect(row).toContainText(`Bake the ${word} slowly.`);
  await row.click();
  const line = log(page).getByText(`Bake the ${word} slowly.`, { exact: true });
  await expect(line).toBeInViewport();
  // It stops clear of the chat's header, which sits over a phone's scrolled page.
  const header = page.getByRole("heading", { name: chat.title, level: 2 });
  await expect
    .poll(async () => {
      const [l, h] = [(await line.boundingBox())!, (await header.boundingBox())!];
      return l.y - (h.y + h.height);
    })
    .toBeGreaterThanOrEqual(0);
});

test("A search result from an earlier version opens the chat showing it", async ({
  page,
  request,
}) => {
  const word = unique("Medlar").replace(/\W/g, "");
  const chat = await chatWithReply(request, "Earlier Version", `Bake the ${word} slowly.`);
  const path = `/api/plugins/chat/conversations/${chat.id}`;
  const messages = async () =>
    ((await (await request.get(path)).json()) as { messages: { id: number; content: string }[] })
      .messages;
  await request.put(`${path}/messages/${(await messages())[0]!.id}`, {
    data: { content: "fixture:reply Something else." },
  });
  await expect.poll(async () => (await messages()).at(-1)?.content).toBe("Something else.");
  await open(page, "/chat");
  await page.getByRole("textbox", { name: "Search Chats", exact: true }).fill(word);
  const row = page
    .getByRole("navigation", { name: "Chats", exact: true })
    .getByRole("link", { name: new RegExp(`^${chat.title} `) });
  // The unfiltered list holds the chat too, and opens it at its end.
  await expect(row).toContainText(`Bake the ${word} slowly.`);
  await row.click();
  await expect(log(page).getByText(`Bake the ${word} slowly.`, { exact: true })).toBeInViewport();
  await expect(log(page).getByText("Something else.", { exact: true })).toHaveCount(0);
});
