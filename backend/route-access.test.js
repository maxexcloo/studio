import assert from "node:assert/strict";
import test from "node:test";

import { routeErrors } from "./http/route-access.ts";

const answer = (error) => {
  const res = {
    headersSent: false,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
  routeErrors(error, { method: "GET", path: "/api/test" }, res);
  return [res.statusCode, res.body.error];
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
