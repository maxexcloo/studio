import { expect, test, unique, upload } from "./fixtures";

test("Chat looks at gallery images through Review Images @shared", async ({ page, request }) => {
  const id = await upload(request, `${unique("Review")}.png`, [90, 160, 60]);
  const created = await request.post("/api/plugins/chat/conversations", {
    data: { title: unique("Review"), model: "fixture-chat" },
  });
  const conversation = ((await created.json()) as { id: string }).id;
  await page.goto(`/chat/${conversation}`);
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill(`fixture:tool review {"ids":[${id}]}`);
  await page.getByRole("button", { name: "Send", exact: true }).click();

  const log = page.getByRole("log", { name: "Messages", exact: true });
  await expect(log.getByText("Review Images", { exact: true })).toBeVisible();
  await expect(log.getByRole("button", { name: /^Open / })).toHaveCount(1);
  // The fake model says how many images reached it.
  await expect(log.getByText(/^I see 1 image\./)).toBeVisible();
});
