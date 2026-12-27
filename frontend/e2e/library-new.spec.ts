import { expect, open, test } from "./fixtures";

test("New LoRA shows a Civitai link's version and New Model installs any link @shared", async ({
  page,
}) => {
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), agent: true } });
  });
  const sent: unknown[] = [];
  await page.route("**/api/library/install", (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 202, json: {} });
  });
  await open(page, "/administration/loras");
  await page.getByRole("button", { name: "New LoRA", exact: true }).click();
  let dialog = page.getByRole("dialog", { name: "New LoRA" });
  await dialog
    .getByRole("textbox", { name: "Link or Search", exact: true })
    .fill("https://civitai.com/models/7");
  await expect(dialog.getByText("From Civitai", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("combobox", { name: "Folder" })).toBeHidden();
  await dialog.getByRole("button", { name: "Install", exact: true }).click();
  await expect.poll(() => sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    link: expect.stringMatching(/^https:\/\/civitai\.com\/models\/7\?modelVersionId=\d+$/),
    kind: "lora",
  });
  await expect(dialog).toBeHidden();
  await open(page, "/administration/models");
  await page.getByRole("button", { name: "New Model", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "New Model" });
  const link = "https://huggingface.co/someone/ink/blob/main/ink.rad";
  await dialog.getByRole("textbox", { name: "Link or Search", exact: true }).fill(link);
  await dialog.getByRole("button", { name: "Install", exact: true }).click();
  await expect.poll(() => sent[1]).toEqual({ link, kind: "model" });
});

test("New Model searches Hugging Face and installs the file picked from a repository @shared", async ({
  page,
}) => {
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), agent: true } });
  });
  await page.route("**/api/library/files", (route) =>
    route.fulfill({
      json: {
        files: [],
        downloads: [],
        disks: [{ directories: ["loras", "models"], free: 1e12, total: 2e12 }],
      },
    }),
  );
  await page.route("**/api/library/huggingface?*", (route) =>
    route.fulfill({
      json: {
        repos: [
          {
            repo: "someone/harbour",
            link: "https://huggingface.co/someone/harbour",
            licence: "apache-2.0",
            bases: ["org/base"],
            downloads: 1200,
          },
        ],
      },
    }),
  );
  const link = "https://huggingface.co/someone/harbour/resolve/main/harbour-q8.gguf";
  await page.route("**/api/library/huggingface/files?*", (route) =>
    route.fulfill({
      json: {
        files: [
          { name: "harbour-q8.gguf", size: 8e9, link, cards: 2 },
          { name: "harbour-f32.gguf", size: 9e15, link: `${link}-f32` },
          {
            name: "harbour.ckpt",
            size: 4e9,
            link: `${link}.ckpt`,
            refused: "Radiance loads .safetensors, .gguf and .rad files, not .ckpt",
          },
        ],
      },
    }),
  );
  const sent: unknown[] = [];
  await page.route("**/api/library/install", (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 202, json: {} });
  });
  await open(page, "/administration/models");
  await page.getByRole("button", { name: "New Model", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New Model" });
  await dialog.getByRole("textbox", { name: "Link or Search", exact: true }).fill("harbour");
  const repo = dialog.getByRole("button", { name: /someone\/harbour/ });
  await expect(repo).toContainText(
    /Base Model\s*org\/base\s*Licence\s*apache-2\.0\s*Downloads\s*1\.2K/,
  );
  await repo.click();
  // What can't be installed says why, before anything downloads.
  await expect(dialog.getByRole("button", { name: /harbour\.ckpt/ })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: /harbour-f32\.gguf.*Too big/ })).toBeDisabled();
  await expect(dialog.getByText("8.0 GB · Takes 2 cards", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: /harbour-q8\.gguf/ }).click();
  await expect(dialog.getByRole("textbox", { name: "Link or Search", exact: true })).toHaveValue(
    link,
  );
  await dialog.getByRole("button", { name: "Install", exact: true }).click();
  await expect.poll(() => sent[0]).toEqual({ link, kind: "model" });
});

test("A Civitai LoRA no model here runs offers to find that model first @shared", async ({
  page,
}) => {
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), agent: true } });
  });
  await page.route("**/api/library/files", (route) =>
    route.fulfill({
      json: {
        files: [],
        downloads: [],
        disks: [{ directories: ["loras", "models"], free: 1e12, total: 2e12 }],
      },
    }),
  );
  const searched: string[] = [];
  await page.route("**/api/library/huggingface?*", (route) => {
    searched.push(new URL(route.request().url()).search);
    return route.fulfill({ json: { repos: [] } });
  });
  await open(page, "/administration/loras");
  await page.getByRole("button", { name: "New LoRA", exact: true }).click();
  await page
    .getByRole("dialog", { name: "New LoRA" })
    .getByRole("textbox", { name: "Link or Search", exact: true })
    .fill("https://civitai.com/models/7");
  await expect(
    page.getByText("No model here runs Flux.1 D LoRAs yet", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Find a Model", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New Model" });
  await expect(dialog.getByRole("textbox", { name: "Link or Search", exact: true })).toHaveValue(
    "Flux.1 D",
  );
  await expect(dialog.getByText("Nothing Found", { exact: true })).toBeVisible();
  expect(searched.at(-1)).toContain("kind=model");
});
