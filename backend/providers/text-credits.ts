import { z } from "zod";

import type { TextCredits } from "../../shared/services.ts";

const refuselessBalance = z.object({
  unit: z.literal("usd"),
  available: z.number(),
  balance: z.number().optional(),
  key_limit: z.number().nullish(),
  key_spent: z.number().optional(),
  reserved: z.number().optional(),
});
const amount = z.string().trim().min(1).pipe(z.coerce.number());
const deepseekBalance = z.object({
  is_available: z.boolean().optional(),
  balance_infos: z
    .array(
      z.object({
        currency: z.enum(["USD", "CNY"]),
        total_balance: amount,
        granted_balance: amount.optional(),
        topped_up_balance: amount.optional(),
      }),
    )
    .min(1),
});

export function configuredCloudDashboards(environment = process.env) {
  const dashboards = [
    { label: "Bifrost", url: environment.STUDIO_ASSISTANT_DASHBOARD_URL },
    { label: "CLIProxyAPI", url: environment.STUDIO_CLIPROXYAPI_DASHBOARD_URL },
  ];
  return dashboards.flatMap(({ label, url }) => {
    if (!url) return [];
    const parsed = URL.parse(url);
    if (
      !parsed ||
      !["https:", "http:"].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    )
      return [];
    return [{ label, dashboardUrl: parsed.href }];
  });
}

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
      dashboardUrl: "https://platform.deepseek.com/usage",
      credits: (reply: unknown) => {
        const balance = deepseekBalance.parse(reply);
        const amounts = balance.balance_infos.map(
          ({ currency, total_balance, granted_balance, topped_up_balance }) => ({
            currency,
            available: total_balance,
            details: { granted: granted_balance, "topped up": topped_up_balance },
          }),
        );
        return {
          amounts,
          ...(balance.is_available === false && {
            reason: "DeepSeek reports that the balance is insufficient for API calls.",
          }),
        };
      },
    },
    {
      label: "Refuseless",
      key: environment.REFUSELESS_API_KEY,
      url: "https://api.refuseless.com/v1/credits",
      dashboardUrl: "https://api.refuseless.com/console",
      credits: (reply: unknown) => {
        const { available, balance, key_limit, key_spent, reserved } =
          refuselessBalance.parse(reply);
        return {
          amounts: [
            {
              currency: "USD",
              available,
              details: {
                "account balance": balance,
                reserved,
                "spent by key": key_spent,
                "key budget left": key_limit ?? undefined,
              },
            },
          ],
        };
      },
    },
  ].filter(({ key }) => Boolean(key));

  let cached: Promise<TextCredits[]> | undefined;
  let expires = 0;
  return () => {
    if (cached && now() < expires) return cached;
    expires = now() + 60_000;
    cached = Promise.all(
      providers.map(async ({ label, key, url, dashboardUrl, credits }): Promise<TextCredits> => {
        const provider = { label, dashboardUrl };
        try {
          const response = await fetchImpl(url, {
            headers: { Authorization: `Bearer ${key}` },
            redirect: "error",
            signal: AbortSignal.timeout(6000),
          });
          if (!response.ok) {
            await response.body?.cancel();
            return { ...provider, reason: `Balance request failed (HTTP ${response.status}).` };
          }
          return { ...provider, ...credits(await response.json()) };
        } catch {
          return { ...provider, reason: "The balance could not be read." };
        }
      }),
    );
    return cached;
  };
}
