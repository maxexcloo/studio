import { expect, test } from "./fixtures";
import { pick } from "./helpers";
import { createChat, log, openChat, say, withActions } from "./helpers-chat";

test("A reply's Make Images asks the assistant for pictures of it", async ({ page, request }) => {
  const chat = await createChat(request, "Pictures");
  await openChat(page, chat);
  await say(page, "fixture:reply A lighthouse at dusk.");
  const reply = await withActions(page, "A lighthouse at dusk.");
  await reply.getByRole("button", { name: "More", exact: true }).click();
  await pick(page, "Make Images");
  await expect(log(page).getByText(/^Make images from this reply:/)).toBeVisible();
});

test("A reply that is only a number keeps the message's inset @shared", async ({
  page,
  request,
}) => {
  const chat = await createChat(request, "Number");
  await openChat(page, chat);
  await say(page, "fixture:reply 56.");
  const answer = log(page).getByText("56.", { exact: true });
  await expect(answer).toBeVisible();
  await expect(log(page).getByRole("listitem")).toHaveCount(0);
});
