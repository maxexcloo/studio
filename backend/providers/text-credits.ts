import { z } from "zod";

import type { TextCredits } from "../../shared/services.ts";

const refuselessBalance = z.object({ unit: z.literal("usd"), available: z.number() });
const deepseekBalance = z.object({
  balance_infos: z
    .array(
      z.object({
        currency: z.enum(["USD", "CNY"]),
        total_balance: z.string().trim().min(1).pipe(z.coerce.number()),
      }),
    )
    .min(1),
});

export function configuredTextCredits(
  environment = process.env,
  fetchImpl = fetch,
  now = Date.now,
) {
  const providers = [
    {
      label: "DeepSeek",
      key: environment.DEEPSEEK_API_KEY,
      url: "https://api.deepseek.com/user/balance",
      amounts: (reply: unknown) =>
        deepseekBalance.parse(reply).balance_infos.map(({ currency, total_balance }) => ({
          currency,
          available: total_balance,
        })),
    },
    {
      label: "Refuseless",
      key: environment.REFUSELESS_API_KEY,
      url: "https://api.refuseless.com/v1/credits",
      amounts: (reply: unknown) => [
        { currency: "USD", available: refuselessBalance.parse(reply).available },
      ],
    },
  ].filter(({ key }) => Boolean(key));

  let cached: Promise<TextCredits[]> | undefined;
  let expires = 0;
  return () => {
    if (cached && now() < expires) return cached;
    expires = now() + 60_000;
    cached = Promise.all(
      providers.map(async ({ label, key, url, amounts }): Promise<TextCredits> => {
        try {
          const response = await fetchImpl(url, {
            headers: { Authorization: `Bearer ${key}` },
            redirect: "error",
            signal: AbortSignal.timeout(6000),
          });
          if (!response.ok) {
            await response.body?.cancel();
            return { label, reason: `Balance request failed (HTTP ${response.status}).` };
          }
          return { label, amounts: amounts(await response.json()) };
        } catch {
          return { label, reason: "The balance could not be read." };
        }
      }),
    );
    return cached;
  };
}
