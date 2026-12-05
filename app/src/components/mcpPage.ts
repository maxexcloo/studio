// MCP: the endpoint MCP clients such as LibreChat use, and the tokens they sign in with.
import { useState } from "react";

import { dateLabel, useDeployment, useTokens } from "@/data/settings";
import { confirm, notify } from "@/ui/feedback";
import type { Field } from "@/ui/types";

import type { Page } from "./pages";

const failed = (error: Error) => notify(error.message, "warning");

/** One page while the MCP plugin is enabled, otherwise none. */
export function useMcpPage(enabled: boolean): Page[] {
  const deployment = useDeployment();
  const { create, revoke, tokens } = useTokens(enabled);
  const [issued, setIssued] = useState<string>();
  if (!enabled) return [];
  const endpoint = deployment.data && `${deployment.data.publicUrl.replace(/\/+$/, "")}/mcp`;
  const fresh: Field[] = issued
    ? [
        {
          description: "Copy it now: Studio shows a token only once.",
          id: "issued",
          kind: "value",
          label: "New Token",
          value: issued,
        },
      ]
    : [];
  return [
    {
      group: "Personal",
      icon: "share",
      id: "mcp",
      sections: [
        {
          fields: [{ id: "endpoint", kind: "value", label: "Endpoint", value: endpoint }],
          id: "endpoint",
        },
        {
          fields: [
            ...fresh,
            ...(tokens.data ?? []).map((token) => ({
              action: {
                destructive: true,
                key: "revoke",
                onPress: async () => {
                  const message = "MCP clients using it lose access at once.";
                  if (await confirm({ confirm: "Revoke", message, title: "Revoke Token" }))
                    revoke.mutate(token.id, { onError: failed });
                },
                title: "Revoke",
              },
              description: `Created ${dateLabel(token.createdAt)}`,
              id: token.id,
              kind: "button" as const,
              label: token.label,
            })),
            {
              action: {
                icon: "add",
                key: "new",
                onPress: () =>
                  create.mutate(`MCP Client ${dateLabel(Date.now())}`, {
                    onError: failed,
                    onSuccess: ({ token }) => setIssued(token),
                  }),
                title: "New Token",
              },
              id: "new",
              kind: "button",
            },
          ],
          id: "tokens",
          title: "Tokens",
        },
      ],
      title: "MCP",
    },
  ];
}
