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
        return Response.json({
          is_available: true,
          balance_infos: [
            {
              currency: "CNY",
              total_balance: "12.34",
              granted_balance: "2.34",
              topped_up_balance: "10.00",
            },
          ],
        });
      }
      assert.equal(url, "https://api.refuseless.com/v1/credits");
      assert.equal(headers.get("authorization"), "Bearer refuseless-fixture");
      return Response.json({
        unit: "usd",
        available: 0,
        balance: 0,
        key_limit: null,
        key_spent: 3.184211,
        reserved: 0,
      });
    },
    () => now,
  );
  assert.equal(calls.length, 0);
  const result = read();
  assert.equal(read(), result);
  assert.deepEqual(await result, [
    {
      label: "DeepSeek",
      dashboardUrl: "https://platform.deepseek.com/usage",
      amounts: [{ currency: "CNY", available: 12.34, details: { granted: 2.34, "topped up": 10 } }],
    },
    {
      label: "Refuseless",
      dashboardUrl: "https://api.refuseless.com/console",
      amounts: [
        {
          currency: "USD",
          available: 0,
          details: {
            "account balance": 0,
            reserved: 0,
            "spent by key": 3.184211,
            "key budget left": undefined,
          },
        },
      ],
    },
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
        : Response.json({ unit: "usd", available: 9.5, key_limit: 9.5 }),
  );
  assert.deepEqual(await read(), [
    {
      label: "DeepSeek",
      dashboardUrl: "https://platform.deepseek.com/usage",
      reason: "Balance request failed (HTTP 403).",
    },
    {
      label: "Refuseless",
      dashboardUrl: "https://api.refuseless.com/console",
      amounts: [
        {
          currency: "USD",
          available: 9.5,
          details: {
            "account balance": undefined,
            reserved: undefined,
            "spent by key": undefined,
            "key budget left": 9.5,
          },
        },
      ],
    },
  ]);
  assert.deepEqual(
    await configuredTextCredits({}, async () => assert.fail("unexpected provider request"))(),
    [],
  );
});

test("DeepSeek reports when the balance is insufficient for API calls", async () => {
  const read = configuredTextCredits({ DEEPSEEK_API_KEY: "deepseek-fixture" }, async () =>
    Response.json({
      is_available: false,
      balance_infos: [{ currency: "USD", total_balance: "0" }],
    }),
  );
  assert.deepEqual(await read(), [
    {
      label: "DeepSeek",
      dashboardUrl: "https://platform.deepseek.com/usage",
      amounts: [
        { currency: "USD", available: 0, details: { granted: undefined, "topped up": undefined } },
      ],
      reason: "DeepSeek reports that the balance is insufficient for API calls.",
    },
  ]);
});
