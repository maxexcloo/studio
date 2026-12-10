import type { APIRequestContext } from "@playwright/test";

import { expect, test, tile, unique, viewer } from "./fixtures";

/** Queues a clip on the fake Radiance's video model and returns its media once it finishes. */
async function video(request: APIRequestContext, prompt: string) {
  const job = await (
    await request.post("/api/jobs", {
      data: { kind: "video", model: "fixture-video", request: { prompt } },
    })
  ).json();
  let media: number | undefined;
  await expect
    .poll(async () => {
      const done = await (await request.get(`/api/jobs/${job.id}`)).json();
      media = done.results?.[0]?.id;
      return done.status;
    })
    .toBe("done");
  return media!;
}

test("A video's Ask for a Change waits in the prompt field, and Run makes it a new version", async ({
  page,
  request,
}) => {
  const media = await video(request, unique("A clip of a jetty"));
  await page.goto(`/videos/${media}`);
  await viewer(page).getByRole("button", { name: "Recreate", exact: true }).click();
  // Library's seeded Golden Hour change template sits in its group's submenu.
  await expect(
    page.getByRole("menuitem", { name: "Lighting & Weather", exact: true }),
  ).toBeVisible();
  await page.getByRole("menuitem", { name: "Ask for a Change…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Ask for a Change", exact: true });
  // The fake chat model replies with whatever follows `fixture:reply`.
  const changed = unique("A clip of a jetty at dusk");
  await dialog
    .getByRole("textbox", { name: "Change", exact: true })
    .fill(`fixture:reply ${JSON.stringify({ prompt: changed })}`);
  await dialog.getByRole("button", { name: "Recreate", exact: true }).click();
  await expect(viewer(page).getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    changed,
  );
  await viewer(page).getByRole("button", { name: "Run", exact: true }).click();
  await expect
    .poll(async () =>
      ((await (await request.get(`/api/media/${media}/versions`)).json()) as { prompt: string }[])
        .map((each) => each.prompt)
        .includes(changed),
    )
    .toBe(true);
});

test("Share › Download GIF saves a video as a GIF @shared", async ({ page, request }) => {
  const media = await video(request, unique("A clip of a gull"));
  await page.goto(`/videos/${media}`);
  await viewer(page).getByRole("button", { name: "Share", exact: true }).click();
  const downloaded = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Download GIF", exact: true }).click();
  expect((await downloaded).suggestedFilename()).toMatch(/\.gif$/);
});

test("A tile's Save Frame as Image saves the video's last frame @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A clip of a pier");
  const media = await video(request, prompt);
  const { duration } = await (await request.get(`/api/media/${media}`)).json();
  await page.goto("/videos");
  await tile(page, prompt, "video").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const saved = page.waitForResponse(
    (response) => new URL(response.url()).pathname === `/api/media/${media}/frames`,
  );
  await page.getByRole("menuitem", { name: "Save Frame as Image", exact: true }).click();
  const response = await saved;
  expect(response.status()).toBe(201);
  expect(response.request().postDataJSON().at).toBeCloseTo(duration - 0.1);
});
