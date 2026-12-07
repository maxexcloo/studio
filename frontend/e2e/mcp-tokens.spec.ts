import { expect, test, unique } from "./fixtures";

test("A new MCP token copies as a URL for clients that take only a URL @shared", async ({
  context,
  page,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/settings#account");
  const settings = page.getByRole("dialog", { name: /^Settings/ });
  await settings.getByRole("button", { name: "New Token", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New Token", exact: true });
  await dialog.getByRole("textbox", { name: "Name" }).fill(unique("Grok"));
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await dialog.getByRole("button", { name: "Copy URL with Token", exact: true }).click();
  const url = await page.evaluate(() => navigator.clipboard.readText());
  expect(url).toMatch(/\/mcp\/studio_mcp_\S+$/);
  // The URL alone authenticates.
  const listed = await page.request.post(url, {
    headers: {
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-11-25",
    },
    data: { jsonrpc: "2.0", id: 1, method: "tools/list" },
  });
  expect(listed.status()).toBe(200);
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
});
