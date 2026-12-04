import assert from "node:assert/strict";
import test from "node:test";

import { routeErrors } from "./route-access.ts";

const answer = (error: Parameters<typeof routeErrors>[0]) => {
  const res = {
    headersSent: false,
    statusCode: 0,
    body: null as { error: string } | null,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: { error: string }) {
      this.body = body;
      return this;
    },
  };
  routeErrors(
    error,
    { method: "GET", path: "/api/test" } as Parameters<typeof routeErrors>[1],
    res as unknown as Parameters<typeof routeErrors>[2],
    assert.fail,
  );
  return [res.statusCode, res.body?.error];
};

test("a refusal answers with its message, anything unexpected with a plain 500", () => {
  assert.deepEqual(answer(new Error("Choose on or off.")), [400, "Choose on or off."]);
  assert.deepEqual(answer(Object.assign(new Error("No such card."), { status: 404 })), [
    404,
    "No such card.",
  ]);
  for (const error of [
    new TypeError("Cannot read properties of undefined (reading 'id')"),
    Object.assign(new Error("ENOENT: no such file, open '/data/studio.sqlite'"), {
      code: "ENOENT",
    }),
  ])
    assert.deepEqual(answer(error), [500, "Something went wrong in Studio."]);
});
