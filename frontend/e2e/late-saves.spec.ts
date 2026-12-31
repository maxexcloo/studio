import type { APIRequestContext, Locator, Page } from "@playwright/test";

import { expect, generate, holdFirst, open, test, unique } from "./fixtures";
import { openResults, pick, selectionBar, tile } from "./helpers";
import { createChat, openChat } from "./helpers-chat";
import { openFiles } from "./helpers-files";

const made = async (request: APIRequestContext, path: string, data: object) =>
  (await (await request.post(path, { data })).json()) as { id: number };
const more = (page: Page, name: string) =>
  page.getByRole("button", { name: `More for ${name}`, exact: true });

/** Has Studio be for several people, as what only they need is hidden from one. */
const severalPeople = (page: Page) =>
  page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), singleUser: false } });
  });

/** A form that opens on one thing after another. */
type Form = {
  title: string;
  /** What Save says, where not that. */
  save?: string;
  /** The field that shows whether the form is still the one that was written in. */
  field: string;
  /** Where it saves to, and the answer where Studio here can't give one. */
  to: RegExp;
  answer?: object;
  /** Readies the page, and gives what opens the form a first time and again. */
  ready: (page: Page, request: APIRequestContext) => Promise<(again: boolean) => Promise<void>>;
  /** Fills in what else it needs before it saves. */
  fill?: (form: Locator) => Promise<void>;
  /** What a refusal is told as once the form has closed. */
  refused?: RegExp;
};

const FORMS: Form[] = [
  {
    title: "Edit Project",
    field: "Brief",
    to: /^\/api\/plugins\/dream\/projects\/\d+$/,
    refused: /^Quiet Quays .* wasn't saved\. The disk is full$/,
    async ready(page, request) {
      const names = [unique("Quiet Quays"), unique("Boats at Rest")];
      for (const name of names)
        await made(request, "/api/plugins/dream/projects", {
          name,
          brief: { description: "Still water" },
          constraints: {},
          enabled: true,
        });
      await open(page, "/dream-settings/projects");
      return async (again) => {
        await more(page, names[+again]!).click();
        await pick(page, "Edit");
      };
    },
  },
  {
    title: "New Storyboard",
    save: "Create",
    field: "Title",
    to: /^\/api\/plugins\/storyboard\/storyboards$/,
    refused: /^Late Words .* wasn't saved\. The disk is full$/,
    async ready(page) {
      await open(page, "/storyboard");
      return () => page.getByRole("button", { name: "New Storyboard", exact: true }).click();
    },
  },
  {
    title: "New Shot",
    save: "Add",
    field: "Prompt",
    to: /^\/api\/plugins\/storyboard\/storyboards\/\d+\/shots$/,
    refused: /^The shot wasn't saved\. The disk is full$/,
    async ready(page, request) {
      const { id } = await made(request, "/api/plugins/storyboard/storyboards", {
        title: unique("Pier"),
      });
      await open(page, `/storyboard/${id}`);
      return () => page.getByRole("button", { name: "New Shot", exact: true }).last().click();
    },
  },
  {
    title: "New Template",
    save: "Create",
    field: "Name",
    to: /^\/api\/library\/items\/styles\//,
    refused: /^Late Words .* wasn't saved\. The disk is full$/,
    async ready(page) {
      await open(page, "/administration/templates");
      return () => page.getByRole("button", { name: "New Template", exact: true }).click();
    },
    fill: (form) =>
      form.getByRole("textbox", { name: "Instruction", exact: true }).fill("Add harbor light."),
  },
  {
    title: "File Name",
    save: "Rename",
    field: "File Name",
    to: /^\/api\/library\/files\/models\//,
    answer: {},
    async ready(page) {
      await openFiles(page);
      return async (again) => {
        await more(page, `harbour-0${+again}.rad`).click();
        await pick(page, "Rename…");
      };
    },
  },
  {
    title: "Edit Radiance",
    field: "Aliases",
    to: /^\/api\/library\/fleet\/models\//,
    answer: {},
    async ready(page) {
      await openFiles(page);
      return async () => {
        await more(page, "harbour-00.rad").click();
        await pick(page, "Edit Radiance…");
      };
    },
  },
  {
    title: "Title & Notes",
    field: "Title",
    to: /^\/api\/media\/\d+$/,
    refused: /^The title and notes weren't saved\. The disk is full$/,
    async ready(page, request) {
      const prompt = unique("A named jetty");
      const { results } = await generate(request, { prompt, count: 2 });
      await openResults(page, prompt, 2);
      return async (again) => {
        await tile(page, results[+again]!).click({ button: "right" });
        await pick(page, "Title & Notes…");
      };
    },
  },
  {
    title: "Edit Preset",
    field: "Name",
    to: /^\/api\/plugins\/chat\/presets$/,
    answer: [],
    async ready(page) {
      await severalPeople(page);
      const names = ["Harbour Notes", "Pier Notes"];
      await page.route("**/api/plugins/chat/presets", (route) =>
        route.fulfill({ json: names.map((name) => ({ name, model: "fixture-chat" })) }),
      );
      await open(page, "/administration/chat");
      return async (again) => {
        await more(page, names[+again]!).click();
        await pick(page, "Edit");
      };
    },
  },
  {
    title: "Save as Preset",
    field: "Name",
    to: /^\/api\/plugins\/chat\/presets$/,
    answer: [],
    async ready(page, request) {
      await severalPeople(page);
      await openChat(page, await createChat(request, "Saved Slowly"));
      return async () => {
        await page.getByRole("button", { name: "Chat Settings", exact: true }).click();
        await page.getByRole("button", { name: "Save as Preset…", exact: true }).click();
      };
    },
    // Kept off the account, which other specs share.
    fill: (form) => form.getByText("Offer to Everyone", { exact: true }).click(),
  },
  {
    title: "New Group",
    save: "Create Group",
    field: "Name",
    to: /^\/api\/admin\/groups$/,
    async ready(page) {
      await severalPeople(page);
      await open(page, "/administration/groups");
      return () => page.getByRole("button", { name: "New Group", exact: true }).click();
    },
  },
];

