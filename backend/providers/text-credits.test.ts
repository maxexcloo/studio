import assert from "node:assert/strict";
import test from "node:test";

import { configuredTextCredits } from "./text-credits.ts";

test("reads provider balances on demand and shares the cached read", async () => {
  let now = 0;
  const calls: string[] = [];
  const read = configuredTextCredits(
    { DEEPSEEK_API_KEY: "deepseek-fixture", REFUSELESS_API_KEY: "refuseless-fixture" },
    async (input, options) => {
      const url = String(input);
      calls.push(url);
      assert.equal(options?.redirect, "error");
      const headers = new Headers(options?.headers);
      if (url === "https://api.deepseek.com/user/balance") {
        assert.equal(headers.get("authorization"), "Bearer deepseek-fixture");
        return Response.json({ balance_infos: [{ currency: "CNY", total_balance: "12.34" }] });
      }
      assert.equal(url, "https://api.refuseless.com/v1/credits");
      assert.equal(headers.get("authorization"), "Bearer refuseless-fixture");
      return Response.json({ unit: "usd", available: 0 });
    },
    () => now,
  );
  assert.equal(calls.length, 0);
  const result = read();
  assert.equal(read(), result);
  assert.deepEqual(await result, [
    { label: "DeepSeek", amounts: [{ currency: "CNY", available: 12.34 }] },
    { label: "Refuseless", amounts: [{ currency: "USD", available: 0 }] },
  ]);
  assert.equal(calls.length, 2);
  now += 60_001;
  await read();
  assert.equal(calls.length, 4);
});

test("an unavailable provider does not obscure another balance", async () => {
  const read = configuredTextCredits(
    { DEEPSEEK_API_KEY: "deepseek-fixture", REFUSELESS_API_KEY: "refuseless-fixture" },
    async (input) =>
      String(input).includes("deepseek.com")
        ? new Response("private response", { status: 403 })
        : Response.json({ unit: "usd", available: 9.5 }),
  );
  assert.deepEqual(await read(), [
    { label: "DeepSeek", reason: "Balance request failed (HTTP 403)." },
    { label: "Refuseless", amounts: [{ currency: "USD", available: 9.5 }] },
  ]);
  assert.deepEqual(
    await configuredTextCredits({}, async () => assert.fail("unexpected provider request"))(),
    [],
  );
});
