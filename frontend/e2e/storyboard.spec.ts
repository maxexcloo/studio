import type { Page } from "@playwright/test";

import type { StoryboardStoryboard } from "../src/api/types.gen";
import { expect, open, test, unique } from "./fixtures";
import { pick, viewButton } from "./helpers";

const API = "/api/plugins/storyboard/storyboards";
const screen = (page: Page, name = "Storyboard") => page.getByRole("dialog", { name, exact: true });

test("A storyboard starts from Videos, and its shots are written, edited and kept through a reload", async ({
  page,
}) => {
  const title = unique("Ferry");
  await open(page, "/videos");
  await viewButton(page, "Videos").click();
  await pick(page, "Storyboards");
  await screen(page, "Storyboards")
    .getByRole("button", { name: "New Storyboard", exact: true })
    .click();
  const form = page.getByRole("dialog", { name: "New Storyboard", exact: true });
  await form.getByRole("textbox", { name: "Title", exact: true }).fill(title);
  await form.getByRole("textbox", { name: "Brief", exact: true }).fill("A ferry leaves at dawn");
  await form.getByRole("button", { name: "Create", exact: true }).click();

  const board = screen(page);
  await expect(board.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await expect(board.getByText("No Shots", { exact: true }).last()).toBeVisible();
  await board.getByRole("button", { name: "Write", exact: true }).click();
  const write = page.getByRole("dialog", { name: "Write Shots", exact: true });
  await write.getByRole("button", { name: "Decrease", exact: true }).click();
  await write.getByRole("button", { name: "Write", exact: true }).click();
  const rows = board.getByRole("list", { name: "Shots", exact: true }).getByRole("listitem");
  await expect(rows).toHaveCount(5);

  // The shots follow the brief, with no empty stretch between.
  const brief = (await board.getByText("A ferry leaves at dawn", { exact: true }).boundingBox())!;
  const add = (await board.getByRole("button", { name: "New Shot", exact: true }).boundingBox())!;
  expect(add.y - brief.y - brief.height).toBeLessThan(60);

  await rows
    .nth(1)
    .getByRole("button", { name: /^(?!More for ).*view 2/ })
    .click();
  const edit = page.getByRole("dialog", { name: "Edit Shot", exact: true });
  await edit.getByRole("textbox", { name: "Prompt", exact: true }).fill("Gulls lift off the pier");
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(edit).toBeHidden();
  await expect(rows.nth(1)).toContainText("Gulls lift off the pier");
  await expect(rows.nth(0)).toContainText("view 1");

  await page.reload();
  await expect(rows).toHaveCount(5);
  await expect(rows.nth(1)).toContainText("Gulls lift off the pier");
  // Close steps back to the list it was opened from, then to Videos.
  await board.getByRole("button", { name: "Close", exact: true }).click();
  const list = screen(page, "Storyboards");
  await expect(list.getByRole("button", { name: new RegExp(`^${title}`) })).toBeVisible();
  await list.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page).toHaveURL(/\/videos$/);
});

test("Shots are rearranged and deleted, leaving the others as they were @shared", async ({
  page,
  request,
}) => {
  const made = (await (
    await request.post(API, {
      data: {
        title: unique("Pier"),
        shots: ["one", "two", "three"].map((n) => ({ prompt: `Shot ${n}` })),
      },
    })
  ).json()) as StoryboardStoryboard;
  await open(page, `/storyboard/${made.id}`);
  const rows = screen(page).getByRole("list", { name: "Shots", exact: true }).getByRole("listitem");
  await expect(rows).toHaveCount(3);
  await rows.nth(2).getByRole("button", { name: "Move Shot Up", exact: true }).click();
  await expect(rows.nth(1)).toContainText("Shot three");
  await rows.nth(0).getByRole("button", { name: "Reorder", exact: true }).press("ArrowDown");
  await expect(rows.nth(0)).toContainText("Shot three");
  await rows
    .nth(1)
    .getByRole("button", { name: /^Shot one/ })
    .click();
  await page
    .getByRole("dialog", { name: "Edit Shot", exact: true })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "Delete Shot", exact: true })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(rows).toHaveCount(2);
  const kept = (await (await request.get(`${API}/${made.id}`)).json()) as StoryboardStoryboard;
  const [, two, three] = made.shots!;
  expect(kept.shots).toEqual([three, two]);
});

