import { expect, generate, open, test, unique } from "./fixtures";
import { pick, viewerReady } from "./helpers";
import { chatWithReply, openChat } from "./helpers-chat";

test("A chat that made only clips shows them on Videos @shared", async ({ page, request }) => {
  const chat = await chatWithReply(request, "Clips Only", "Made.");
  // What the chat made, by kind; the gallery's own reads carry more and pass.
  await page.route(/\/api\/media\?.*limit=1(&|$)/, (route) => {
    const kind = new URL(route.request().url()).searchParams.get("kind");
    return route.fulfill({ json: { items: kind ? [] : [{ id: 1, kind: "video" }] } });
  });
  await openChat(page, chat);
  await page.getByRole("button", { name: "More", exact: true }).first().click();
  await pick(page, "Show in Gallery");
  await expect(page).toHaveURL(/\/videos$/);
  await expect(page.getByText(`Chat: ${chat.title}`, { exact: true })).toBeVisible();
});

test("A chat opens the project it is attached to, whose results open in the gallery @shared", async ({
  page,
  request,
}) => {
  const chat = await chatWithReply(request, "Attached", "Noted.");
  const name = unique("Coast");
  const created = await request.post("/api/plugins/dream/projects", {
    data: { name, brief: { description: "A lighthouse at dusk." }, enabled: false },
  });
  const { id } = (await created.json()) as { id: number };
  await request.put(`/api/plugins/dream/chats/${chat.id}`, { data: { projectId: id } });
  await openChat(page, chat);
  await page.getByRole("button", { name: "More", exact: true }).first().click();
  await pick(page, "Open Dream Project");
  const sheet = page.getByRole("dialog", { name, exact: true });
  await expect(sheet).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`project=${id}$`));
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/chat/${chat.id}$`));
  await open(page, "/dream-settings/projects");
  await page.getByRole("button", { name: `More for ${name}`, exact: true }).click();
  await pick(page, "Show in Gallery");
  await expect(page).toHaveURL(/\/images$/);
  await expect(page.getByText(`Project: ${name}`, { exact: true })).toBeVisible();
});

test("A chat that is gone says so and offers a new one @shared", async ({ page, request }) => {
  const { id, title } = await chatWithReply(request, "Still Here", "Yes.");
  await open(page, "/chat/00000000-0000-0000-0000-000000000000");
  await expect(page.getByText("Chat Not Found", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: new RegExp(`^${title} `) }).click();
  await expect(page).toHaveURL(new RegExp(`/chat/${id}$`));
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await page.goBack();
  await expect(page.getByText("Chat Not Found", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "New Chat", exact: true }).last().click();
  await expect(page.getByRole("heading", { name: "New Chat", exact: true })).toBeVisible();
});

test("Addresses that name nothing say so or give way to what shows @shared", async ({ page }) => {
  await open(page, "/images/99999999");
  await expect(page.getByText("Item not found", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/images$/);
  await open(page, "/images?view=nonsense");
  await expect(page).toHaveURL(/\/images$/);
  await open(page, "/settings/nonsense");
  await expect(page).toHaveURL(/\/settings\/(?!nonsense)[a-z-]+$/);
  // One that has moved still goes where it leads.
  await open(page, "/settings/about");
  await expect(page).toHaveURL(/\/administration\/about$/);
});

test("Details' LoRA leads administrators alone to its Library record @shared", async ({
  page,
  request,
}) => {
  const lora = unique("harbour-ink").toLowerCase().replace(/\W+/g, "-");
  await request.put(`/api/library/items/loras/${lora}`, {
    data: { name: "Harbour Ink", description: "", data: {}, uncensored: false, review: true },
  });
  const [id] = (await generate(request, { prompt: unique("An inked pier") })).results;
  await page.route(/\/api\/events/, () => {});
  await page.route(/\/api\/media[?/]/, async (route) => {
    const response = await route.fetch();
    if (!response.headers()["content-type"]?.includes("json")) return route.fulfill({ response });
    const json = await response.json();
    for (const m of json.items ?? [json]) {
      if (m.id !== id) continue;
      m.settings = { ...m.settings, loras: [{ name: lora, strength: 0.8 }] };
      m.loraNames = { [lora]: "Harbour Ink" };
    }
    await route.fulfill({ response, json });
  });
  const mine = `/images/${id}?from=/chat&ids=${id}`;
  await open(page, mine);
  await viewerReady(page);
  // Beside the media on desktop, in a sheet on a phone.
  const details = page.getByLabel("Details", { exact: true }).last();
  await details.getByRole("link", { name: "Library Record", exact: true }).click();
  await expect(page).toHaveURL(/\/administration\/loras\?lora=/);
  const editor = page.getByRole("dialog", { name: "Edit LoRA", exact: true });
  await expect(editor.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(
    "Harbour Ink",
  );
  // Back closes the record, then returns to the item.
  await page.goBack();
  await expect(editor).toBeHidden();
  await page.goBack();
  await viewerReady(page);
  await page.route(/\/api\/me$/, async (route) => {
    const json = await (await route.fetch()).json();
    json.role = "member";
    await route.fulfill({ json });
  });
  await open(page, mine);
  await viewerReady(page);
  await expect(details.getByText("Harbour Ink")).toBeVisible();
  await expect(details.getByRole("link", { name: "Library Record", exact: true })).toHaveCount(0);
});
