import { MutationObserver, QueryClient } from "@tanstack/query-core";
import { afterEach, expect, test, vi } from "vitest";

import { StudioError } from "../../api/client.ts";
import type { StoreJob, StoreMedia } from "../../api/types.gen.ts";
import { ids, job, media, pages } from "../fixtures.ts";
import type { Pages } from "./lists.ts";
import { cancelMutation, submitMutation, verdictMutation } from "./mutations.ts";
import { keys } from "./queries.ts";

/** Holds every request open until the test answers it. */
function pending() {
  const answers: ((response: Response) => void)[] = [];
  vi.stubGlobal("fetch", () => new Promise<Response>((resolve) => answers.push(resolve)));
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
