import { expect, test, unique } from "./fixtures";

test("Chat search finds a chat by what its reply said @shared", async ({ page, request }) => {
  const word = unique("Marmalade").replace(/\W/g, "");
  const create = async (title: string) => {
    const response = await request.post("/api/plugins/chat/conversations", {
      data: { title, model: "fixture-chat" },
    });
    return ((await response.json()) as { id: string }).id;
  };
  const found = await create(unique("Breakfast"));
  await create(unique("Lunch"));
  await request.post(`/api/plugins/chat/conversations/${found}/messages`, {
    data: { content: `fixture:reply Try ${word} on toast.` },
  });
  await expect
    .poll(async () => {
      const thread = await (await request.get(`/api/plugins/chat/conversations/${found}`)).json();
      return (thread as { messages: { role: string }[] }).messages.at(-1)?.role;
    })
    .toBe("assistant");

  await page.goto("/chat");
  const chats = page.getByRole("navigation", { name: "Chats", exact: true });
  await chats.getByRole("textbox", { name: "Search Chats", exact: true }).fill(word.toLowerCase());
  // A first reply retitles its chat, so the result is known by its link.
  await expect(chats.locator(`a[href="/chat/${found}"]`)).toBeVisible();
  await expect(chats.getByRole("link").filter({ hasNotText: "New Chat" })).toHaveCount(1);
  await chats.getByRole("textbox", { name: "Search Chats", exact: true }).fill(`${word} nowhere`);
  await expect(chats.getByText("No matches.", { exact: true })).toBeVisible();
});
