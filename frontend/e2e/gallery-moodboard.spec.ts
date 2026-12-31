import { expect, generate, holdFirst, test, unique } from "./fixtures";
import { openResults, selectionBar, tile } from "./helpers";

test("Moodboard finds the look a selection shares and opens it in the composer @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A board of jetties");
  const ids = (await generate(request, { prompt, count: 3 })).results;
  await openResults(page, prompt, 3);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  for (const id of ids) await tile(page, id!).click();
  await selectionBar(page).getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Moodboard" }).click();
  const board = page.getByRole("dialog", { name: "Quiet Coast", exact: true });
  await expect(board.getByText("soft haze, muted film tones", { exact: true })).toBeVisible();
  const draft = board.getByRole("textbox", { name: "New Prompt", exact: true });
  await expect(draft).toHaveValue(/^A lone jetty at dawn/);
  await draft.fill("A lone lighthouse at dawn");
  await board.getByRole("button", { name: "Open in Composer", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "A lone lighthouse at dawn",
  );
});

test("Moodboard closes while it finds the look, and the next shows only its own @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A board of piers");
  const ids = (await generate(request, { prompt, count: 3 })).results;
  await openResults(page, prompt, 3);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  for (const id of ids) await tile(page, id!).click();
  const start = async () => {
    await selectionBar(page).getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: "Moodboard" }).click();
    await expect(board("Moodboard").getByText("Finding the Look", { exact: true })).toBeVisible();
  };
  const board = (name: string) => page.getByRole("dialog", { name, exact: true });
  const looks = (url: URL) => url.pathname === "/api/assistant/moodboard";
  const found = (name: string) => ({ name, brief: "Still water", look: "soft haze", prompt: name });
  const slow = await holdFirst(page, looks, found("Late Coast"));
  await start();
  await board("Moodboard").getByRole("button", { name: "Close", exact: true }).click();
  await expect(board("Moodboard")).toBeHidden();
  const next = await holdFirst(page, looks, found("New Coast"));
  await start();
  await slow.answer();
  await expect(board("Moodboard").getByText("Finding the Look", { exact: true })).toBeVisible();
  await next.answer();
  await expect(board("New Coast")).toBeVisible();
});
