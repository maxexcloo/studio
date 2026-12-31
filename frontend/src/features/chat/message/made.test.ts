import { expect, test } from "vitest";

import type { StoreGallerySet, StoreJob } from "../../../api/types.gen";
import { madeRuns } from "./made";

const chat = { id: "c1", title: "Harbour Light" };
const run = (id: number, name: string, more: Partial<StoreGallerySet> = {}) =>
  ({ id, run: name, title: `Run ${id}`, members: 2, hasVideo: false, ...more }) as StoreGallerySet;
const job = (setId: number, kind?: string) =>
  ({ setId, results: kind ? [{ id: setId * 10, kind }] : [] }) as unknown as StoreJob;
const link = (page: string, id: number) =>
  `/${page}?origin=chat&origin-ref=c1&title=Harbour%20Light&set=${id}`;

const unread = () => undefined;

test("a reply's runs are its turn's own and each the model named", () => {
  // Newest first, as the chat's runs are read; the last is another reply's.
  const runs = [run(3, "c1/night"), run(2, "c1/dawn"), run(1, "c1:t1"), run(4, "c1:t2")];
  // Nobody named it.
  expect(madeRuns(chat, "t1", runs, [], false, unread)).toEqual([
    { title: "Run 1", count: 2, reviewed: true, href: link("images", 1) },
  ]);
  // The model named it.
  expect(madeRuns(chat, "t3", runs, [job(2, "image")], false, unread)).toEqual([
    { title: "Run 2", count: 2, reviewed: true, href: link("images", 2) },
  ]);
  expect(
    madeRuns(chat, "t1", runs, [job(3, "image"), job(2, "image")], false, unread).map(
      (r) => r.title,
    ),
  ).toEqual(["Run 1", "Run 2", "Run 3"]);
});

test("a named run counts only once this reply's jobs made something of it", () => {
  const runs = [run(2, "c1/dawn")];
  expect(madeRuns(chat, "t1", runs, [job(2), undefined], false, unread)).toEqual([]);
  expect(madeRuns(chat, "t1", runs, [], false, unread)).toEqual([]);
});

test("a run opens on the page of what it holds, and Review takes all but audio", () => {
  const runs = [run(1, "c1:t1"), run(2, "c1/dawn", { hasVideo: true }), run(3, "c1/night")];
  const jobs = [job(2, "video"), job(3, "image")];
  const made = madeRuns(chat, "t1", runs, jobs, true, unread);
  expect(made.map((r) => r.reviewed)).toEqual([false, true, true]);
  expect(made.map((r) => r.href)).toEqual([
    link("videos", 1),
    link("videos", 2),
    link("images", 3),
  ]);
});