for (const { title, save = "Save", field, to, answer, ready, fill, refused } of FORMS) {
  /** Saves the form as it closes, then writes in it opened again. */
  const reopened = async (
    page: Page,
    request: APIRequestContext,
    hold: () => Promise<{ asked: Promise<unknown> }>,
  ) => {
    const start = await ready(page, request);
    const form = page.getByRole("dialog", { name: title, exact: true });
    const box = form.getByRole("textbox", { name: field, exact: true });
    await start(false);
    await box.fill(unique("Late Words"));
    await fill?.(form);
    const { asked } = await hold();
    await form.getByRole("button", { name: save, exact: true }).click();
    await asked;
    await form.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(form).toBeHidden();
    await start(true);
    await box.fill("written meanwhile");
    return { form, box };
  };

  test(`${title} still being saved doesn't close the next one @shared`, async ({
    page,
    request,
  }) => {
    let saving!: Awaited<ReturnType<typeof holdFirst>>;
    const { box, form } = await reopened(
      page,
      request,
      async () => (saving = await holdFirst(page, (url) => to.test(url.pathname), answer, true)),
    );
    await saving.answer();
    await expect(box).toHaveValue("written meanwhile");
    await expect(form.getByRole("button", { name: save, exact: true })).toBeEnabled();
  });

  if (refused)
    test(`${title} says once closed that it wasn't saved, and not in the next one @shared`, async ({
      page,
      request,
    }) => {
      const held = Promise.withResolvers<void>();
      const { box, form } = await reopened(page, request, async () => {
        const asked = Promise.withResolvers<void>();
        await page.route(
          (url) => to.test(url.pathname),
          async (route) => {
            if (route.request().method() === "GET") return route.fallback();
            asked.resolve();
            await held.promise;
            return route.fulfill({ status: 400, json: { error: "The disk is full" } });
          },
        );
        return { asked: asked.promise };
      });
      held.resolve();
      await expect(page.getByText(refused)).toBeVisible();
      await expect(form.getByText("The disk is full", { exact: true })).toHaveCount(0);
      await expect(box).toHaveValue("written meanwhile");
    });
}

test("Clips still being joined don't close the next Join Clips @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A tide by turns");
  const ids: number[] = [];
  for (const part of ["one", "two"])
    ids.push(
      (
        await generate(request, { prompt: `${prompt} ${part}` }, "done", {
          kind: "video",
          model: "fixture-video",
        })
      ).results[0]!,
    );
  await open(page, "/videos");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const bar = selectionBar(page);
  for (const id of ids) await tile(page, id).click();
  const dialog = page.getByRole("dialog", { name: "Join Clips", exact: true });
  const start = async () => {
    await bar.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("menuitem", { name: "Join Clips…" }).click();
    await expect(dialog).toBeVisible();
  };
  await start();
  const joining = await holdFirst(page, (url) => url.pathname === "/api/media/join");
  await dialog.getByRole("button", { name: "Join", exact: true }).click();
  await joining.asked;
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toBeHidden();
  await start();
  await joining.answer();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Join", exact: true })).toBeEnabled();
});
