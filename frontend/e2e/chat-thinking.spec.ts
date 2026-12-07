import { expect, test, unique } from "./fixtures";

test("A reply's reasoning shows under Thinking while the model thinks", async ({
  page,
  request,
}) => {
  const created = await request.post("/api/plugins/chat/conversations", {
    data: { title: unique("Thinking"), model: "fixture-chat" },
  });
  const { id } = (await created.json()) as { id: string };
  await page.goto(`/chat/${id}`);
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill("fixture:think Weighing the light.");
  await page.getByRole("button", { name: "Send", exact: true }).click();

  const thinking = page.getByRole("button", { name: "Thinking…", exact: true });
  await expect(thinking).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByText("Weighing the light.", { exact: true })).toHaveCount(0);
  await thinking.click();
  await expect(page.getByText("Weighing the light.", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
  await expect(thinking).toHaveCount(0);
});
