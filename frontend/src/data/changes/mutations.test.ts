import { MutationObserver, QueryClient } from "@tanstack/query-core";
import { afterEach, expect, test, vi } from "vitest";

import { StudioError } from "../../api/client.ts";
import type { StoreJob, StoreMedia } from "../../api/types.gen.ts";
import type { Pages } from "../cache/lists.ts";
import { keys } from "../cache/queries.ts";
import { ids, job, media, pages } from "../items/fixtures.ts";
import {
  cancelMutation,
  deleteMutation,
  marksMutation,
  renameMutation,
  reportMutation,
  showUpscaleMutation,
  submitMutation,
  verdictMutation,
} from "./mutations.ts";

/** Holds every request open until the test answers it. */
function pending() {
  const answers: ((response: Response) => void)[] = [];
  // A request left over from a file run before takes no answer meant for one made here.
  const stale = new Set(["/api/me", "/api/preferences"]);
  vi.stubGlobal(
    "fetch",
    (url: string) =>
      new Promise<Response>((resolve) => {
        if (!stale.has(url)) answers.push(resolve);
      }),
  );
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" }, status });
  return { answer: (status: number, body: unknown) => answers.shift()?.(json(status, body)) };
}

afterEach(() => vi.unstubAllGlobals());

const settle = () => new Promise((resolve) => setTimeout(resolve));

test("a failed verdict puts the item back where it was", async () => {
  const server = pending();
  const client = new QueryClient();
  client.setQueryData(keys.media({}), pages([[media(9), media(5)]]));
  client.setQueryData(keys.media({ verdict: "star" }), pages([[]]));
  const change = new MutationObserver(client, verdictMutation(client)).mutate({
    id: 5,
    verdict: "star",
  });
  await settle();
  expect(ids(client, keys.media({ verdict: "star" }))).toEqual([[5]]);
  server.answer(500, { error: "Studio could not complete the request" });
  await expect(change).rejects.toBeInstanceOf(StudioError);
  expect(ids(client, keys.media({ verdict: "star" }))).toEqual([[]]);
  expect(
    client.getQueryData<Pages<StoreMedia>>(keys.media({}))?.pages[0]?.items?.[1]?.verdict,
  ).toBe("neutral");
});

test("rollback restores only the changed field on the current item", async () => {
  const server = pending();
  const client = new QueryClient();
  client.setQueryData(keys.item(5), media(5));
  const change = new MutationObserver(client, verdictMutation(client)).mutate({
    id: 5,
    verdict: "star",
  });
  await settle();
  client.setQueryData(keys.item(5), media(5, { title: "Renamed", verdict: "star" }));
  server.answer(500, { error: "Studio could not complete the request" });
  await expect(change).rejects.toBeInstanceOf(StudioError);
  expect(client.getQueryData(keys.item(5))).toMatchObject({ title: "Renamed", verdict: "neutral" });
});

test("rollback leaves items that events changed meanwhile alone", async () => {
  const server = pending();
  const client = new QueryClient();
  client.setQueryData(keys.media({}), pages([[media(9), media(5)]]));
  const hide = new MutationObserver(client, verdictMutation(client)).mutate({
    id: 5,
    verdict: "hide",
  });
  await settle();
  expect(ids(client, keys.media({}))).toEqual([[9]]);
  client.setQueryData(keys.media({}), pages([[media(9, { title: "From an event" })]]));
  server.answer(404, { error: "Item not found" });
  await expect(hide).rejects.toThrow("Item not found");
  const items = client.getQueryData<Pages<StoreMedia>>(keys.media({}))?.pages[0]?.items;
  expect(items?.map((item) => [item.id, item.title])).toEqual([
    [9, "From an event"],
    [5, ""],
  ]);
});

test("a submitted job joins the queue once the server answers", async () => {
  const server = pending();
  const client = new QueryClient();
  client.setQueryData(keys.queueJobs, [job(3)]);
  const accepted = new MutationObserver(client, submitMutation(client)).mutate({
    kind: "image",
    model: "fixture",
    request: { prompt: "a gum tree" },
  });
  await settle();
  server.answer(202, job(4));
  await accepted;
  expect(client.getQueryData<StoreJob[]>(keys.queueJobs)?.map((each) => each.id)).toEqual([4, 3]);
});

