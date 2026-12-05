// MCP: the endpoint MCP clients such as LibreChat use, and the tokens they sign in with.
import { setStringAsync } from "expo-clipboard";
import { useState } from "react";

import { dateLabel, useDeployment, useTokens } from "@/data/settings";
import { confirm, notify, prompt } from "@/ui/feedback";
import type { Field } from "@/ui/types";

import type { Page } from "./pages";

/** A Copy row for a value; success shows as the platform's acknowledgement. */
const copyField = (id: string, label: string, value: string): Field => ({
  action: {
    icon: "copy",
    key: "copy",
    onPress: () =>
      void setStringAsync(value).then(
        () => notify(`${label} copied`),
        () => notify(`Could not copy the ${label.toLowerCase()}`, "warning"),
      ),
    title: "Copy",
  },
  id,
  kind: "button",
  label,
});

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
        copyField("copy-issued", "Token", issued),
      ]
    : [];
  return [
    {
      group: "Personal",
      icon: "share",
      id: "mcp",
      sections: [
        {
          fields: [
            { id: "endpoint", kind: "value", label: "Endpoint", value: endpoint },
            ...(endpoint ? [copyField("copy-endpoint", "Endpoint", endpoint)] : []),
          ],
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
                    revoke.mutate(token.id);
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
                onPress: async () => {
                  const label = await prompt({
                    confirm: "Create",
                    placeholder: "LibreChat",
                    title: "New Token",
                    value: `MCP Client ${dateLabel(Date.now())}`,
                  });
                  if (!label) return;
                  create.mutate(label, {
                    onSuccess: ({ token }) => setIssued(token),
                  });
                },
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