test("Stills are made, approved one after another and redone alone, and stay so through a reload", async ({
  page,
  request,
}) => {
  const made = (await (
    await request.post(API, {
      data: {
        title: unique("Harbor"),
        shots: ["one", "two"].map((n) => ({ prompt: `Harbor view ${n}` })),
      },
    })
  ).json()) as StoryboardStoryboard;
  await open(page, `/storyboard/${made.id}`);
  const board = screen(page);
  await board.getByRole("button", { name: "Make Stills", exact: true }).click();
  await board.getByRole("button", { name: "Review", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/storyboard/${made.id}/review$`));
  const act = (name: string) => board.getByRole("button", { name, exact: true }).last();
  await expect(board.getByText("Shot 1 · Harbor view one", { exact: true })).toBeVisible();
  await act("Approve").click();
  await expect(board.getByText(/1 of 2 Approved/)).toBeVisible();
  // Undo deals the still again.
  await act("Undo").click();
  await expect(board.getByText(/0 of 2 Approved/)).toBeVisible();
  await act("Approve").click();
  await expect(board.getByText(/1 of 2 Approved/)).toBeVisible();
  await act("Approve").click();
  await expect(board.getByText("All Approved", { exact: true })).toBeVisible();
  await board.getByRole("button", { name: "Close", exact: true }).click();
  await expect(board.getByText(/2 of 2 Approved/)).toBeVisible();

  // Back from a still finds the storyboard as it was.
  await board.getByRole("button", { name: "Open Still 2", exact: true }).click();
  await expect(page).toHaveURL(/\/images\/\d+/);
  await page.goBack();
  const second = board
    .getByRole("list", { name: "Shots", exact: true })
    .getByRole("listitem")
    .nth(1);
  await second.getByRole("button", { name: /^More for/ }).click();
  await pick(page, "Redo Still");
  await expect(board.getByRole("button", { name: "Review", exact: true })).toBeVisible();
  await page.reload();
  await expect(board.getByText(/1 of 2 Approved/)).toBeVisible();
  const rows = board.getByRole("list", { name: "Shots", exact: true }).getByRole("listitem");
  await expect(rows.nth(0)).toContainText("Approved");
  await expect(rows.nth(1)).not.toContainText("Approved");
});

test("Once every still is approved, one button makes the clips and joins them into a video", async ({
  page,
  request,
}) => {
  const made = (await (
    await request.post(API, {
      data: {
        title: unique("Lighthouse"),
        shots: ["one", "two"].map((n) => ({ prompt: `Lighthouse view ${n}`, seconds: 2 })),
      },
    })
  ).json()) as StoryboardStoryboard;
  const board = screen(page);
  await open(page, `/storyboard/${made.id}`);
  await board.getByRole("button", { name: "Make Stills", exact: true }).click();
  await board.getByRole("button", { name: "Review", exact: true }).click();
  await expect(board.getByRole("button", { name: "Make Video", exact: true })).toBeHidden();
  for (const n of [1, 2]) {
    await board.getByRole("button", { name: "Approve", exact: true }).last().click();
    await expect(board.getByText(`${n} of 2 Approved`, { exact: true })).toBeVisible();
  }
  await board.getByRole("button", { name: "Close", exact: true }).click();
  await board.getByRole("button", { name: "Make Video", exact: true }).click();
  await board.getByRole("button", { name: "Watch", exact: true }).click({ timeout: 30_000 });
  await expect(page).toHaveURL(/\/videos\/\d+/);
});