test("a failed cancel restores the job unless events moved it on", async () => {
  const server = pending();
  const client = new QueryClient();
  client.setQueryData(keys.job(4), job(4, { status: "running", updatedAt: 10 }));
  const status = () => client.getQueryData<StoreJob>(keys.job(4))?.status;
  const observer = new MutationObserver(client, cancelMutation(client));
  const first = observer.mutate(4);
  await settle();
  expect(status()).toBe("cancelling");
  server.answer(409, { error: "Job results are being saved" });
  await expect(first).rejects.toMatchObject({ status: 409 });
  expect(status()).toBe("running");

  const second = observer.mutate(4);
  await settle();
  client.setQueryData(keys.job(4), job(4, { status: "done", updatedAt: 20 }));
  server.answer(409, { error: "Job results are being saved" });
  await expect(second).rejects.toMatchObject({ status: 409 });
  expect(status()).toBe("done");
});

const failure = { error: "Studio could not complete the request" };
const listed = (client: QueryClient, filter = {}) =>
  client.getQueryData<Pages<StoreMedia>>(keys.media(filter))?.pages.flatMap((p) => p.items ?? []);

test("a report shows at once, and a failed one gives back the like it took", async () => {
  const server = pending();
  const client = new QueryClient();
  client.setQueryData(keys.media({}), pages([[media(5, { verdict: "star" })]]));
  const sent = new MutationObserver(client, reportMutation(client)).mutate({
    id: 5,
    issue: "Six fingers",
  });
  expect(listed(client)![0]).toMatchObject({
    issue: "Six fingers",
    review: "reviewed",
    verdict: "neutral",
  });
  await settle();
  server.answer(500, failure);
  await expect(sent).rejects.toBeInstanceOf(StudioError);
  expect(listed(client)![0]).toMatchObject({ review: "pending", verdict: "star" });
  expect(listed(client)![0]!.issue).toBeUndefined();
});

test("a review mark moves an item between views at once, and back should it fail", async () => {
  const server = pending();
  const client = new QueryClient();
  client.setQueryData(keys.media({}), pages([[media(9), media(1)]]));
  client.setQueryData(keys.media({ review: "archived" }), pages([[]]));
  const sent = new MutationObserver(client, marksMutation(client)).mutate({
    id: 9,
    marks: { review: "archived" },
  });
  expect(ids(client, keys.media({}))).toEqual([[1]]);
  await settle();
  server.answer(500, failure);
  await expect(sent).rejects.toBeInstanceOf(StudioError);
  expect(ids(client, keys.media({}))).toEqual([[9, 1]]);
});

test("a viewed mark stays out of the lists", async () => {
  const server = pending();
  const client = new QueryClient();
  const list = pages([[media(9)]]);
  client.setQueryData(keys.media({}), list);
  const sent = new MutationObserver(client, marksMutation(client)).mutate({
    id: 9,
    marks: { viewed: true },
  });
  expect(client.getQueryData<StoreMedia>(keys.item(9))?.viewedAt).toBeGreaterThan(0);
  expect(client.getQueryData(keys.media({}))).toBe(list);
  await settle();
  server.answer(200, media(9, { viewedAt: 1 }));
  await sent;
});

test("undoing a verdict made here shows the one before it, and leaves any other to Studio", async () => {
  const server = pending();
  const client = new QueryClient();
  client.setQueryData(keys.item(5), media(5));
  const verdict = () => client.getQueryData<StoreMedia>(keys.item(5))?.verdict;
  const rate = async (to: "hide" | "star" | null, status = 200) => {
    const sent = new MutationObserver(client, verdictMutation(client)).mutate({
      id: 5,
      verdict: to,
    });
    const shown = verdict();
    await settle();
    server.answer(status, status === 200 ? media(5) : failure);
    await sent.catch(() => {});
    return shown;
  };
  expect(await rate("star")).toBe("star");
  expect(await rate("hide")).toBe("hide");
  expect(await rate(null, 500)).toBe("star");
  expect(verdict()).toBe("hide");
  expect(await rate(null)).toBe("star");
  expect(await rate(null)).toBe("neutral");
  expect(await rate(null)).toBe("neutral");
});

