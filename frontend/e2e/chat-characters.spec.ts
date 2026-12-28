// The characters a chat keeps: picked beside the message box, or made from one of its results.
import { expect, open, test, unique, upload } from "./fixtures";
import { pick, pickNewCharacter, shown } from "./helpers";
import { createChat, log, openChat, say } from "./helpers-chat";

test("A chat keeps the characters picked for it, and one made from its result @shared", async ({
  page,
  request,
}) => {
  const face = await upload(request, `${unique("Face")}.png`, [200, 120, 90]);
  const name = unique("Noor");
  const appearance = `${name}, a tall cook`;
  await request.post("/api/characters", { data: { name, appearance, face } });
  const chat = await createChat(request, "Characters");
  const kept = async () =>
    (await (await request.get(`/api/plugins/chat/conversations/${chat.id}`)).json()).conversation
      .characters as number[] | undefined;
  await openChat(page, chat);
  const chip = page.getByRole("button", { name: "Characters", exact: true });
  const picker = page.getByRole("dialog", { name: "Characters", exact: true });
  await chip.click();
  await picker.getByRole("textbox", { name: "Search Characters", exact: true }).fill(name);
  await picker.getByRole("button", { name, exact: true }).click();
  await expect.poll(kept).toHaveLength(1);

  // It stays through a reload and joins what the chat generates.
  await page.reload();
  await expect(chip.locator(`img[src*="/${face}/"]`)).toBeVisible();
  const prompt = unique("At a market");
  await say(page, `fixture:tool generate ${JSON.stringify({ prompt, models: ["fixture-image"] })}`);
  const tile = log(page).locator(`a[data-id]${shown}`);
  await expect(tile).toHaveCount(1);
  const id = await tile.getAttribute("data-id");
  const made = await (await request.get(`/api/media/${id}`)).json();
  expect(made.prompt).toBe(`${appearance}\n\n${prompt}`);
  expect(made.settings.references.map((r: { id: number }) => r.id)).toEqual([face]);

  // The person in a result is saved from its menu, and can stay in the chat too.
  await log(page)
    .getByRole("toolbar", { name: "Result Actions", exact: true })
    .getByRole("button", { name: "More", exact: true })
    .first()
    .click();
  await pickNewCharacter(page);
  const wizard = page.getByRole("dialog", { name: "New Character", exact: true });
  await expect(wizard.locator(`img[src*="/${id}/"]`)).toBeVisible();
  await wizard.getByText("Details", { exact: true }).click();
  const second = unique("Ada");
  await wizard.getByRole("textbox", { name: "Name", exact: true }).fill(second);
  await wizard.getByRole("textbox", { name: "Appearance", exact: true }).fill("a sailor");
  await wizard.getByRole("button", { name: "Next", exact: true }).click();
  await wizard.getByRole("button", { name: "Create", exact: true }).click();
  await page.getByRole("button", { name: "Keep in Chat", exact: true }).click();
  await expect.poll(kept).toHaveLength(2);
  await expect(chip.locator("img")).toHaveCount(2);

  // A tap takes one off again.
  await chip.click();
  await picker.getByRole("textbox", { name: "Search Characters", exact: true }).fill(name);
  const tapped = picker.getByRole("button", { name, exact: true });
  await expect(tapped).toHaveAttribute("aria-pressed", "true");
  await tapped.click();
  await expect.poll(kept).toHaveLength(1);
});

test("Chat About This on a character starts a chat that keeps them @shared", async ({
  page,
  request,
}) => {
  const name = unique("Ines");
  const { id } = await (
    await request.post("/api/characters", { data: { name, appearance: "a baker" } })
  ).json();
  await open(page, `/settings/characters?q=${encodeURIComponent(name)}`);
  await page.getByRole("button", { name: `More for ${name}`, exact: true }).click();
  await pick(page, "Chat About This");
  await say(page, "fixture:reply Hello.");
  await expect(page).toHaveURL(/\/chat\/(?!new)[^/]+$/);
  const chat = new URL(page.url()).pathname.split("/").at(-1);
  const thread = await (await request.get(`/api/plugins/chat/conversations/${chat}`)).json();
  expect(thread.conversation.characters).toEqual([id]);
});