test("rating an archived item brings it back to the gallery", async () => {
  const server = pending();
  const client = new QueryClient();
  client.setQueryData(
    keys.media({ review: "archived" }),
    pages([[media(5, { review: "archived" })]]),
  );
  client.setQueryData(keys.media({}), pages([[]]));
  const sent = new MutationObserver(client, verdictMutation(client)).mutate({
    id: 5,
    verdict: "star",
  });
  expect(ids(client, keys.media({}))).toEqual([[5]]);
  expect(ids(client, keys.media({ review: "archived" }))).toEqual([[]]);
  await settle();
  server.answer(200, media(5));
  await sent;
});

test("a deleted item leaves every list and family at once, and a refused one comes back", async () => {
  const server = pending();
  const client = new QueryClient();
  client.setQueryData(keys.media({}), pages([[media(9), media(5), media(1)]]));
  client.setQueryData(keys.versions(9), [media(9), media(5)]);
  const remove = () => new MutationObserver(client, deleteMutation(client)).mutate(5);
  const refused = remove();
  expect(ids(client, keys.media({}))).toEqual([[9, 1]]);
  expect(client.getQueryData<StoreMedia[]>(keys.versions(9))?.map((m) => m.id)).toEqual([9]);
  // Its record stays, for its event to know what counted it.
  expect(client.getQueryData(keys.item(5))).toBeDefined();
  await settle();
  server.answer(500, failure);
  await expect(refused).rejects.toBeInstanceOf(StudioError);
  expect(ids(client, keys.media({}))).toEqual([[9, 5, 1]]);

  // One an event deleted meanwhile stays out, whatever the answer.
  const gone = remove();
  await settle();
  client.removeQueries({ queryKey: keys.item(5) });
  server.answer(404, { error: "Item not found" });
  await expect(gone).rejects.toThrow("Item not found");
  expect(ids(client, keys.media({}))).toEqual([[9, 1]]);
});

test("a rename shows at once, and a failed one keeps what an event wrote since", async () => {
  const server = pending();
  const client = new QueryClient();
  client.setQueryData(keys.media({}), pages([[media(5, { title: "Before", notes: "Kept" })]]));
  const sent = new MutationObserver(client, renameMutation(client)).mutate({
    id: 5,
    title: "After",
    notes: "New",
  });
  expect(listed(client)![0]).toMatchObject({ title: "After", notes: "New" });
  await settle();
  client.setQueryData(keys.item(5), media(5, { title: "Elsewhere", notes: "New" }));
  server.answer(500, failure);
  await expect(sent).rejects.toBeInstanceOf(StudioError);
  expect(listed(client)![0]).toMatchObject({ title: "Elsewhere", notes: "Kept" });
});

test("an upscale takes its item's place at its own size, and gives it back should it fail", async () => {
  const server = pending();
  const client = new QueryClient();
  client.setQueryData(keys.media({}), pages([[media(5)]]));
  client.setQueryData(keys.upscales(5), [{ id: 50, width: 4, height: 8 }]);
  const show = (upscaleId?: number) =>
    new MutationObserver(client, showUpscaleMutation(client)).mutate({ id: 5, upscaleId });
  const refused = show(50);
  expect(listed(client)![0]).toMatchObject({ upscaleId: 50, upscaleWidth: 4, upscaleHeight: 8 });
  await settle();
  server.answer(500, failure);
  await expect(refused).rejects.toBeInstanceOf(StudioError);
  expect(listed(client)![0]!.upscaleId).toBeUndefined();
  // One whose size isn't known waits for its event.
  const unknown = show(51);
  expect(listed(client)![0]!.upscaleId).toBeUndefined();
  await settle();
  server.answer(200, media(5));
  await unknown;
});
